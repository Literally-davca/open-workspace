import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { appSettings } from "@/db/schema";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import {
	auditRowsToCsv,
	getAuditRetentionDays,
	listAuditActions,
	listAuditEvents,
	MAX_AUDIT_RETENTION_DAYS,
	parseAuditFilters,
	recordAudit,
} from "@/lib/audit/audit-log";

const EXPORT_LIMIT = 10_000;

async function requirePrimaryAdmin(request: Request) {
	const env = getEnv();
	const admin = await requireUser(env, request);
	try {
		assertPrimaryAdmin(admin);
	} catch {
		return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) } as const;
	}
	return { env, admin } as const;
}

/**
 * The admin audit log: sharing, deletions, settings changes, sign-ins
 * (successful and failed) and admin actions. Filter by user (e-mail or id),
 * category, exact action and date range; paginated, with CSV/JSON export of
 * the same filter (`?export=csv|json`, capped at EXPORT_LIMIT rows).
 */
export async function GET(request: Request) {
	const auth = await requirePrimaryAdmin(request);
	if ("error" in auth) return auth.error;
	const url = new URL(request.url);
	const filters = parseAuditFilters(url.searchParams);
	const exportFormat = url.searchParams.get("export");
	if (exportFormat === "csv" || exportFormat === "json") {
		const { rows, total } = await listAuditEvents(auth.env, { ...filters, page: 1, pageSize: EXPORT_LIMIT });
		const stamp = new Date().toISOString().slice(0, 10);
		const headers = {
			"Cache-Control": "no-store",
			"Content-Disposition": `attachment; filename="audit-log-${stamp}.${exportFormat}"`,
			"X-Audit-Total": String(total),
		};
		return exportFormat === "csv"
			? new Response(auditRowsToCsv(rows), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8" } })
			: new Response(JSON.stringify({ exportedAt: new Date().toISOString(), total, rows }, null, 2), {
					headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
				});
	}
	const [{ rows, total }, actions, retentionDays] = await Promise.all([
		listAuditEvents(auth.env, filters),
		listAuditActions(auth.env),
		getAuditRetentionDays(auth.env),
	]);
	return NextResponse.json(
		{ auditLogs: rows, total, page: filters.page, pageSize: filters.pageSize, actions, retentionDays },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

/** Sets how long audit rows are kept (days; 0 = forever). The daily job deletes older rows. */
export async function PUT(request: Request) {
	const auth = await requirePrimaryAdmin(request);
	if ("error" in auth) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const body = await request.json().catch(() => null) as { retentionDays?: unknown } | null;
	const days = body?.retentionDays;
	if (typeof days !== "number" || !Number.isInteger(days) || days < 0 || days > MAX_AUDIT_RETENTION_DAYS) {
		return NextResponse.json({ error: `Retention must be 0 to ${MAX_AUDIT_RETENTION_DAYS} days` }, { status: 400 });
	}
	const values = { auditRetentionDays: days, updatedAt: new Date() };
	try {
		await getDb(auth.env).insert(appSettings).values({ id: "default", ...values }).onConflictDoUpdate({ target: appSettings.id, set: values });
	} catch {
		return NextResponse.json({ error: "Apply pending database migrations first." }, { status: 500 });
	}
	await recordAudit(auth.env, {
		actorUserId: auth.admin!.id,
		action: "settings.audit_retention_changed",
		metadata: { retentionDays: days },
		request,
	});
	return NextResponse.json({ retentionDays: days });
}
