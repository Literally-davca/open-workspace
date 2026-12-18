"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Printer, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Checkbox, Select } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import { regionalLocale } from "@/lib/i18n/regional-locale";
import {
	buildChartSvg,
	extractLinkedChartRefs,
	replaceLinkedChartPlaceholders,
	type LinkedChartRef,
} from "@/lib/workspace/linked-chart";
import {
	buildPrintDocument,
	defaultPrintSettings,
	escapePrintHtml,
	pageSizeMm,
	resolvePrintPages,
	type PrintMargins,
	type PrintPage,
	type PrintPaper,
	type PrintRangeMode,
	type PrintSettings,
} from "@/lib/workspace/print";
import type { ChartData, SheetChart } from "@/lib/workspace/sheets-charts";

export type PrintKind = "docs" | "sheets" | "slides";

const ACCENT_BUTTON: Record<PrintKind, string> = {
	docs: "bg-blue-600 text-white hover:bg-blue-700",
	sheets: "bg-emerald-600 text-white hover:bg-emerald-700",
	slides: "bg-amber-400 text-amber-950 hover:bg-amber-300",
};

const ACCENT_CHECKBOX: Record<PrintKind, string> = {
	docs: "checked:bg-blue-600 focus-visible:ring-blue-600",
	sheets: "checked:bg-emerald-600 focus-visible:ring-emerald-600",
	slides: "checked:bg-amber-500 focus-visible:ring-amber-500",
};

function chartKey(ref: LinkedChartRef, locale: string): string {
	return `${locale}:${ref.sourceFileId}/${ref.chartId}`;
}

/** Ctrl/Cmd+P opens the in-app print dialog instead of the raw page print. */
export function usePrintShortcut(onOpen: () => void) {
	const openRef = useRef(onOpen);
	openRef.current = onOpen;
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "p") {
				e.preventDefault();
				openRef.current();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
}

function loadSettings(kind: PrintKind): PrintSettings {
	const defaults = defaultPrintSettings(kind);
	try {
		const raw = localStorage.getItem(`ep-print-settings-${kind}`);
		if (!raw) return defaults;
		const parsed = JSON.parse(raw) as Partial<PrintSettings>;
		// Range text/mode are per-print choices, not sticky preferences.
		return { ...defaults, ...parsed, rangeMode: "all", rangeText: "" };
	} catch {
		return defaults;
	}
}

function Segmented<T extends string>({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: T;
	options: { value: T; label: string }[];
	onChange: (value: T) => void;
}) {
	return (
		<div>
			<p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">{label}</p>
			<div className="flex flex-wrap gap-1" role="radiogroup" aria-label={label}>
				{options.map((option) => (
					<button
						key={option.value}
						type="button"
						role="radio"
						aria-checked={value === option.value}
						onClick={() => onChange(option.value)}
						className={`whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
							value === option.value
								? "border-transparent bg-surface-muted text-fg ring-1 ring-[var(--ep-border-strong)]"
								: "border-line text-fg-body hover:bg-surface-muted"
						}`}
					>
						{option.label}
					</button>
				))}
			</div>
		</div>
	);
}

/**
 * Print dialog with a live preview for Docs/Sheets/Slides.
 *
 * The editor supplies `buildPages`, which re-chunks its content whenever
 * orientation/paper/margins change (Docs flow, Sheets row/column blocks);
 * the preview iframe renders the exact document that gets printed.
 * When `hasSelection` is set, buildPages appends the selection as one
 * extra final page that only the "selection" range prints.
 */
