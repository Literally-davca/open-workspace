import { NextResponse } from "next/server";
import { z } from "zod";
import { getClientIp } from "@/lib/auth/client-ip";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { createLiveKitToken, getLiveKitConfig, sanitizeRoomCode } from "@/lib/workspace/livekit";
import {
	checkGuestMeetRateLimit,
	getLobbyEntry,
	getMeetRoom,
	requestLobbyEntry,
	upsertMeetRoom,
} from "@/lib/workspace/meet-rooms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

const tokenSchema = z.object({
	room: z.string().min(3).max(64),
	guestName: z.string().trim().min(1).max(80).optional(),
	guestId: z.string().trim().min(4).max(120).optional(),
});

export async function POST(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "meet"))) {
		return NextResponse.json({ error: "Meet module is disabled" }, { status: 403 });
	}

	const user = await getCurrentUser(env, request).catch(() => null);

	const publicOrigin = getPublicOrigin(env, request);
	const cfg = getLiveKitConfig(env, publicOrigin);
	if (!cfg.enabled) {
		return NextResponse.json(
			{
				enabled: false,
				error: "LiveKit is not configured (set LIVEKIT_URL or LIVEKIT_INTERNAL_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET)",
			},
			{ status: 200, headers: { "Cache-Control": "no-store" } },
		);
	}

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = tokenSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid room code" }, { status: 400 });

	let room: string;
	try {
		room = sanitizeRoomCode(parsed.data.room);
	} catch {
		return NextResponse.json({ error: "Invalid room code" }, { status: 400 });
	}

	let roomRecord = await getMeetRoom(env.DB, room);

	if (user) {
		if (!roomRecord) {
			roomRecord = await upsertMeetRoom(env.DB, {
				code: room,
				title: room,
				hostUserId: user.id,
				allowGuests: true,
				lobbyEnabled: false,
			});
		}
		const isHost = roomRecord.hostUserId === user.id || user.role === "admin";
		const token = createLiveKitToken(cfg, {
			identity: user.id,
			name: user.name || user.email,
			room,
			roomAdmin: isHost,
		});

		return NextResponse.json(
			{
				enabled: true,
				url: cfg.url,
				room,
				roomTitle: roomRecord.title,
				allowGuests: roomRecord.allowGuests,
				lobbyEnabled: roomRecord.lobbyEnabled,
				isHost,
				isGuest: false,
				token,
				participant: { id: user.id, name: user.name || user.email },
			},
			{ headers: { "Cache-Control": "no-store" } },
		);
	}

	// Unauthenticated guest path. getClientIp only trusts forwarding
	// headers the platform/proxy actually set; the old local reader took
	// the first x-forwarded-for hop, which a guest can forge to rotate
	// rate-limit buckets. A guest already waiting in the lobby polls this
	// endpoint with the same guestId until the host decides, so that
	// repeat poll is exempt — creating the lobby entry (a new guestId)
	// still counts against the limit.
	const pollingGuestId = parsed.data.guestId?.startsWith("guest_") ? parsed.data.guestId : null;
	const isLobbyPoll = Boolean(
		roomRecord?.lobbyEnabled &&
		pollingGuestId &&
		(await getLobbyEntry(env.DB, room, pollingGuestId).catch(() => null)),
	);
	if (!isLobbyPoll && !checkGuestMeetRateLimit(getClientIp(request) ?? "unknown")) {
		return NextResponse.json({ error: "Too many join attempts, please wait a moment." }, { status: 429 });
	}

	const allowGuests = roomRecord ? roomRecord.allowGuests : true;
	const lobbyEnabled = roomRecord ? roomRecord.lobbyEnabled : false;
	if (!allowGuests) {
		return NextResponse.json(
			{
				enabled: true,
				guestsDisabled: true,
				room,
				roomTitle: roomRecord?.title ?? room,
				error: "guests_disabled",
			},
			{ status: 403, headers: { "Cache-Control": "no-store" } },
		);
	}

	const guestName = parsed.data.guestName?.trim();
	if (!guestName) {
		return NextResponse.json(
			{
				enabled: true,
				needsGuestName: true,
				room,
				roomTitle: roomRecord?.title ?? room,
				allowGuests,
				lobbyEnabled,
				isGuest: true,
				isHost: false,
			},
			{ status: 200, headers: { "Cache-Control": "no-store" } },
		);
	}

	const guestId = parsed.data.guestId?.startsWith("guest_")
		? parsed.data.guestId
		: newId("guest");

	if (lobbyEnabled) {
		const entry = await requestLobbyEntry(env.DB, room, guestId, guestName);
		if (entry.status === "denied") {
			return NextResponse.json(
				{
					enabled: true,
					lobbyDenied: true,
					guestId,
					room,
					roomTitle: roomRecord?.title ?? room,
					error: "lobby_denied",
				},
				{ status: 403, headers: { "Cache-Control": "no-store" } },
			);
		}
		if (entry.status !== "approved") {
			return NextResponse.json(
				{
					enabled: true,
					waitingLobby: true,
					guestId,
					room,
					roomTitle: roomRecord?.title ?? room,
					allowGuests,
					lobbyEnabled,
					isGuest: true,
					isHost: false,
					participant: { id: guestId, name: guestName },
				},
				{ status: 200, headers: { "Cache-Control": "no-store" } },
			);
		}
	}

	const token = createLiveKitToken(cfg, {
		identity: guestId,
		name: `${guestName} (host)`,
		room,
		ttlSeconds: 2 * 3600,
	});

	return NextResponse.json(
		{
			enabled: true,
			url: cfg.url,
			room,
			roomTitle: roomRecord?.title ?? room,
			allowGuests,
			lobbyEnabled,
			isHost: false,
			isGuest: true,
			guestId,
			token,
			participant: { id: guestId, name: guestName },
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
