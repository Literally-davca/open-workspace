"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Globe2, Image as ImageIcon, Search, Sparkles, Upload, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import type { WorkspaceMediaContextType } from "@/lib/workspace/media";

export type PickedWorkspaceImage = {
	id: string;
	url: string;
	alt: string;
	mimeType?: string;
	placement?: "in-cell" | "floating";
};

type PickerTab = "upload" | "url" | "web" | "drive" | "ai";

type WebSearchItem = {
	id: string;
	title: string;
	thumbnailUrl: string;
	fullUrl: string;
	author: string;
	license: string;
	source: string;
};

type LibraryResponse = {
	media: Array<{ id: string; url: string; alt: string; mimeType: string; sizeBytes: number; sourceKind: string; createdAt: number }>;
	driveImages: Array<{ id: string; name: string; contentType: string; size: number; updatedAt: number }>;
};

/**
 * Shared client helper for drag & drop and Ctrl+V image uploads across all native editors.
 */
export async function uploadImageFileToWorkspaceMedia(
	file: File,
	context?: { contextType?: WorkspaceMediaContextType; contextId?: string; alt?: string },
): Promise<PickedWorkspaceImage> {
	const formData = new FormData();
	formData.append("file", file);
	if (context?.alt) formData.append("alt", context.alt);
	if (context?.contextType) formData.append("contextType", context.contextType);
	if (context?.contextId) formData.append("contextId", context.contextId);

	const res = await authFetch("/api/workspace/media", {
		method: "POST",
		body: formData,
	});
	const data = (await res.json().catch(() => ({}))) as {
		id?: string;
		url?: string;
		alt?: string;
		mimeType?: string;
		error?: string;
	};
	if (!res.ok || !data.url || !data.id) {
		throw new Error(data.error || "Nepodařilo se nahrát obrázek");
	}
	return {
		id: data.id,
		url: data.url,
		alt: data.alt || file.name,
		mimeType: data.mimeType,
	};
}

/** First image file on a paste event's clipboard, if any. Shared by every surface that accepts Ctrl+V images. */
export function imageFileFromClipboard(data: DataTransfer | null | undefined): File | null {
	for (const item of Array.from(data?.items ?? [])) {
		if (!item.type.startsWith("image/")) continue;
		const file = item.getAsFile();
		if (file) return file;
	}
	return null;
}

/** First image file in a drop event, if any. Shared by every surface that accepts dropped images. */
export function imageFileFromDrop(data: DataTransfer | null | undefined): File | null {
	return Array.from(data?.files ?? []).find((file) => file.type.startsWith("image/")) ?? null;
}

