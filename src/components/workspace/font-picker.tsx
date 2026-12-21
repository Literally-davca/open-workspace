"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Download, Plus, Search, Trash2, Upload, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Select } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import type { FontBankEntry, FontCategory, WorkspaceFontRecord } from "@/lib/workspace/fonts-shared";

const BUILTIN_FONTS: Array<{ id: string; label: string; shortLabel?: string; css: string; category: FontCategory }> = [
	// The closed picker shows the short label (the full one truncated to
	// "Sans-serif (Systémo…" at ribbon width); the dropdown and the
	// button title keep the full name.
	{ id: "sans", label: "Sans-serif (Systémové)", shortLabel: "Sans-serif", css: "var(--font-geist-sans), system-ui, -apple-system, sans-serif", category: "sans-serif" },
	{ id: "serif", label: "Serif (Georgia)", shortLabel: "Serif", css: 'Georgia, Cambria, "Times New Roman", serif', category: "serif" },
	{ id: "mono", label: "Monospace", css: "var(--font-geist-mono), ui-monospace, SFMono-Regular, monospace", category: "monospace" },
	{ id: "arial", label: "Arial", css: "Arial, Helvetica, sans-serif", category: "sans-serif" },
	{ id: "times", label: "Times New Roman", css: '"Times New Roman", Times, serif', category: "serif" },
	{ id: "courier", label: "Courier New", css: '"Courier New", Courier, monospace', category: "monospace" },
];

const FONT_STYLE_EL_ID = "ow-workspace-custom-fonts-css";

/** Ensures the dynamic @font-face stylesheet for the user's fonts (and optional docId) is injected. */
export function ensureWorkspaceFontsCssLoaded(docId?: string, revision = 0) {
	if (typeof document === "undefined") return;
	let link = document.getElementById(FONT_STYLE_EL_ID) as HTMLLinkElement | null;
	const href = `/api/workspace/fonts/css?${docId ? `docId=${encodeURIComponent(docId)}&` : ""}v=${revision}`;
	if (!link) {
		link = document.createElement("link");
		link.id = FONT_STYLE_EL_ID;
		link.rel = "stylesheet";
		document.head.appendChild(link);
	}
	if (link.getAttribute("href") !== href) {
		link.setAttribute("href", href);
	}
}

export function useWorkspaceFonts(docId?: string) {
	const [fonts, setFonts] = useState<WorkspaceFontRecord[]>([]);
	const [bank, setBank] = useState<FontBankEntry[]>([]);
	const [isAdmin, setIsAdmin] = useState(false);
	const [revision, setRevision] = useState(0);

	const reload = useCallback(async () => {
		try {
			const res = await authFetch("/api/workspace/fonts", { redirectOnUnauthorized: false });
			if (!res.ok) return;
			const data = (await res.json()) as {
				fonts?: WorkspaceFontRecord[];
				bank?: FontBankEntry[];
				isAdmin?: boolean;
			};
			setFonts(data.fonts ?? []);
			setBank(data.bank ?? []);
			setIsAdmin(Boolean(data.isAdmin));
			setRevision((r) => r + 1);
		} catch {
			// ignore when unauthenticated
		}
	}, []);

	useEffect(() => {
		void reload();
	}, [reload]);

	useEffect(() => {
		ensureWorkspaceFontsCssLoaded(docId, revision);
	}, [docId, revision]);

	return { fonts, bank, isAdmin, reload };
}

