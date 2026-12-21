import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { canDeleteChatRoom, deleteChatRoom, ensureChatTables, ensureGeneralChatSpace } from "@/lib/workspace/chat";

const createRoomSchema = z.object({
	kind: z.enum(["space", "dm"]).default("space"),
	name: z.string().trim().max(100).optional(),
	recipientUserId: z.string().trim().min(1).optional(),
	description: z.string().max(300).optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "chat"))) {
		return NextResponse.json({ error: "Chat module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureChatTables(env.DB);

	// Auto-seed #general on a fresh install only; a deleted last space
	// must stay deleted (see ensureGeneralChatSpace).
	await ensureGeneralChatSpace(env.DB, user.id);

	const { results } = await env.DB
		.prepare(
			`SELECT r.id, r.kind, r.name, r.description, r.created_by, r.created_at
			 FROM ep_chat_rooms r
			 LEFT JOIN ep_chat_members m ON m.room_id = r.id AND m.user_id = ?
			 WHERE r.kind = 'space' OR m.user_id IS NOT NULL
			 ORDER BY r.kind ASC, r.name ASC
			 LIMIT 100`,
		)
		.bind(user.id)
		.all<{ id: string; kind: string; name: string; description: string; created_by: string; created_at: number }>();

	const { results: userRows } = await env.DB
		.prepare(`SELECT id, name, email FROM users WHERE id != ? AND disabled IS NOT TRUE AND deleted_at IS NULL ORDER BY name ASC LIMIT 100`)
		.bind(user.id)
		.all<{ id: string; name: string | null; email: string }>()
		.catch(() => ({ results: [] as { id: string; name: string | null; email: string }[] }));

	return NextResponse.json(
		{
			rooms: (results ?? []).map((r) => ({
				id: r.id,
				kind: r.kind as "space" | "dm",
				name: r.name,
				description: r.description,
				canDelete: canDeleteChatRoom(r, user),
				createdAt: Number(r.created_at),
			})),
			users: (userRows ?? []).map((u) => ({
				id: u.id,
				name: u.name || u.email,
				email: u.email,
			})),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "chat"))) {
		return NextResponse.json({ error: "Chat module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureChatTables(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createRoomSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid room payload" }, { status: 400 });

	let roomName = parsed.data.name?.trim() ?? "";
	let recipientId: string | null = null;

	if (parsed.data.kind === "dm") {
		if (!parsed.data.recipientUserId || parsed.data.recipientUserId === user.id) {
			return NextResponse.json({ error: "Select a recipient user for a Direct Message" }, { status: 400 });
		}
		const target = await env.DB
			.prepare(`SELECT id, name, email FROM users WHERE id = ? AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1`)
			.bind(parsed.data.recipientUserId)
			.first<{ id: string; name: string | null; email: string }>();
		if (!target) {
			return NextResponse.json({ error: "Recipient user not found" }, { status: 404 });
		}
		recipientId = target.id;
		if (!roomName) {
			roomName = target.name || target.email;
		}
	} else if (!roomName) {
		return NextResponse.json({ error: "Space name is required" }, { status: 400 });
	}

	// One DM room per pair: reopening a conversation must not mint a
	// second room (splitting history) every time.
	if (recipientId) {
		const existingDm = await env.DB
			.prepare(
				`SELECT r.id, r.kind, r.name, r.description, r.created_by, r.created_at
				 FROM ep_chat_rooms r
				 INNER JOIN ep_chat_members m1 ON m1.room_id = r.id AND m1.user_id = ?
				 INNER JOIN ep_chat_members m2 ON m2.room_id = r.id AND m2.user_id = ?
				 WHERE r.kind = 'dm'
				 ORDER BY r.created_at ASC
				 LIMIT 1`,
			)
			.bind(user.id, recipientId)
			.first<{ id: string; kind: string; name: string; description: string; created_at: number }>();
		if (existingDm) {
			return NextResponse.json({
				room: {
					id: existingDm.id,
					kind: "dm",
					name: roomName,
					description: existingDm.description,
					canDelete: false,
					createdAt: Number(existingDm.created_at),
				},
			});
		}
	}

	const id = newId("crm");
	const now = Date.now();
	await env.DB
		.prepare(`INSERT INTO ep_chat_rooms (id, kind, name, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
		.bind(id, parsed.data.kind, roomName, parsed.data.description ?? "", user.id, now)
		.run();
	await env.DB
		.prepare(`INSERT INTO ep_chat_members (room_id, user_id, joined_at) VALUES (?, ?, ?)`)
		.bind(id, user.id, now)
		.run();
	if (recipientId) {
		await env.DB
			.prepare(`INSERT INTO ep_chat_members (room_id, user_id, joined_at) VALUES (?, ?, ?)`)
			.bind(id, recipientId, now)
			.run();
	}

	return NextResponse.json(
		{ room: { id, kind: parsed.data.kind, name: roomName, description: parsed.data.description ?? "", canDelete: parsed.data.kind === "space", createdAt: now } },
		{ status: 201 },
	);
}

export async function DELETE(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "chat"))) {
		return NextResponse.json({ error: "Chat module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureChatTables(env.DB);
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	// Only the space's creator or a workspace admin may delete it; the
	// check lives in deleteChatRoom so it cannot be bypassed from the UI.
	const result = await deleteChatRoom(env.DB, id, user);
	if (result === "not_found") {
		return NextResponse.json({ error: "Space not found" }, { status: 404 });
	}
	if (result === "forbidden") {
		return NextResponse.json({ error: "Only the space creator or an admin can delete this space" }, { status: 403 });
	}
	return NextResponse.json({ ok: true });
}
