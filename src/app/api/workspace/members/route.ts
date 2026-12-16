import { and, asc, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";

/**
 * Workspace members a signed-in user can invite to a calendar event or assign
 * a task to. Only id, name and email leave the server; disabled and deleted
 * accounts are not offered. The caller is included with `isMe` so pickers can
 * label "me" without a second request.
 */
export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const rows = await getDb(env)
		.select({ id: users.id, name: users.name, email: users.email })
		.from(users)
		.where(and(eq(users.disabled, false), isNull(users.deletedAt)))
		.orderBy(asc(users.name), asc(users.email))
		.limit(500);
	return NextResponse.json(
		{
			me: { id: user.id, name: user.name, email: user.email },
			members: rows.map((row) => ({ ...row, isMe: row.id === user.id })),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
