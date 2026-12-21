"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Save, Sparkles, Trash2, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Checkbox, Select } from "@/design-system";
import { FontPicker } from "@/components/workspace/font-picker";
import { authFetch } from "@/lib/auth/client";
import {
	DEFAULT_DOCUMENT_TYPOGRAPHY_STYLES,
	type DocumentTypographyStyles,
	type TextStyleSpec,
} from "@/lib/workspace/fonts-shared";

type StyleKey = "normal" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6";

type HeadingPresetItem = {
	id: string;
	name: string;
	isDefault: boolean;
	styles: DocumentTypographyStyles;
};

const STYLE_KEYS: Array<{ key: StyleKey; labelCs: string; labelEn: string }> = [
	{ key: "normal", labelCs: "Normální text", labelEn: "Normal text" },
	{ key: "h1", labelCs: "Nadpis 1", labelEn: "Heading 1" },
	{ key: "h2", labelCs: "Nadpis 2", labelEn: "Heading 2" },
	{ key: "h3", labelCs: "Nadpis 3", labelEn: "Heading 3" },
	{ key: "h4", labelCs: "Nadpis 4", labelEn: "Heading 4" },
	{ key: "h5", labelCs: "Nadpis 5", labelEn: "Heading 5" },
	{ key: "h6", labelCs: "Nadpis 6", labelEn: "Heading 6" },
];

