import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import {
	getDriveVersionSettings, MAX_VERSIONS_PER_FILE_LIMIT, normalizeVersionLimit,
	saveUserDriveVersionSettings,
} from "@/lib/drive/versions";
import { readJsonBody } from "@/lib/http/request";

/**
 * The signed-in user's own version-history limit. It can only lower the admin
 * cap, never raise it; null inherits the admin value. 0 means "as many as the
 * admin allows" when an admin cap exists, unlimited otherwise.
 */
const putSchema = z.object({
	maxVersions: z.number().int().min(0).max(MAX_VERSIONS_PER_FILE_LIMIT).nullable(),
});

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const settings = await getDriveVersionSettings(env.DB, user.id);
	return NextResponse.json({ settings }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = putSchema.safeParse(raw);
	if (!parsed.success || (parsed.data.maxVersions !== null && normalizeVersionLimit(parsed.data.maxVersions) === null)) {
		return NextResponse.json({ error: "Invalid version limit" }, { status: 400 });
	}
	const settings = await saveUserDriveVersionSettings(env.DB, user.id, parsed.data.maxVersions);
	return NextResponse.json({ settings });
}
