import { and, desc, gte, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { aiUsage } from "@/db/schema";
import { getEnv } from "@/lib/cloudflare";
import { requireSessionUser } from "@/lib/api/auth";
import { isPrimaryAdmin } from "@/lib/auth/admin";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { recordAudit } from "@/lib/audit/audit-log";
import { readJsonBody } from "@/lib/http/request";
import { getRequestTimeZone, recentZonedDays } from "@/lib/time/utils";
import {
	aggregateAiUsage,
	aiUsageToCsv,
	ensureOrgTables,
	type AiUsageDetailRow,
} from "@/lib/admin/org";
import { sweepExpiredTempAdmins } from "@/lib/admin/temp-admin";

const PAGE_SIZE = 20;
const DETAIL_LIMIT = 5000;

type DetailDbRow = {
	id: string;
	user_id: string | null;
	module: string;
	provider: string;
	model: string;
	input_tokens: number | null;
	output_tokens: number | null;
	cost_usd_micros: number | null;
	created_at: number;
};

/**
 * Detailed rows (user/module/model/tokens/estimated cost — never prompt
 * content) with optional filters. The legacy ai_usage table has no user, so
 * per-user reporting covers detailed recording (Forms AI today; the
 * recordAiUsageDetail helper is the seam other modules adopt).
 */
async function loadDetailRows(
	env: CloudflareEnv,
	filters: { userId?: string; module?: string; model?: string; from?: number; to?: number },
): Promise<AiUsageDetailRow[]> {
	await ensureOrgTables(env.DB);
	const clauses: string[] = [];
	const binds: (string | number)[] = [];
	if (filters.userId) {
		clauses.push("user_id = ?");
		binds.push(filters.userId);
	}
	if (filters.module) {
		clauses.push("module = ?");
		binds.push(filters.module);
	}
	if (filters.model) {
		clauses.push("model = ?");
		binds.push(filters.model);
	}
	if (filters.from !== undefined) {
		clauses.push("created_at >= ?");
		binds.push(filters.from);
	}
	if (filters.to !== undefined) {
		clauses.push("created_at < ?");
		binds.push(filters.to);
	}
	const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
	const { results } = await env.DB
		.prepare(
			`SELECT id, user_id, module, provider, model, input_tokens, output_tokens, cost_usd_micros, created_at
			 FROM ep_ai_usage_detail ${where} ORDER BY created_at DESC LIMIT ?`,
		)
		.bind(...binds, DETAIL_LIMIT)
		.all<DetailDbRow>()
		.catch(() => ({ results: [] as DetailDbRow[] }));
	return (results ?? []).map((row) => ({
		id: row.id,
		userId: row.user_id,
		module: row.module,
		provider: row.provider,
		model: row.model,
		inputTokens: row.input_tokens === null ? null : Number(row.input_tokens),
		outputTokens: row.output_tokens === null ? null : Number(row.output_tokens),
		costUsdMicros: row.cost_usd_micros === null ? null : Number(row.cost_usd_micros),
		createdAt: Number(row.created_at),
	}));
}

async function userLabels(env: CloudflareEnv): Promise<Map<string, string>> {
	const { results } = await env.DB
		.prepare(`SELECT id, email, name FROM users WHERE deleted_at IS NULL LIMIT 2000`)
		.all<{ id: string; email: string; name: string }>()
		.catch(() => ({ results: [] as { id: string; email: string; name: string }[] }));
	return new Map((results ?? []).map((u) => [u.id, u.name ? `${u.name} <${u.email}>` : u.email]));
}

export async function GET(request: Request) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	if (!isPrimaryAdmin(session.user)) return Response.json({ error: "Forbidden" }, { status: 403 });
	await sweepExpiredTempAdmins(env);
	const params = new URL(request.url).searchParams;
	const rawPage = params.get("page") ?? "1";
	const page = Number(rawPage);
	if (!Number.isSafeInteger(page) || page < 1 || page > Math.floor(Number.MAX_SAFE_INTEGER / PAGE_SIZE)) return Response.json({ error: "Invalid page" }, { status: 400 });
	const parseTime = (value: string | null): number | undefined => {
		if (!value) return undefined;
		const time = Date.parse(value);
		return Number.isNaN(time) ? undefined : time;
	};
	const filters = {
		userId: params.get("userId")?.slice(0, 191) || undefined,
		module: params.get("module")?.slice(0, 64) || undefined,
		model: params.get("model")?.slice(0, 191) || undefined,
		from: parseTime(params.get("from")),
		to: parseTime(params.get("to")),
	};
	const detailRows = await loadDetailRows(env, filters);
	const labels = await userLabels(env);
	if (params.get("format") === "csv") {
		const csv = aiUsageToCsv(detailRows, (userId) => (userId ? (labels.get(userId) ?? userId) : ""));
		return new Response(csv, {
			headers: {
				"Content-Type": "text/csv;charset=utf-8",
				"Content-Disposition": 'attachment; filename="ai-usage.csv"',
				"Cache-Control": "no-store",
			},
		});
	}
	const db = getDb(env);
	const [totals] = await db.select({
		requests: sql<number>`count(*)`,
		inputTokens: sql<number>`coalesce(sum(${aiUsage.inputTokens}), 0)`,
		outputTokens: sql<number>`coalesce(sum(${aiUsage.outputTokens}), 0)`,
		costUsdMicros: sql<number>`coalesce(sum(${aiUsage.costUsdMicros}), 0)`,
		pricedRequests: sql<number>`count(${aiUsage.costUsdMicros})`,
	}).from(aiUsage);
	const timeZone = getRequestTimeZone(request, session.user.timeZone);
	const days = recentZonedDays(timeZone, 30);
	// Each boundary uses the offset on that date, including daylight-saving changes.
	const day = sql<string>`CASE ${sql.join(days.map((item) => sql`WHEN ${aiUsage.createdAt} < ${item.end.getTime() / 1000} THEN ${item.date}`), sql` `)} END`;
	const dailyRows = await db.select({
		date: day.as("date"),
		requests: sql<number>`count(*)`,
		inputTokens: sql<number>`coalesce(sum(${aiUsage.inputTokens}), 0)`,
		outputTokens: sql<number>`coalesce(sum(${aiUsage.outputTokens}), 0)`,
	}).from(aiUsage).where(and(gte(aiUsage.createdAt, days[0].start), lt(aiUsage.createdAt, days[days.length - 1].end))).groupBy(sql`1`).orderBy(sql`1`);
	const byDate = new Map(dailyRows.map((row) => [row.date, row]));
	const daily = days.map(({ date }) => byDate.get(date) ?? { date, requests: 0, inputTokens: 0, outputTokens: 0 });
	const rows = await db.select().from(aiUsage).orderBy(desc(aiUsage.createdAt), desc(aiUsage.id)).limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE);
	const withLabels = (aggregates: ReturnType<typeof aggregateAiUsage>) =>
		aggregates.map((agg) => ({ ...agg, label: agg.key ? (labels.get(agg.key) ?? agg.key) : "" }));
	const limits = await env.DB
		.prepare(`SELECT user_id, monthly_token_limit, monthly_cost_limit_usd_micros FROM ep_user_ai_limits LIMIT 2000`)
		.all<{ user_id: string; monthly_token_limit: number | null; monthly_cost_limit_usd_micros: number | null }>()
		.catch(() => ({ results: [] }));
	return Response.json({
		totals: { ...totals, totalTokens: totals.inputTokens + totals.outputTokens },
		daily,
		timeZone,
		rows,
		page,
		pageSize: PAGE_SIZE,
		totalPages: Math.max(1, Math.ceil(totals.requests / PAGE_SIZE)),
		detail: {
			byUser: withLabels(aggregateAiUsage(detailRows, "user")),
			byModule: aggregateAiUsage(detailRows, "module"),
			byModel: aggregateAiUsage(detailRows, "model"),
			rowCount: detailRows.length,
			truncated: detailRows.length >= DETAIL_LIMIT,
		},
		users: [...labels.entries()].map(([id, label]) => ({ id, label })),
		limits: (limits.results ?? []).map((row) => ({
			userId: row.user_id,
			monthlyTokenLimit: row.monthly_token_limit === null ? null : Number(row.monthly_token_limit),
			monthlyCostLimitUsdMicros:
				row.monthly_cost_limit_usd_micros === null ? null : Number(row.monthly_cost_limit_usd_micros),
		})),
	}, { headers: { "Cache-Control": "no-store" } });
}

