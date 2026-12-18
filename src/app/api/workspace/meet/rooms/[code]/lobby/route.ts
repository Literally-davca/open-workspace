import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { sanitizeRoomCode } from "@/lib/workspace/livekit";
import { decideLobbyEntry, getMeetRoom, listPendingLobbyEntries } from "@/lib/workspace/meet-rooms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

const decideSchema = z.object({
	guestId: z.string().min(3).max(128),
	action: z.enum(["approve", "deny"]),
});

export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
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

	const room = await getMeetRoom(env.DB, code);
	// A missing room record must not mean "anyone may moderate":
	// guest-first rooms have no record until a logged-in user joins,
	// and the previous `room &&` check let every authenticated user
	// kick/mute participants or decide the lobby in such rooms.
	if (!room || (room.hostUserId !== user.id && user.role !== "admin")) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	const entries = await listPendingLobbyEntries(env.DB, code);
	return NextResponse.json({ entries }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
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

	const room = await getMeetRoom(env.DB, code);
	// A missing room record must not mean "anyone may moderate":
	// guest-first rooms have no record until a logged-in user joins,
	// and the previous `room &&` check let every authenticated user
	// kick/mute participants or decide the lobby in such rooms.
	if (!room || (room.hostUserId !== user.id && user.role !== "admin")) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = decideSchema.safeParse(raw);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid lobby decision" }, { status: 400 });
	}

	const ok = await decideLobbyEntry(env.DB, code, parsed.data.guestId, parsed.data.action === "approve" ? "approved" : "denied");
	if (!ok) {
		return NextResponse.json({ error: "Guest request not found" }, { status: 404 });
	}
	return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
