import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { createMailGroup, listMailGroups } from "@/lib/email/groups";
import { readJsonBody } from "@/lib/http/request";

const createGroupSchema = z.object({
	domainId: z.string().trim().min(1).max(128),
	localPart: z.string().trim().min(1).max(64).regex(/^[a-z0-9._+-]+$/i, "Invalid local part"),
	displayName: z.string().trim().max(120).optional(),
	allowExternalSenders: z.boolean().optional(),
});

async function requireGroupsAdmin(env: CloudflareEnv, request: Request): Promise<NextResponse | null> {
	try {
		const user = await requireUser(env, request);
		const perms = getRolePermissions(resolveWorkspaceRole(user));
		if (!perms.canManageDomainsAndGroups) {
			return NextResponse.json({ error: "Forbidden" }, { status: 403 });
		}
		return null;
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
}

export async function GET(request: Request) {
	const env = getEnv();
	const denied = await requireGroupsAdmin(env, request);
	if (denied) return denied;

	const domainId = new URL(request.url).searchParams.get("domainId") ?? undefined;
	const groups = await listMailGroups(env.DB, domainId);
	return NextResponse.json({ groups }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const env = getEnv();
	const denied = await requireGroupsAdmin(env, request);
	if (denied) return denied;

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createGroupSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid group payload", details: parsed.error.flatten() }, { status: 400 });
	}

	try {
		const group = await createMailGroup(env.DB, parsed.data);
		return NextResponse.json({ group }, { status: 201 });
	} catch (error) {
		const message = error instanceof Error ? error.message : "Could not create group";
		const conflict = /unique|duplicate/i.test(message);
		return NextResponse.json({ error: conflict ? "A distribution group with this address already exists" : message }, { status: conflict ? 409 : 400 });
	}
}
