"use client";

import Link from "next/link";
import { Checkbox } from "@/design-system";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	Archive,
	ArrowDown,
	Database,
	FileArchive,
	FileVideo,
	Image as ImageIcon,
	Music,
	ArrowLeft,
	ArrowUp,
	Columns2,
	Download,
	FileImage,
	FileText,
	FileType,
	LockKeyhole,
	PenLine,
	RotateCw,
	ShieldCheck,
	Sparkles,
	Trash2,
	Upload,
	Wrench,
	X,
} from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { authFetch } from "@/lib/auth/client";
import { uploadDriveFile } from "@/lib/drive-client/drive-upload";
import type { TranslationKey } from "@/lib/i18n/types";
import {
	addInvisibleTextLayer,
	addPageNumbers,
	compressPdf,
	editPdf,
	imagesToPdf,
	mergePdfs,
	pdfInfo,
	pdfNeedsPassword,
	protectPdf,
	rotatePdf,
	splitPdf,
	stampImage,
	textToPdf,
	unlockPdf,
	type PdfInput,
} from "@/lib/pdf-tools/pdf-tools";
import { extractPdfText, ocrPdf, renderPdfPages } from "@/lib/pdf-tools/pdf-render";
import {
	convertDriveFile,
	convertedName,
	convertTargetsFor,
	FFMPEG_MAX_INPUT_BYTES,
	type ConvertTarget,
} from "@/lib/convert/drive-convert";

/**
 * Drive Tools (formerly PDF tools), all client-side: pick the input type,
 * then a tool for that type, then a file from this device or from Drive.
 * Files are read into memory and processed with pdf-lib / pdf.js /
 * tesseract.js / the convert engine on this device. The only server
 * round-trips are office-document conversion (existing Gotenberg route),
 * fetching a picked Drive file, and the optional "Save to Drive" upload.
 */

type ToolId =
	| "merge" | "split" | "compress" | "toPdf" | "fromPdf" | "rotate" | "watermark"
	| "pageNumbers" | "protect" | "unlock" | "ocr" | "sign" | "edit" | "convert";

type InputType = "pdf" | "image" | "document" | "audio" | "video" | "archive" | "data";

/** Step 1 of the wizard: the input type decides which tools step 2 offers. */
const INPUT_TYPES: { id: InputType; icon: typeof Wrench; accept: string; tools: ToolId[] }[] = [
	{ id: "pdf", icon: FileText, accept: "application/pdf,.pdf", tools: ["merge", "split", "compress", "fromPdf", "rotate", "watermark", "pageNumbers", "protect", "unlock", "ocr", "sign", "edit"] },
	{ id: "image", icon: ImageIcon, accept: "image/*,.svg,.heic,.heif,.tif,.tiff,.bmp,.ico,.ppm,.pgm,.pbm,.pnm,.tga,.avif,.webp,.gif", tools: ["toPdf", "convert"] },
	{ id: "document", icon: FileType, accept: ".txt,.md,.markdown,.html,.htm,.doc,.docx,.odt,.rtf,.tex,.org,.rst,.wiki,.ipynb,.epub,.fb2,.ppt,.pptx,.odp,.opendocs", tools: ["toPdf", "convert"] },
	{ id: "audio", icon: Music, accept: "audio/*,.wav,.mp3,.ogg,.oga,.m4a,.aac,.flac,.opus,.wma,.aiff,.aif,.amr,.mka,.weba", tools: ["convert"] },
	{ id: "video", icon: FileVideo, accept: "video/*,.mp4,.webm,.mov,.mkv,.avi,.m4v,.flv,.wmv,.mpg,.mpeg,.ts,.mts,.3gp,.ogv,.asf,.vob", tools: ["convert"] },
	{ id: "archive", icon: FileArchive, accept: ".zip,.tar,.tar.gz,.tgz,.gz,.gzip", tools: ["convert"] },
	{ id: "data", icon: Database, accept: ".csv,.tsv,.json,.yaml,.yml,.toml,.xml,.ini,.cfg,.conf,.xlsx,.ods,.xls,.opensheets", tools: ["convert"] },
];

const acceptMatches = (accept: string, name: string, contentType = "") => {
	const lower = name.toLowerCase();
	return accept.split(",").some((entry) => {
		const rule = entry.trim().toLowerCase();
		if (rule.endsWith("/*")) return contentType.toLowerCase().startsWith(rule.slice(0, -1));
		if (rule.startsWith(".")) return lower.endsWith(rule);
		return contentType.toLowerCase() === rule;
	});
};

const TOOLS: { id: ToolId; icon: typeof Wrench; multiple: boolean; accept: string }[] = [
	{ id: "merge", icon: Columns2, multiple: true, accept: "application/pdf,.pdf" },
	{ id: "split", icon: FileText, multiple: false, accept: "application/pdf,.pdf" },
	{ id: "compress", icon: Archive, multiple: false, accept: "application/pdf,.pdf" },
	{ id: "toPdf", icon: FileType, multiple: true, accept: "image/*,.txt,.md,.doc,.docx,.odt,.rtf,.html,.htm,.xls,.xlsx,.ods,.csv,.ppt,.pptx,.odp" },
	{ id: "fromPdf", icon: FileImage, multiple: false, accept: "application/pdf,.pdf" },
	{ id: "rotate", icon: RotateCw, multiple: false, accept: "application/pdf,.pdf" },
	{ id: "watermark", icon: Sparkles, multiple: false, accept: "application/pdf,.pdf" },
	{ id: "pageNumbers", icon: FileText, multiple: false, accept: "application/pdf,.pdf" },
	{ id: "protect", icon: ShieldCheck, multiple: false, accept: "application/pdf,.pdf" },
	{ id: "unlock", icon: LockKeyhole, multiple: false, accept: "application/pdf,.pdf" },
	{ id: "ocr", icon: FileType, multiple: false, accept: "application/pdf,.pdf" },
	{ id: "sign", icon: PenLine, multiple: false, accept: "application/pdf,.pdf" },
	{ id: "edit", icon: Wrench, multiple: false, accept: "application/pdf,.pdf" },
	{ id: "convert", icon: FileType, multiple: false, accept: "" },
];

type PickedFile = {
	id: string;
	file: File;
	password: string;
	pageCount: number | null;
	encrypted: boolean;
	title: string;
	author: string;
	subject: string;
	keywords: string;
};

type ResultFile = { name: string; blob: Blob; note?: string; saved?: boolean };

