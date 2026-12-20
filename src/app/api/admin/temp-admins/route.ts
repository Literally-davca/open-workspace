import { NextResponse } from "next/server";
import { z } from "zod";
import { isPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { TEMP_ADMIN_SCOPES, grantIsActive } from "@/lib/admin/org";
import {
	createTempAdminGrant,
	listTempAdminGrants,
	revokeTempAdminGrant,
	sweepExpiredTempAdmins,
} from "@/lib/admin/temp-admin";

/** Temporary admin grants: primary admin grants/revokes; expiry is automatic. */
async function requirePrimary(request: Request) {
	const env = getEnv();
	try {
		const user = await requireUser(env, request);
		if (!isPrimaryAdmin(user)) {
			return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
		}
		return { env, user };
	} catch {
		return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

export async function GET(request: Request) {
	const auth = await requirePrimary(request);
	if (auth.error) return auth.error;
	const { env } = auth;
	await sweepExpiredTempAdmins(env);
	const grants = await listTempAdminGrants(env.DB);
	const now = Date.now();
	return NextResponse.json(
		{ grants: grants.map((grant) => ({ ...grant, active: grantIsActive(grant, now) })) },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

const bodySchema = z.discriminatedUnion("action", [
	z.object({
		action: z.literal("grant"),
		userId: z.string().min(1).max(191),
		scope: z.enum(TEMP_ADMIN_SCOPES),
		reason: z.string().trim().max(500).optional(),
		startsAt: z.number().int().optional(),
		expiresAt: z.number().int(),
	}),
	z.object({ action: z.literal("revoke"), grantId: z.string().min(1).max(191) }),
]);

export async function POST(request: Request) {
	const auth = await requirePrimary(request);
	if (auth.error) return auth.error;
	const { env, user } = auth;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = bodySchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
	await sweepExpiredTempAdmins(env);
	if (parsed.data.action === "revoke") {
		const revoked = await revokeTempAdminGrant(env, parsed.data.grantId, user.id, request);
		if (!revoked) return NextResponse.json({ error: "Grant not found or already ended" }, { status: 404 });
		return NextResponse.json({ ok: true });
	}
	const result = await createTempAdminGrant(
		env,
		{
			userId: parsed.data.userId,
			grantedBy: user.id,
			scope: parsed.data.scope,
			reason: parsed.data.reason ?? "",
			startsAt: parsed.data.startsAt ?? Date.now(),
			expiresAt: parsed.data.expiresAt,
		},
		request,
	);
	if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
	return NextResponse.json({ ok: true, grant: { ...result.grant, active: grantIsActive(result.grant) } }, { status: 201 });
}
