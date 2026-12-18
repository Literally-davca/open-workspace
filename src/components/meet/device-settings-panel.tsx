"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, RefreshCw, Video } from "@/components/icons";

function VolumeIcon({ size = 13 }: { size?: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
			<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
			<path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
			<path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
		</svg>
	);
}

export type SelectedDevices = {
	audioInputId: string;
	audioOutputId: string;
	videoInputId: string;
};

type DeviceSettingsPanelProps = {
	selected: SelectedDevices;
	onChange: (next: SelectedDevices) => void;
	forceRelay: boolean;
	onForceRelayChange: (next: boolean) => void;
	showCameraPreview?: boolean;
	compact?: boolean;
};

export function DeviceSettingsPanel({
	selected,
	onChange,
	forceRelay,
	onForceRelayChange,
	showCameraPreview = false,
	compact = false,
}: DeviceSettingsPanelProps) {
	const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
	const [micTesting, setMicTesting] = useState(false);
	const [micLevel, setMicLevel] = useState(0);
	const [micError, setMicError] = useState<string | null>(null);
	const [speakerPlaying, setSpeakerPlaying] = useState(false);
	const [camTesting, setCamTesting] = useState(false);
	const [camError, setCamError] = useState<string | null>(null);

	const micStreamRef = useRef<MediaStream | null>(null);
	const audioCtxRef = useRef<AudioContext | null>(null);
	const rafRef = useRef<number | null>(null);
	const camStreamRef = useRef<MediaStream | null>(null);
	const camVideoRef = useRef<HTMLVideoElement | null>(null);

	const refreshDevices = useCallback(async () => {
		if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
		try {
			const list = await navigator.mediaDevices.enumerateDevices();
			setDevices(list);
		} catch {
			// Ignore enumeration errors before permissions are granted
		}
	}, []);

	useEffect(() => {
		void refreshDevices();
		const handler = () => void refreshDevices();
		navigator.mediaDevices?.addEventListener?.("devicechange", handler);
		return () => {
			navigator.mediaDevices?.removeEventListener?.("devicechange", handler);
		};
	}, [refreshDevices]);

	const stopMicTest = useCallback(() => {
		if (rafRef.current != null) {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
		}
		micStreamRef.current?.getTracks().forEach((t) => t.stop());
		micStreamRef.current = null;
		void audioCtxRef.current?.close().catch(() => undefined);
		audioCtxRef.current = null;
		setMicTesting(false);
		setMicLevel(0);
	}, []);

	const stopCamTest = useCallback(() => {
		camStreamRef.current?.getTracks().forEach((t) => t.stop());
		camStreamRef.current = null;
		if (camVideoRef.current) camVideoRef.current.srcObject = null;
		setCamTesting(false);
	}, []);

	useEffect(() => {
		return () => {
			stopMicTest();
			stopCamTest();
		};
	}, [stopMicTest, stopCamTest]);

	const toggleMicTest = useCallback(async () => {
		if (micTesting) {
			stopMicTest();
			return;
		}
		setMicError(null);
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: selected.audioInputId ? { deviceId: { exact: selected.audioInputId } } : true,
				video: false,
			});
			micStreamRef.current = stream;
			const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
			const ctx = new AudioCtx();
			audioCtxRef.current = ctx;
			const source = ctx.createMediaStreamSource(stream);
			const analyser = ctx.createAnalyser();
			analyser.fftSize = 256;
			source.connect(analyser);
			const data = new Uint8Array(analyser.frequencyBinCount);
			setMicTesting(true);
			void refreshDevices();

			const tick = () => {
				analyser.getByteTimeDomainData(data);
				let sum = 0;
				for (let i = 0; i < data.length; i += 1) {
					const v = (data[i] - 128) / 128;
					sum += v * v;
				}
				const rms = Math.sqrt(sum / data.length);
				setMicLevel(Math.min(100, Math.round(rms * 320)));
				rafRef.current = requestAnimationFrame(tick);
			};
			rafRef.current = requestAnimationFrame(tick);
		} catch (err) {
			setMicError(err instanceof Error ? err.message : "Mikrofon není dostupný");
		}
	}, [micTesting, refreshDevices, selected.audioInputId, stopMicTest]);

	const playTestTone = useCallback(async () => {
		if (speakerPlaying) return;
		setSpeakerPlaying(true);
		try {
			const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
			const ctx = new AudioCtx();
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			osc.type = "sine";
			osc.frequency.setValueAtTime(523.25, ctx.currentTime); // C5
			osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.18); // E5
			gain.gain.setValueAtTime(0.08, ctx.currentTime);
			gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);

			const dest = ctx.createMediaStreamDestination();
			osc.connect(gain);
			gain.connect(dest);

			const audioEl = new Audio();
			audioEl.srcObject = dest.stream;
			const sinkAudio = audioEl as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
			if (selected.audioOutputId && typeof sinkAudio.setSinkId === "function") {
				await sinkAudio.setSinkId(selected.audioOutputId).catch(() => undefined);
			}
			osc.start();
			osc.stop(ctx.currentTime + 0.46);
			await audioEl.play().catch(() => undefined);
			setTimeout(() => {
				void ctx.close().catch(() => undefined);
				setSpeakerPlaying(false);
			}, 520);
		} catch {
			setSpeakerPlaying(false);
		}
	}, [selected.audioOutputId, speakerPlaying]);

	const toggleCamTest = useCallback(async () => {
		if (camTesting) {
			stopCamTest();
			return;
		}
		setCamError(null);
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				video: selected.videoInputId ? { deviceId: { exact: selected.videoInputId } } : true,
				audio: false,
			});
			camStreamRef.current = stream;
			setCamTesting(true);
			void refreshDevices();
			requestAnimationFrame(() => {
				if (camVideoRef.current) camVideoRef.current.srcObject = stream;
			});
		} catch (err) {
			setCamError(err instanceof Error ? err.message : "Kamera není dostupná");
		}
	}, [camTesting, refreshDevices, selected.videoInputId, stopCamTest]);

	const audioInputs = devices.filter((d) => d.kind === "audioinput");
	const audioOutputs = devices.filter((d) => d.kind === "audiooutput");
	const videoInputs = devices.filter((d) => d.kind === "videoinput");

	return (
		<div className={`space-y-3 text-left ${compact ? "text-xs" : "text-sm"}`}>
			<div className="flex items-center justify-between">
				<span className="text-xs font-semibold uppercase tracking-wide text-neutral-400">Zvuk a video</span>
				<button
					type="button"
					onClick={() => void refreshDevices()}
					className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-neutral-300 hover:bg-white/10"
					title="Obnovit seznam zařízení"
				>
					<RefreshCw size={12} /> Obnovit
				</button>
			</div>

			{/* Microphone */}
			<div className="space-y-1.5">
				<label className="flex items-center gap-1.5 text-xs font-medium text-neutral-200">
					<Mic size={13} /> Mikrofon (vstup)
				</label>
				<div className="flex items-center gap-2">
					<select
						value={selected.audioInputId}
						onChange={(e) => {
							onChange({ ...selected, audioInputId: e.target.value });
							if (micTesting) stopMicTest();
						}}
						className="h-9 min-w-0 flex-1 rounded-lg border border-white/15 bg-[#131314] px-2.5 text-xs text-white outline-none focus:border-emerald-500"
					>
						<option value="">Výchozí mikrofon</option>
						{audioInputs.map((d, idx) => (
							<option key={d.deviceId || idx} value={d.deviceId}>
								{d.label || `Mikrofon ${idx + 1}`}
							</option>
						))}
					</select>
					<button
						type="button"
						onClick={() => void toggleMicTest()}
						className={`h-9 shrink-0 rounded-lg px-3 text-xs font-medium transition-colors ${
							micTesting ? "bg-emerald-600 text-white" : "bg-white/10 text-neutral-200 hover:bg-white/20"
						}`}
					>
						{micTesting ? "Zastavit" : "Otestovat"}
					</button>
				</div>
				{micTesting && (
					<div className="space-y-1 pt-0.5">
						<div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
							<div
								className="h-full rounded-full bg-emerald-400 transition-[width] duration-75"
								style={{ width: `${Math.max(4, micLevel)}%` }}
							/>
						</div>
						<p className="text-[11px] text-neutral-400">Mluvte — zelený proužek ukazuje vstupní úroveň.</p>
					</div>
				)}
				{micError && <p className="text-[11px] text-red-400">{micError}</p>}
			</div>

			{/* Speakers */}
			<div className="space-y-1.5">
				<label className="flex items-center gap-1.5 text-xs font-medium text-neutral-200">
					<VolumeIcon size={13} /> Reproduktory / sluchátka (výstup)
				</label>
				<div className="flex items-center gap-2">
					<select
						value={selected.audioOutputId}
						onChange={(e) => onChange({ ...selected, audioOutputId: e.target.value })}
						className="h-9 min-w-0 flex-1 rounded-lg border border-white/15 bg-[#131314] px-2.5 text-xs text-white outline-none focus:border-emerald-500"
					>
						<option value="">Výchozí reproduktory</option>
						{audioOutputs.map((d, idx) => (
							<option key={d.deviceId || idx} value={d.deviceId}>
								{d.label || `Výstup ${idx + 1}`}
							</option>
						))}
					</select>
					<button
						type="button"
						onClick={() => void playTestTone()}
						disabled={speakerPlaying}
						className="h-9 shrink-0 rounded-lg bg-white/10 px-3 text-xs font-medium text-neutral-200 hover:bg-white/20 disabled:opacity-50"
					>
						{speakerPlaying ? "Hraje…" : "Test zvuku"}
					</button>
				</div>
			</div>

			{/* Camera */}
			<div className="space-y-1.5">
				<label className="flex items-center gap-1.5 text-xs font-medium text-neutral-200">
					<Video size={13} /> Kamera
				</label>
				<div className="flex items-center gap-2">
					<select
						value={selected.videoInputId}
						onChange={(e) => {
							onChange({ ...selected, videoInputId: e.target.value });
							if (camTesting) stopCamTest();
						}}
						className="h-9 min-w-0 flex-1 rounded-lg border border-white/15 bg-[#131314] px-2.5 text-xs text-white outline-none focus:border-emerald-500"
					>
						<option value="">Výchozí kamera</option>
						{videoInputs.map((d, idx) => (
							<option key={d.deviceId || idx} value={d.deviceId}>
								{d.label || `Kamera ${idx + 1}`}
							</option>
						))}
					</select>
					{showCameraPreview && (
						<button
							type="button"
							onClick={() => void toggleCamTest()}
							className={`h-9 shrink-0 rounded-lg px-3 text-xs font-medium transition-colors ${
								camTesting ? "bg-emerald-600 text-white" : "bg-white/10 text-neutral-200 hover:bg-white/20"
							}`}
						>
							{camTesting ? "Skrýt" : "Náhled"}
						</button>
					)}
				</div>
				{showCameraPreview && camTesting && (
					<div className="overflow-hidden rounded-lg border border-white/10 bg-black">
						<video ref={camVideoRef} autoPlay playsInline muted className="aspect-video w-full scale-x-[-1] object-cover" />
					</div>
				)}
				{camError && <p className="text-[11px] text-red-400">{camError}</p>}
			</div>

			{/* Force TURN relay */}
			<label className="flex cursor-pointer items-start gap-2 rounded-lg border border-white/10 bg-white/5 p-2.5 text-xs text-neutral-300">
				<input
					type="checkbox"
					checked={forceRelay}
					onChange={(e) => onForceRelayChange(e.target.checked)}
					className="mt-0.5 rounded border-white/20 accent-emerald-500"
				/>
				<span>
					<strong className="font-medium text-white">Vynutit TCP/TURN relay</strong>
					<span className="mt-0.5 block text-[11px] text-neutral-400">
						Zapněte, pokud jste za firemním firewallem a přímé WebRTC spojení selhává.
					</span>
				</span>
			</label>
		</div>
	);
}