export function HeadingsConfiguratorModal({
	open,
	onClose,
	styles,
	onChange,
	onUpdateFromSelection,
	docId,
}: {
	open: boolean;
	onClose: () => void;
	styles: DocumentTypographyStyles;
	onChange: (next: DocumentTypographyStyles) => void;
	/** Extracts formatting from current editor selection and applies it to the given style key. */
	onUpdateFromSelection?: (key: StyleKey) => void;
	docId?: string;
}) {
	const { locale } = useLanguage();
	const cs = locale === "cs";

	const [activeKey, setActiveKey] = useState<StyleKey>("h1");
	const [presets, setPresets] = useState<HeadingPresetItem[]>([]);
	const [presetName, setPresetName] = useState("");
	const [saveAsDefault, setSaveAsDefault] = useState(false);
	const [savingPreset, setSavingPreset] = useState(false);

	const loadPresets = useCallback(async () => {
		try {
			const res = await authFetch("/api/workspace/heading-presets", { redirectOnUnauthorized: false });
			if (res.ok) {
				const data = (await res.json()) as { presets?: HeadingPresetItem[] };
				setPresets(data.presets ?? []);
			}
		} catch {
			// ignore
		}
	}, []);

	useEffect(() => {
		if (open) void loadPresets();
	}, [open, loadPresets]);

	if (!open) return null;

	const current: TextStyleSpec = styles[activeKey] ?? DEFAULT_DOCUMENT_TYPOGRAPHY_STYLES[activeKey];

	const patchSpec = (patch: Partial<TextStyleSpec>) => {
		onChange({
			...styles,
			[activeKey]: { ...current, ...patch },
		});
	};

	const savePreset = async () => {
		const name = presetName.trim();
		if (!name) return;
		setSavingPreset(true);
		try {
			const res = await authFetch("/api/workspace/heading-presets", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name, isDefault: saveAsDefault, styles }),
			});
			if (res.ok) {
				setPresetName("");
				setSaveAsDefault(false);
				await loadPresets();
			}
		} finally {
			setSavingPreset(false);
		}
	};

	const deletePreset = async (id: string) => {
		const res = await authFetch(`/api/workspace/heading-presets?id=${encodeURIComponent(id)}`, { method: "DELETE" });
		if (res.ok) await loadPresets();
	};

	return (
		<div
			className="fixed inset-0 z-[365] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div
				className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
				role="dialog"
				aria-modal="true"
			>
				<div className="flex items-center justify-between border-b border-line px-5 py-3.5">
					<div>
						<h2 className="text-base font-semibold text-fg">
							{cs ? "Konfigurátor stylů a nadpisů" : "Headings & Typography Configurator"}
						</h2>
						<p className="text-xs text-fg-muted">
							{cs
								? "Upravte vzhled nadpisů ručně nebo převezměte styl z vybraného textu."
								: "Customize heading styles or capture formatting from selected text."}
						</p>
					</div>
					<button type="button" onClick={onClose} aria-label={cs ? "Zavřít" : "Close"} title={cs ? "Zavřít" : "Close"} className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-muted">
						<X className="h-4 w-4" />
					</button>
				</div>

				<div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-line overflow-y-auto md:grid-cols-[200px_1fr] md:divide-x md:divide-y-0">
					{/* Left list of styles */}
					<div className="space-y-1 bg-surface-subtle p-3">
						{STYLE_KEYS.map((item) => {
							const spec = styles[item.key];
							const active = activeKey === item.key;
							return (
								<button
									key={item.key}
									type="button"
									onClick={() => setActiveKey(item.key)}
									className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition ${
										active ? "bg-accent text-white" : "text-fg hover:bg-surface"
									}`}
								>
									<span className="truncate text-xs font-medium">{cs ? item.labelCs : item.labelEn}</span>
									<span className={`text-[10px] ${active ? "text-white/80" : "text-fg-muted"}`}>
										{spec.fontSizePx}px
									</span>
								</button>
							);
						})}

						<div className="pt-3">
							<button
								type="button"
								onClick={() => onChange(DEFAULT_DOCUMENT_TYPOGRAPHY_STYLES)}
								className="w-full rounded-lg border border-line px-2.5 py-1.5 text-xs text-fg-muted hover:bg-surface hover:text-fg"
							>
								{cs ? "Obnovit výchozí" : "Reset defaults"}
							</button>
						</div>
					</div>

					{/* Right editor + preview + presets */}
					<div className="space-y-5 p-5">
						{/* Live preview */}
						<div className="rounded-xl border border-line bg-surface-subtle p-4">
							<div className="mb-2 flex items-center justify-between">
								<span className="text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
									{cs ? "Živý náhled" : "Live preview"}
								</span>
								{onUpdateFromSelection && (
									<button
										type="button"
										onClick={() => onUpdateFromSelection(activeKey)}
										className="inline-flex items-center gap-1 rounded-lg bg-accent/10 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/20"
									>
										<Sparkles className="h-3.5 w-3.5" />
										{cs ? "Aktualizovat podle výběru" : "Match selection"}
									</button>
								)}
							</div>
							<div
								style={{
									fontFamily: current.fontFamily,
									fontSize: `${current.fontSizePx}px`,
									fontWeight: current.fontWeight,
									fontStyle: current.italic ? "italic" : "normal",
									textDecoration: current.underline ? "underline" : "none",
									textTransform: current.uppercase ? "uppercase" : "none",
									color: current.color || undefined,
									lineHeight: current.lineHeight,
								}}
								className="truncate text-fg"
							>
								{cs ? "Ukázkový nadpis — Příliš žluťoučký kůň" : "Sample Heading — The quick brown fox"}
							</div>
						</div>

						{/* Controls */}
						<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
							<div className="col-span-2 sm:col-span-1">
								<label className="mb-1 block text-xs font-medium text-fg-muted">
									{cs ? "Písmo" : "Font"}
								</label>
								<FontPicker
									value={current.fontFamily || "var(--font-geist-sans), system-ui, sans-serif"}
									onChange={(css) => patchSpec({ fontFamily: css })}
									docId={docId}
									className="w-full"
								/>
							</div>

							<div>
								<label className="mb-1 block text-xs font-medium text-fg-muted">
									{cs ? "Velikost (px)" : "Size (px)"}
								</label>
								<input
									type="number"
									min={9}
									max={96}
									value={current.fontSizePx}
									onChange={(e) => patchSpec({ fontSizePx: Number(e.target.value) || 15 })}
									className="w-full rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-fg"
								/>
							</div>

							<div>
								<label className="mb-1 block text-xs font-medium text-fg-muted">
									{cs ? "Tloušťka" : "Weight"}
								</label>
								<Select
									value={current.fontWeight}
									onChange={(e) => patchSpec({ fontWeight: Number(e.target.value) })}
									containerClassName="flex w-full px-2.5"
									className="py-1 text-xs"
								>
									<option value={400}>400 (Regular)</option>
									<option value={500}>500 (Medium)</option>
									<option value={600}>600 (Semibold)</option>
									<option value={700}>700 (Bold)</option>
									<option value={800}>800 (ExtraBold)</option>
								</Select>
							</div>

							<div>
								<label className="mb-1 block text-xs font-medium text-fg-muted">
									{cs ? "Barva" : "Color"}
								</label>
								<div className="flex items-center gap-1.5">
									<input
										type="color"
										value={current.color || "#111827"}
										onChange={(e) => patchSpec({ color: e.target.value })}
										className="h-7 w-9 cursor-pointer rounded border border-line bg-transparent"
									/>
									{current.color && (
										<button
											type="button"
											onClick={() => patchSpec({ color: undefined })}
											className="text-[11px] text-fg-muted hover:text-fg"
										>
											{cs ? "Reset" : "Reset"}
										</button>
									)}
								</div>
							</div>

							<div>
								<label className="mb-1 block text-xs font-medium text-fg-muted">
									{cs ? "Řádkování" : "Line height"}
								</label>
								<input
									type="number"
									step={0.05}
									min={1}
									max={3}
									value={current.lineHeight}
									onChange={(e) => patchSpec({ lineHeight: Number(e.target.value) || 1.4 })}
									className="w-full rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-fg"
								/>
							</div>

							<div>
								<label className="mb-1 block text-xs font-medium text-fg-muted">
									{cs ? "Mezera před / za (px)" : "Spacing top / bottom"}
								</label>
								<div className="flex gap-1.5">
									<input
										type="number"
										min={0}
										max={120}
										value={current.marginTopPx}
										onChange={(e) => patchSpec({ marginTopPx: Number(e.target.value) || 0 })}
										className="w-1/2 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-fg"
									/>
									<input
										type="number"
										min={0}
										max={120}
										value={current.marginBottomPx}
										onChange={(e) => patchSpec({ marginBottomPx: Number(e.target.value) || 0 })}
										className="w-1/2 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-fg"
									/>
								</div>
							</div>
						</div>

						<div className="flex flex-wrap gap-2">
							{([
								["italic", cs ? "Kurzíva" : "Italic"],
								["underline", cs ? "Podtrženo" : "Underline"],
								["uppercase", cs ? "VELKÁ PÍSMENA" : "UPPERCASE"],
							] as const).map(([flag, label]) => (
								<button
									key={flag}
									type="button"
									onClick={() => patchSpec({ [flag]: !current[flag] })}
									className={`rounded-lg border px-3 py-1 text-xs font-medium transition ${
										current[flag]
											? "border-accent bg-accent/15 text-accent"
											: "border-line text-fg-muted hover:text-fg"
									}`}
								>
									{label}
								</button>
							))}
						</div>

						{/* Saved presets */}
						<div className="space-y-2 border-t border-line pt-4">
							<h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
								{cs ? "Uložené sady stylů (presety)" : "Saved style presets"}
							</h3>
							<div className="flex flex-wrap items-center gap-2">
								<input
									type="text"
									value={presetName}
									onChange={(e) => setPresetName(e.target.value)}
									placeholder={cs ? "Název nového presetu…" : "New preset name…"}
									className="min-w-[160px] flex-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-fg"
								/>
								<label className="flex items-center gap-1.5 text-xs text-fg-muted">
									<Checkbox
										checked={saveAsDefault}
										onChange={(e) => setSaveAsDefault(e.target.checked)}
									/>
									{cs ? "Výchozí pro nové dokumenty" : "Default for new docs"}
								</label>
								<button
									type="button"
									disabled={savingPreset || !presetName.trim()}
									onClick={() => void savePreset()}
									className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
								>
									<Save className="h-3.5 w-3.5" />
									{cs ? "Uložit preset" : "Save preset"}
								</button>
							</div>
							{presets.length > 0 && (
								<div className="flex flex-wrap gap-2 pt-1">
									{presets.map((p) => (
										<div
											key={p.id}
											className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-subtle px-3 py-1 text-xs"
										>
											<button
												type="button"
												onClick={() => onChange(p.styles)}
												className="font-medium text-fg hover:text-accent"
											>
												{p.name}
												{p.isDefault && <Check className="ml-1 inline h-3 w-3 text-emerald-600" />}
											</button>
											<button
												type="button"
												onClick={() => void deletePreset(p.id)}
												className="text-fg-muted hover:text-red-600"
												aria-label="Delete preset"
											>
												<Trash2 className="h-3 w-3" />
											</button>
										</div>
									))}
								</div>
							)}
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
