import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { callLiveKitRoomService, sanitizeRoomCode } from "@/lib/workspace/livekit";
import { getMeetRoom } from "@/lib/workspace/meet-rooms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

const moderateSchema = z.object({
	identity: z.string().min(1).max(160),
	action: z.enum(["mute", "kick"]),
	trackSid: z.string().min(1).max(160).optional(),
});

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
		return NextResponse.json({ error: "Only the meeting host can moderate participants" }, { status: 403 });
	}

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = moderateSchema.safeParse(raw);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid moderation request" }, { status: 400 });
	}

	const { identity, action, trackSid } = parsed.data;

	if (action === "kick") {
		const res = await callLiveKitRoomService(env, "RemoveParticipant", code, { identity });
		if (!res.ok) {
			return NextResponse.json({ error: res.error ?? "Failed to remove participant" }, { status: res.status });
		}
		return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
	}

	// action === "mute"
	let sids: string[] = trackSid ? [trackSid] : [];
	if (sids.length === 0) {
		const listRes = await callLiveKitRoomService(env, "ListParticipants", code, {});
		if (listRes.ok && listRes.data && typeof listRes.data === "object" && "participants" in listRes.data) {
			const participants = (listRes.data as { participants?: Array<{ identity?: string; tracks?: Array<{ sid?: string; type?: number | string }> }> }).participants ?? [];
			const target = participants.find((p) => p.identity === identity);
			if (target?.tracks) {
				sids = target.tracks
					.filter((t) => t.sid && (t.type === 0 || t.type === "AUDIO"))
					.map((t) => t.sid as string);
			}
		}
	}

	if (sids.length === 0) {
		return NextResponse.json({ ok: true, mutedTracks: 0 }, { headers: { "Cache-Control": "no-store" } });
	}

	for (const sid of sids) {
		const res = await callLiveKitRoomService(env, "MutePublishedTrack", code, {
			identity,
			track_sid: sid,
			muted: true,
		});
		if (!res.ok) {
			return NextResponse.json({ error: res.error ?? "Failed to mute participant" }, { status: res.status });
		}
	}

	return NextResponse.json({ ok: true, mutedTracks: sids.length }, { headers: { "Cache-Control": "no-store" } });
}
