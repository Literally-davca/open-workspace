"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Mic, MicOff, Video, VideoOff, Users, PhoneOff, Monitor, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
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
	micMuted: boolean;
	speaking: boolean;
};

function ParticipantTile({
	name,
	isLocal,
	videoTrack,
	audioTrack,
	mutedLabel,
	youLabel,
	speaking,
	speakingLabel,
	screen,
}: {
	name: string;
	isLocal?: boolean;
	videoTrack: MediaTrack | null;
	audioTrack?: MediaTrack | null;
	mutedLabel?: string;
	youLabel?: string;
	speaking?: boolean;
	speakingLabel?: string;
	screen?: boolean;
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
		<div
			className={`relative flex aspect-video items-center justify-center overflow-hidden rounded-2xl border bg-[#2d2f34] shadow-lg ${
				speaking ? "border-emerald-400 ring-2 ring-emerald-400/60" : "border-white/10"
			}`}
		>
			{videoTrack ? (
				<video
					ref={videoRef}
					autoPlay
					playsInline
					muted={isLocal}
					className={`h-full w-full ${screen ? "object-contain" : "object-cover"} ${isLocal && !screen ? "scale-x-[-1]" : ""}`}
				/>
			) : (
				<div className="flex h-20 w-20 items-center justify-center rounded-full bg-emerald-600/30 text-2xl font-semibold text-emerald-200">
					{initials || "U"}
				</div>
			)}
			{!isLocal && audioTrack && <audio ref={audioRef} autoPlay />}
			<div className="absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-full bg-black/55 px-3 py-1 text-xs font-medium text-white backdrop-blur-xs">
				<span className="truncate">{isLocal && youLabel ? `${name} (${youLabel})` : name}</span>
				{speaking && speakingLabel && <span className="shrink-0 text-[10px] text-emerald-300">· {speakingLabel}</span>}
				{mutedLabel && (
					<span className="flex shrink-0 items-center gap-1 text-[10px] text-neutral-300">
						<MicOff size={11} /> {mutedLabel}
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
	const [copied, setCopied] = useState(false);
	const [showParticipants, setShowParticipants] = useState(false);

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

	const roomRef = useRef<{
		disconnect: () => void;
		localParticipant: {
			setMicrophoneEnabled: (enabled: boolean) => Promise<unknown>;
			setCameraEnabled: (enabled: boolean) => Promise<unknown>;
			setScreenShareEnabled: (enabled: boolean) => Promise<unknown>;
		};
	} | null>(null);
	const previewVideoRef = useRef<HTMLVideoElement | null>(null);
	const previewStreamRef = useRef<MediaStream | null>(null);

	const stopPreview = useCallback(() => {
		previewStreamRef.current?.getTracks().forEach((track) => track.stop());
		previewStreamRef.current = null;
	}, []);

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
				if (active) setData({ enabled: false, error: "token" });
			});
		return () => {
			active = false;
			roomRef.current?.disconnect();
			roomRef.current = null;
		};
	}, [room]);

	// Lobby camera preview (stopped before joining so LiveKit can own the device).
	useEffect(() => {
		if (!data?.enabled || (callState !== "lobby" && callState !== "error") || !camEnabled) {
			stopPreview();
			return;
		}
		let cancelled = false;
		navigator.mediaDevices
			?.getUserMedia({ video: true, audio: false })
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
	}, [callState, camEnabled, data?.enabled, stopPreview]);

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
			});

			const tileFor = (p: {
				identity: string;
				name?: string;
				isSpeaking: boolean;
				trackPublications: Map<string, { track?: unknown; kind: unknown; source: unknown; isMuted: boolean }>;
			}): Tile => {
				let videoTrack: MediaTrack | null = null;
				let screenTrack: MediaTrack | null = null;
				let audioTrack: MediaTrack | null = null;
				let micMuted = true;
				p.trackPublications.forEach((pub) => {
					if (pub.source === Track.Source.Microphone) micMuted = pub.isMuted || !pub.track;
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
			setCallError(err instanceof Error ? err.message : String(err));
			setCallState("error");
		}
	}, [camEnabled, data, micEnabled, stopPreview]);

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
	const localName = data?.participant?.name ?? t("meet.room.you");
	const screenTiles = [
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
	];
	const gridCount = 1 + remoteTiles.length + screenTiles.length;

	return (
		<div className="flex h-dvh flex-col bg-[#131314] text-white lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-white/10 px-4">
				<div className="flex min-w-0 items-center gap-2.5">
					<Link href="/meet" className="shrink-0">
						<img src={WORKSPACE_APP_ICONS.meet} alt="" className="h-7 w-7" />
					</Link>
					<span className="truncate text-sm font-medium">{room}</span>
					{callState === "connected" && (
						<button
							type="button"
							onClick={() => setShowParticipants((v) => !v)}
							aria-expanded={showParticipants}
							className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/30"
						>
							<Users size={12} /> {totalParticipants}
						</button>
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
							void navigator.clipboard.writeText(shareUrl);
							setCopied(true);
							setTimeout(() => setCopied(false), 1800);
						}}
						className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white/10 px-3.5 py-1.5 text-xs font-medium transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-white/20 active:scale-[0.97]"
					>
						<IconSwap swapped={copied} icon={<Copy size={13} />} swappedIcon={<Check size={13} className="text-emerald-400" />} />
						<TextStateSwap
							activeKey={copied ? "copied" : "idle"}
							states={{ idle: t("meet.room.copyInvite"), copied: t("meet.room.linkCopied") }}
						/>
					</button>
					<Link href="/meet" onClick={leaveCall} className="rounded-full bg-red-600 px-3.5 py-1.5 text-xs font-semibold hover:bg-red-700">
						{t("meet.room.leave")}
					</Link>
				</div>
			</header>

			<div className="flex min-h-0 flex-1">
				<main className="flex min-w-0 flex-1 items-center justify-center overflow-auto p-4 sm:p-6">
					{!data ? (
						<p className="text-sm text-neutral-400">{t("meet.room.preparing", { room })}</p>
					) : !data.enabled ? (
						<div className="max-w-md rounded-2xl border border-white/10 bg-white/5 p-8 text-center">
							<img src={WORKSPACE_APP_ICONS.meet} alt="" className="mx-auto mb-4 h-12 w-12" />
							<h2 className="text-base font-semibold">{t("meet.room.notConfiguredTitle")}</h2>
							<p className="mt-2 text-xs text-neutral-300">
								{data.error === "token" ? t("meet.room.tokenError") : (data.error ?? t("meet.room.notConfiguredBody"))}
							</p>
						</div>
					) : callState === "connected" ? (
						<div
							className={`grid w-full max-w-6xl gap-4 ${
								gridCount === 1 ? "max-w-3xl grid-cols-1" : gridCount === 2 ? "grid-cols-1 md:grid-cols-2" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
							}`}
						>
							{screenTiles.map((screen) => (
								<ParticipantTile key={screen.key} name={screen.name} isLocal={screen.isLocal} videoTrack={screen.track} screen />
							))}
							<ParticipantTile
								name={localName}
								isLocal
								videoTrack={localTile?.videoTrack ?? null}
								mutedLabel={!micEnabled ? t("meet.room.micOff") : undefined}
								youLabel={t("meet.room.you")}
								speaking={localTile?.speaking}
								speakingLabel={t("meet.room.speaking")}
							/>
							{remoteTiles.map((tile) => (
								<ParticipantTile
									key={tile.identity}
									name={tile.name}
									videoTrack={tile.videoTrack}
									audioTrack={tile.audioTrack}
									mutedLabel={tile.micMuted ? t("meet.room.micOff") : undefined}
									speaking={tile.speaking}
									speakingLabel={t("meet.room.speaking")}
								/>
							))}
						</div>
					) : (
						<div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#1e1f22] p-6 text-center shadow-2xl sm:p-8">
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
							<h2 className="text-lg font-semibold">{t("meet.room.readyToJoin", { room })}</h2>
							<p className="mt-1 text-xs text-neutral-400">
								{t("meet.room.signedInAs")} <strong className="text-neutral-200">{data.participant?.name}</strong>
							</p>

							<div className="mt-5 flex flex-wrap items-center justify-center gap-3">
								<button
									type="button"
									onClick={() => void toggleMic()}
									className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-colors ${micEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600/80 hover:bg-red-600"}`}
								>
									{micEnabled ? <Mic size={14} /> : <MicOff size={14} />}
									{micEnabled ? t("meet.room.micOn") : t("meet.room.micOff")}
								</button>
								<button
									type="button"
									onClick={() => void toggleCam()}
									className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-colors ${camEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600/80 hover:bg-red-600"}`}
								>
									{camEnabled ? <Video size={14} /> : <VideoOff size={14} />}
									{camEnabled ? t("meet.room.cameraOn") : t("meet.room.cameraOff")}
								</button>
							</div>

							{callState === "error" && (
								<div className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-left text-xs text-red-300">
									<p>{t("meet.room.connectError")}</p>
									{callError && <p className="mt-1 break-words font-mono text-[10px] text-red-300/70">{callError}</p>}
								</div>
							)}

							<button
								type="button"
								disabled={callState === "connecting"}
								onClick={() => void joinCall()}
								className="mt-6 w-full rounded-full bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
							>
								{callState === "connecting" ? t("meet.room.connecting") : callState === "error" ? t("meet.room.retry") : t("meet.room.joinNow")}
							</button>
						</div>
					)}
				</main>

				{callState === "connected" && showParticipants && (
					<aside className="w-64 shrink-0 overflow-auto border-l border-white/10 bg-[#1a1b1e] p-4 max-sm:absolute max-sm:inset-y-14 max-sm:right-0 max-sm:z-10 max-sm:shadow-2xl">
						<div className="mb-3 flex items-center justify-between">
							<h2 className="text-sm font-semibold">{t("meet.room.participants", { count: totalParticipants })}</h2>
							<button
								type="button"
								onClick={() => setShowParticipants(false)}
								aria-label={t("meet.room.participants")}
								className="rounded-full p-1 hover:bg-white/10"
							>
								<X size={14} />
							</button>
						</div>
						<ul className="space-y-1 text-sm">
							{[{ identity: "local", name: `${localName} (${t("meet.room.you")})`, micMuted: !micEnabled, videoTrack: localTile?.videoTrack ?? null }, ...remoteTiles].map(
								(p) => (
									<li key={p.identity} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-white/5">
										<span className="min-w-0 flex-1 truncate">{p.name}</span>
										{p.micMuted ? <MicOff size={14} className="shrink-0 text-red-400" /> : <Mic size={14} className="shrink-0 text-neutral-300" />}
										{p.videoTrack ? <Video size={14} className="shrink-0 text-neutral-300" /> : <VideoOff size={14} className="shrink-0 text-neutral-500" />}
									</li>
								),
							)}
						</ul>
					</aside>
				)}
			</div>

			{callState === "connected" && (
				<footer className="flex shrink-0 items-center justify-center gap-3 border-t border-white/10 bg-[#1a1b1e] px-4 py-3">
					<button
						type="button"
						onClick={() => void toggleMic()}
						title={micEnabled ? t("meet.room.muteMic") : t("meet.room.unmuteMic")}
						aria-label={micEnabled ? t("meet.room.muteMic") : t("meet.room.unmuteMic")}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${micEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600 hover:bg-red-700"}`}
					>
						{micEnabled ? <Mic size={18} /> : <MicOff size={18} />}
					</button>
					<button
						type="button"
						onClick={() => void toggleCam()}
						title={camEnabled ? t("meet.room.turnOffCamera") : t("meet.room.turnOnCamera")}
						aria-label={camEnabled ? t("meet.room.turnOffCamera") : t("meet.room.turnOnCamera")}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${camEnabled ? "bg-white/10 hover:bg-white/20" : "bg-red-600 hover:bg-red-700"}`}
					>
						{camEnabled ? <Video size={18} /> : <VideoOff size={18} />}
					</button>
					<button
						type="button"
						onClick={() => void toggleScreen()}
						title={screenEnabled ? t("meet.room.stopPresenting") : t("meet.room.present")}
						aria-label={screenEnabled ? t("meet.room.stopPresenting") : t("meet.room.present")}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${screenEnabled ? "bg-blue-600 hover:bg-blue-700" : "bg-white/10 hover:bg-white/20"}`}
					>
						<Monitor size={18} />
					</button>
					<button
						type="button"
						onClick={() => setShowParticipants((v) => !v)}
						title={t("meet.room.participants")}
						aria-label={t("meet.room.participants")}
						aria-expanded={showParticipants}
						className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${showParticipants ? "bg-blue-600 hover:bg-blue-700" : "bg-white/10 hover:bg-white/20"}`}
					>
						<Users size={18} />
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