export function WorkspaceImagePicker({
	open,
	onClose,
	onPick,
	contextType,
	contextId,
	allowPlacement = false,
	defaultPlacement = "floating",
}: {
	open: boolean;
	onClose: () => void;
	onPick: (image: PickedWorkspaceImage) => void;
	contextType?: WorkspaceMediaContextType;
	contextId?: string;
	/** Sheets mode: lets user choose inserting inside the active cell vs floating over the grid. */
	allowPlacement?: boolean;
	defaultPlacement?: "in-cell" | "floating";
}) {
	const { locale } = useLanguage();
	const cs = locale === "cs";

	const [tab, setTab] = useState<PickerTab>("upload");
	const [placement, setPlacement] = useState<"in-cell" | "floating">(defaultPlacement);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [dragOver, setDragOver] = useState(false);

	// URL tab
	const [urlInput, setUrlInput] = useState("");
	const [altInput, setAltInput] = useState("");

	// Web search tab
	const [webQuery, setWebQuery] = useState("");
	const [webResults, setWebResults] = useState<WebSearchItem[]>([]);
	const [webSearching, setWebSearching] = useState(false);

	// Drive / library tab
	const [libQuery, setLibQuery] = useState("");
	const [library, setLibrary] = useState<LibraryResponse>({ media: [], driveImages: [] });
	const [libLoading, setLibLoading] = useState(false);

	// AI tab
	const [aiAvailable, setAiAvailable] = useState(false);
	const [aiPrompt, setAiPrompt] = useState("");
	const [aiPreview, setAiPreview] = useState<PickedWorkspaceImage | null>(null);

	const fileInputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		if (!open) return;
		setError(null);
		setPlacement(defaultPlacement);
		let active = true;
		void authFetch("/api/workspace/media/generate", { redirectOnUnauthorized: false })
			.then((r) => (r.ok ? r.json() : { available: false }))
			.then((raw) => {
				const data = raw as { available?: boolean };
				if (active) setAiAvailable(Boolean(data.available));
			})
			.catch(() => {
				if (active) setAiAvailable(false);
			});
		return () => {
			active = false;
		};
	}, [open, defaultPlacement]);

	const loadLibrary = useCallback(async (q: string) => {
		setLibLoading(true);
		try {
			const res = await authFetch(`/api/workspace/media?q=${encodeURIComponent(q)}`);
			if (res.ok) {
				const data = (await res.json()) as LibraryResponse;
				setLibrary(data);
			}
		} finally {
			setLibLoading(false);
		}
	}, []);

	useEffect(() => {
		if (open && tab === "drive") {
			void loadLibrary(libQuery);
		}
	}, [open, tab, libQuery, loadLibrary]);

	const finishPick = useCallback(
		(img: PickedWorkspaceImage) => {
			onPick(allowPlacement ? { ...img, placement } : img);
			onClose();
		},
		[allowPlacement, onClose, onPick, placement],
	);

	const handleFileUpload = useCallback(
		async (file: File) => {
			setError(null);
			setBusy(true);
			try {
				const picked = await uploadImageFileToWorkspaceMedia(file, {
					contextType,
					contextId,
					alt: altInput.trim() || file.name,
				});
				finishPick(picked);
			} catch (err) {
				setError(err instanceof Error ? err.message : cs ? "Nahrání selhalo." : "Upload failed.");
			} finally {
				setBusy(false);
			}
		},
		[altInput, contextId, contextType, cs, finishPick],
	);

	// Support Ctrl+V directly inside the modal
	useEffect(() => {
		if (!open) return;
		const onPaste = (e: ClipboardEvent) => {
			const file = imageFileFromClipboard(e.clipboardData);
			if (!file) return;
			e.preventDefault();
			void handleFileUpload(file);
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("paste", onPaste);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("paste", onPaste);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [open, handleFileUpload, onClose]);

	const handleUrlImport = async () => {
		const trimmed = urlInput.trim();
		if (!trimmed) return;
		setError(null);
		setBusy(true);
		try {
			const res = await authFetch("/api/workspace/media", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					mode: "url",
					url: trimmed,
					alt: altInput.trim() || undefined,
					contextType,
					contextId,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as {
				id?: string;
				url?: string;
				alt?: string;
				mimeType?: string;
				error?: string;
			};
			if (!res.ok || !data.url || !data.id) {
				throw new Error(data.error || (cs ? "Nepodařilo se stáhnout obrázek z URL." : "Failed to fetch image from URL."));
			}
			finishPick({ id: data.id, url: data.url, alt: data.alt || altInput.trim() || "", mimeType: data.mimeType });
		} catch (err) {
			setError(err instanceof Error ? err.message : "Error");
		} finally {
			setBusy(false);
		}
	};

	const handleWebSearch = async () => {
		const q = webQuery.trim();
		if (q.length < 2) return;
		setError(null);
		setWebSearching(true);
		try {
			const res = await authFetch(`/api/workspace/media/search?q=${encodeURIComponent(q)}`);
			const data = (await res.json().catch(() => ({}))) as { results?: WebSearchItem[]; error?: string };
			setWebResults(data.results ?? []);
			if (data.error) setError(data.error);
		} finally {
			setWebSearching(false);
		}
	};

	const handlePickWebItem = async (item: WebSearchItem) => {
		setError(null);
		setBusy(true);
		try {
			const res = await authFetch("/api/workspace/media", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					mode: "web_search",
					url: item.fullUrl,
					alt: item.title,
					contextType,
					contextId,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as {
				id?: string;
				url?: string;
				alt?: string;
				mimeType?: string;
				error?: string;
			};
			if (!res.ok || !data.url || !data.id) {
				throw new Error(data.error || (cs ? "Nepodařilo se uložit vybraný obrázek." : "Failed to save selected image."));
			}
			finishPick({ id: data.id, url: data.url, alt: data.alt || item.title, mimeType: data.mimeType });
		} catch (err) {
			setError(err instanceof Error ? err.message : "Error");
		} finally {
			setBusy(false);
		}
	};

	const handlePickDriveImage = async (driveItemId: string, name: string) => {
		setError(null);
		setBusy(true);
		try {
			const res = await authFetch("/api/workspace/media", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					mode: "drive",
					driveItemId,
					alt: name,
					contextType,
					contextId,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as {
				id?: string;
				url?: string;
				alt?: string;
				mimeType?: string;
				error?: string;
			};
			if (!res.ok || !data.url || !data.id) {
				throw new Error(data.error || (cs ? "Nepodařilo se načíst obrázek z Drive." : "Failed to load image from Drive."));
			}
			finishPick({ id: data.id, url: data.url, alt: data.alt || name, mimeType: data.mimeType });
		} catch (err) {
			setError(err instanceof Error ? err.message : "Error");
		} finally {
			setBusy(false);
		}
	};

	const handleAiGenerate = async () => {
		const prompt = aiPrompt.trim();
		if (!prompt) return;
		setError(null);
		setBusy(true);
		try {
			const res = await authFetch("/api/workspace/media/generate", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ prompt, contextType, contextId }),
			});
			const data = (await res.json().catch(() => ({}))) as {
				id?: string;
				url?: string;
				alt?: string;
				mimeType?: string;
				error?: string;
			};
			if (!res.ok || !data.url || !data.id) {
				throw new Error(data.error || (cs ? "Generování obrázku selhalo." : "Image generation failed."));
			}
			setAiPreview({ id: data.id, url: data.url, alt: data.alt || prompt, mimeType: data.mimeType });
		} catch (err) {
			setError(err instanceof Error ? err.message : "Error");
		} finally {
			setBusy(false);
		}
	};

	if (!open) return null;

	const tabs: Array<{ id: PickerTab; label: string; icon: typeof Upload }> = [
		{ id: "upload", label: cs ? "Ze zařízení" : "Device", icon: Upload },
		{ id: "url", label: cs ? "Z URL" : "From URL", icon: Globe2 },
		{ id: "web", label: cs ? "Hledat na webu" : "Web search", icon: Search },
		{ id: "drive", label: cs ? "OW Drive" : "OW Drive", icon: ImageIcon },
		...(aiAvailable ? [{ id: "ai" as const, label: cs ? "Vygenerovat AI" : "Generate AI", icon: Sparkles }] : []),
	];

	return (
		<div
			className="fixed inset-0 z-[360] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div
				className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
				role="dialog"
				aria-modal="true"
				aria-label={cs ? "Vložit obrázek" : "Insert image"}
			>
				<div className="flex items-center justify-between border-b border-line px-5 py-3.5">
					<h2 className="text-base font-semibold text-fg">
						{cs ? "Vložit obrázek" : "Insert image"}
					</h2>
					<button
						type="button"
						onClick={onClose}
						className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-muted hover:text-fg"
						aria-label={cs ? "Zavřít" : "Close"}
					>
						<X className="h-4 w-4" />
					</button>
				</div>

				{/* Tabs */}
				<div className="flex flex-wrap items-center gap-1 border-b border-line bg-surface-subtle px-4 py-2">
					{tabs.map((item) => {
						const Icon = item.icon;
						const active = tab === item.id;
						return (
							<button
								key={item.id}
								type="button"
								onClick={() => {
									setTab(item.id);
									setError(null);
								}}
								className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
									active
										? "bg-accent text-white shadow-xs"
										: "text-fg-muted hover:bg-surface hover:text-fg"
								}`}
							>
								<Icon className="h-3.5 w-3.5" />
								{item.label}
							</button>
						);
					})}
				</div>

				{/* Sheets placement selector */}
				{allowPlacement && (
					<div className="flex items-center justify-between border-b border-line bg-surface px-5 py-2.5 text-xs">
						<span className="font-medium text-fg-muted">
							{cs ? "Umístění v tabulce:" : "Sheet placement:"}
						</span>
						<div className="inline-flex rounded-lg border border-line bg-surface-subtle p-0.5">
							<button
								type="button"
								onClick={() => setPlacement("floating")}
								className={`rounded-md px-2.5 py-1 font-medium transition ${
									placement === "floating" ? "bg-surface text-fg shadow-xs" : "text-fg-muted"
								}`}
							>
								{cs ? "Nad buňky (plovoucí)" : "Over cells (floating)"}
							</button>
							<button
								type="button"
								onClick={() => setPlacement("in-cell")}
								className={`rounded-md px-2.5 py-1 font-medium transition ${
									placement === "in-cell" ? "bg-surface text-fg shadow-xs" : "text-fg-muted"
								}`}
							>
								{cs ? "Do aktivní buňky" : "Inside active cell"}
							</button>
						</div>
					</div>
				)}

				<div className="flex-1 overflow-y-auto p-5">
					{error && (
						<div className="mb-3 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
							{error}
						</div>
					)}

					{tab === "upload" && (
						<div className="space-y-4">
							<div
								onDragOver={(e) => {
									e.preventDefault();
									setDragOver(true);
								}}
								onDragLeave={() => setDragOver(false)}
								onDrop={(e) => {
									e.preventDefault();
									setDragOver(false);
									const file = e.dataTransfer.files?.[0];
									if (file) void handleFileUpload(file);
								}}
								onClick={() => fileInputRef.current?.click()}
								className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition ${
									dragOver
										? "border-accent bg-accent/10"
										: "border-line bg-surface-subtle hover:border-accent/60"
								}`}
							>
								<Upload className="mb-2 h-8 w-8 text-fg-muted" />
								<p className="text-sm font-medium text-fg">
									{busy
										? cs
											? "Nahrávám obrázek…"
											: "Uploading image…"
										: cs
											? "Přetáhněte obrázek sem, klikněte pro výběr nebo stiskněte Ctrl+V"
											: "Drop an image here, click to browse, or press Ctrl+V"}
								</p>
								<p className="mt-1 text-xs text-fg-muted">
									PNG, JPEG, WebP, GIF, AVIF, SVG · max 10 MB
								</p>
								<input
									ref={fileInputRef}
									type="file"
									accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml"
									className="hidden"
									onChange={(e) => {
										const file = e.target.files?.[0];
										e.target.value = "";
										if (file) void handleFileUpload(file);
									}}
								/>
							</div>
							<div>
								<label className="mb-1 block text-xs font-medium text-fg-muted">
									{cs ? "Popis obrázku (alt text, volitelné)" : "Alt text (optional)"}
								</label>
								<input
									type="text"
									value={altInput}
									onChange={(e) => setAltInput(e.target.value)}
									placeholder={cs ? "Stručný popis obrázku" : "Short image description"}
									className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
								/>
							</div>
						</div>
					)}

					{tab === "url" && (
						<div className="space-y-4">
							<div>
								<label className="mb-1 block text-xs font-medium text-fg-muted">
									{cs ? "URL obrázku z internetu" : "Image URL"}
								</label>
								<input
									type="url"
									value={urlInput}
									onChange={(e) => setUrlInput(e.target.value)}
									placeholder="https://example.com/photo.jpg"
									className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
									onKeyDown={(e) => {
										if (e.key === "Enter") void handleUrlImport();
									}}
								/>
								<p className="mt-1 text-xs text-fg-muted">
									{cs
										? "OW stáhne bezpečnou kopii do vašeho úložiště (obrázek nezmizí a bude fungovat v PDF exportu)."
										: "OW saves a safe copy to your storage so it won't break and works in PDF export."}
								</p>
							</div>
							<div>
								<label className="mb-1 block text-xs font-medium text-fg-muted">
									{cs ? "Popis obrázku (volitelné)" : "Alt text (optional)"}
								</label>
								<input
									type="text"
									value={altInput}
									onChange={(e) => setAltInput(e.target.value)}
									className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
								/>
							</div>
							<div className="flex justify-end">
								<button
									type="button"
									disabled={busy || !urlInput.trim()}
									onClick={() => void handleUrlImport()}
									className="rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
								>
									{busy
										? cs
											? "Stahuji a ukládám…"
											: "Downloading & saving…"
										: cs
											? "Stáhnout a vložit"
											: "Fetch & insert"}
								</button>
							</div>
						</div>
					)}

					{tab === "web" && (
						<div className="space-y-4">
							<div className="flex gap-2">
								<input
									type="text"
									value={webQuery}
									onChange={(e) => setWebQuery(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter") void handleWebSearch();
									}}
									placeholder={cs ? "Hledat obrázky (Wikimedia / Openverse)…" : "Search images (Wikimedia / Openverse)…"}
									className="flex-1 rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
								/>
								<button
									type="button"
									disabled={webSearching || webQuery.trim().length < 2}
									onClick={() => void handleWebSearch()}
									className="rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
								>
									{webSearching ? (cs ? "Hledám…" : "Searching…") : cs ? "Hledat" : "Search"}
								</button>
							</div>
							{webResults.length > 0 ? (
								<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
									{webResults.map((item) => (
										<button
											key={item.id}
											type="button"
											disabled={busy}
											onClick={() => void handlePickWebItem(item)}
											className="group overflow-hidden rounded-xl border border-line bg-surface-subtle text-left transition hover:border-accent"
										>
											<div className="aspect-video w-full overflow-hidden bg-black/5">
												{/* eslint-disable-next-line @next/next/no-img-element */}
												<img
													src={item.thumbnailUrl}
													alt={item.title}
													loading="lazy"
													className="h-full w-full object-cover transition group-hover:scale-105"
												/>
											</div>
											<div className="p-2">
												<p className="truncate text-xs font-medium text-fg">{item.title}</p>
												<p className="truncate text-[10px] text-fg-muted">
													{item.author} · {item.license}
												</p>
											</div>
										</button>
									))}
								</div>
							) : (
								<p className="py-8 text-center text-xs text-fg-muted">
									{webSearching
										? cs
											? "Vyhledávám obrázky…"
											: "Searching images…"
										: cs
											? "Zadejte klíčové slovo pro vyhledání volně dostupných obrázků."
											: "Enter a keyword to search open-licensed images."}
								</p>
							)}
						</div>
					)}

					{tab === "drive" && (
						<div className="space-y-4">
							<input
								type="text"
								value={libQuery}
								onChange={(e) => setLibQuery(e.target.value)}
								placeholder={cs ? "Filtrovat nahrané obrázky a Drive…" : "Filter uploaded images and Drive…"}
								className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
							/>
							{libLoading ? (
								<p className="py-6 text-center text-xs text-fg-muted">
									{cs ? "Načítám knihovnu…" : "Loading library…"}
								</p>
							) : (
								<div className="space-y-4">
									{library.media.length > 0 && (
										<div>
											<h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">
												{cs ? "Nedávno nahrané v OW" : "Recently uploaded in OW"}
											</h3>
											<div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
												{library.media.map((m) => (
													<button
														key={m.id}
														type="button"
														onClick={() => finishPick({ id: m.id, url: m.url, alt: m.alt, mimeType: m.mimeType })}
														className="group overflow-hidden rounded-xl border border-line bg-surface-subtle text-left hover:border-accent"
													>
														<div className="aspect-square w-full overflow-hidden bg-black/5">
															{/* eslint-disable-next-line @next/next/no-img-element */}
															<img src={m.url} alt={m.alt} className="h-full w-full object-cover" />
														</div>
														<p className="truncate px-1.5 py-1 text-[11px] text-fg">
															{m.alt || m.id}
														</p>
													</button>
												))}
											</div>
										</div>
									)}

									{library.driveImages.length > 0 && (
										<div>
											<h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">
												{cs ? "Obrázky na OW Drive" : "Images in OW Drive"}
											</h3>
											<div className="divide-y divide-line rounded-xl border border-line">
												{library.driveImages.map((d) => (
													<button
														key={d.id}
														type="button"
														disabled={busy}
														onClick={() => void handlePickDriveImage(d.id, d.name)}
														className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-surface-subtle"
													>
														<span className="truncate font-medium text-fg">{d.name}</span>
														<span className="ml-2 shrink-0 text-fg-muted">
															{Math.max(1, Math.round(d.size / 1024))} KB
														</span>
													</button>
												))}
											</div>
										</div>
									)}

									{library.media.length === 0 && library.driveImages.length === 0 && (
										<p className="py-6 text-center text-xs text-fg-muted">
											{cs ? "Zatím nemáte žádné nahrané obrázky." : "No images found yet."}
										</p>
									)}
								</div>
							)}
						</div>
					)}

					{tab === "ai" && aiAvailable && (
						<div className="space-y-4">
							<div>
								<label className="mb-1 block text-xs font-medium text-fg-muted">
									{cs ? "Popište obrázek, který má AI vygenerovat" : "Describe the image to generate"}
								</label>
								<textarea
									rows={3}
									value={aiPrompt}
									onChange={(e) => setAiPrompt(e.target.value)}
									placeholder={cs ? "Např. Minimalistická ilustrace horského údolí při východu slunce…" : "E.g. Minimalist illustration of a mountain valley at sunrise…"}
									className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
								/>
							</div>
							<div className="flex justify-end gap-2">
								<button
									type="button"
									disabled={busy || !aiPrompt.trim()}
									onClick={() => void handleAiGenerate()}
									className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
								>
									<Sparkles className="h-4 w-4" />
									{busy
										? cs
											? "Generuji…"
											: "Generating…"
										: aiPreview
											? cs
												? "Vygenerovat znovu"
												: "Regenerate"
											: cs
												? "Vygenerovat obrázek"
												: "Generate image"}
								</button>
							</div>
							{aiPreview && (
								<div className="space-y-3 rounded-2xl border border-line bg-surface-subtle p-3">
									{/* eslint-disable-next-line @next/next/no-img-element */}
									<img
										src={aiPreview.url}
										alt={aiPreview.alt}
										className="max-h-72 w-full rounded-xl object-contain"
									/>
									<div className="flex justify-end">
										<button
											type="button"
											onClick={() => finishPick(aiPreview)}
											className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700"
										>
											{cs ? "Vložit tento obrázek" : "Insert this image"}
										</button>
									</div>
								</div>
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
