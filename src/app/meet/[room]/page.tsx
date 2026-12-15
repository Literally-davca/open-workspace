"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Mic, MicOff, Video, VideoOff, Users, PhoneOff, Monitor } from "@/components/icons";
import { IconSwap, TextStateSwap } from "@/components/ui/micro-interactions";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

type TokenResponse = {
	enabled: boolean;
	url?: string;
	room?: string;
	token?: string;
	participant?: { id: string; name: string };
	error?: string;
};

type RemoteTile = {
	identity: string;
	name: string;
	videoTrack: { attach: (el: HTMLMediaElement) => HTMLMediaElement; detach: (el?: HTMLMediaElement) => HTMLMediaElement[] } | null;
	audioTrack: { attach: (el: HTMLMediaElement) => HTMLMediaElement; detach: (el?: HTMLMediaElement) => HTMLMediaElement[] } | null;
};

function ParticipantTile({
	name,
	isLocal,
	videoTrack,
	audioTrack,
	mutedLabel,
}: {
	name: string;
	isLocal?: boolean;
	videoTrack: RemoteTile["videoTrack"];
	audioTrack?: RemoteTile["audioTrack"];
	mutedLabel?: string;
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

	const initials = (name || "U")
		.split(/\s+/)
		.slice(0, 2)
		.map((part) => part[0]?.toUpperCase() ?? "")
		.join("");

	return (
		<div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-2xl border border-white/10 bg-[#2d2f34] shadow-lg">
			{videoTrack ? (
				<video
					ref={videoRef}
					autoPlay
					playsInline
					muted={isLocal}
					className={`h-full w-full object-cover ${isLocal ? "scale-x-[-1]" : ""}`}
				/>
			) : (
				<div className="flex h-20 w-20 items-center justify-center rounded-full bg-emerald-600/30 text-2xl font-semibold text-emerald-200">
					{initials || "U"}
				</div>
			)}
			{!isLocal && audioTrack && <audio ref={audioRef} autoPlay />}
			<div className="absolute bottom-3 left-3 flex items-center gap-2 rounded-full bg-black/55 px-3 py-1 text-xs font-medium text-white backdrop-blur-xs">
				<span>{isLocal ? `${name} (You)` : name}</span>
				{mutedLabel && <span className="text-[10px] text-neutral-300">· {mutedLabel}</span>}
			</div>
		</div>
	);
}

export default function MeetRoomPage() {
	const params = useParams<{ room: string }>();
	const room = params?.room ?? "meeting";
	const [data, setData] = useState<TokenResponse | null>(null);
	const [copied, setCopied] = useState(false);

	// LiveKit call state
	const [callState, setCallState] = useState<"lobby" | "connecting" | "connected" | "error">("lobby");
	const [callError, setCallError] = useState<string | null>(null);
	const [micEnabled, setMicEnabled] = useState(true);
	const [camEnabled, setCamEnabled] = useState(true);
	const [screenEnabled, setScreenEnabled] = useState(false);
	const [localVideoTrack, setLocalVideoTrack] = useState<RemoteTile["videoTrack"]>(null);
	const [remoteTiles, setRemoteTiles] = useState<RemoteTile[]>([]);

	const roomRef = useRef<{
		disconnect: () => void;
		localParticipant: {
			setMicrophoneEnabled: (enabled: boolean) => Promise<unknown>;
			setCameraEnabled: (enabled: boolean) => Promise<unknown>;
			setScreenShareEnabled: (enabled: boolean) => Promise<unknown>;
			videoTrackPublications: Map<string, { track?: RemoteTile["videoTrack"] }>;
		};
	} | null>(null);

	useEffect(() => {
		let active = true;
		void authFetch("/api/workspace/meet/token", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ room }),
		})
			.then(async (res) => (await res.json()) as TokenResponse)
			.then((json) => {
				if (active) setData(json);
			})
			.catch(() => {
				if (active) setData({ enabled: false, error: "Could not reach Meet token server" });
			});
		return () => {
			active = false;
			roomRef.current?.disconnect();
			roomRef.current = null;
		};
	}, [room]);

	const joinCall = useCallback(async () => {
		if (!data?.enabled || !data.url || !data.token) return;
		setCallState("connecting");
		setCallError(null);
		try {
			const { Room, RoomEvent, Track } = await import("livekit-client");
			const lkRoom = new Room({
				adaptiveStream: true,
				dynacast: true,
			});

			const syncParticipants = () => {
				const tiles: RemoteTile[] = [];
				lkRoom.remoteParticipants.forEach((p) => {
					let vTrack: RemoteTile["videoTrack"] = null;
					let aTrack: RemoteTile["audioTrack"] = null;
					p.trackPublications.forEach((pub) => {
						if (!pub.track) return;
						if (pub.kind === Track.Kind.Video) vTrack = pub.track as unknown as RemoteTile["videoTrack"];
						if (pub.kind === Track.Kind.Audio) aTrack = pub.track as unknown as RemoteTile["audioTrack"];
					});
					tiles.push({
						identity: p.identity,
						name: p.name || p.identity,
						videoTrack: vTrack,
						audioTrack: aTrack,
					});
				});
				setRemoteTiles(tiles);

				let localVid: RemoteTile["videoTrack"] = null;
				lkRoom.localParticipant.videoTrackPublications.forEach((pub) => {
					if (pub.track && !pub.isMuted) {
						localVid = pub.track as unknown as RemoteTile["videoTrack"];
					}
				});
				setLocalVideoTrack(localVid);
			};

			lkRoom.on(RoomEvent.ParticipantConnected, syncParticipants);
			lkRoom.on(RoomEvent.ParticipantDisconnected, syncParticipants);
			lkRoom.on(RoomEvent.TrackSubscribed, syncParticipants);
			lkRoom.on(RoomEvent.TrackUnsubscribed, syncParticipants);
			lkRoom.on(RoomEvent.TrackMuted, syncParticipants);
			lkRoom.on(RoomEvent.TrackUnmuted, syncParticipants);
			lkRoom.on(RoomEvent.LocalTrackPublished, syncParticipants);
			lkRoom.on(RoomEvent.LocalTrackUnpublished, syncParticipants);
			lkRoom.on(RoomEvent.Disconnected, () => {
				setCallState("lobby");
				setLocalVideoTrack(null);
				setRemoteTiles([]);
				setScreenEnabled(false);
			});

			await lkRoom.connect(data.url, data.token);
			roomRef.current = lkRoom as unknown as typeof roomRef.current;

			// Request mic/camera best-effort (do not fail join if device has no webcam/mic)
			if (micEnabled) {
				await lkRoom.localParticipant.setMicrophoneEnabled(true).catch(() => setMicEnabled(false));
			}
			if (camEnabled) {
				await lkRoom.localParticipant.setCameraEnabled(true).catch(() => setCamEnabled(false));
			}
			syncParticipants();
			setCallState("connected");
		} catch (err) {
			setCallError(err instanceof Error ? err.message : "Could not connect to LiveKit server");
			setCallState("error");
		}
	}, [camEnabled, data, micEnabled]);

	const leaveCall = useCallback(() => {
		roomRef.current?.disconnect();
		roomRef.current = null;
		setLocalVideoTrack(null);
		setRemoteTiles([]);
		setScreenEnabled(false);
		setCallState("lobby");
	}, []);

	const toggleMic = useCallback(async () => {
		const next = !micEnabled;
		setMicEnabled(next);
		if (roomRef.current) {
			await roomRef.current.localParticipant.setMicrophoneEnabled(next).catch(() => setMicEnabled(!next));
		}
	}, [micEnabled]);

	const toggleCam = useCallback(async () => {
		const next = !camEnabled;
		setCamEnabled(next);
		if (roomRef.current) {
			await roomRef.current.localParticipant.setCameraEnabled(next).catch(() => setCamEnabled(!next));
		}
	}, [camEnabled]);

	const toggleScreen = useCallback(async () => {
		if (!roomRef.current) return;
		const next = !screenEnabled;
		setScreenEnabled(next);
		await roomRef.current.localParticipant.setScreenShareEnabled(next).catch(() => setScreenEnabled(!next));
	}, [screenEnabled]);

	const shareUrl = typeof window !== "undefined" ? `${window.location.origin}/meet/${room}` : `/meet/${room}`;
	const totalParticipants = (callState === "connected" ? 1 : 0) + remoteTiles.length;

	return (
		<div className="flex h-dvh flex-col bg-[#131314] text-white lg:pr-12">
			<header className="flex h-14 shrink-0 items-center justify-between border-b border-white/10 px-4">
				<div className="flex items-center gap-2.5">
					<Link href="/meet">
						<img src={WORKSPACE_APP_ICONS.meet} alt="" className="h-7 w-7" />
					</Link>
					<span className="text-sm font-medium">{room}</span>
					{callState === "connected" && (
						<span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
							<Users size={12} /> {totalParticipants}
						</span>
					)}
				</div>
				<div className="flex items-center gap-2">
					<button
						type="button"
						onClick={() => {
							void navigator.clipboard.writeText(shareUrl);
							setCopied(true);
							setTimeout(() => setCopied(false), 1800);
						}}
						className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white/10 px-3.5 py-1.5 text-xs font-medium transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-white/20 active:scale-[0.97]"
					>
						<IconSwap swapped={copied} icon={<Copy size={13} />} swappedIcon={<Check size={13} className="text-emerald-400" />} />
						<TextStateSwap activeKey={copied ? "copied" : "idle"} states={{ idle: "Copy invite link", copied: "Link copied" }} />
					</button>
					<Link href="/meet" onClick={leaveCall} className="rounded-full bg-red-600 px-3.5 py-1.5 text-xs font-semibold hover:bg-red-700">
						Leave
					</Link>
				</div>
			</header>

			<main className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
				{!data ? (
					<p className="text-sm text-neutral-400">Preparing room {room}…</p>
				) : !data.enabled ? (
					<div className="max-w-md rounded-2xl border border-white/10 bg-white/5 p-8 text-center">
						<img src={WORKSPACE_APP_ICONS.meet} alt="" className="mx-auto mb-4 h-12 w-12" />
						<h2 className="text-base font-semibold">LiveKit is not configured yet</h2>
						<p className="mt-2 text-xs text-neutral-300">
							{data.error ?? "Set LIVEKIT_URL or LIVEKIT_INTERNAL_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET to enable video calls."}
						</p>
					</div>
				) : callState === "connected" ? (
					<div className={`grid w-full max-w-6xl gap-4 ${remoteTiles.length === 0 ? "max-w-3xl grid-cols-1" : remoteTiles.length === 1 ? "grid-cols-1 md:grid-cols-2" : "grid-cols-1 md:grid-cols-2 lg:grid-cols-3"}`}>
						<ParticipantTile
							name={data.participant?.name ?? "You"}
							isLocal
							videoTrack={localVideoTrack}
							mutedLabel={!micEnabled ? "Mic off" : undefined}
						/>
						{remoteTiles.map((tile) => (
							<ParticipantTile
								key={tile.identity}
								name={tile.name}
								videoTrack={tile.videoTrack}
								audioTrack={tile.audioTrack}
							/>
						))}
					</div>
				) : (
					<div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#1e1f22] p-8 text-center shadow-2xl">
						<img src={WORKSPACE_APP_ICONS.meet} alt="" className="mx-auto mb-4 h-12 w-12" />
						<h2 className="text-lg font-semibold">Ready to join “{room}”?</h2>
						<p className="mt-1 text-xs text-neutral-400">
							Signed in as <strong className="text-neutral-200">{data.participant?.name}</strong>
						</p>
						<p className="mt-1 truncate font-mono text-[11px] text-neutral-500">{data.url}</p>

						<div className="mt-5 flex items-center justify-center gap-3">
							<button
								type="button"
								onClick={() => void toggleMic()}
								className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-colors ${micEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600/80 hover:bg-red-600"}`}
							>
								{micEnabled ? <Mic size={14} /> : <MicOff size={14} />}
								{micEnabled ? "Mic on" : "Mic off"}
							</button>
							<button
								type="button"
								onClick={() => void toggleCam()}
								className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-colors ${camEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600/80 hover:bg-red-600"}`}
							>
								{camEnabled ? <Video size={14} /> : <VideoOff size={14} />}
								{camEnabled ? "Camera on" : "Camera off"}
							</button>
						</div>

						{callError && (
							<div className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
								{callError}
							</div>
						)}

						<button
							type="button"
							disabled={callState === "connecting"}
							onClick={() => void joinCall()}
							className="mt-6 w-full rounded-full bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
						>
							{callState === "connecting" ? "Connecting…" : callState === "error" ? "Retry connection" : "Join now"}
						</button>
					</div>
				)}
			</main>

			{callState === "connected" && (
				<footer className="flex shrink-0 items-center justify-center gap-3 border-t border-white/10 bg-[#1a1b1e] px-4 py-3">
					<button
						type="button"
						onClick={() => void toggleMic()}
						title={micEnabled ? "Mute microphone" : "Unmute microphone"}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${micEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600 hover:bg-red-700"}`}
					>
						{micEnabled ? <Mic size={18} /> : <MicOff size={18} />}
					</button>
					<button
						type="button"
						onClick={() => void toggleCam()}
						title={camEnabled ? "Turn off camera" : "Turn on camera"}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${camEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600 hover:bg-red-700"}`}
					>
						{camEnabled ? <Video size={18} /> : <VideoOff size={18} />}
					</button>
					<button
						type="button"
						onClick={() => void toggleScreen()}
						title={screenEnabled ? "Stop presenting" : "Present screen"}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${screenEnabled ? "bg-blue-600 hover:bg-blue-700" : "bg-white/10 hover:bg-white/20"}`}
					>
						<Monitor size={18} />
					</button>
					<button
						type="button"
						onClick={leaveCall}
						title="Leave call"
						className="flex h-11 items-center gap-2 rounded-full bg-red-600 px-5 text-xs font-semibold hover:bg-red-700"
					>
						<PhoneOff size={16} /> Leave
					</button>
				</footer>
			)}
		</div>
	);
}