export function EditorPrintDialog({
	open,
	onClose,
	kind,
	title,
	buildPages,
	currentIndex = 0,
	currentLabel,
	hasSelection = false,
	initialSettings,
}: {
	open: boolean;
	onClose: () => void;
	kind: PrintKind;
	title: string;
	buildPages: (settings: PrintSettings) => PrintPage[];
	currentIndex?: number;
	currentLabel?: string;
	hasSelection?: boolean;
	/** Preset applied over the remembered settings on open (ribbon Page Layout). */
	initialSettings?: Partial<PrintSettings>;
}) {
	const { t, locale } = useLanguage();
	const [settings, setSettings] = useState<PrintSettings>(() => defaultPrintSettings(kind));
	const [previewWidth, setPreviewWidth] = useState(0);
	const previewRef = useRef<HTMLDivElement | null>(null);
	const frameRef = useRef<HTMLIFrameElement | null>(null);
	const buildRef = useRef(buildPages);
	buildRef.current = buildPages;

	const initialSettingsRef = useRef(initialSettings);
	initialSettingsRef.current = initialSettings;
	useEffect(() => {
		if (open) setSettings({ ...loadSettings(kind), ...initialSettingsRef.current });
	}, [open, kind]);

	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, onClose]);

	useEffect(() => {
		const node = previewRef.current;
		if (!open || !node) return;
		const observer = new ResizeObserver(() => setPreviewWidth(node.clientWidth));
		observer.observe(node);
		setPreviewWidth(node.clientWidth);
		return () => observer.disconnect();
	}, [open]);

	const update = (patch: Partial<PrintSettings>) => {
		setSettings((current) => {
			const next = { ...current, ...patch };
			try {
				localStorage.setItem(`ep-print-settings-${kind}`, JSON.stringify(next));
			} catch {
				// Best-effort preference storage.
			}
			return next;
		});
	};

	const { orientation, paper, margins, marginMm } = settings;
	const pages = useMemo(
		() => (open ? buildRef.current({ ...settings }) : []),
		// Re-chunk only when the page geometry changes; range/header/footer
		// edits reuse the same pages.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[open, orientation, paper, margins, marginMm],
	);

	// Linked charts arrive in the page HTML as placeholders carrying only
	// the reference; resolve each one through the same chart API the live
	// view uses and swap in the rendered SVG, so the preview (and the
	// printout, which is the same document) shows the actual chart.
	// A failed/forbidden fetch keeps the placeholder, like the live view.
	const chartRefs = useMemo(
		() => extractLinkedChartRefs(pages.map((page) => page.html).join("\n")),
		[pages],
	);
	const [chartSvgs, setChartSvgs] = useState<Record<string, string | null>>({});
	const requestedChartsRef = useRef(new Set<string>());
	useEffect(() => {
		if (!open) return;
		for (const ref of chartRefs) {
			const key = chartKey(ref, locale);
			if (requestedChartsRef.current.has(key)) continue;
			requestedChartsRef.current.add(key);
			void (async () => {
				let svg: string | null = null;
				try {
					const res = await authFetch(
						`/api/workspace/files/${encodeURIComponent(ref.sourceFileId)}/chart?chartId=${encodeURIComponent(ref.chartId)}`,
					);
					if (res.ok) {
						const body = (await res.json().catch(() => null)) as
							| { chart: SheetChart; data: ChartData }
							| null;
						if (body?.chart && body?.data) {
							svg = buildChartSvg(body.chart, body.data, {
								locale: regionalLocale(locale),
								untitledLabel: t("sheets.chartUntitled"),
								noDataLabel: t("sheets.chartNoData"),
							});
						}
					}
				} catch {
					svg = null;
				}
				setChartSvgs((current) => ({ ...current, [key]: svg }));
			})();
		}
	}, [open, chartRefs, locale, t]);
	const chartsPending = chartRefs.some((ref) => !(chartKey(ref, locale) in chartSvgs));

	const regularTotal = hasSelection ? Math.max(pages.length - 1, 0) : pages.length;
	const markedCurrent = pages.findIndex((page) => page.current);
	const selectedIndexes = useMemo(
		() =>
			resolvePrintPages(
				settings,
				settings.rangeMode === "selection" ? pages.length : regularTotal,
				markedCurrent >= 0 ? markedCurrent : currentIndex,
				hasSelection,
			),
		[settings, pages.length, regularTotal, currentIndex, markedCurrent, hasSelection],
	);
	const selectedPages = (selectedIndexes ?? []).map((index) => pages[index]!).filter(Boolean);

	const dateLabel = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale === "cs" ? "cs-CZ" : locale, {
		dateStyle: "medium",
	}).format(new Date());
	const printHtml = useMemo(
		() => {
			if (!open) return "";
			const resolvedPages = selectedPages.map((page) => ({
				...page,
				html: replaceLinkedChartPlaceholders(page.html, (ref) => {
					const key = chartKey(ref, locale);
					if (!(key in chartSvgs)) {
						// Still resolving: a quiet placeholder box, and the
						// Print button stays disabled until the chart lands.
						const label = ref.title || t("sheets.chartUntitled");
						return `<div class="ep-print-linked-chart ep-print-linked-chart-loading"><p><strong>${escapePrintHtml(label)}</strong></p><p>${escapePrintHtml(t("workspace.linkedChart.loading"))}</p></div>`;
					}
					const svg = chartSvgs[key];
					return svg ? `<figure class="ep-print-linked-chart">${svg}</figure>` : null;
				}),
			}));
			return buildPrintDocument({ title, pages: resolvedPages, settings, dateLabel });
		},
		// selectedPages is derived from pages+settings; dateLabel is stable per render day.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[open, title, pages, settings, chartSvgs, locale, t],
	);

	if (!open) return null;

	const { width: widthMm, height: heightMm } = pageSizeMm(settings);
	const pageWidthPx = (widthMm * 96) / 25.4;
	const pageHeightPx = (heightMm * 96) / 25.4;
	const scale = previewWidth > 0 ? Math.min(1, (previewWidth - 24) / pageWidthPx) : 0.5;
	const frameHeight = Math.max(selectedPages.length, 1) * (pageHeightPx + 16);

	const rangeOptions: { value: PrintRangeMode; label: string }[] = [
		{ value: "all", label: t("workspace.print.rangeAll") },
		{ value: "current", label: t("workspace.print.rangeCurrent") },
		{ value: "custom", label: t("workspace.print.rangeCustom") },
		...(hasSelection ? [{ value: "selection" as const, label: t("workspace.print.rangeSelection") }] : []),
	];

	const inputClass =
		"w-full rounded-lg border border-line bg-surface-subtle px-3 py-1.5 text-xs text-fg outline-none transition-colors focus:border-blue-500 disabled:opacity-40";

	return (
		<div
			className="ep-no-print fixed inset-0 z-[320] flex items-center justify-center bg-black/45 p-2 backdrop-blur-[1px] sm:p-4"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div
				role="dialog"
				aria-modal="true"
				aria-label={t("workspace.print.preview")}
				className="ep-palette-in flex h-full max-h-[calc(100dvh-1rem)] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl sm:max-h-[calc(100dvh-2rem)] lg:flex-row"
			>
				{/* Preview */}
				<div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-muted">
					<div className="flex items-center justify-between gap-2 px-4 py-2.5">
						<h2 className="min-w-0 truncate text-sm font-semibold text-fg">
							{t("workspace.print.preview")} · {title}
						</h2>
						<span className="shrink-0 text-xs text-fg-muted" aria-live="polite">
							{t("workspace.print.pagesCount", { selected: selectedPages.length, total: regularTotal })}
						</span>
					</div>
					<div ref={previewRef} className="min-h-[38dvh] flex-1 overflow-auto px-3 pb-3 lg:min-h-0">
						<div
							className="mx-auto"
							style={{ width: pageWidthPx * scale, height: frameHeight * scale }}
						>
							<iframe
								ref={frameRef}
								title={t("workspace.print.preview")}
								srcDoc={printHtml}
								className="origin-top-left border-0 bg-transparent"
								style={{
									width: pageWidthPx,
									height: frameHeight,
									transform: `scale(${scale})`,
								}}
							/>
						</div>
					</div>
				</div>

				{/* Settings */}
				<div className="flex max-h-[52dvh] w-full shrink-0 flex-col border-t border-line lg:max-h-none lg:w-80 lg:border-l lg:border-t-0">
					<div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
						<div>
							<Segmented
								label={t("workspace.print.range")}
								value={settings.rangeMode}
								options={rangeOptions}
								onChange={(rangeMode) => update({ rangeMode })}
							/>
							{settings.rangeMode === "current" && currentLabel && (
								<p className="mt-1.5 text-xs text-fg-muted">
									{t("workspace.print.currentLabel", { label: currentLabel })}
								</p>
							)}
							{settings.rangeMode === "custom" && (
								<div className="mt-2">
									<input
										value={settings.rangeText}
										onChange={(e) => update({ rangeText: e.target.value })}
										placeholder={t("workspace.print.rangeHint")}
										aria-label={t("workspace.print.rangeCustom")}
										aria-invalid={selectedIndexes === null}
										className={inputClass}
									/>
									{selectedIndexes === null && (
										<p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
											{t("workspace.print.rangeInvalid")}
										</p>
									)}
								</div>
							)}
						</div>

						<Segmented
							label={t("workspace.print.orientation")}
							value={settings.orientation}
							options={[
								{ value: "portrait", label: t("workspace.print.portrait") },
								{ value: "landscape", label: t("workspace.print.landscape") },
							]}
							onChange={(orientation) => update({ orientation })}
						/>

						<div className="grid grid-cols-2 gap-3">
							<label className="block">
								<span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-fg-muted">
									{t("workspace.print.paper")}
								</span>
								<Select
									aria-label={t("workspace.print.paper")}
									value={settings.paper}
									onChange={(e) => update({ paper: e.target.value as PrintPaper })}
									containerClassName="w-full border-line bg-surface-subtle transition-colors hover:bg-surface-muted focus-within:border-blue-500"
									className="py-1.5 text-xs font-medium text-fg"
								>
									<option value="a4">A4</option>
									<option value="a5">A5</option>
									<option value="letter">Letter</option>
								</Select>
							</label>
							<label className="block">
								<span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-fg-muted">
									{t("workspace.print.margins")}
								</span>
								<Select
									aria-label={t("workspace.print.margins")}
									value={settings.margins}
									onChange={(e) => update({ margins: e.target.value as PrintMargins })}
									containerClassName="w-full border-line bg-surface-subtle transition-colors hover:bg-surface-muted focus-within:border-blue-500"
									className="py-1.5 text-xs font-medium text-fg"
								>
									<option value="none">{t("workspace.print.marginsNone")}</option>
									<option value="narrow">{t("workspace.print.marginsNarrow")}</option>
									<option value="normal">{t("workspace.print.marginsNormal")}</option>
									<option value="wide">{t("workspace.print.marginsWide")}</option>
									<option value="custom">{t("workspace.print.marginsCustom")}</option>
								</Select>
							</label>
						</div>
						{settings.margins === "custom" && (
							<label className="flex items-center gap-2 text-xs text-fg-body">
								<input
									type="number"
									min={0}
									max={50}
									step={1}
									value={settings.marginMm}
									onChange={(e) => update({ marginMm: Number(e.target.value) })}
									aria-label={t("workspace.print.marginsCustom")}
									className="w-20 rounded-lg border border-line bg-surface-subtle px-2 py-1.5 text-xs text-fg outline-none focus:border-blue-500"
								/>
								mm
							</label>
						)}

						<div className="space-y-2">
							<label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-fg-body">
								<Checkbox
									className={ACCENT_CHECKBOX[kind]}
									checked={settings.headerEnabled}
									onChange={(e) => update({ headerEnabled: e.target.checked })}
								/>
								{t("workspace.print.header")}
							</label>
							<input
								value={settings.headerText}
								disabled={!settings.headerEnabled}
								onChange={(e) => update({ headerText: e.target.value })}
								aria-label={t("workspace.print.header")}
								className={inputClass}
							/>
							<label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-fg-body">
								<Checkbox
									className={ACCENT_CHECKBOX[kind]}
									checked={settings.footerEnabled}
									onChange={(e) => update({ footerEnabled: e.target.checked })}
								/>
								{t("workspace.print.footer")}
							</label>
							<input
								value={settings.footerText}
								disabled={!settings.footerEnabled}
								onChange={(e) => update({ footerText: e.target.value })}
								aria-label={t("workspace.print.footer")}
								className={inputClass}
							/>
							<p className="text-[11px] leading-relaxed text-fg-muted">
								{t("workspace.print.headerFooterHint")}
							</p>
						</div>
					</div>

					<div className="flex shrink-0 items-center justify-end gap-2 border-t border-line p-3">
						<button
							type="button"
							onClick={onClose}
							className="whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-muted"
						>
							{t("common.cancel")}
						</button>
						<button
							type="button"
							disabled={selectedPages.length === 0 || chartsPending}
							title={chartsPending ? t("workspace.linkedChart.loading") : undefined}
							onClick={() => {
								frameRef.current?.contentWindow?.focus();
								frameRef.current?.contentWindow?.print();
							}}
							className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-4 py-1.5 text-xs font-semibold transition-colors active:scale-[0.97] motion-reduce:transition-none disabled:opacity-40 ${ACCENT_BUTTON[kind]}`}
						>
							<Printer size={13} />
							{t("workspace.print")}
						</button>
						<button
							type="button"
							onClick={onClose}
							aria-label={t("navigation.close")}
							className="rounded-full p-1.5 text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg lg:hidden"
						>
							<X size={15} />
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