const baseName = (name: string) => name.replace(/\.[^.]+$/, "") || "document";
const formatSize = (bytes: number) =>
	bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(2)} MB`;
const pdfBlob = (bytes: Uint8Array) => new Blob([bytes as BlobPart], { type: "application/pdf" });

async function fileBytes(file: File): Promise<Uint8Array> {
	return new Uint8Array(await file.arrayBuffer());
}

/** Renders text to a transparent PNG so any script/diacritics survive stamping. */
function textToPng(text: string, options: { font: string; color: string; padding?: number }): Promise<Uint8Array> {
	const canvas = document.createElement("canvas");
	const context = canvas.getContext("2d")!;
	context.font = options.font;
	const padding = options.padding ?? 24;
	canvas.width = Math.ceil(context.measureText(text).width) + padding * 2;
	canvas.height = 160;
	const draw = canvas.getContext("2d")!;
	draw.font = options.font;
	draw.fillStyle = options.color;
	draw.textBaseline = "middle";
	draw.fillText(text, padding, canvas.height / 2);
	return canvasPngBytes(canvas);
}

function canvasPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
	return new Promise((resolve, reject) =>
		canvas.toBlob(async (blob) => {
			if (!blob) reject(new Error("Canvas export failed"));
			else resolve(new Uint8Array(await blob.arrayBuffer()));
		}, "image/png"),
	);
}

/** Decodes any browser-supported image (WebP, GIF, BMP…) into PNG bytes. */
async function imageToPngBytes(file: File): Promise<Uint8Array> {
	const bitmap = await createImageBitmap(file);
	const canvas = document.createElement("canvas");
	canvas.width = bitmap.width;
	canvas.height = bitmap.height;
	canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
	bitmap.close();
	return canvasPngBytes(canvas);
}

/** Canvas JPEG re-encode used by strong compression. */
async function recompressJpeg(jpeg: Uint8Array): Promise<Uint8Array | null> {
	const bitmap = await createImageBitmap(new Blob([jpeg as BlobPart], { type: "image/jpeg" }));
	const canvas = document.createElement("canvas");
	canvas.width = bitmap.width;
	canvas.height = bitmap.height;
	const context = canvas.getContext("2d")!;
	context.fillStyle = "#ffffff";
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.drawImage(bitmap, 0, 0);
	bitmap.close();
	const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.72));
	return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

const inputClass = "h-10 text-sm";
const labelClass = "mb-1 block text-xs font-medium text-fg-secondary";

export function PdfTools() {
	const { t } = useLanguage();
	const [step, setStep] = useState<1 | 2 | 3>(1);
	const [inputType, setInputType] = useState<InputType>("pdf");
	const [tool, setTool] = useState<ToolId>("merge");
	const [files, setFiles] = useState<PickedFile[]>([]);
	const [results, setResults] = useState<ResultFile[]>([]);
	const [busy, setBusy] = useState(false);
	const [progress, setProgress] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [dragOver, setDragOver] = useState(false);
	const fileInputRef = useRef<HTMLInputElement>(null);

	// Tool options (one bag; each tool reads its own fields).
	const [splitMode, setSplitMode] = useState<"ranges" | "each" | "extract">("ranges");
	const [ranges, setRanges] = useState("1-2");
	const [compressLevel, setCompressLevel] = useState<"basic" | "strong">("strong");
	const [angle, setAngle] = useState<90 | 180 | 270>(90);
	const [pages, setPages] = useState("");
	const [watermarkText, setWatermarkText] = useState("");
	const [opacity, setOpacity] = useState(35);
	const [watermarkSize, setWatermarkSize] = useState(90);
	const [watermarkRotation, setWatermarkRotation] = useState(45);
	const [numberPosition, setNumberPosition] = useState("bottom-center");
	const [numberFormat, setNumberFormat] = useState("{n} / {total}");
	const [numberStart, setNumberStart] = useState(1);
	const [skipFirst, setSkipFirst] = useState(false);
	const [userPassword, setUserPassword] = useState("");
	const [ownerPassword, setOwnerPassword] = useState("");
	const [allowPrint, setAllowPrint] = useState(true);
	const [allowCopy, setAllowCopy] = useState(true);
	const [allowModify, setAllowModify] = useState(false);
	const [ocrLanguage, setOcrLanguage] = useState("ces+eng");
	const [fromFormat, setFromFormat] = useState<"jpeg" | "png" | "text">("jpeg");
	const [fromScale, setFromScale] = useState(2);
	const [imagePageSize, setImagePageSize] = useState<"a4" | "fit">("a4");
	const [signMode, setSignMode] = useState<"draw" | "type" | "upload">("draw");
	const [signName, setSignName] = useState("");
	const [signImage, setSignImage] = useState<File | null>(null);
	const [signPage, setSignPage] = useState(1);
	const [signPosition, setSignPosition] = useState<"bottom-right" | "bottom-left" | "top-right" | "top-left" | "center">("bottom-right");
	const [signWidth, setSignWidth] = useState(30);
	const [editOrder, setEditOrder] = useState("");
	const [editText, setEditText] = useState("");
	const [editTextPage, setEditTextPage] = useState(1);
	const [editTextX, setEditTextX] = useState(54);
	const [editTextY, setEditTextY] = useState(54);
	const [meta, setMeta] = useState({ title: "", author: "", subject: "", keywords: "" });
	// Convert tool options + Drive picker.
	const [convertTargetExt, setConvertTargetExt] = useState("");
	const [convertQuality, setConvertQuality] = useState(90);
	const [convertMaxDimension, setConvertMaxDimension] = useState(0);
	const [convertRotate, setConvertRotate] = useState(0);
	const [convertGrayscale, setConvertGrayscale] = useState(false);
	const [convertSampleRate, setConvertSampleRate] = useState(0);
	const [convertMono, setConvertMono] = useState(false);
	const [driveOpen, setDriveOpen] = useState(false);
	const [driveQuery, setDriveQuery] = useState("");
	const [driveItems, setDriveItems] = useState<{ id: string; name: string; size: number; contentType: string }[]>([]);
	const [driveLoading, setDriveLoading] = useState(false);
	const [driveError, setDriveError] = useState<string | null>(null);
	const [drivePickedIds, setDrivePickedIds] = useState<string[]>([]);
	const signCanvasRef = useRef<HTMLCanvasElement>(null);
	const drawingRef = useRef(false);

	const activeTool = TOOLS.find((entry) => entry.id === tool)!;
	const activeInput = INPUT_TYPES.find((entry) => entry.id === inputType)!;
	const convertTargets: ConvertTarget[] =
		tool === "convert" && files[0] ? convertTargetsFor(files[0].file.name, files[0].file.type) : [];
	const convertTarget = convertTargets.find((entry) => entry.ext === convertTargetExt) ?? convertTargets[0];

	const chooseInputType = (next: InputType) => {
		setInputType(next);
		const tools = INPUT_TYPES.find((entry) => entry.id === next)!.tools;
		if (!tools.includes(tool)) setTool(tools[0]!);
		setFiles([]);
		setResults([]);
		setError(null);
		setDrivePickedIds([]);
		setStep(2);
	};
	const chooseTool = (next: ToolId) => {
		setTool(next);
		setFiles([]);
		setResults([]);
		setError(null);
		setDrivePickedIds([]);
		setStep(3);
	};

	const addFiles = useCallback(
		async (picked: FileList | File[]) => {
			const incoming = [...picked];
			if (incoming.length === 0) return;
			const entries: PickedFile[] = [];
			for (const file of incoming) {
				const entry: PickedFile = {
					id: `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`,
					file,
					password: "",
					pageCount: null,
					encrypted: false,
					title: "",
					author: "",
					subject: "",
					keywords: "",
				};
				if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
					const bytes = await fileBytes(file);
					entry.encrypted = await pdfNeedsPassword(bytes).catch(() => false);
					if (!entry.encrypted) {
						const info = await pdfInfo({ bytes }).catch(() => null);
						entry.pageCount = info?.pageCount ?? null;
						entry.title = info?.title ?? "";
						entry.author = info?.author ?? "";
						entry.subject = info?.subject ?? "";
						entry.keywords = info?.keywords ?? "";
					}
				}
				entries.push(entry);
			}
			setFiles((prev) => (activeTool.multiple ? [...prev, ...entries] : entries.slice(0, 1)));
			setResults([]);
			setError(null);
		},
		[activeTool.multiple],
	);

	useEffect(() => {
		const first = files[0];
		if (first && tool === "edit") {
			setMeta({ title: first.title, author: first.author, subject: first.subject, keywords: first.keywords });
		}
	}, [files, tool]);

	const inputOf = async (entry: PickedFile): Promise<PdfInput> => ({
		bytes: await fileBytes(entry.file),
		password: entry.password ? entry.password : undefined,
	});

	async function signaturePng(): Promise<Uint8Array> {
		if (signMode === "upload") {
			if (!signImage) throw new Error(t("pdfTools.noFiles"));
			return /\.png$/i.test(signImage.name) ? fileBytes(signImage) : imageToPngBytes(signImage);
		}
		if (signMode === "type") {
			if (!signName.trim()) throw new Error(t("pdfTools.signName"));
			return textToPng(signName.trim(), { font: "italic 72px 'Segoe Script', 'Brush Script MT', cursive", color: "#1e3a8a" });
		}
		const canvas = signCanvasRef.current;
		if (!canvas) throw new Error(t("pdfTools.signDraw"));
		return canvasPngBytes(canvas);
	}

	const loadDriveItems = useCallback(
		async (query: string) => {
			setDriveLoading(true);
			setDriveError(null);
			try {
				const search = query.trim()
					? new URLSearchParams({ view: "my", q: query.trim() })
					: new URLSearchParams({ view: "recent" });
				const res = await authFetch(`/api/drive/items?${search}`);
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const data = (await res.json()) as {
					items?: { id: string; name: string; kind?: string; size?: number; contentType?: string }[];
				};
				setDriveItems(
					(data.items ?? [])
						.filter((item) => item.kind !== "folder" && acceptMatches(activeInput.accept, item.name, item.contentType ?? ""))
						.map((item) => ({ id: item.id, name: item.name, size: item.size ?? 0, contentType: item.contentType ?? "" })),
				);
			} catch {
				setDriveError(t("pdfTools.driveFailed"));
			} finally {
				setDriveLoading(false);
			}
		},
		[activeInput.accept, t],
	);

	useEffect(() => {
		if (!driveOpen) return;
		const timer = setTimeout(() => void loadDriveItems(driveQuery), driveQuery ? 300 : 0);
		return () => clearTimeout(timer);
	}, [driveOpen, driveQuery, loadDriveItems]);

	async function pickFromDrive(item: { id: string; name: string; contentType: string }) {
		try {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(item.id)}/content?download=1`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const blob = await res.blob();
			await addFiles([new File([blob], item.name, { type: item.contentType || blob.type })]);
			setDrivePickedIds((prev) => (activeTool.multiple ? [...prev, item.id] : [item.id]));
			if (!activeTool.multiple) setDriveOpen(false);
		} catch {
			setDriveError(t("pdfTools.driveFailed"));
		}
	}

	async function run() {
		if (files.length === 0) {
			setError(t("pdfTools.noFiles"));
			return;
		}
		setBusy(true);
		setError(null);
		setProgress("");
		setResults([]);
		try {
			const first = files[0];
			const base = baseName(first.file.name);
			const out: ResultFile[] = [];
			switch (tool) {
				case "merge": {
					const inputs = await Promise.all(files.map(inputOf));
					out.push({ name: "merged.pdf", blob: pdfBlob(await mergePdfs(inputs)) });
					break;
				}
				case "split": {
					const parts = await splitPdf(await inputOf(first), base, {
						kind: splitMode,
						ranges,
					} as Parameters<typeof splitPdf>[2]);
					out.push(...parts.map((part) => ({ name: part.name, blob: pdfBlob(part.bytes) })));
					break;
				}
				case "compress": {
					const result = await compressPdf(await inputOf(first), {
						recompressJpeg: compressLevel === "strong" ? recompressJpeg : undefined,
					});
					const keptOriginal = result.bytes.length >= result.originalSize;
					out.push({
						name: `${base}-compressed.pdf`,
						blob: pdfBlob(keptOriginal ? (await inputOf(first)).bytes : result.bytes),
						note: t("pdfTools.compressedFrom", {
							before: formatSize(result.originalSize),
							after: formatSize(Math.min(result.bytes.length, result.originalSize)),
						}),
					});
					break;
				}
				case "toPdf": {
					const images = files.filter((entry) => entry.file.type.startsWith("image/"));
					const texts = files.filter((entry) => /\.(txt|md)$/i.test(entry.file.name));
					const office = files.filter((entry) => !images.includes(entry) && !texts.includes(entry));
					if (images.length > 0) {
						const inputs = await Promise.all(
							images.map(async (entry) => {
								const type = entry.file.type;
								if (type === "image/png") return { bytes: await fileBytes(entry.file), type: "png" as const };
								if (type === "image/jpeg") return { bytes: await fileBytes(entry.file), type: "jpeg" as const };
								return { bytes: await imageToPngBytes(entry.file), type: "png" as const };
							}),
						);
						out.push({
							name: images.length === 1 ? `${baseName(images[0].file.name)}.pdf` : "images.pdf",
							blob: pdfBlob(await imagesToPdf(inputs, { pageSize: imagePageSize })),
						});
					}
					for (const entry of texts) {
						out.push({
							name: `${baseName(entry.file.name)}.pdf`,
							blob: pdfBlob(await textToPdf(await entry.file.text(), baseName(entry.file.name))),
						});
					}
					for (const entry of office) {
						const res = await authFetch("/api/drive/convert", {
							method: "POST",
							headers: {
								"Content-Type": entry.file.type || "application/octet-stream",
								"x-convert-filename": encodeURIComponent(entry.file.name),
							},
							body: entry.file,
						});
						if (!res.ok) {
							const data = (await res.json().catch(() => ({}))) as { error?: string };
							throw new Error(data.error || `HTTP ${res.status}`);
						}
						out.push({ name: `${baseName(entry.file.name)}.pdf`, blob: await res.blob() });
					}
					break;
				}
				case "fromPdf": {
					const input = await inputOf(first);
					if (fromFormat === "text") {
						const text = await extractPdfText(input.bytes, input.password);
						out.push({ name: `${base}.txt`, blob: new Blob([text], { type: "text/plain;charset=utf-8" }) });
					} else {
						const rendered = await renderPdfPages(input.bytes, {
							password: input.password,
							scale: fromScale,
							format: fromFormat,
							onProgress: (done, total) => setProgress(`${done} / ${total}`),
						});
						out.push(
							...rendered.map((page) => ({
								name: `${base}-p${page.pageNumber}.${fromFormat === "jpeg" ? "jpg" : "png"}`,
								blob: page.blob,
							})),
						);
					}
					break;
				}
				case "rotate":
					out.push({ name: `${base}-rotated.pdf`, blob: pdfBlob(await rotatePdf(await inputOf(first), angle, pages)) });
					break;
				case "watermark": {
					if (!watermarkText.trim()) throw new Error(t("pdfTools.watermarkText"));
					const png = await textToPng(watermarkText.trim(), {
						font: `700 ${watermarkSize}px system-ui, sans-serif`,
						color: "rgba(100,116,139,1)",
					});
					out.push({
						name: `${base}-watermarked.pdf`,
						blob: pdfBlob(
							await stampImage(await inputOf(first), png, {
								opacity: opacity / 100,
								widthFraction: Math.min(0.95, Math.max(0.25, watermarkSize / 130)),
								rotation: watermarkRotation,
							}),
						),
					});
					break;
				}
				case "pageNumbers":
					out.push({
						name: `${base}-numbered.pdf`,
						blob: pdfBlob(
							await addPageNumbers(await inputOf(first), {
								position: numberPosition as NonNullable<Parameters<typeof addPageNumbers>[1]>["position"],
								format: numberFormat,
								startAt: numberStart,
								skipFirstPage: skipFirst,
							}),
						),
					});
					break;
				case "protect":
					out.push({
						name: `${base}-protected.pdf`,
						blob: pdfBlob(
							await protectPdf(await inputOf(first), {
								userPassword,
								ownerPassword: ownerPassword || undefined,
								permissions: { printing: allowPrint, copying: allowCopy, modifying: allowModify },
							}),
						),
					});
					break;
				case "unlock":
					out.push({
						name: `${base}-unlocked.pdf`,
						blob: pdfBlob(await unlockPdf(await fileBytes(first.file), first.password)),
					});
					break;
				case "ocr": {
					const input = await inputOf(first);
					const result = await ocrPdf(input.bytes, {
						password: input.password,
						languages: ocrLanguage.split("+"),
						onProgress: (done, total) => setProgress(t("pdfTools.ocrProgress", { done, total })),
					});
					out.push({ name: `${base}-ocr.txt`, blob: new Blob([result.text], { type: "text/plain;charset=utf-8" }) });
					out.push({
						name: `${base}-searchable.pdf`,
						blob: pdfBlob(await addInvisibleTextLayer(input, result.pages)),
					});
					break;
				}
				case "sign": {
					const png = await signaturePng();
					out.push({
						name: `${base}-signed.pdf`,
						blob: pdfBlob(
							await stampImage(await inputOf(first), png, {
								pages: [signPage - 1],
								widthFraction: signWidth / 100,
								position: signPosition,
							}),
						),
					});
					break;
				}
				case "edit": {
					const order = editOrder.trim()
						? editOrder.split(",").map((part) => Number(part.trim()) - 1)
						: undefined;
					out.push({
						name: `${base}-edited.pdf`,
						blob: pdfBlob(
							await editPdf(await inputOf(first), {
								order,
								addText: editText.trim()
									? { page: editTextPage - 1, text: editText, x: editTextX, y: editTextY }
									: undefined,
								metadata: meta,
							}),
						),
					});
					break;
				}
				case "convert": {
					if (!convertTarget) throw new Error(t("pdfTools.noFiles"));
					if (convertTarget.ffmpeg && first.file.size > FFMPEG_MAX_INPUT_BYTES) {
						throw new Error(t("drive.convert.tooLarge", { max: FFMPEG_MAX_INPUT_BYTES / 1024 / 1024 }));
					}
					const converted = await convertDriveFile(first.file, first.file.name, convertTarget, {
						quality: convertQuality / 100,
						maxDimension: convertMaxDimension || undefined,
						rotate: convertRotate || undefined,
						grayscale: convertGrayscale,
						sampleRate: convertSampleRate || undefined,
						mono: convertMono,
						onProgress: (ratio) => setProgress(t("drive.convert.progress", { value: Math.round(ratio * 100) })),
					});
					out.push({ name: convertedName(first.file.name, convertTarget.ext), blob: converted });
					break;
				}
			}
			setResults(out);
		} catch (runError) {
			setError(runError instanceof Error ? runError.message : String(runError));
		} finally {
			setBusy(false);
			setProgress("");
		}
	}

	function download(result: ResultFile) {
		const url = URL.createObjectURL(result.blob);
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = result.name;
		anchor.click();
		URL.revokeObjectURL(url);
	}

	async function saveToDrive(index: number) {
		const result = results[index];
		try {
			await uploadDriveFile(new File([result.blob], result.name, { type: result.blob.type }), null, () => {});
			setResults((prev) => prev.map((entry, i) => (i === index ? { ...entry, saved: true } : entry)));
		} catch (saveError) {
			setError(saveError instanceof Error ? saveError.message : String(saveError));
		}
	}

	const move = (index: number, delta: number) =>
		setFiles((prev) => {
			const next = [...prev];
			const [entry] = next.splice(index, 1);
			next.splice(index + delta, 0, entry);
			return next;
		});

	const toolLabel = (id: ToolId) => t(`pdfTools.tool.${id}` as TranslationKey);
	const toolDesc = (id: ToolId) => t(`pdfTools.tool.${id}.desc` as TranslationKey);

	// No AppHeader here: /drive/pdf-tools renders inside the Drive layout,
	// which already provides the header (search, settings, account). A second
	// header stacked two bars on the page.
	return (
		<div className="h-full min-h-0 overflow-y-auto bg-canvas text-fg">
			<main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
				<Link href="/drive" className="inline-flex items-center gap-1.5 text-sm text-fg-secondary hover:text-fg">
					<ArrowLeft size={15} /> {t("pdfTools.backToDrive")}
				</Link>
				<h1 className="mt-3 text-2xl font-medium tracking-tight sm:text-3xl">{t("pdfTools.title")}</h1>
				<p className="mt-1 text-sm text-fg-muted">{t("pdfTools.subtitle")}</p>
				<p className="mt-1 text-xs text-fg-muted">{t("pdfTools.localNote")}</p>

				<ol className="mt-6 flex flex-wrap gap-2" aria-label={t("pdfTools.title")}>
					{([1, 2, 3] as const).map((entry) => (
						<li key={entry}>
							<button
								type="button"
								disabled={entry > step}
								onClick={() => setStep(entry)}
								aria-current={step === entry ? "step" : undefined}
								className={`rounded-full border px-4 py-1.5 text-sm font-medium transition-colors duration-150 disabled:opacity-40 ${
									step === entry ? "border-blue-500 bg-blue-50 text-blue-900 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-100" : "border-line bg-surface hover:bg-surface-subtle"
								}`}
							>
								{t(entry === 1 ? "pdfTools.step.input" : entry === 2 ? "pdfTools.step.tool" : "pdfTools.step.file")}
							</button>
						</li>
					))}
				</ol>

				{step === 1 && (
					<div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
						{INPUT_TYPES.map(({ id, icon: Icon }) => (
							<button
								key={id}
								type="button"
								onClick={() => chooseInputType(id)}
								className={`flex flex-col items-start gap-1 rounded-2xl border p-4 text-left transition-colors duration-150 ${
									inputType === id
										? "border-blue-500 bg-blue-50 dark:border-blue-400 dark:bg-blue-950/40"
										: "border-line bg-surface hover:bg-surface-subtle"
								}`}
							>
								<Icon size={20} />
								<span className="text-sm font-medium">{t(`pdfTools.input.${id}` as TranslationKey)}</span>
								<span className="text-xs text-fg-muted">{t(`pdfTools.input.${id}.desc` as TranslationKey)}</span>
							</button>
						))}
					</div>
				)}

				{step === 2 && (
					<>
						<button type="button" onClick={() => setStep(1)} className="mt-4 inline-flex items-center gap-1.5 text-sm text-fg-secondary hover:text-fg">
							<ArrowLeft size={15} /> {t("pdfTools.back")} · {t(`pdfTools.input.${inputType}` as TranslationKey)}
						</button>
						<div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
							{activeInput.tools.map((id) => {
								const Icon = TOOLS.find((entry) => entry.id === id)!.icon;
								return (
									<button
										key={id}
										type="button"
										onClick={() => chooseTool(id)}
										className={`flex flex-col items-start gap-1 rounded-2xl border p-4 text-left transition-colors duration-150 ${
											tool === id
												? "border-blue-500 bg-blue-50 dark:border-blue-400 dark:bg-blue-950/40"
												: "border-line bg-surface hover:bg-surface-subtle"
										}`}
									>
										<Icon size={20} />
										<span className="text-sm font-medium">{toolLabel(id)}</span>
										<span className="text-xs text-fg-muted">{toolDesc(id)}</span>
									</button>
								);
							})}
						</div>
					</>
				)}

				{step === 3 && (
				<>
				<button type="button" onClick={() => setStep(2)} className="mt-4 inline-flex items-center gap-1.5 text-sm text-fg-secondary hover:text-fg">
					<ArrowLeft size={15} /> {t("pdfTools.back")} · {t(`pdfTools.input.${inputType}` as TranslationKey)} · {toolLabel(tool)}
				</button>

				<section className="mt-6 rounded-2xl border border-line bg-surface p-4 sm:p-6" aria-label={toolLabel(tool)}>
					<div
						onDragOver={(event) => {
							event.preventDefault();
							setDragOver(true);
						}}
						onDragLeave={() => setDragOver(false)}
						onDrop={(event) => {
							event.preventDefault();
							setDragOver(false);
							void addFiles(event.dataTransfer.files);
						}}
						className={`flex flex-col items-center gap-2 rounded-2xl border border-dashed px-4 py-8 text-center transition-colors ${
							dragOver ? "border-blue-500 bg-blue-50 dark:bg-blue-950/40" : "border-line"
						}`}
					>
						<Upload size={22} />
						<div className="flex flex-wrap justify-center gap-2">
							<Button type="button" onClick={() => fileInputRef.current?.click()}>
								{t("pdfTools.fromDevice")}
							</Button>
							<Button type="button" variant="outline" onClick={() => setDriveOpen((open) => !open)} aria-expanded={driveOpen}>
								{t("pdfTools.fromDrive")}
							</Button>
						</div>
						<span className="text-xs text-fg-muted">{t("pdfTools.dropHint")}</span>
						<input
							ref={fileInputRef}
							type="file"
							hidden
							multiple={activeTool.multiple}
							accept={activeInput.accept}
							onChange={(event) => {
								if (event.target.files) void addFiles(event.target.files);
								event.target.value = "";
							}}
						/>
					</div>

					{driveOpen && (
						<div className="mt-4 rounded-2xl border border-line p-4">
							<div className="flex flex-wrap items-center gap-2">
								<Input
									value={driveQuery}
									onChange={(event) => setDriveQuery(event.target.value)}
									placeholder={t("pdfTools.driveSearch")}
									aria-label={t("pdfTools.driveSearch")}
									className="h-10 min-w-52 flex-1 text-sm"
								/>
								<Button type="button" variant="outline" onClick={() => setDriveOpen(false)}>
									{t("pdfTools.driveDone")}
								</Button>
							</div>
							<p className="mt-2 text-xs text-fg-muted">{driveQuery ? t("pdfTools.driveSearch") : t("pdfTools.driveRecent")}</p>
							{driveLoading && <p className="mt-3 text-sm text-fg-muted">{t("pdfTools.driveLoading")}</p>}
							{driveError && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{driveError}</p>}
							{!driveLoading && !driveError && driveItems.length === 0 && (
								<p className="mt-3 text-sm text-fg-muted">{t("pdfTools.driveEmpty")}</p>
							)}
							<ul className="mt-2 max-h-72 space-y-1 overflow-y-auto">
								{driveItems.map((item) => (
									<li key={item.id}>
										<button
											type="button"
											onClick={() => void pickFromDrive(item)}
											className={`flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition-colors hover:bg-surface-muted ${
												drivePickedIds.includes(item.id) ? "bg-blue-50 dark:bg-blue-950/40" : ""
											}`}
										>
											<FileText size={15} />
											<span className="min-w-0 flex-1 truncate" title={item.name}>{item.name}</span>
											<span className="text-xs text-fg-muted">{formatSize(item.size)}</span>
										</button>
									</li>
								))}
							</ul>
						</div>
					)}

					{files.length > 0 && (
						<ul className="mt-4 space-y-2">
							{files.map((entry, index) => (
								<li key={entry.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2">
									<FileText size={16} />
									<span className="min-w-0 flex-1 truncate text-sm" title={entry.file.name}>
										{entry.file.name}
										<span className="text-fg-muted">
											{" "}· {formatSize(entry.file.size)}
											{entry.pageCount !== null && <> · {t("pdfTools.pages", { count: entry.pageCount })}</>}
											{entry.encrypted && <> · {t("pdfTools.encrypted")}</>}
										</span>
									</span>
									{(entry.encrypted || tool === "unlock") && (
										<Input
											type="password"
											value={entry.password}
											onChange={(event) =>
												setFiles((prev) => prev.map((f) => (f.id === entry.id ? { ...f, password: event.target.value } : f)))
											}
											placeholder={t("pdfTools.password")}
											aria-label={t("pdfTools.password")}
											className="h-9 w-44 text-sm"
										/>
									)}
									{activeTool.multiple && (
										<>
											<button type="button" disabled={index === 0} onClick={() => move(index, -1)} aria-label={t("pdfTools.moveUp")} className="grid h-8 w-8 place-items-center rounded-full text-fg-muted hover:bg-surface-muted disabled:opacity-40">
												<ArrowUp size={15} />
											</button>
											<button type="button" disabled={index === files.length - 1} onClick={() => move(index, 1)} aria-label={t("pdfTools.moveDown")} className="grid h-8 w-8 place-items-center rounded-full text-fg-muted hover:bg-surface-muted disabled:opacity-40">
												<ArrowDown size={15} />
											</button>
										</>
									)}
									<button
										type="button"
										onClick={() => setFiles((prev) => prev.filter((f) => f.id !== entry.id))}
										aria-label={t("pdfTools.remove")}
										className="grid h-8 w-8 place-items-center rounded-full text-fg-muted hover:bg-surface-muted"
									>
										<X size={15} />
									</button>
								</li>
							))}
						</ul>
					)}

					<div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
						{tool === "convert" && (
							<>
								<div>
									<label className={labelClass}>{t("drive.convert.format")}</label>
									<Select
										value={convertTarget?.ext ?? ""}
										onChange={(e) => setConvertTargetExt(e.target.value)}
										className={inputClass}
										disabled={convertTargets.length === 0}
									>
										{convertTargets.map((entry) => (
											<option key={entry.ext} value={entry.ext}>
												{entry.labelKey
													? t(`drive.convert.${entry.labelKey}` as TranslationKey, { format: entry.ext.toUpperCase() })
													: entry.ext.toUpperCase()}
												{entry.server ? ` (${t("drive.convert.server")})` : ""}
											</option>
										))}
									</Select>
									<p className="mt-1 text-xs text-fg-muted">
										{convertTarget?.server
											? t("drive.convert.serverHint")
											: convertTarget?.ffmpeg
												? t("drive.convert.ffmpegHint")
												: t("drive.convert.localHint")}
									</p>
								</div>
								{inputType === "image" && (
									<>
										<div>
											<label className={labelClass}>{t("drive.convert.quality", { value: convertQuality })}</label>
											<Select value={String(convertQuality)} onChange={(e) => setConvertQuality(Number(e.target.value))} className={inputClass}>
												<option value="60">60%</option>
												<option value="75">75%</option>
												<option value="90">90%</option>
												<option value="100">100%</option>
											</Select>
										</div>
										<div>
											<label className={labelClass}>{t("drive.convert.maxSize")}</label>
											<Select value={String(convertMaxDimension)} onChange={(e) => setConvertMaxDimension(Number(e.target.value))} className={inputClass}>
												<option value="0">{t("drive.convert.originalSize")}</option>
												<option value="512">512 px</option>
												<option value="1024">1024 px</option>
												<option value="2048">2048 px</option>
											</Select>
										</div>
										<div>
											<label className={labelClass}>{t("drive.convert.rotate")}</label>
											<Select value={String(convertRotate)} onChange={(e) => setConvertRotate(Number(e.target.value))} className={inputClass}>
												<option value="0">0°</option>
												<option value="90">90°</option>
												<option value="180">180°</option>
												<option value="270">270°</option>
											</Select>
										</div>
										<label className="flex items-center gap-2 pt-5 text-sm">
											<Checkbox checked={convertGrayscale} onChange={(e) => setConvertGrayscale(e.target.checked)} />
											{t("drive.convert.grayscale")}
										</label>
									</>
								)}
								{inputType === "audio" && (
									<>
										<div>
											<label className={labelClass}>{t("drive.convert.sampleRate")}</label>
											<Select value={String(convertSampleRate)} onChange={(e) => setConvertSampleRate(Number(e.target.value))} className={inputClass}>
												<option value="0">{t("drive.convert.originalSize")}</option>
												<option value="16000">16 kHz</option>
												<option value="22050">22.05 kHz</option>
												<option value="44100">44.1 kHz</option>
												<option value="48000">48 kHz</option>
											</Select>
										</div>
										<label className="flex items-center gap-2 pt-5 text-sm">
											<Checkbox checked={convertMono} onChange={(e) => setConvertMono(e.target.checked)} />
											{t("drive.convert.mono")}
										</label>
									</>
								)}
							</>
						)}
						{tool === "split" && (
							<>
								<div>
									<label className={labelClass}>{t("pdfTools.splitMode")}</label>
									<Select value={splitMode} onChange={(e) => setSplitMode(e.target.value as typeof splitMode)} className={inputClass}>
										<option value="ranges">{t("pdfTools.splitMode.ranges")}</option>
										<option value="each">{t("pdfTools.splitMode.each")}</option>
										<option value="extract">{t("pdfTools.splitMode.extract")}</option>
									</Select>
								</div>
								{splitMode !== "each" && (
									<div>
										<label className={labelClass}>{t("pdfTools.ranges")} ({t("pdfTools.rangesHint")})</label>
										<Input value={ranges} onChange={(e) => setRanges(e.target.value)} className={inputClass} />
									</div>
								)}
							</>
						)}
						{tool === "compress" && (
							<div>
								<label className={labelClass}>{t("pdfTools.compressLevel")}</label>
								<Select value={compressLevel} onChange={(e) => setCompressLevel(e.target.value as typeof compressLevel)} className={inputClass}>
									<option value="basic">{t("pdfTools.compressBasic")}</option>
									<option value="strong">{t("pdfTools.compressStrong")}</option>
								</Select>
								<p className="mt-1 text-xs text-fg-muted">{t("pdfTools.compressNote")}</p>
							</div>
						)}
						{tool === "toPdf" && (
							<div>
								<label className={labelClass}>{t("pdfTools.imagePageSize")}</label>
								<Select value={imagePageSize} onChange={(e) => setImagePageSize(e.target.value as typeof imagePageSize)} className={inputClass}>
									<option value="a4">{t("pdfTools.pageA4")}</option>
									<option value="fit">{t("pdfTools.pageFit")}</option>
								</Select>
								<p className="mt-1 text-xs text-fg-muted">{t("pdfTools.toPdfNote")}</p>
							</div>
						)}
						{tool === "fromPdf" && (
							<>
								<div>
									<label className={labelClass}>{t("pdfTools.convertFormat")}</label>
									<Select value={fromFormat} onChange={(e) => setFromFormat(e.target.value as typeof fromFormat)} className={inputClass}>
										<option value="jpeg">{t("pdfTools.formatJpg")}</option>
										<option value="png">{t("pdfTools.formatPng")}</option>
										<option value="text">{t("pdfTools.formatText")}</option>
									</Select>
								</div>
								{fromFormat !== "text" && (
									<div>
										<label className={labelClass}>{t("pdfTools.scale")}</label>
										<Select value={fromScale} onChange={(e) => setFromScale(Number(e.target.value))} className={inputClass}>
											<option value={2}>{t("pdfTools.scaleStandard")}</option>
											<option value={3}>{t("pdfTools.scaleHigh")}</option>
										</Select>
									</div>
								)}
							</>
						)}
						{tool === "rotate" && (
							<>
								<div>
									<label className={labelClass}>{t("pdfTools.angle")}</label>
									<Select value={angle} onChange={(e) => setAngle(Number(e.target.value) as typeof angle)} className={inputClass}>
										<option value={90}>90°</option>
										<option value={180}>180°</option>
										<option value={270}>270°</option>
									</Select>
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.pagesOptional")} ({t("pdfTools.rangesHint")})</label>
									<Input value={pages} onChange={(e) => setPages(e.target.value)} className={inputClass} />
								</div>
							</>
						)}
						{tool === "watermark" && (
							<>
								<div>
									<label className={labelClass}>{t("pdfTools.watermarkText")}</label>
									<Input value={watermarkText} onChange={(e) => setWatermarkText(e.target.value)} className={inputClass} />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.opacity")}: {opacity}%</label>
									<input type="range" min={5} max={90} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} className="w-full" />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.size")}</label>
									<Input type="number" min={24} max={200} value={watermarkSize} onChange={(e) => setWatermarkSize(Number(e.target.value))} className={inputClass} />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.rotation")}</label>
									<Input type="number" min={-90} max={90} value={watermarkRotation} onChange={(e) => setWatermarkRotation(Number(e.target.value))} className={inputClass} />
								</div>
							</>
						)}
						{tool === "pageNumbers" && (
							<>
								<div>
									<label className={labelClass}>{t("pdfTools.position")}</label>
									<Select value={numberPosition} onChange={(e) => setNumberPosition(e.target.value)} className={inputClass}>
										<option value="bottom-center">{t("pdfTools.position.bottomCenter")}</option>
										<option value="bottom-right">{t("pdfTools.position.bottomRight")}</option>
										<option value="bottom-left">{t("pdfTools.position.bottomLeft")}</option>
										<option value="top-center">{t("pdfTools.position.topCenter")}</option>
										<option value="top-right">{t("pdfTools.position.topRight")}</option>
										<option value="top-left">{t("pdfTools.position.topLeft")}</option>
									</Select>
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.numberFormat")}</label>
									<Input value={numberFormat} onChange={(e) => setNumberFormat(e.target.value)} className={inputClass} />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.startAt")}</label>
									<Input type="number" value={numberStart} onChange={(e) => setNumberStart(Number(e.target.value))} className={inputClass} />
								</div>
								<label className="flex items-center gap-2 text-sm">
									<Checkbox checked={skipFirst} onChange={(e) => setSkipFirst(e.target.checked)} />
									{t("pdfTools.skipFirst")}
								</label>
							</>
						)}
						{tool === "protect" && (
							<>
								<div>
									<label className={labelClass}>{t("pdfTools.userPassword")}</label>
									<Input type="password" value={userPassword} onChange={(e) => setUserPassword(e.target.value)} className={inputClass} />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.ownerPassword")}</label>
									<Input type="password" value={ownerPassword} onChange={(e) => setOwnerPassword(e.target.value)} className={inputClass} />
									<p className="mt-1 text-xs text-fg-muted">{t("pdfTools.ownerPasswordHint")}</p>
								</div>
								<div className="flex flex-col gap-2 pt-5">
									<label className="flex items-center gap-2 text-sm"><Checkbox checked={allowPrint} onChange={(e) => setAllowPrint(e.target.checked)} />{t("pdfTools.allowPrint")}</label>
									<label className="flex items-center gap-2 text-sm"><Checkbox checked={allowCopy} onChange={(e) => setAllowCopy(e.target.checked)} />{t("pdfTools.allowCopy")}</label>
									<label className="flex items-center gap-2 text-sm"><Checkbox checked={allowModify} onChange={(e) => setAllowModify(e.target.checked)} />{t("pdfTools.allowModify")}</label>
								</div>
							</>
						)}
						{tool === "unlock" && <p className="text-xs text-fg-muted">{t("pdfTools.unlockNote")}</p>}
						{tool === "ocr" && (
							<div>
								<label className={labelClass}>{t("pdfTools.ocrLanguage")}</label>
								<Select value={ocrLanguage} onChange={(e) => setOcrLanguage(e.target.value)} className={inputClass}>
									<option value="ces+eng">{t("pdfTools.ocrLanguage.cesEng")}</option>
									<option value="ces">{t("pdfTools.ocrLanguage.ces")}</option>
									<option value="eng">{t("pdfTools.ocrLanguage.eng")}</option>
								</Select>
								<p className="mt-1 text-xs text-fg-muted">{t("pdfTools.ocrNote")}</p>
							</div>
						)}
						{tool === "sign" && (
							<>
								<div>
									<label className={labelClass}>{t("pdfTools.signDraw")} / {t("pdfTools.signType")} / {t("pdfTools.signUpload")}</label>
									<Select value={signMode} onChange={(e) => setSignMode(e.target.value as typeof signMode)} className={inputClass}>
										<option value="draw">{t("pdfTools.signDraw")}</option>
										<option value="type">{t("pdfTools.signType")}</option>
										<option value="upload">{t("pdfTools.signUpload")}</option>
									</Select>
								</div>
								{signMode === "type" && (
									<div>
										<label className={labelClass}>{t("pdfTools.signName")}</label>
										<Input value={signName} onChange={(e) => setSignName(e.target.value)} className={inputClass} />
									</div>
								)}
								{signMode === "upload" && (
									<div>
										<label className={labelClass}>{t("pdfTools.signUpload")}</label>
										<Input type="file" accept="image/*" onChange={(e) => setSignImage(e.target.files?.[0] ?? null)} className={inputClass} />
									</div>
								)}
								<div>
									<label className={labelClass}>{t("pdfTools.signPage")}</label>
									<Input type="number" min={1} value={signPage} onChange={(e) => setSignPage(Number(e.target.value))} className={inputClass} />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.position")}</label>
									<Select value={signPosition} onChange={(e) => setSignPosition(e.target.value as typeof signPosition)} className={inputClass}>
										<option value="bottom-right">{t("pdfTools.position.bottomRight")}</option>
										<option value="bottom-left">{t("pdfTools.position.bottomLeft")}</option>
										<option value="top-right">{t("pdfTools.position.topRight")}</option>
										<option value="top-left">{t("pdfTools.position.topLeft")}</option>
									</Select>
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.signWidth")}</label>
									<Input type="number" min={5} max={90} value={signWidth} onChange={(e) => setSignWidth(Number(e.target.value))} className={inputClass} />
								</div>
								<p className="text-xs text-fg-muted">{t("pdfTools.signNote")}</p>
							</>
						)}
						{tool === "edit" && (
							<>
								<div className="sm:col-span-2">
									<label className={labelClass}>{t("pdfTools.editOrder")}</label>
									<Input value={editOrder} onChange={(e) => setEditOrder(e.target.value)} placeholder="3, 1, 2" className={inputClass} />
									<p className="mt-1 text-xs text-fg-muted">{t("pdfTools.editOrderHint")}</p>
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.addText")}</label>
									<Input value={editText} onChange={(e) => setEditText(e.target.value)} className={inputClass} />
									<p className="mt-1 text-xs text-fg-muted">{t("pdfTools.addTextNote")}</p>
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.addTextPage")}</label>
									<Input type="number" min={1} value={editTextPage} onChange={(e) => setEditTextPage(Number(e.target.value))} className={inputClass} />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.addTextX")}</label>
									<Input type="number" value={editTextX} onChange={(e) => setEditTextX(Number(e.target.value))} className={inputClass} />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.addTextY")}</label>
									<Input type="number" value={editTextY} onChange={(e) => setEditTextY(Number(e.target.value))} className={inputClass} />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.metaTitle")}</label>
									<Input value={meta.title} onChange={(e) => setMeta({ ...meta, title: e.target.value })} className={inputClass} />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.metaAuthor")}</label>
									<Input value={meta.author} onChange={(e) => setMeta({ ...meta, author: e.target.value })} className={inputClass} />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.metaSubject")}</label>
									<Input value={meta.subject} onChange={(e) => setMeta({ ...meta, subject: e.target.value })} className={inputClass} />
								</div>
								<div>
									<label className={labelClass}>{t("pdfTools.metaKeywords")}</label>
									<Input value={meta.keywords} onChange={(e) => setMeta({ ...meta, keywords: e.target.value })} className={inputClass} />
								</div>
							</>
						)}
					</div>

					{tool === "sign" && signMode === "draw" && (
						<div className="mt-4">
							<canvas
								ref={signCanvasRef}
								width={560}
								height={180}
								className="w-full max-w-xl touch-none rounded-xl border border-line bg-white"
								onPointerDown={(event) => {
									drawingRef.current = true;
									const canvas = event.currentTarget;
									canvas.setPointerCapture(event.pointerId);
									const rect = canvas.getBoundingClientRect();
									const context = canvas.getContext("2d")!;
									context.strokeStyle = "#1e3a8a";
									context.lineWidth = 2.5;
									context.lineCap = "round";
									context.beginPath();
									context.moveTo(((event.clientX - rect.left) / rect.width) * canvas.width, ((event.clientY - rect.top) / rect.height) * canvas.height);
								}}
								onPointerMove={(event) => {
									if (!drawingRef.current) return;
									const canvas = event.currentTarget;
									const rect = canvas.getBoundingClientRect();
									const context = canvas.getContext("2d")!;
									context.lineTo(((event.clientX - rect.left) / rect.width) * canvas.width, ((event.clientY - rect.top) / rect.height) * canvas.height);
									context.stroke();
								}}
								onPointerUp={() => {
									drawingRef.current = false;
								}}
							/>
							<button
								type="button"
								onClick={() => {
									const canvas = signCanvasRef.current;
									canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
								}}
								className="mt-2 inline-flex items-center gap-1 text-sm text-fg-secondary hover:text-fg"
							>
								<Trash2 size={14} /> {t("pdfTools.signClear")}
							</button>
						</div>
					)}

					{error && (
						<p role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
							{error}
						</p>
					)}

					<div className="mt-6 flex items-center gap-3">
						<Button type="button" disabled={busy || files.length === 0} onClick={() => void run()}>
							{busy ? t("pdfTools.working") : `${t("pdfTools.run")} — ${toolLabel(tool)}`}
						</Button>
						{progress && <span className="text-sm text-fg-muted">{progress}</span>}
					</div>

					{results.length > 0 && (
						<div className="mt-6">
							<h2 className="mb-2 text-sm font-medium">{t("pdfTools.results")}</h2>
							<ul className="space-y-2">
								{results.map((result, index) => (
									<li key={`${result.name}-${index}`} className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2">
										<span className="min-w-0 flex-1 truncate text-sm" title={result.name}>
											{result.name}
											<span className="text-fg-muted"> · {formatSize(result.blob.size)}{result.note ? ` · ${result.note}` : ""}</span>
										</span>
										<Button type="button" variant="outline" onClick={() => download(result)}>
											<Download size={15} /> {t("pdfTools.download")}
										</Button>
										<Button type="button" variant="outline" disabled={result.saved} onClick={() => void saveToDrive(index)}>
											{result.saved ? t("pdfTools.savedToDrive") : t("pdfTools.saveToDrive")}
										</Button>
									</li>
								))}
							</ul>
						</div>
					)}
				</section>
				</>
				)}
			</main>
		</div>
	);
}