export function FontPicker({
	value,
	onChange,
	docId,
	disabled = false,
	className = "",
}: {
	value: string;
	onChange: (fontCss: string, fontRecord?: WorkspaceFontRecord) => void;
	docId?: string;
	disabled?: boolean;
	className?: string;
}) {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	const { fonts, bank, isAdmin, reload } = useWorkspaceFonts(docId);

	const [open, setOpen] = useState(false);
	const [managerOpen, setManagerOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const btnRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		if (!open) return;
		// Fixed positioning from the button rect: the picker sits inside
		// the ribbon's horizontal scroll panel, which would clip an
		// absolutely positioned dropdown.
		const rect = btnRef.current?.getBoundingClientRect();
		if (rect) {
			setPos({
				left: Math.max(8, Math.min(rect.left, window.innerWidth - 264)),
				top: rect.bottom + 4,
			});
		}
		const onDocClick = (e: MouseEvent) => {
			if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setOpen(false);
		};
		document.addEventListener("mousedown", onDocClick);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDocClick);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	const activeFont = useMemo(() => {
		const matchedCustom = fonts.find((f) => value.includes(f.family));
		if (matchedCustom) return { label: matchedCustom.family, shortLabel: matchedCustom.family };
		const matchedBuiltin = BUILTIN_FONTS.find((b) => b.css === value || b.id === value || value.toLowerCase().includes(b.label.toLowerCase()));
		if (matchedBuiltin) return { label: matchedBuiltin.label, shortLabel: matchedBuiltin.shortLabel ?? matchedBuiltin.label };
		const fallback = value.split(",")[0]?.replace(/['"]/g, "") || "Sans-serif";
		return { label: fallback, shortLabel: fallback };
	}, [fonts, value]);

	const q = query.trim().toLowerCase();
	const filteredCustom = fonts.filter((f) => !q || f.family.toLowerCase().includes(q));
	const filteredBuiltin = BUILTIN_FONTS.filter((b) => !q || b.label.toLowerCase().includes(q));

	return (
		<div ref={rootRef} data-ow-highlight="editor-font-picker" className={`relative inline-flex ${className}`}>
			<button
				ref={btnRef}
				type="button"
				disabled={disabled}
				onClick={() => setOpen((o) => !o)}
				aria-haspopup="listbox"
				aria-expanded={open}
				className="inline-flex h-7 w-[140px] max-w-full items-center justify-between gap-1.5 rounded-md border border-line bg-surface px-2 text-xs text-fg transition-colors hover:bg-surface-muted disabled:opacity-50"
				title={`${cs ? "Vybrat písmo" : "Select font"}: ${activeFont.label}`}
			>
				<span className="truncate" style={{ fontFamily: value }}>
					{activeFont.shortLabel}
				</span>
				<ChevronDown className={`h-3 w-3 shrink-0 text-fg-muted transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
			</button>

			{open && pos && (
				<div
					style={{ left: pos.left, top: pos.top }}
					className="ep-popover-in fixed z-[330] flex max-h-80 w-64 max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl"
				>
					<div className="border-b border-line p-2">
						<div className="flex items-center gap-1.5 rounded-lg border border-line bg-surface-subtle px-2 py-1">
							<Search className="h-3.5 w-3.5 text-fg-muted" />
							<input
								type="text"
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								placeholder={cs ? "Hledat písmo…" : "Search fonts…"}
								className="w-full bg-transparent text-xs text-fg outline-none"
								autoFocus
							/>
						</div>
					</div>
					<div className="flex-1 overflow-y-auto p-1">
						{filteredCustom.length > 0 && (
							<div className="mb-1">
								<p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
									{cs ? "Nainstalované a vlastní" : "Installed & custom"}
								</p>
								{filteredCustom.map((f) => {
									const css = `"${f.family}", ${f.category}`;
									const selected = value.includes(f.family);
									return (
										<button
											key={f.id}
											type="button"
											onClick={() => {
												onChange(css, f);
												setOpen(false);
											}}
											className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs hover:bg-surface-muted ${
												selected ? "bg-accent/10 font-semibold text-accent" : "text-fg"
											}`}
										>
											<span className="truncate" style={{ fontFamily: css }}>
												{f.family}
											</span>
											<span className="ml-2 flex items-center gap-1 text-[10px] text-fg-muted">
												{f.scope === "workspace" ? (cs ? "Firemní" : "Org") : null}
												{selected && <Check className="h-3 w-3 text-accent" />}
											</span>
										</button>
									);
								})}
							</div>
						)}

						<p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
							{cs ? "Základní písma" : "System fonts"}
						</p>
						{filteredBuiltin.map((b) => {
							const selected = value === b.css || value === b.id;
							return (
								<button
									key={b.id}
									type="button"
									onClick={() => {
										onChange(b.css);
										setOpen(false);
									}}
									className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs hover:bg-surface-muted ${
										selected ? "bg-accent/10 font-semibold text-accent" : "text-fg"
									}`}
								>
									<span className="truncate" style={{ fontFamily: b.css }}>
										{b.label}
									</span>
									{selected && <Check className="h-3 w-3 text-accent" />}
								</button>
							);
						})}
					</div>
					<div className="border-t border-line p-1.5">
						<button
							type="button"
							onClick={() => {
								setOpen(false);
								setManagerOpen(true);
							}}
							className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-surface-subtle px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted"
						>
							<Plus className="h-3.5 w-3.5" />
							{cs ? "Banka fontů & nahrát vlastní…" : "Font bank & upload custom…"}
						</button>
					</div>
				</div>
			)}

			<FontManagerModal
				open={managerOpen}
				onClose={() => setManagerOpen(false)}
				fonts={fonts}
				bank={bank}
				isAdmin={isAdmin}
				onChanged={reload}
				onPick={(font) => {
					onChange(`"${font.family}", ${font.category}`, font);
					setManagerOpen(false);
				}}
			/>
		</div>
	);
}

export function FontManagerModal({
	open,
	onClose,
	fonts,
	bank,
	isAdmin,
	onChanged,
	onPick,
}: {
	open: boolean;
	onClose: () => void;
	fonts: WorkspaceFontRecord[];
	bank: FontBankEntry[];
	isAdmin: boolean;
	onChanged: () => Promise<void>;
	onPick?: (font: WorkspaceFontRecord) => void;
}) {
	const { locale } = useLanguage();
	const cs = locale === "cs";

	const [tab, setTab] = useState<"bank" | "upload" | "installed">("bank");
	const [query, setQuery] = useState("");
	const [category, setCategory] = useState<string>("all");
	const [scope, setScope] = useState<"user" | "workspace">("user");
	const [busySlug, setBusySlug] = useState<string | null>(null);
	const [uploading, setUploading] = useState(false);
	const [familyName, setFamilyName] = useState("");
	const [uploadCategory, setUploadCategory] = useState<FontCategory>("sans-serif");
	const [error, setError] = useState<string | null>(null);
	const fileRef = useRef<HTMLInputElement | null>(null);

	if (!open) return null;

	const installedSlugs = new Set(fonts.map((f) => f.bankSlug).filter(Boolean));
	const filteredBank = bank.filter((b) => {
		if (category !== "all" && b.category !== category) return false;
		if (!query.trim()) return true;
		const q = query.toLowerCase();
		return b.family.toLowerCase().includes(q) || b.description.toLowerCase().includes(q);
	});

	const installFromBank = async (slug: string) => {
		setError(null);
		setBusySlug(slug);
		try {
			const res = await authFetch("/api/workspace/fonts", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode: "bank", slug, scope }),
			});
			const data = (await res.json().catch(() => ({}))) as { font?: WorkspaceFontRecord; error?: string };
			if (!res.ok || !data.font) {
				throw new Error(data.error || (cs ? "Instalace fontu selhala." : "Font install failed."));
			}
			await onChanged();
			if (onPick) onPick(data.font);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Error");
		} finally {
			setBusySlug(null);
		}
	};

	const uploadFont = async (file: File) => {
		setError(null);
		setUploading(true);
		try {
			const fd = new FormData();
			fd.append("file", file);
			fd.append("family", familyName.trim() || file.name.replace(/\.[^.]+$/, ""));
			fd.append("category", uploadCategory);
			fd.append("scope", scope);
			const res = await authFetch("/api/workspace/fonts", { method: "POST", body: fd });
			const data = (await res.json().catch(() => ({}))) as { font?: WorkspaceFontRecord; error?: string };
			if (!res.ok || !data.font) {
				throw new Error(data.error || (cs ? "Nahrání fontu selhalo." : "Font upload failed."));
			}
			setFamilyName("");
			await onChanged();
			if (onPick) onPick(data.font);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Error");
		} finally {
			setUploading(false);
		}
	};

	const deleteFont = async (id: string) => {
		setError(null);
		const res = await authFetch(`/api/workspace/fonts/${encodeURIComponent(id)}`, { method: "DELETE" });
		if (res.ok) await onChanged();
	};

	return (
		<div
			className="fixed inset-0 z-[370] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div
				className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
				role="dialog"
				aria-modal="true"
			>
				<div className="flex items-center justify-between border-b border-line px-5 py-3.5">
					<div>
						<h2 className="text-base font-semibold text-fg">
							{cs ? "Správa a banka fontů" : "Font Manager & Font Bank"}
						</h2>
						<p className="text-xs text-fg-muted">
							{cs
								? "Nainstalované fonty se ukládají lokálně do OW (fungují offline, při sdílení i v PDF)."
								: "Installed fonts are self-hosted in OW (works offline, in shares, and in PDF export)."}
						</p>
					</div>
					<button type="button" onClick={onClose} aria-label={cs ? "Zavřít" : "Close"} title={cs ? "Zavřít" : "Close"} className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-muted">
						<X className="h-4 w-4" />
					</button>
				</div>

				<div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-subtle px-5 py-2">
					<div className="flex gap-1">
						{([
							["bank", cs ? "Banka fontů" : "Font Bank"],
							["upload", cs ? "Nahrát vlastní" : "Upload Custom"],
							["installed", `${cs ? "Nainstalované" : "Installed"} (${fonts.length})`],
						] as const).map(([id, label]) => (
							<button
								key={id}
								type="button"
								onClick={() => setTab(id)}
								className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
									tab === id ? "bg-accent text-white" : "text-fg-muted hover:bg-surface hover:text-fg"
								}`}
							>
								{label}
							</button>
						))}
					</div>

					{isAdmin && tab !== "installed" && (
						<div className="inline-flex items-center rounded-lg border border-line bg-surface p-0.5 text-[11px]">
							<button
								type="button"
								onClick={() => setScope("user")}
								className={`rounded-md px-2 py-1 ${scope === "user" ? "bg-accent text-white" : "text-fg-muted"}`}
							>
								{cs ? "Jen pro mě" : "Personal"}
							</button>
							<button
								type="button"
								onClick={() => setScope("workspace")}
								className={`rounded-md px-2 py-1 ${scope === "workspace" ? "bg-accent text-white" : "text-fg-muted"}`}
							>
								{cs ? "Celý workspace" : "Workspace"}
							</button>
						</div>
					)}
				</div>

				<div className="flex-1 overflow-y-auto p-5">
					{error && (
						<div className="mb-3 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
							{error}
						</div>
					)}

					{tab === "bank" && (
						<div className="space-y-3">
							<div className="flex flex-wrap gap-2">
								<input
									type="text"
									value={query}
									onChange={(e) => setQuery(e.target.value)}
									placeholder={cs ? "Hledat v bance fontů…" : "Search font bank…"}
									className="min-w-[180px] flex-1 rounded-xl border border-line bg-surface px-3 py-1.5 text-sm text-fg outline-none focus:border-accent"
								/>
								<Select
									value={category}
									onChange={(e) => setCategory(e.target.value)}
									containerClassName="rounded-xl px-3" className="py-1.5 text-xs"
								>
									<option value="all">{cs ? "Všechny kategorie" : "All categories"}</option>
									<option value="sans-serif">Sans-serif</option>
									<option value="serif">Serif</option>
									<option value="monospace">Monospace</option>
									<option value="display">Display</option>
									<option value="handwriting">Handwriting</option>
								</Select>
							</div>

							<div className="divide-y divide-line rounded-xl border border-line">
								{filteredBank.map((item) => {
									const isInstalled = installedSlugs.has(item.slug);
									const isBusy = busySlug === item.slug;
									return (
										<div key={item.slug} className="flex items-center justify-between gap-3 px-4 py-3">
											<div className="min-w-0">
												<div className="flex items-center gap-2">
													<span className="text-sm font-semibold text-fg">{item.family}</span>
													<span className="rounded-full bg-surface-subtle px-2 py-0.5 text-[10px] text-fg-muted">
														{item.category}
													</span>
												</div>
												<p className="mt-0.5 text-xs text-fg-muted">{item.description}</p>
											</div>
											<button
												type="button"
												disabled={isBusy}
												onClick={() => void installFromBank(item.slug)}
												className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition ${
													isInstalled
														? "border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
														: "bg-accent text-white hover:opacity-90"
												}`}
											>
												{isInstalled ? <Check className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
												{isBusy
													? cs
														? "Instaluji…"
														: "Installing…"
													: isInstalled
														? cs
															? "Nainstalováno"
															: "Installed"
														: cs
															? "Instalovat"
															: "Install"}
											</button>
										</div>
									);
								})}
							</div>
						</div>
					)}

					{tab === "upload" && (
						<div className="space-y-4">
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<div>
									<label className="mb-1 block text-xs font-medium text-fg-muted">
										{cs ? "Název písma (volitelné — jinak ze souboru)" : "Font family name (optional)"}
									</label>
									<input
										type="text"
										value={familyName}
										onChange={(e) => setFamilyName(e.target.value)}
										placeholder="Např. Moje Firemní Písmo"
										className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
									/>
								</div>
								<div>
									<label className="mb-1 block text-xs font-medium text-fg-muted">
										{cs ? "Kategorie" : "Category"}
									</label>
									<Select
										value={uploadCategory}
										onChange={(e) => setUploadCategory(e.target.value as FontCategory)}
										containerClassName="flex w-full rounded-xl px-3" className="py-2 text-sm"
									>
										<option value="sans-serif">Sans-serif</option>
										<option value="serif">Serif</option>
										<option value="monospace">Monospace</option>
										<option value="display">Display</option>
										<option value="handwriting">Handwriting</option>
									</Select>
								</div>
							</div>

							<div
								onClick={() => fileRef.current?.click()}
								className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-line bg-surface-subtle px-6 py-10 text-center hover:border-accent/60"
							>
								<Upload className="mb-2 h-7 w-7 text-fg-muted" />
								<p className="text-sm font-medium text-fg">
									{uploading
										? cs
											? "Nahrávám font…"
											: "Uploading font…"
										: cs
											? "Klikněte pro výběr souboru písma (.woff2, .woff, .ttf, .otf)"
											: "Click to choose a font file (.woff2, .woff, .ttf, .otf)"}
								</p>
								<p className="mt-1 text-xs text-fg-muted">Max 10 MB</p>
								<input
									ref={fileRef}
									type="file"
									accept=".woff2,.woff,.ttf,.otf"
									className="hidden"
									onChange={(e) => {
										const file = e.target.files?.[0];
										e.target.value = "";
										if (file) void uploadFont(file);
									}}
								/>
							</div>
						</div>
					)}

					{tab === "installed" && (
						<div className="divide-y divide-line rounded-xl border border-line">
							{fonts.length === 0 ? (
								<p className="py-8 text-center text-xs text-fg-muted">
									{cs ? "Zatím nemáte nainstalované žádné vlastní fonty." : "No custom fonts installed yet."}
								</p>
							) : (
								fonts.map((f) => (
									<div key={f.id} className="flex items-center justify-between gap-3 px-4 py-3">
										<div>
											<p className="text-sm font-semibold text-fg" style={{ fontFamily: `"${f.family}", ${f.category}` }}>
												{f.family}
											</p>
											<p className="text-xs text-fg-muted">
												{f.scope === "workspace" ? (cs ? "Firemní (workspace)" : "Workspace") : cs ? "Osobní" : "Personal"} · {f.category} · {f.variants.length} {cs ? "variant" : "variants"}
											</p>
										</div>
										<div className="flex items-center gap-2">
											{onPick && (
												<button
													type="button"
													onClick={() => onPick(f)}
													className="rounded-lg border border-line px-2.5 py-1 text-xs font-medium text-fg hover:bg-surface-muted"
												>
													{cs ? "Použít" : "Use"}
												</button>
											)}
											{(f.scope === "user" || isAdmin) && (
												<button
													type="button"
													onClick={() => void deleteFont(f.id)}
													className="rounded-lg p-1.5 text-fg-muted hover:bg-red-500/10 hover:text-red-600"
													title={cs ? "Odstranit font" : "Delete font"}
												>
													<Trash2 className="h-3.5 w-3.5" />
												</button>
											)}
										</div>
									</div>
								))
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
