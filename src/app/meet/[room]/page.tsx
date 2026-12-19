"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	Check,
	Copy,
	MapPin as Pin,
	MessageCircle as MessageSquare,
	Mic,
	MicOff,
	Monitor,
	Pencil,
	PhoneOff,
	Settings,
	ShieldCheck,
	Trash2 as UserMinus,
	Users,
	Video,
	VideoOff,
	X,
} from "@/components/icons";

function Volume2({ size = 13 }: { size?: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
			<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
			<path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
		</svg>
	);
}

function VolumeX({ size = 13 }: { size?: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
			<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
			<line x1="22" y1="9" x2="16" y2="15" />
			<line x1="16" y1="9" x2="22" y2="15" />
		</svg>
	);
}
import { useLanguage } from "@/components/language-provider";
import { DeviceSettingsPanel, type SelectedDevices } from "@/components/meet/device-settings-panel";
import {
	MeetChatPanel,
	type MeetChatAttachment,
	type MeetChatMessage,
} from "@/components/meet/meet-chat-panel";
import { IconSwap, TextStateSwap } from "@/components/ui/micro-interactions";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { applyDocumentFavicon } from "@/lib/ui/route-favicon";

type TokenResponse = {
	enabled: boolean;
	url?: string;
	room?: string;
	roomTitle?: string;
	allowGuests?: boolean;
	lobbyEnabled?: boolean;
	isHost?: boolean;
	isGuest?: boolean;
	guestId?: string;
	needsGuestName?: boolean;
	guestsDisabled?: boolean;
	waitingLobby?: boolean;
	lobbyDenied?: boolean;
	token?: string;
	participant?: { id: string; name: string };
	error?: string;
};

type LobbyEntry = {
	id: string;
	guestId: string;
	guestName: string;
	createdAt: number;
};

type MediaTrack = {
	attach: (el: HTMLMediaElement) => HTMLMediaElement;
	detach: (el?: HTMLMediaElement) => HTMLMediaElement[];
};

type Tile = {
	identity: string;
	name: string;
	videoTrack: MediaTrack | null;
	screenTrack: MediaTrack | null;
	audioTrack: MediaTrack | null;
	audioTrackSid?: string | null;
	micMuted: boolean;
	speaking: boolean;
};

const MEET_CHAT_TOPIC = "ow.meet.chat.v1";

