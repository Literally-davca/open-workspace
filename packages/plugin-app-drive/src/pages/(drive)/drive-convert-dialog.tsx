"use client";

import { useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@mailflare/plugin-sdk/host/components/ui/dialog";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { uploadDriveFile } from "@mailflare/plugin-sdk/host/lib/drive-client/drive-upload";
import type { DriveItemDto } from "@mailflare/plugin-sdk/host/lib/drive/types";
import { Checkbox, Select } from "@mailflare/plugin-sdk/host/design-system";
import { convertDriveFile, convertedName, convertExtensionOf, convertTargetsFor, FFMPEG_MAX_INPUT_BYTES } from "./drive-convert";
import { driveFileUrl } from "./drive-utils";
import type { TranslationKey } from "@mailflare/plugin-sdk/host/lib/i18n/types";

/**
 * Convert dialog: image/audio/video/text conversions run locally in the
 * browser (VERT-style, no upload; audio/video via the lazily loaded FFmpeg
 * WASM engine); office -> PDF uses the configured server converter.
 * The result can be downloaded or saved next to the original in Drive.
 */
export function DriveConvertDialog({ item, onClose, onSaved }: { item: DriveItemDto | null; onClose: () => void; onSaved: () => void }) {
	const { t } = useLanguage();
	const targets = useMemo(() => (item ? convertTargetsFor(item.name, item.contentType) : []), [item]);
	const [targetExt, setTargetExt] = useState("");
	const [quality, setQuality] = useState(92);
	const [maxDimension, setMaxDimension] = useState(0);
	const [rotate, setRotate] = useState(0);
	const [grayscale, setGrayscale] = useState(false);
	const [sampleRate, setSampleRate] = useState(0);
	const [mono, setMono] = useState(false);
	const [busy, setBusy] = useState<"download" | "save" | null>(null);
	const [progress, setProgress] = useState<number | null>(null);

	const [shownFor, setShownFor] = useState<string | null>(null);
	if (item && shownFor !== item.id) {
		setShownFor(item.id);
		setTargetExt(targets[0]?.ext ?? "");
		setRotate(0);
		setGrayscale(false);
		setMono(false);
		setMaxDimension(0);
		setSampleRate(0);
	}
	if (!item && shownFor !== null) setShownFor(null);

	if (!item) return null;
	const target = targets.find((entry) => entry.ext === targetExt) ?? targets[0];
	const ext = convertExtensionOf(item.name);
	const isAudio = item.contentType.startsWith("audio/") || ["wav", "mp3", "ogg", "oga", "m4a", "aac", "flac", "opus", "wma", "aiff", "aif", "amr"].includes(ext);
	const audioOptions = isAudio || (target?.ffmpeg === true && ["mp3", "wav"].includes(target.ext));
	const tooLarge = target?.ffmpeg === true && item.size > FFMPEG_MAX_INPUT_BYTES;
	const isImage = item.contentType.startsWith("image/") || ["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "svg", "ico", "tif", "tiff", "ppm", "pgm", "pbm", "pnm", "tga", "heic", "heif"].includes(ext);
	const lossy = target?.ext === "jpg" || target?.ext === "webp" || target?.ext === "avif";

	async function run(mode: "download" | "save") {
		if (!item || !target || busy || tooLarge) return;
		setBusy(mode);
		setProgress(null);
		try {
			const response = await authFetch(driveFileUrl(item));
			if (!response.ok) throw new Error(t("drive.convert.failed"));
			const source = await response.blob();
			const converted = await convertDriveFile(source, item.name, target, {
				quality: quality / 100,
				maxDimension: maxDimension || undefined,
				rotate,
				grayscale,
				sampleRate: sampleRate || undefined,
				mono,
				onProgress: (ratio) => setProgress(Math.round(ratio * 100)),
			});
			const name = convertedName(item.name, target.ext);
			if (mode === "download") {
				const url = URL.createObjectURL(converted);
				try {
					const anchor = document.createElement("a");
					anchor.href = url;
					anchor.download = name;
					document.body.appendChild(anchor);
					anchor.click();
					anchor.remove();
				} finally {
					window.setTimeout(() => URL.revokeObjectURL(url), 1000);
				}
			} else {
				await uploadDriveFile(new File([converted], name, { type: target.mime }), item.parentId, () => undefined);
				toast.success(t("drive.convert.saved", { name }));
				onSaved();
			}
			onClose();
		} catch (error) {
			toast.error(error instanceof Error && error.message ? error.message : t("drive.convert.failed"));
		} finally {
			setBusy(null);
			setProgress(null);
		}
	}

	const label = (entry: (typeof targets)[number]) =>
		entry.labelKey ? t(`drive.convert.${entry.labelKey}` as TranslationKey, { format: entry.ext.toUpperCase() }) : entry.ext.toUpperCase();

	return (
		<Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
			<DialogContent className="max-w-md">
				<DialogHeader>
					<DialogTitle>{t("drive.convert.title")}</DialogTitle>
				</DialogHeader>
				<div className="space-y-4">
					<p className="truncate text-sm text-neutral-600" title={item.name}>{item.name}</p>
					<label className="block space-y-1.5">
						<span className="text-xs font-medium text-neutral-600">{t("drive.convert.format")}</span>
						<Select aria-label={t("drive.convert.format")} value={target?.ext ?? ""} onChange={(event) => setTargetExt(event.target.value)} containerClassName="h-10 w-full" className="h-full w-full px-2 text-sm">
							{targets.map((entry) => (
								<option key={entry.ext} value={entry.ext}>{label(entry)}{entry.server ? ` (${t("drive.convert.server")})` : ""}</option>
							))}
						</Select>
					</label>
					{isImage && target?.ext !== "svg" && (
						<div className="grid grid-cols-2 gap-3">
							{lossy && (
								<label className="space-y-1.5">
									<span className="text-xs font-medium text-neutral-600">{t("drive.convert.quality", { value: quality })}</span>
									<Select aria-label={t("drive.convert.quality", { value: quality })} value={String(quality)} onChange={(event) => setQuality(Number(event.target.value))} containerClassName="h-9 w-full" className="h-full w-full px-2 text-sm">
										{[50, 70, 85, 92, 100].map((value) => <option key={value} value={value}>{value}%</option>)}
									</Select>
								</label>
							)}
							<label className="space-y-1.5">
								<span className="text-xs font-medium text-neutral-600">{t("drive.convert.maxSize")}</span>
								<Select aria-label={t("drive.convert.maxSize")} value={String(maxDimension)} onChange={(event) => setMaxDimension(Number(event.target.value))} containerClassName="h-9 w-full" className="h-full w-full px-2 text-sm">
									<option value="0">{t("drive.convert.originalSize")}</option>
									{[800, 1280, 1920, 2560].map((size) => <option key={size} value={size}>{size} px</option>)}
								</Select>
							</label>
							<label className="space-y-1.5">
								<span className="text-xs font-medium text-neutral-600">{t("drive.convert.rotate")}</span>
								<Select aria-label={t("drive.convert.rotate")} value={String(rotate)} onChange={(event) => setRotate(Number(event.target.value))} containerClassName="h-9 w-full" className="h-full w-full px-2 text-sm">
									{[0, 90, 180, 270].map((deg) => <option key={deg} value={deg}>{deg}°</option>)}
								</Select>
							</label>
							<label className="flex items-end gap-2 pb-1 text-sm text-neutral-700">
								<Checkbox checked={grayscale} onChange={(event) => setGrayscale(event.target.checked)} />
								{t("drive.convert.grayscale")}
							</label>
						</div>
					)}
					{audioOptions && (
						<div className="grid grid-cols-2 gap-3">
							<label className="space-y-1.5">
								<span className="text-xs font-medium text-neutral-600">{t("drive.convert.sampleRate")}</span>
								<Select aria-label={t("drive.convert.sampleRate")} value={String(sampleRate)} onChange={(event) => setSampleRate(Number(event.target.value))} containerClassName="h-9 w-full" className="h-full w-full px-2 text-sm">
									<option value="0">{t("drive.convert.originalSize")}</option>
									{[8000, 16000, 22050, 44100, 48000].map((rate) => <option key={rate} value={rate}>{rate} Hz</option>)}
								</Select>
							</label>
							<label className="flex items-end gap-2 pb-1 text-sm text-neutral-700">
								<Checkbox checked={mono} onChange={(event) => setMono(event.target.checked)} />
								{t("drive.convert.mono")}
							</label>
						</div>
					)}
					{busy !== null && progress !== null && (
						<div className="space-y-1.5" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label={t("drive.convert.progress", { value: progress })}>
							<div className="h-1.5 overflow-hidden rounded-full bg-neutral-200">
								<div className="h-full rounded-full bg-neutral-900 transition-[width] duration-200" style={{ width: `${progress}%` }} />
							</div>
							<p className="text-xs text-neutral-500">{t("drive.convert.progress", { value: progress })}</p>
						</div>
					)}
					<p className="text-xs leading-relaxed text-neutral-500">
						{tooLarge
							? t("drive.convert.tooLarge", { max: FFMPEG_MAX_INPUT_BYTES / 1024 / 1024 })
							: target?.server
								? t("drive.convert.serverHint")
								: target?.ffmpeg && !(isAudio && target.ext === "wav")
									? t("drive.convert.ffmpegHint")
									: t("drive.convert.localHint")}
					</p>
					<div className="flex flex-wrap justify-end gap-2">
						<Button type="button" variant="ghost" onClick={onClose} disabled={busy !== null}>{t("common.cancel")}</Button>
						<Button type="button" variant="outline" onClick={() => void run("download")} disabled={busy !== null || !target || tooLarge}>
							{busy === "download" ? t("drive.convert.working") : t("drive.convert.download")}
						</Button>
						{!item.source && (
							<Button type="button" onClick={() => void run("save")} disabled={busy !== null || !target || tooLarge}>
								{busy === "save" ? t("drive.convert.working") : t("drive.convert.saveToDrive")}
							</Button>
						)}
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
}
