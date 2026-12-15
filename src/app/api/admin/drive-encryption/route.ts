import { isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { driveEncryptionKeyProblem, getDriveEncryptionPolicy, hasStrongDriveEncryptionKey, saveDriveEncryptionPolicy } from "@/lib/drive/encryption";
import { readJsonBody } from "@/lib/http/request";

const updateEncryptionSchema = z.object({
	mode: z.enum(["off", "all", "selected"]),
	userIds: z.array(z.string().min(1)).max(500).optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	try {
		assertPrimaryAdmin(await requireUser(env, request));
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	const policy = await getDriveEncryptionPolicy(env.DB);
	const db = getDb(env);
	const userRows = await db
		.select({ id: users.id, email: users.email, name: users.name, role: users.role })
		.from(users)
		.where(isNull(users.deletedAt));

	return NextResponse.json(
		{
			policy,
			hasCustomKey: hasStrongDriveEncryptionKey(env),
			keyProblem: driveEncryptionKeyProblem(env),
			users: userRows,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function PUT(request: Request) {
	const env = getEnv();
	try {
		assertPrimaryAdmin(await requireUser(env, request));
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 32 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updateEncryptionSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid encryption policy" }, { status: 400 });

	// Fail closed: never enable a policy the server cannot actually encrypt
	// with (missing/empty/short/placeholder DRIVE_ENCRYPTION_KEY). Turning
	// encryption off is always allowed.
	if (parsed.data.mode !== "off") {
		const problem = driveEncryptionKeyProblem(env);
		if (problem) return NextResponse.json({ error: problem }, { status: 400 });
	}

	const policy = await saveDriveEncryptionPolicy(env.DB, {
		mode: parsed.data.mode,
		userIds: parsed.data.userIds ?? [],
	});
	return NextResponse.json({ policy });
}