function ParticipantTile({
	identity,
	name,
	isLocal,
	videoTrack,
	audioTrack,
	audioOutputId,
	locallyMuted,
	mutedLabel,
	youLabel,
	speaking,
	speakingLabel,
	screen,
	pinned,
	compact,
	onTogglePin,
	onToggleLocalMute,
}: {
	identity: string;
	name: string;
	isLocal?: boolean;
	videoTrack: MediaTrack | null;
	audioTrack?: MediaTrack | null;
	audioOutputId?: string;
	locallyMuted?: boolean;
	mutedLabel?: string;
	youLabel?: string;
	speaking?: boolean;
	speakingLabel?: string;
	screen?: boolean;
	pinned?: boolean;
	compact?: boolean;
	onTogglePin?: () => void;
	onToggleLocalMute?: () => void;
}) {
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const audioRef = useRef<HTMLAudioElement | null>(null);

	useEffect(() => {
		const el = videoRef.current;
		if (!el || !videoTrack) return;
		videoTrack.attach(el);
		return () => {
			videoTrack.detach(el);
		};
	}, [videoTrack]);

	useEffect(() => {
		const el = audioRef.current;
		if (!el || !audioTrack || isLocal) return;
		audioTrack.attach(el);
		return () => {
			audioTrack.detach(el);
		};
	}, [audioTrack, isLocal]);

	useEffect(() => {
		const el = audioRef.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
		if (!el || isLocal) return;
		el.muted = Boolean(locallyMuted);
		if (audioOutputId && typeof el.setSinkId === "function") {
			void el.setSinkId(audioOutputId).catch(() => undefined);
		}
	}, [audioOutputId, isLocal, locallyMuted, audioTrack]);

	const initials = (name || "U")
		.split(/\s+/)
		.slice(0, 2)
		.map((part) => part[0]?.toUpperCase() ?? "")
		.join("");

	return (
		<div
			data-tile-id={identity}
			className={`group relative flex items-center justify-center overflow-hidden rounded-2xl border bg-[#2d2f34] shadow-lg ${
				screen ? "h-full w-full" : "aspect-video w-full"
			} ${speaking ? "border-emerald-400 ring-2 ring-emerald-400/60" : pinned ? "border-blue-400/70" : "border-white/10"}`}
		>
			{videoTrack ? (
				<video
					ref={videoRef}
					autoPlay
					playsInline
					muted={isLocal}
					className={`h-full w-full ${screen ? "object-contain bg-black" : "object-cover"} ${isLocal && !screen ? "scale-x-[-1]" : ""}`}
				/>
			) : (
				<div
					className={`flex items-center justify-center rounded-full bg-emerald-600/30 font-semibold text-emerald-200 ${
						compact ? "h-12 w-12 text-base" : "h-20 w-20 text-2xl"
					}`}
				>
					{initials || "U"}
				</div>
			)}
			{!isLocal && audioTrack && <audio ref={audioRef} autoPlay />}

			{/* Hover action bar (Pin / Local mute) */}
			{(onTogglePin || (!isLocal && onToggleLocalMute)) && (
				<div className="absolute right-2.5 top-2.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
					{onTogglePin && (
						<button
							type="button"
							onClick={onTogglePin}
							title={pinned ? "Odepnout" : "Připnout na hlavní plochu"}
							className={`flex h-7 w-7 items-center justify-center rounded-full backdrop-blur-xs transition-colors ${
								pinned ? "bg-blue-600 text-white" : "bg-black/60 text-white hover:bg-black/80"
							}`}
						>
							<Pin size={13} />
						</button>
					)}
					{!isLocal && onToggleLocalMute && (
						<button
							type="button"
							onClick={onToggleLocalMute}
							title={locallyMuted ? "Zapnout zvuk účastníka pro mě" : "Ztlumit účastníka jen pro mě"}
							className={`flex h-7 w-7 items-center justify-center rounded-full backdrop-blur-xs transition-colors ${
								locallyMuted ? "bg-amber-600 text-white" : "bg-black/60 text-white hover:bg-black/80"
							}`}
						>
							{locallyMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
						</button>
					)}
				</div>
			)}

			<div className="absolute bottom-2.5 left-2.5 flex max-w-[calc(100%-1.25rem)] items-center gap-2 rounded-full bg-black/60 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
				<span className="truncate">{isLocal && youLabel ? `${name} (${youLabel})` : name}</span>
				{speaking && speakingLabel && <span className="shrink-0 text-[10px] text-emerald-300">· {speakingLabel}</span>}
				{locallyMuted && (
					<span className="flex shrink-0 items-center gap-1 text-[10px] text-amber-300">
						<VolumeX size={11} />
					</span>
				)}
				{mutedLabel && (
					<span className="flex shrink-0 items-center gap-1 text-[10px] text-neutral-300">
						<MicOff size={11} /> {compact ? "" : mutedLabel}
					</span>
				)}
			</div>
		</div>
	);
}

export default function MeetRoomPage() {
	const { t } = useLanguage();
	const params = useParams<{ room: string }>();
	const room = params?.room ?? "meeting";

	const [data, setData] = useState<TokenResponse | null>(null);
	const [roomTitle, setRoomTitle] = useState(room);
	const [editingTitle, setEditingTitle] = useState(false);
	const [titleDraft, setTitleDraft] = useState(room);

	// Guest entry state
	const [guestNameInput, setGuestNameInput] = useState("");
	const [guestId, setGuestId] = useState<string | null>(null);
	const [guestSubmitting, setGuestSubmitting] = useState(false);

	// Copy states
	const [copiedLink, setCopiedLink] = useState(false);
	const [copiedCode, setCopiedCode] = useState(false);

	// Side panels
	const [sidePanel, setSidePanel] = useState<"none" | "participants" | "chat" | "devices">("none");
	const [showLobbyDevices, setShowLobbyDevices] = useState(false);

	// Devices & TURN relay
	const [devices, setDevices] = useState<SelectedDevices>({
		audioInputId: "",
		audioOutputId: "",
		videoInputId: "",
	});
	const [forceRelay, setForceRelay] = useState(false);

	// LiveKit call state
	const [callState, setCallState] = useState<"lobby" | "connecting" | "connected" | "error">("lobby");
	const [reconnecting, setReconnecting] = useState(false);
	const [callError, setCallError] = useState<string | null>(null);
	const [micEnabled, setMicEnabled] = useState(true);
	const [camEnabled, setCamEnabled] = useState(true);
	const [screenEnabled, setScreenEnabled] = useState(false);
	const [localTile, setLocalTile] = useState<Tile | null>(null);
	const [remoteTiles, setRemoteTiles] = useState<Tile[]>([]);
	const [previewFailed, setPreviewFailed] = useState(false);

	// Stage pinning & local mute
	const [pinnedKey, setPinnedKey] = useState<string | null>(null);
	const [locallyMuted, setLocallyMuted] = useState<Record<string, boolean>>({});

	// Live chat
	const [chatMessages, setChatMessages] = useState<MeetChatMessage[]>([]);
	const [unreadChat, setUnreadChat] = useState(0);

	// Host lobby approval queue
	const [lobbyEntries, setLobbyEntries] = useState<LobbyEntry[]>([]);
	const [moderationNotice, setModerationNotice] = useState<string | null>(null);

	const roomRef = useRef<{
		disconnect: () => void;
		switchActiveDevice?: (kind: "audioinput" | "audiooutput" | "videoinput", deviceId: string) => Promise<boolean>;
		localParticipant: {
			setMicrophoneEnabled: (enabled: boolean, opts?: Record<string, unknown>) => Promise<unknown>;
			setCameraEnabled: (enabled: boolean, opts?: Record<string, unknown>) => Promise<unknown>;
			setScreenShareEnabled: (enabled: boolean) => Promise<unknown>;
			publishData: (data: Uint8Array, opts?: { reliable?: boolean; topic?: string }) => Promise<void>;
		};
	} | null>(null);
	const previewVideoRef = useRef<HTMLVideoElement | null>(null);
	const previewStreamRef = useRef<MediaStream | null>(null);
	const sidePanelRef = useRef(sidePanel);
	sidePanelRef.current = sidePanel;

	const stopPreview = useCallback(() => {
		previewStreamRef.current?.getTracks().forEach((track) => track.stop());
		previewStreamRef.current = null;
	}, []);

	const fetchToken = useCallback(
		async (opts?: { guestName?: string; guestId?: string }) => {
			const res = await authFetch("/api/workspace/meet/token", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					room,
					...(opts?.guestName ? { guestName: opts.guestName } : {}),
					...(opts?.guestId ? { guestId: opts.guestId } : {}),
				}),
				redirectOnUnauthorized: false,
			});
			const json = (await res.json()) as TokenResponse;
			setData(json);
			if (json.roomTitle) {
				setRoomTitle(json.roomTitle);
				setTitleDraft(json.roomTitle);
			}
			if (json.guestId) setGuestId(json.guestId);
			return json;
		},
		[room],
	);

	useEffect(() => {
		let active = true;
		void fetchToken().catch(() => {
			if (active) setData({ enabled: false, error: "token" });
		});
		return () => {
			active = false;
			roomRef.current?.disconnect();
			roomRef.current = null;
		};
	}, [fetchToken]);

	// Poll lobby status while guest is waiting for host approval
	useEffect(() => {
		if (!data?.waitingLobby || !guestId || !guestNameInput.trim()) return;
		const timer = setInterval(() => {
			void fetchToken({ guestName: guestNameInput.trim(), guestId }).catch(() => undefined);
		}, 3000);
		return () => clearInterval(timer);
	}, [data?.waitingLobby, fetchToken, guestId, guestNameInput]);

	// Poll pending guests when host is connected and lobby is enabled
	useEffect(() => {
		if (!data?.isHost || !data?.lobbyEnabled || callState !== "connected") return;
		let active = true;
		const loadLobby = async () => {
			try {
				const res = await authFetch(`/api/workspace/meet/rooms/${encodeURIComponent(room)}/lobby`, {
					redirectOnUnauthorized: false,
				});
				if (!res.ok) return;
				const json = (await res.json()) as { entries?: LobbyEntry[] };
				if (active && json.entries) setLobbyEntries(json.entries);
			} catch {
				// Ignore transient errors
			}
		};
		void loadLobby();
		const timer = setInterval(() => void loadLobby(), 4000);
		return () => {
			active = false;
			clearInterval(timer);
		};
	}, [callState, data?.isHost, data?.lobbyEnabled, room]);

	// Browser tab screen-sharing indicator (favicon dot + title prefix)
	useEffect(() => {
		if (screenEnabled) {
			void applyDocumentFavicon(WORKSPACE_APP_ICONS.meet, { screenSharingBadge: true });
			const prev = document.title;
			if (!prev.startsWith("● Sdílení · ")) {
				document.title = `● Sdílení · ${roomTitle} – OpenMeet`;
			}
			return () => {
				void applyDocumentFavicon(WORKSPACE_APP_ICONS.meet, { screenSharingBadge: false });
				document.title = `${roomTitle} – OpenMeet`;
			};
		}
		void applyDocumentFavicon(WORKSPACE_APP_ICONS.meet, { screenSharingBadge: false });
	}, [roomTitle, screenEnabled]);

	// Lobby camera preview (stopped before joining so LiveKit can own the device).
	useEffect(() => {
		if (!data?.enabled || !data.token || (callState !== "lobby" && callState !== "error") || !camEnabled) {
			stopPreview();
			return;
		}
		let cancelled = false;
		navigator.mediaDevices
			?.getUserMedia({
				video: devices.videoInputId ? { deviceId: { exact: devices.videoInputId } } : true,
				audio: false,
			})
			.then((stream) => {
				if (cancelled) {
					stream.getTracks().forEach((track) => track.stop());
					return;
				}
				previewStreamRef.current = stream;
				setPreviewFailed(false);
				if (previewVideoRef.current) previewVideoRef.current.srcObject = stream;
			})
			.catch(() => {
				if (!cancelled) setPreviewFailed(true);
			});
		return () => {
			cancelled = true;
			stopPreview();
		};
	}, [callState, camEnabled, data?.enabled, data?.token, devices.videoInputId, stopPreview]);

	// Live device switching while connected
	const handleDeviceChange = useCallback(async (next: SelectedDevices) => {
		setDevices(next);
		const lk = roomRef.current;
		if (!lk?.switchActiveDevice) return;
		if (next.audioInputId) await lk.switchActiveDevice("audioinput", next.audioInputId).catch(() => undefined);
		if (next.audioOutputId) await lk.switchActiveDevice("audiooutput", next.audioOutputId).catch(() => undefined);
		if (next.videoInputId) await lk.switchActiveDevice("videoinput", next.videoInputId).catch(() => undefined);
	}, []);

	const joinCall = useCallback(async () => {
		if (!data?.enabled || !data.url || !data.token) return;
		stopPreview();
		setCallState("connecting");
		setCallError(null);
		try {
			const { Room, RoomEvent, Track } = await import("livekit-client");
			const lkRoom = new Room({
				adaptiveStream: true,
				dynacast: true,
				audioCaptureDefaults: devices.audioInputId ? { deviceId: devices.audioInputId } : undefined,
				videoCaptureDefaults: devices.videoInputId ? { deviceId: devices.videoInputId } : undefined,
				audioOutput: devices.audioOutputId ? { deviceId: devices.audioOutputId } : undefined,
			});

			const tileFor = (p: {
				identity: string;
				name?: string;
				isSpeaking: boolean;
				trackPublications: Map<
					string,
					{ track?: unknown; trackSid?: string; kind: unknown; source: unknown; isMuted: boolean }
				>;
			}): Tile => {
				let videoTrack: MediaTrack | null = null;
				let screenTrack: MediaTrack | null = null;
				let audioTrack: MediaTrack | null = null;
				let audioTrackSid: string | null = null;
				let micMuted = true;
				p.trackPublications.forEach((pub) => {
					if (pub.source === Track.Source.Microphone) {
						micMuted = pub.isMuted || !pub.track;
						if (pub.trackSid) audioTrackSid = pub.trackSid;
					}
					if (!pub.track || pub.isMuted) return;
					if (pub.source === Track.Source.ScreenShare) screenTrack = pub.track as MediaTrack;
					else if (pub.source === Track.Source.Camera) videoTrack = pub.track as MediaTrack;
					else if (pub.kind === Track.Kind.Audio) audioTrack = pub.track as MediaTrack;
				});
				return {
					identity: p.identity,
					name: p.name || p.identity,
					videoTrack,
					screenTrack,
					audioTrack,
					audioTrackSid,
					micMuted,
					speaking: p.isSpeaking,
				};
			};

			const syncParticipants = () => {
				const tiles: Tile[] = [];
				lkRoom.remoteParticipants.forEach((p) => tiles.push(tileFor(p as never)));
				setRemoteTiles(tiles);
				const local = tileFor(lkRoom.localParticipant as never);
				setLocalTile(local);
				setScreenEnabled(Boolean(local.screenTrack));
				setMicEnabled(!local.micMuted);
			};

			lkRoom.on(RoomEvent.ParticipantConnected, syncParticipants);
			lkRoom.on(RoomEvent.ParticipantDisconnected, syncParticipants);
			lkRoom.on(RoomEvent.TrackSubscribed, syncParticipants);
			lkRoom.on(RoomEvent.TrackUnsubscribed, syncParticipants);
			lkRoom.on(RoomEvent.TrackMuted, syncParticipants);
			lkRoom.on(RoomEvent.TrackUnmuted, syncParticipants);
			lkRoom.on(RoomEvent.LocalTrackPublished, syncParticipants);
			lkRoom.on(RoomEvent.LocalTrackUnpublished, syncParticipants);
			lkRoom.on(RoomEvent.ActiveSpeakersChanged, syncParticipants);
			lkRoom.on(RoomEvent.DataReceived, (payload: Uint8Array, participant, _kind, topic?: string) => {
				if (topic && topic !== MEET_CHAT_TOPIC) return;
				try {
					const parsed = JSON.parse(new TextDecoder().decode(payload)) as MeetChatMessage;
					if (!parsed?.id) return;
					setChatMessages((prev) => (prev.some((m) => m.id === parsed.id) ? prev : [...prev, parsed]));
					if (sidePanelRef.current !== "chat") {
						setUnreadChat((c) => c + 1);
					}
				} catch {
					// Ignore non-chat payloads
				}
			});
			lkRoom.on(RoomEvent.Reconnecting, () => setReconnecting(true));
			lkRoom.on(RoomEvent.Reconnected, () => {
				setReconnecting(false);
				syncParticipants();
			});
			lkRoom.on(RoomEvent.Disconnected, () => {
				setCallState("lobby");
				setReconnecting(false);
				setLocalTile(null);
				setRemoteTiles([]);
				setScreenEnabled(false);
			});

			await lkRoom.connect(
				data.url,
				data.token,
				forceRelay ? { rtcConfig: { iceTransportPolicy: "relay" } } : undefined,
			);
			roomRef.current = lkRoom as unknown as typeof roomRef.current;

			if (micEnabled) {
				await lkRoom.localParticipant
					.setMicrophoneEnabled(true, devices.audioInputId ? { deviceId: devices.audioInputId } : undefined)
					.catch(() => setMicEnabled(false));
			}
			if (camEnabled) {
				await lkRoom.localParticipant
					.setCameraEnabled(true, devices.videoInputId ? { deviceId: devices.videoInputId } : undefined)
					.catch(() => setCamEnabled(false));
			}
			syncParticipants();
			setCallState("connected");
		} catch (err) {
			setCallError(err instanceof Error ? err.message : String(err));
			setCallState("error");
		}
	}, [camEnabled, data, devices.audioInputId, devices.audioOutputId, devices.videoInputId, forceRelay, micEnabled, stopPreview]);

	const leaveCall = useCallback(() => {
		roomRef.current?.disconnect();
		roomRef.current = null;
		setLocalTile(null);
		setRemoteTiles([]);
		setScreenEnabled(false);
		setReconnecting(false);
		setCallState("lobby");
	}, []);

	const toggleMic = useCallback(async () => {
		const next = !micEnabled;
		setMicEnabled(next);
		if (roomRef.current) {
			await roomRef.current.localParticipant
				.setMicrophoneEnabled(next, devices.audioInputId ? { deviceId: devices.audioInputId } : undefined)
				.catch(() => setMicEnabled(!next));
		}
	}, [devices.audioInputId, micEnabled]);

	const toggleCam = useCallback(async () => {
		const next = !camEnabled;
		setCamEnabled(next);
		if (roomRef.current) {
			await roomRef.current.localParticipant
				.setCameraEnabled(next, devices.videoInputId ? { deviceId: devices.videoInputId } : undefined)
				.catch(() => setCamEnabled(!next));
		}
	}, [camEnabled, devices.videoInputId]);

	const toggleScreen = useCallback(async () => {
		if (!roomRef.current) return;
		const next = !screenEnabled;
		setScreenEnabled(next);
		await roomRef.current.localParticipant.setScreenShareEnabled(next).catch(() => setScreenEnabled(!next));
	}, [screenEnabled]);

	const sendChatMessage = useCallback(
		async ({ body, attachments }: { body: string; attachments?: MeetChatAttachment[] }) => {
			const msg: MeetChatMessage = {
				id: `mc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
				senderId: data?.participant?.id ?? "local",
				senderName: data?.participant?.name ?? t("meet.room.you"),
				body,
				attachments,
				createdAt: Date.now(),
			};
			setChatMessages((prev) => [...prev, msg]);
			if (roomRef.current) {
				const bytes = new TextEncoder().encode(JSON.stringify(msg));
				await roomRef.current.localParticipant
					.publishData(bytes, { reliable: true, topic: MEET_CHAT_TOPIC })
					.catch(() => undefined);
			}
		},
		[data?.participant?.id, data?.participant?.name, t],
	);

	async function saveRoomTitle() {
		const trimmed = titleDraft.trim();
		setEditingTitle(false);
		if (!trimmed || trimmed === roomTitle) {
			setTitleDraft(roomTitle);
			return;
		}
		setRoomTitle(trimmed);
		await authFetch(`/api/workspace/meet/rooms/${encodeURIComponent(room)}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: trimmed }),
			redirectOnUnauthorized: false,
		}).catch(() => undefined);
	}

	async function moderateParticipant(identity: string, action: "mute" | "kick", trackSid?: string | null) {
		const res = await authFetch(`/api/workspace/meet/rooms/${encodeURIComponent(room)}/moderate`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ identity, action, ...(trackSid ? { trackSid } : {}) }),
			redirectOnUnauthorized: false,
		});
		if (res.ok) {
			setModerationNotice(action === "mute" ? "Účastník byl ztlumen pro všechny." : "Účastník byl odebrán ze schůzky.");
			setTimeout(() => setModerationNotice(null), 2600);
		}
	}

	async function decideLobby(targetGuestId: string, action: "approve" | "deny") {
		const res = await authFetch(`/api/workspace/meet/rooms/${encodeURIComponent(room)}/lobby`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ guestId: targetGuestId, action }),
			redirectOnUnauthorized: false,
		});
		if (res.ok) {
			setLobbyEntries((prev) => prev.filter((e) => e.guestId !== targetGuestId));
		}
	}

	async function submitGuestName(e: React.FormEvent) {
		e.preventDefault();
		if (!guestNameInput.trim()) return;
		setGuestSubmitting(true);
		try {
			await fetchToken({ guestName: guestNameInput.trim(), guestId: guestId ?? undefined });
		} finally {
			setGuestSubmitting(false);
		}
	}

	const shareUrl = typeof window !== "undefined" ? `${window.location.origin}/meet/${room}` : `/meet/${room}`;
	const totalParticipants = (callState === "connected" ? 1 : 0) + remoteTiles.length;
	const localName = data?.participant?.name ?? t("meet.room.you");

	const screenTiles = useMemo(
		() => [
			...(localTile?.screenTrack
				? [{ key: "local-screen", name: t("meet.room.yourScreen"), track: localTile.screenTrack, isLocal: true }]
				: []),
			...remoteTiles
				.filter((tile) => tile.screenTrack)
				.map((tile) => ({
					key: `${tile.identity}-screen`,
					name: t("meet.room.screenOf", { name: tile.name }),
					track: tile.screenTrack as MediaTrack,
					isLocal: false,
				})),
		],
		[localTile?.screenTrack, remoteTiles, t],
	);

	// Stage mode: automatically active when someone shares screen or a tile is pinned
	const stageItem = useMemo(() => {
		if (pinnedKey) {
			const pinnedScreen = screenTiles.find((s) => s.key === pinnedKey);
			if (pinnedScreen) return { kind: "screen" as const, ...pinnedScreen };
			if (pinnedKey === "local") {
				return { kind: "local" as const, key: "local" };
			}
			const pinnedRemote = remoteTiles.find((r) => r.identity === pinnedKey);
			if (pinnedRemote) return { kind: "remote" as const, key: pinnedRemote.identity, tile: pinnedRemote };
		}
		if (screenTiles.length > 0) {
			return { kind: "screen" as const, ...screenTiles[0] };
		}
		return null;
	}, [pinnedKey, remoteTiles, screenTiles]);

	const chatParticipants = useMemo(
		() => [
			{ id: data?.participant?.id ?? "local", name: localName },
			...remoteTiles.map((r) => ({ id: r.identity, name: r.name })),
		],
		[data?.participant?.id, localName, remoteTiles],
	);

	const gridCount = 1 + remoteTiles.length + screenTiles.length;
	const isGuest = Boolean(data?.isGuest);

	return (
		<div
			className={`flex h-dvh flex-col bg-[#131314] text-white ${
				isGuest ? "" : "lg:pr-(--ep-right-rail-width)"
			} transition-[padding-right] duration-200 motion-reduce:transition-none`}
		>
			<header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-white/10 px-4">
				<div className="flex min-w-0 items-center gap-2.5">
					<Link href={isGuest ? `/meet/${room}` : "/meet"} className="shrink-0">
						<img src={WORKSPACE_APP_ICONS.meet} alt="" className="h-7 w-7" />
					</Link>
					{editingTitle && data?.isHost ? (
						<form
							onSubmit={(e) => {
								e.preventDefault();
								void saveRoomTitle();
							}}
							className="flex items-center gap-1"
						>
							<input
								autoFocus
								value={titleDraft}
								onChange={(e) => setTitleDraft(e.target.value)}
								onBlur={() => void saveRoomTitle()}
								className="h-7 w-48 rounded-md border border-emerald-500 bg-black/40 px-2 text-sm text-white outline-none"
							/>
						</form>
					) : (
						<div className="flex min-w-0 items-center gap-1.5">
							<span className="truncate text-sm font-medium">{roomTitle}</span>
							{data?.isHost && (
								<button
									type="button"
									onClick={() => {
										setTitleDraft(roomTitle);
										setEditingTitle(true);
									}}
									title="Přejmenovat schůzku"
									className="rounded p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
								>
									<Pencil size={12} />
								</button>
							)}
						</div>
					)}
					{callState === "connected" && (
						<button
							type="button"
							onClick={() => setSidePanel((p) => (p === "participants" ? "none" : "participants"))}
							aria-expanded={sidePanel === "participants"}
							className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/30"
						>
							<Users size={12} /> {totalParticipants}
						</button>
					)}
					{screenEnabled && (
						<span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-red-500/20 px-2.5 py-0.5 text-[11px] font-medium text-red-300">
							<span className="h-2 w-2 animate-pulse rounded-full bg-red-400" />
							Sdílíte obrazovku
						</span>
					)}
					{reconnecting && (
						<span className="shrink-0 rounded-full bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-medium text-amber-300">
							{t("meet.room.reconnecting")}
						</span>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-2">
					<button
						type="button"
						onClick={() => {
							void navigator.clipboard?.writeText(room).then(() => {
								setCopiedCode(true);
								setTimeout(() => setCopiedCode(false), 1800);
							}).catch(() => undefined);
						}}
						title={`Zkopírovat kód schůzky (${room})`}
						className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium transition-[transform,background-color] duration-150 hover:bg-white/20 active:scale-[0.97]"
					>
						<IconSwap swapped={copiedCode} icon={<Copy size={12} />} swappedIcon={<Check size={12} className="text-emerald-400" />} />
						<TextStateSwap
							activeKey={copiedCode ? "copied" : "idle"}
							states={{ idle: "Kopírovat kód", copied: "Kód zkopírován" }}
						/>
					</button>
					<button
						type="button"
						onClick={() => {
							void navigator.clipboard?.writeText(shareUrl).then(() => {
								setCopiedLink(true);
								setTimeout(() => setCopiedLink(false), 1800);
							}).catch(() => undefined);
						}}
						className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white/10 px-3.5 py-1.5 text-xs font-medium transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-white/20 active:scale-[0.97]"
					>
						<IconSwap swapped={copiedLink} icon={<Copy size={13} />} swappedIcon={<Check size={13} className="text-emerald-400" />} />
						<TextStateSwap
							activeKey={copiedLink ? "copied" : "idle"}
							states={{ idle: t("meet.room.copyInvite"), copied: t("meet.room.linkCopied") }}
						/>
					</button>
					<Link
						href={isGuest ? `/meet/${room}` : "/meet"}
						onClick={leaveCall}
						className="rounded-full bg-red-600 px-3.5 py-1.5 text-xs font-semibold hover:bg-red-700"
					>
						{t("meet.room.leave")}
					</Link>
				</div>
			</header>

			{/* Host lobby admission banner */}
			{data?.isHost && lobbyEntries.length > 0 && callState === "connected" && (
				<div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/15 px-4 py-2 text-xs text-amber-100">
					<div className="flex items-center gap-2">
						<ShieldCheck size={15} className="text-amber-300" />
						<span>
							V čekárně čeká: <strong>{lobbyEntries.map((e) => e.guestName).join(", ")}</strong>
						</span>
					</div>
					<div className="flex flex-wrap items-center gap-1.5">
						{lobbyEntries.map((entry) => (
							<span key={entry.guestId} className="inline-flex items-center gap-1 rounded-full bg-black/30 px-2 py-0.5">
								<span>{entry.guestName}</span>
								<button
									type="button"
									onClick={() => void decideLobby(entry.guestId, "approve")}
									className="rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-700"
								>
									Vpustit
								</button>
								<button
									type="button"
									onClick={() => void decideLobby(entry.guestId, "deny")}
									className="rounded-full bg-red-600/80 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-red-600"
								>
									Odmítnout
								</button>
							</span>
						))}
					</div>
				</div>
			)}

			{moderationNotice && (
				<div className="border-b border-emerald-500/30 bg-emerald-500/15 px-4 py-1.5 text-center text-xs text-emerald-200">
					{moderationNotice}
				</div>
			)}

			<div className="relative flex min-h-0 flex-1">
				<main className="flex min-w-0 flex-1 items-center justify-center overflow-hidden p-3 sm:p-4">
					{!data ? (
						<p className="text-sm text-neutral-400">{t("meet.room.preparing", { room: roomTitle })}</p>
					) : !data.enabled ? (
						<div className="max-w-md rounded-2xl border border-white/10 bg-white/5 p-8 text-center">
							<img src={WORKSPACE_APP_ICONS.meet} alt="" className="mx-auto mb-4 h-12 w-12" />
							<h2 className="text-base font-semibold">{t("meet.room.notConfiguredTitle")}</h2>
							<p className="mt-2 text-xs text-neutral-300">
								{data.error === "token" ? t("meet.room.tokenError") : (data.error ?? t("meet.room.notConfiguredBody"))}
							</p>
						</div>
					) : data.guestsDisabled ? (
						<div className="max-w-md rounded-2xl border border-white/10 bg-[#1e1f22] p-8 text-center shadow-2xl">
							<img src={WORKSPACE_APP_ICONS.meet} alt="" className="mx-auto mb-4 h-12 w-12" />
							<h2 className="text-base font-semibold">Schůzka vyžaduje přihlášení</h2>
							<p className="mt-2 text-xs text-neutral-400">
								Hostitel pro tuto schůzku zakázal připojení hostů bez účtu.
							</p>
							<Link
								href={`/login?next=${encodeURIComponent(`/meet/${room}`)}`}
								className="mt-5 inline-block rounded-full bg-emerald-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700"
							>
								Přihlásit se
							</Link>
						</div>
					) : data.lobbyDenied ? (
						<div className="max-w-md rounded-2xl border border-red-500/30 bg-[#1e1f22] p-8 text-center shadow-2xl">
							<h2 className="text-base font-semibold text-red-300">Přístup zamítnut</h2>
							<p className="mt-2 text-xs text-neutral-400">Hostitel vás do této schůzky nevpustil.</p>
						</div>
					) : data.needsGuestName ? (
						<form
							onSubmit={submitGuestName}
							className="w-full max-w-md rounded-2xl border border-white/10 bg-[#1e1f22] p-6 text-center shadow-2xl sm:p-8"
						>
							<img src={WORKSPACE_APP_ICONS.meet} alt="" className="mx-auto mb-4 h-12 w-12" />
							<h2 className="text-lg font-semibold">Připojit se ke schůzce „{roomTitle}“</h2>
							<p className="mt-1 text-xs text-neutral-400">
								Zadejte své jméno pro připojení jako host bez přihlášení.
							</p>
							<input
								required
								autoFocus
								value={guestNameInput}
								onChange={(e) => setGuestNameInput(e.target.value)}
								placeholder="Vaše jméno"
								className="mt-5 h-11 w-full rounded-xl border border-white/15 bg-[#131314] px-3.5 text-sm text-white outline-none focus:border-emerald-500"
							/>
							<button
								type="submit"
								disabled={guestSubmitting || !guestNameInput.trim()}
								className="mt-4 w-full rounded-full bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
							>
								{guestSubmitting ? "Ověřuji…" : "Pokračovat jako host"}
							</button>
							<Link
								href={`/login?next=${encodeURIComponent(`/meet/${room}`)}`}
								className="mt-3 inline-block text-xs text-neutral-400 hover:text-white"
							>
								Máte účet? Přihlásit se
							</Link>
						</form>
					) : data.waitingLobby ? (
						<div className="max-w-md rounded-2xl border border-white/10 bg-[#1e1f22] p-8 text-center shadow-2xl">
							<img src={WORKSPACE_APP_ICONS.meet} alt="" className="mx-auto mb-4 h-12 w-12" />
							<h2 className="text-base font-semibold">Čekáte na vpuštění hostitelem</h2>
							<p className="mt-2 text-xs text-neutral-400">
								Hostitel schůzky „{roomTitle}“ obdržel vaši žádost pod jménem{" "}
								<strong className="text-white">{data.participant?.name}</strong>. Jakmile vás schválí, automaticky vstoupíte.
							</p>
						</div>
					) : callState === "connected" ? (
						stageItem ? (
							/* Stage + Left vertical participant filmstrip */
							<div className="flex h-full w-full min-h-0 gap-3 max-md:flex-col-reverse">
								<div className="flex w-52 shrink-0 flex-col gap-2.5 overflow-y-auto pr-1 max-md:w-full max-md:flex-row max-md:overflow-x-auto max-md:pr-0">
									{stageItem.kind !== "local" && (
										<div className="shrink-0 max-md:w-40">
											<ParticipantTile
												identity="local"
												name={localName}
												isLocal
												compact
												videoTrack={localTile?.videoTrack ?? null}
												mutedLabel={!micEnabled ? t("meet.room.micOff") : undefined}
												youLabel={t("meet.room.you")}
												speaking={localTile?.speaking}
												speakingLabel={t("meet.room.speaking")}
												pinned={pinnedKey === "local"}
												onTogglePin={() => setPinnedKey((k) => (k === "local" ? null : "local"))}
											/>
										</div>
									)}
									{remoteTiles
										.filter((tile) => !(stageItem.kind === "remote" && stageItem.key === tile.identity))
										.map((tile) => (
											<div key={tile.identity} className="shrink-0 max-md:w-40">
												<ParticipantTile
													identity={tile.identity}
													name={tile.name}
													compact
													videoTrack={tile.videoTrack}
													audioTrack={tile.audioTrack}
													audioOutputId={devices.audioOutputId}
													locallyMuted={Boolean(locallyMuted[tile.identity])}
													mutedLabel={tile.micMuted ? t("meet.room.micOff") : undefined}
													speaking={tile.speaking}
													speakingLabel={t("meet.room.speaking")}
													pinned={pinnedKey === tile.identity}
													onTogglePin={() => setPinnedKey((k) => (k === tile.identity ? null : tile.identity))}
													onToggleLocalMute={() =>
														setLocallyMuted((prev) => ({ ...prev, [tile.identity]: !prev[tile.identity] }))
													}
												/>
											</div>
										))}
									{screenTiles
										.filter((s) => !(stageItem.kind === "screen" && stageItem.key === s.key))
										.map((s) => (
											<div key={s.key} className="shrink-0 max-md:w-40">
												<ParticipantTile
													identity={s.key}
													name={s.name}
													isLocal={s.isLocal}
													compact
													videoTrack={s.track}
													pinned={pinnedKey === s.key}
													onTogglePin={() => setPinnedKey((k) => (k === s.key ? null : s.key))}
												/>
											</div>
										))}
								</div>
								<div className="flex min-h-0 min-w-0 flex-1 items-center justify-center">
									{stageItem.kind === "screen" ? (
										<ParticipantTile
											identity={stageItem.key}
											name={stageItem.name}
											isLocal={stageItem.isLocal}
											videoTrack={stageItem.track}
											screen
											pinned={pinnedKey === stageItem.key}
											onTogglePin={() => setPinnedKey((k) => (k === stageItem.key ? null : stageItem.key))}
										/>
									) : stageItem.kind === "local" ? (
										<ParticipantTile
											identity="local"
											name={localName}
											isLocal
											videoTrack={localTile?.videoTrack ?? null}
											mutedLabel={!micEnabled ? t("meet.room.micOff") : undefined}
											youLabel={t("meet.room.you")}
											speaking={localTile?.speaking}
											speakingLabel={t("meet.room.speaking")}
											screen
											pinned
											onTogglePin={() => setPinnedKey(null)}
										/>
									) : (
										<ParticipantTile
											identity={stageItem.tile.identity}
											name={stageItem.tile.name}
											videoTrack={stageItem.tile.videoTrack}
											audioTrack={stageItem.tile.audioTrack}
											audioOutputId={devices.audioOutputId}
											locallyMuted={Boolean(locallyMuted[stageItem.tile.identity])}
											mutedLabel={stageItem.tile.micMuted ? t("meet.room.micOff") : undefined}
											speaking={stageItem.tile.speaking}
											speakingLabel={t("meet.room.speaking")}
											screen
											pinned
											onTogglePin={() => setPinnedKey(null)}
											onToggleLocalMute={() =>
												setLocallyMuted((prev) => ({
													...prev,
													[stageItem.tile.identity]: !prev[stageItem.tile.identity],
												}))
											}
										/>
									)}
								</div>
							</div>
						) : (
							/* Standard gallery grid */
							<div
								className={`grid w-full max-w-6xl gap-4 ${
									gridCount === 1
										? "max-w-3xl grid-cols-1"
										: gridCount === 2
											? "grid-cols-1 md:grid-cols-2"
											: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
								}`}
							>
								<ParticipantTile
									identity="local"
									name={localName}
									isLocal
									videoTrack={localTile?.videoTrack ?? null}
									mutedLabel={!micEnabled ? t("meet.room.micOff") : undefined}
									youLabel={t("meet.room.you")}
									speaking={localTile?.speaking}
									speakingLabel={t("meet.room.speaking")}
									onTogglePin={() => setPinnedKey("local")}
								/>
								{remoteTiles.map((tile) => (
									<ParticipantTile
										key={tile.identity}
										identity={tile.identity}
										name={tile.name}
										videoTrack={tile.videoTrack}
										audioTrack={tile.audioTrack}
										audioOutputId={devices.audioOutputId}
										locallyMuted={Boolean(locallyMuted[tile.identity])}
										mutedLabel={tile.micMuted ? t("meet.room.micOff") : undefined}
										speaking={tile.speaking}
										speakingLabel={t("meet.room.speaking")}
										onTogglePin={() => setPinnedKey(tile.identity)}
										onToggleLocalMute={() =>
											setLocallyMuted((prev) => ({ ...prev, [tile.identity]: !prev[tile.identity] }))
										}
									/>
								))}
							</div>
						)
					) : (
						/* Pre-join lobby with camera preview & device tester */
						<div className="max-h-full w-full max-w-lg overflow-y-auto rounded-2xl border border-white/10 bg-[#1e1f22] p-6 text-center shadow-2xl sm:p-7">
							<div className="relative mb-4 aspect-video overflow-hidden rounded-xl bg-[#2d2f34]">
								{camEnabled && !previewFailed ? (
									<video ref={previewVideoRef} autoPlay playsInline muted className="h-full w-full scale-x-[-1] object-cover" />
								) : (
									<div className="flex h-full flex-col items-center justify-center gap-2 text-neutral-400">
										<img src={WORKSPACE_APP_ICONS.meet} alt="" className="h-12 w-12" />
										{camEnabled && previewFailed && <span className="text-xs">{t("meet.room.previewUnavailable")}</span>}
									</div>
								)}
							</div>
							<h2 className="text-lg font-semibold">{t("meet.room.readyToJoin", { room: roomTitle })}</h2>
							<p className="mt-1 text-xs text-neutral-400">
								{isGuest ? "Připojujete se jako host: " : `${t("meet.room.signedInAs")} `}
								<strong className="text-neutral-200">{data.participant?.name}</strong>
							</p>

							<div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
								<button
									type="button"
									onClick={() => void toggleMic()}
									className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-colors ${
										micEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600/80 hover:bg-red-600"
									}`}
								>
									{micEnabled ? <Mic size={14} /> : <MicOff size={14} />}
									{micEnabled ? t("meet.room.micOn") : t("meet.room.micOff")}
								</button>
								<button
									type="button"
									onClick={() => void toggleCam()}
									className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-colors ${
										camEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600/80 hover:bg-red-600"
									}`}
								>
									{camEnabled ? <Video size={14} /> : <VideoOff size={14} />}
									{camEnabled ? t("meet.room.cameraOn") : t("meet.room.cameraOff")}
								</button>
								<button
									type="button"
									onClick={() => setShowLobbyDevices((v) => !v)}
									className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-colors ${
										showLobbyDevices ? "bg-blue-600 text-white" : "bg-white/10 hover:bg-white/20"
									}`}
								>
									<Settings size={14} />
									Zařízení a test
								</button>
							</div>

							{showLobbyDevices && (
								<div className="mt-4 rounded-xl border border-white/10 bg-black/25 p-4">
									<DeviceSettingsPanel
										selected={devices}
										onChange={(next) => void handleDeviceChange(next)}
										forceRelay={forceRelay}
										onForceRelayChange={setForceRelay}
										compact
									/>
								</div>
							)}

							{callState === "error" && (
								<div className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-left text-xs text-red-300">
									<p>{t("meet.room.connectError")}</p>
									{callError && <p className="mt-1 break-words font-mono text-[10px] text-red-300/70">{callError}</p>}
									<p className="mt-1.5 text-[11px] text-amber-200">
										Tip: Otevřete „Zařízení a test“ výše a zapněte <strong>Vynutit TCP/TURN relay</strong>, případně zkontrolujte porty 7881/TCP, 7882/UDP, 3478/UDP a 5349/TCP.
									</p>
								</div>
							)}

							<button
								type="button"
								disabled={callState === "connecting"}
								onClick={() => void joinCall()}
								className="mt-5 w-full rounded-full bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
							>
								{callState === "connecting"
									? t("meet.room.connecting")
									: callState === "error"
										? t("meet.room.retry")
										: t("meet.room.joinNow")}
							</button>
						</div>
					)}
				</main>

				{/* Participants panel */}
				{callState === "connected" && sidePanel === "participants" && (
					<aside className="w-72 shrink-0 overflow-auto border-l border-white/10 bg-[#1a1b1e] p-4 max-sm:absolute max-sm:inset-y-0 max-sm:right-0 max-sm:z-20 max-sm:shadow-2xl">
						<div className="mb-3 flex items-center justify-between">
							<h2 className="text-sm font-semibold">{t("meet.room.participants", { count: totalParticipants })}</h2>
							<button
								type="button"
								onClick={() => setSidePanel("none")}
								aria-label={t("meet.room.participants")}
								className="rounded-full p-1 hover:bg-white/10"
							>
								<X size={14} />
							</button>
						</div>
						<ul className="space-y-1.5 text-xs">
							<li className="flex items-center gap-2 rounded-lg bg-white/5 px-2.5 py-2">
								<span className="min-w-0 flex-1 truncate font-medium">
									{localName} ({t("meet.room.you")})
								</span>
								<button
									type="button"
									onClick={() => setPinnedKey((k) => (k === "local" ? null : "local"))}
									title={pinnedKey === "local" ? "Odepnout" : "Připnout"}
									className={`rounded p-1 ${pinnedKey === "local" ? "bg-blue-600 text-white" : "text-neutral-400 hover:bg-white/10"}`}
								>
									<Pin size={12} />
								</button>
								{!micEnabled ? <MicOff size={13} className="shrink-0 text-red-400" /> : <Mic size={13} className="shrink-0 text-neutral-300" />}
							</li>
							{remoteTiles.map((p) => (
								<li key={p.identity} className="flex items-center gap-1.5 rounded-lg px-2.5 py-2 hover:bg-white/5">
									<span className="min-w-0 flex-1 truncate">{p.name}</span>
									<button
										type="button"
										onClick={() => setPinnedKey((k) => (k === p.identity ? null : p.identity))}
										title={pinnedKey === p.identity ? "Odepnout" : "Připnout"}
										className={`rounded p-1 ${pinnedKey === p.identity ? "bg-blue-600 text-white" : "text-neutral-400 hover:bg-white/10"}`}
									>
										<Pin size={12} />
									</button>
									<button
										type="button"
										onClick={() => setLocallyMuted((prev) => ({ ...prev, [p.identity]: !prev[p.identity] }))}
										title={locallyMuted[p.identity] ? "Zapnout zvuk pro mě" : "Ztlumit pro mě"}
										className={`rounded p-1 ${locallyMuted[p.identity] ? "bg-amber-600 text-white" : "text-neutral-400 hover:bg-white/10"}`}
									>
										{locallyMuted[p.identity] ? <VolumeX size={12} /> : <Volume2 size={12} />}
									</button>
									{data?.isHost && (
										<>
											<button
												type="button"
												onClick={() => void moderateParticipant(p.identity, "mute", p.audioTrackSid)}
												title="Ztlumit mikrofon pro všechny (hostitel)"
												className="rounded p-1 text-neutral-400 hover:bg-white/10 hover:text-amber-300"
											>
												<MicOff size={12} />
											</button>
											<button
												type="button"
												onClick={() => void moderateParticipant(p.identity, "kick")}
												title="Odebrat ze schůzky (hostitel)"
												className="rounded p-1 text-neutral-400 hover:bg-white/10 hover:text-red-400"
											>
												<UserMinus size={12} />
											</button>
										</>
									)}
									{p.micMuted ? <MicOff size={13} className="shrink-0 text-red-400" /> : <Mic size={13} className="shrink-0 text-emerald-400" />}
								</li>
							))}
						</ul>
					</aside>
				)}

				{/* Live Chat panel */}
				{callState === "connected" && sidePanel === "chat" && (
					<MeetChatPanel
						roomCode={room}
						messages={chatMessages}
						participants={chatParticipants}
						isGuest={isGuest}
						onSend={sendChatMessage}
						onClose={() => setSidePanel("none")}
					/>
				)}

				{/* In-call Device settings panel */}
				{callState === "connected" && sidePanel === "devices" && (
					<aside className="w-80 shrink-0 overflow-auto border-l border-white/10 bg-[#1a1b1e] p-4 max-sm:absolute max-sm:inset-y-0 max-sm:right-0 max-sm:z-20 max-sm:shadow-2xl">
						<div className="mb-3 flex items-center justify-between">
							<h2 className="text-sm font-semibold">Nastavení zařízení</h2>
							<button
								type="button"
								onClick={() => setSidePanel("none")}
								aria-label="Zavřít nastavení zařízení"
								className="rounded-full p-1 hover:bg-white/10"
							>
								<X size={14} />
							</button>
						</div>
						<DeviceSettingsPanel
							selected={devices}
							onChange={(next) => void handleDeviceChange(next)}
							forceRelay={forceRelay}
							onForceRelayChange={setForceRelay}
							showCameraPreview
							compact
						/>
					</aside>
				)}
			</div>

			{callState === "connected" && (
				<footer className="flex shrink-0 items-center justify-center gap-2.5 border-t border-white/10 bg-[#1a1b1e] px-4 py-3">
					<button
						type="button"
						onClick={() => void toggleMic()}
						title={micEnabled ? t("meet.room.muteMic") : t("meet.room.unmuteMic")}
						aria-label={micEnabled ? t("meet.room.muteMic") : t("meet.room.unmuteMic")}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
							micEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600 hover:bg-red-700"
						}`}
					>
						{micEnabled ? <Mic size={18} /> : <MicOff size={18} />}
					</button>
					<button
						type="button"
						onClick={() => void toggleCam()}
						title={camEnabled ? t("meet.room.turnOffCamera") : t("meet.room.turnOnCamera")}
						aria-label={camEnabled ? t("meet.room.turnOffCamera") : t("meet.room.turnOnCamera")}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
							camEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600 hover:bg-red-700"
						}`}
					>
						{camEnabled ? <Video size={18} /> : <VideoOff size={18} />}
					</button>
					<button
						type="button"
						onClick={() => void toggleScreen()}
						title={screenEnabled ? t("meet.room.stopPresenting") : t("meet.room.present")}
						aria-label={screenEnabled ? t("meet.room.stopPresenting") : t("meet.room.present")}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
							screenEnabled ? "bg-blue-600 hover:bg-blue-700" : "bg-white/10 hover:bg-white/20"
						}`}
					>
						<Monitor size={18} />
					</button>
					<button
						type="button"
						onClick={() => setSidePanel((p) => (p === "participants" ? "none" : "participants"))}
						title={t("meet.room.participants")}
						aria-label={t("meet.room.participants")}
						aria-expanded={sidePanel === "participants"}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
							sidePanel === "participants" ? "bg-blue-600 hover:bg-blue-700" : "bg-white/10 hover:bg-white/20"
						}`}
					>
						<Users size={18} />
					</button>
					<button
						type="button"
						onClick={() => {
							setSidePanel((p) => {
								const next = p === "chat" ? "none" : "chat";
								if (next === "chat") setUnreadChat(0);
								return next;
							});
						}}
						title="Chat schůzky"
						aria-label="Chat schůzky"
						aria-expanded={sidePanel === "chat"}
						className={`relative flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
							sidePanel === "chat" ? "bg-blue-600 hover:bg-blue-700" : "bg-white/10 hover:bg-white/20"
						}`}
					>
						<MessageSquare size={18} />
						{unreadChat > 0 && (
							<span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-500 px-1 text-[10px] font-bold text-white">
								{unreadChat > 9 ? "9+" : unreadChat}
							</span>
						)}
					</button>
					<button
						type="button"
						onClick={() => setSidePanel((p) => (p === "devices" ? "none" : "devices"))}
						title="Nastavení zvuku, kamery a sítě"
						aria-label="Nastavení zvuku, kamery a sítě"
						aria-expanded={sidePanel === "devices"}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
							sidePanel === "devices" ? "bg-blue-600 hover:bg-blue-700" : "bg-white/10 hover:bg-white/20"
						}`}
					>
						<Settings size={18} />
					</button>
					<button
						type="button"
						onClick={leaveCall}
						title={t("meet.room.leave")}
						className="flex h-11 items-center gap-2 rounded-full bg-red-600 px-5 text-xs font-semibold hover:bg-red-700"
					>
						<PhoneOff size={16} /> {t("meet.room.leave")}
					</button>
				</footer>
			)}
		</div>
	);
}
