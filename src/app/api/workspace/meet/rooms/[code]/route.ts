import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser, requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { sanitizeRoomCode } from "@/lib/workspace/livekit";
import { deleteMeetRoom, getMeetRoom, updateMeetRoom, upsertMeetRoom } from "@/lib/workspace/meet-rooms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

const patchRoomSchema = z.object({
	title: z.string().trim().min(1).max(160).optional(),
	allowGuests: z.boolean().optional(),
	lobbyEnabled: z.boolean().optional(),
});

export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "meet"))) {
		return NextResponse.json({ error: "Meet module is disabled" }, { status: 403 });
	}
	const { code: rawCode } = await context.params;
	let code: string;
	try {
		code = sanitizeRoomCode(rawCode);
	} catch {
		return NextResponse.json({ error: "Invalid room code" }, { status: 400 });
	}

	const user = await getCurrentUser(env, request).catch(() => null);
	const room = await getMeetRoom(env.DB, code);

	return NextResponse.json(
		{
			code,
			title: room?.title ?? code,
			allowGuests: room ? room.allowGuests : true,
			lobbyEnabled: room ? room.lobbyEnabled : false,
			scheduledStart: room?.scheduledStart ?? null,
			scheduledEnd: room?.scheduledEnd ?? null,
			isHost: Boolean(user && (!room || room.hostUserId === user.id || user.role === "admin")),
			signedIn: Boolean(user),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function PATCH(request: Request, context: { params: Promise<{ code: string }> }) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "meet"))) {
		return NextResponse.json({ error: "Meet module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const { code: rawCode } = await context.params;
	let code: string;
	try {
		code = sanitizeRoomCode(rawCode);
	} catch {
		return NextResponse.json({ error: "Invalid room code" }, { status: 400 });
	}

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = patchRoomSchema.safeParse(raw);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid room update" }, { status: 400 });
	}

	const existing = await getMeetRoom(env.DB, code);
	if (existing && existing.hostUserId !== user.id && user.role !== "admin") {
		return NextResponse.json({ error: "Only the meeting host can edit this room" }, { status: 403 });
	}

	const updated = existing
		? await updateMeetRoom(env.DB, code, parsed.data)
		: await upsertMeetRoom(env.DB, {
				code,
				title: parsed.data.title ?? code,
				hostUserId: user.id,
				allowGuests: parsed.data.allowGuests ?? true,
				lobbyEnabled: parsed.data.lobbyEnabled ?? false,
			});

	return NextResponse.json({ room: updated }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(request: Request, context: { params: Promise<{ code: string }> }) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "meet"))) {
		return NextResponse.json({ error: "Meet module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const { code: rawCode } = await context.params;
	let code: string;
	try {
		code = sanitizeRoomCode(rawCode);
	} catch {
		return NextResponse.json({ error: "Invalid room code" }, { status: 400 });
	}
	const existing = await getMeetRoom(env.DB, code);
	if (!existing) {
		return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
	}
	if (existing.hostUserId !== user.id && user.role !== "admin") {
		return NextResponse.json({ error: "Only the meeting host can delete this room" }, { status: 403 });
	}
	await deleteMeetRoom(env.DB, code);
	return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
