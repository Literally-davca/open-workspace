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
	managerUserId: z.string().trim().max(160).nullable().optional(),
	replyToMode: z.enum(["group", "sender"]).optional(),
});

async function requireGroupsUser(env: CloudflareEnv, request: Request) {
	try {
		const user = await requireUser(env, request);
		const isAdmin = getRolePermissions(resolveWorkspaceRole(user)).canManageDomainsAndGroups;
		return { user, isAdmin };
	} catch {
		return null;
	}
}

export async function GET(request: Request) {
	const env = getEnv();
	const auth = await requireGroupsUser(env, request);
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

	const domainId = new URL(request.url).searchParams.get("domainId") ?? undefined;
	const groups = await listMailGroups(env.DB, domainId);
	// Admins see every group; a group manager sees only the groups they manage.
	const visible = auth.isAdmin ? groups : groups.filter((group) => group.managerUserId === auth.user.id);
	if (!auth.isAdmin && visible.length === 0) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	// Domain hostnames let the UI show full group addresses and flag external members.
	const { results: domainRows } = await env.DB
		.prepare(`SELECT id, hostname FROM domains ORDER BY hostname ASC`)
		.all<{ id: string; hostname: string }>()
		.catch(() => ({ results: [] as { id: string; hostname: string }[] }));
	return NextResponse.json(
		{ groups: visible, domains: domainRows ?? [], isAdmin: auth.isAdmin },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request) {
	const env = getEnv();
	const auth = await requireGroupsUser(env, request);
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	if (!auth.isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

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
