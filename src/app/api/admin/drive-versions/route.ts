import { NextResponse } from "next/server";
import { z } from "zod";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import {
	getDriveVersionSettings, MAX_VERSIONS_PER_FILE_LIMIT, normalizeVersionLimit,
	saveAdminDriveVersionSettings,
} from "@/lib/drive/versions";
import { readJsonBody } from "@/lib/http/request";

/**
 * Admin cap for Drive version history: how many ordinary versions each file
 * keeps (0 = unlimited) and optionally how old they may get. Named and
 * keep-forever versions are exempt; users may only lower the cap for
 * themselves. Lowering the cap prunes on each file's next save.
 */
const putSchema = z.object({
	maxVersions: z.number().int().min(0).max(MAX_VERSIONS_PER_FILE_LIMIT),
	maxAgeDays: z.number().int().min(0).max(3650),
});

async function requirePrimaryAdmin(request: Request) {
	const env = getEnv();
	const user = await requireUser(env, request);
	assertPrimaryAdmin(user);
	return { env, user };
}

export async function GET(request: Request) {
	try {
		const { env } = await requirePrimaryAdmin(request);
		const settings = await getDriveVersionSettings(env.DB);
		return NextResponse.json({ settings }, { headers: { "Cache-Control": "no-store" } });
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
}

export async function PUT(request: Request) {
	let ctx;
	try {
		ctx = await requirePrimaryAdmin(request);
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = putSchema.safeParse(raw);
	if (!parsed.success || normalizeVersionLimit(parsed.data.maxVersions) === null) {
		return NextResponse.json({ error: "Invalid version limit" }, { status: 400 });
	}
	const settings = await saveAdminDriveVersionSettings(ctx.env.DB, {
		maxVersions: parsed.data.maxVersions,
		maxAgeDays: parsed.data.maxAgeDays,
		updatedBy: ctx.user.id,
	});
	return NextResponse.json({ settings });
}