const limitSchema = z.object({
	userId: z.string().min(1).max(191),
	monthlyTokenLimit: z.number().int().min(0).nullable().optional(),
	monthlyCostLimitUsdMicros: z.number().int().min(0).nullable().optional(),
});

/** Sets (or clears, with nulls) one user's monthly AI caps. Audited. */
export async function POST(request: Request) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	if (!isPrimaryAdmin(session.user)) return Response.json({ error: "Forbidden" }, { status: 403 });
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = limitSchema.safeParse(raw);
	if (!parsed.success) return Response.json({ error: "Invalid limit payload" }, { status: 400 });
	await ensureOrgTables(env.DB);
	const now = Date.now();
	const existing = await env.DB
		.prepare(`SELECT user_id FROM ep_user_ai_limits WHERE user_id = ? LIMIT 1`)
		.bind(parsed.data.userId)
		.first();
	if (existing) {
		await env.DB
			.prepare(
				`UPDATE ep_user_ai_limits SET monthly_token_limit = ?, monthly_cost_limit_usd_micros = ?, updated_at = ?
				 WHERE user_id = ?`,
			)
			.bind(parsed.data.monthlyTokenLimit ?? null, parsed.data.monthlyCostLimitUsdMicros ?? null, now, parsed.data.userId)
			.run();
	} else {
		await env.DB
			.prepare(
				`INSERT INTO ep_user_ai_limits (user_id, monthly_token_limit, monthly_cost_limit_usd_micros, updated_at)
				 VALUES (?, ?, ?, ?)`,
			)
			.bind(parsed.data.userId, parsed.data.monthlyTokenLimit ?? null, parsed.data.monthlyCostLimitUsdMicros ?? null, now)
			.run();
	}
	await recordAudit(env, {
		actorUserId: session.user.id,
		targetUserId: parsed.data.userId,
		action: "admin.ai_limit_changed",
		metadata: {
			monthlyTokenLimit: parsed.data.monthlyTokenLimit ?? -1,
			monthlyCostLimitUsdMicros: parsed.data.monthlyCostLimitUsdMicros ?? -1,
		},
		request,
	});
	return Response.json({ ok: true });
}
