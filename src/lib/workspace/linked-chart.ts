/**
 * Linked charts: a reference from a Slides deck / Docs document to a chart
 * living in a Sheets workbook (`epCharts` spec + its source range). Only the
 * reference is stored in the host file — never the data — so every render
 * re-reads the source workbook through the chart API, which enforces the
 * viewer's access to the source file. Viewers without access get a
 * placeholder (title/source name snapshot below), not the numbers.
 *
 * This module also builds the standalone SVG used for chart download
 * (SVG directly, PNG by rasterising it in the browser), mirroring the
 * geometry of sheet-chart-view.tsx so exports look like the in-app chart.
 */

import {
	CHART_PALETTE,
	chartSeriesColor,
	chartTextOnBackground,
	pieSlices,
	type ChartData,
	type SheetChart,
} from "./sheets-charts";
import { boxStats } from "./sheets-wave1";

export type LinkedChartRef = {
	/** Instance id inside the host file (unique per insertion). */
	id: string;
	/** Drive id of the source Sheets file. */
	sourceFileId: string;
	/** `epCharts` chart id inside the source workbook. */
	chartId: string;
	/** Snapshots for the no-access / missing-source placeholder only. */
	title?: string;
	sourceName?: string;
};

const MAX_LINKED_CHARTS = 50;

function cleanId(value: unknown, max: number): string | null {
	return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

/** Validates one linked-chart reference from an untrusted source. */
export function sanitizeLinkedChartRef(value: unknown): LinkedChartRef | null {
	if (!value || typeof value !== "object") return null;
	const ref = value as Record<string, unknown>;
	const sourceFileId = cleanId(ref.sourceFileId, 128);
	const chartId = cleanId(ref.chartId, 64);
	if (!sourceFileId || !chartId) return null;
	return {
		id: cleanId(ref.id, 64) ?? `linked-${chartId}`,
		sourceFileId,
		chartId,
		title: typeof ref.title === "string" && ref.title.trim() ? ref.title.slice(0, 200) : undefined,
		sourceName:
			typeof ref.sourceName === "string" && ref.sourceName.trim() ? ref.sourceName.slice(0, 200) : undefined,
	};
}

/** Validates a slide's linked charts; anything malformed is dropped. */
export function sanitizeLinkedChartRefs(value: unknown): LinkedChartRef[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const refs: LinkedChartRef[] = [];
	for (const entry of value.slice(0, MAX_LINKED_CHARTS)) {
		const ref = sanitizeLinkedChartRef(entry);
		if (ref) refs.push(ref);
	}
	return refs.length ? refs : undefined;
}

function escapeAttr(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function decodeAttr(value: string): string {
	return value
		.replace(/&quot;/g, '"')
		.replace(/&#0?39;|&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}

/**
 * Placeholder markup for a linked chart in HTML that cannot run the live
 * view (print pages, exports). Carries the full reference in data
 * attributes so a later pass can swap in the rendered chart; the visible
 * text is the fallback for readers that never resolve it. Mirrors the
 * Docs node serialization in linked-chart.tsx.
 */
export function linkedChartPlaceholderHtml(ref: LinkedChartRef): string {
	const label = [ref.title, ref.sourceName].filter(Boolean).join(" — ");
	const attrs = [
		"data-ep-linked-chart",
		`data-ref-id="${escapeAttr(ref.id)}"`,
		`data-source-file-id="${escapeAttr(ref.sourceFileId)}"`,
		`data-chart-id="${escapeAttr(ref.chartId)}"`,
		...(ref.title ? [`data-title="${escapeAttr(ref.title)}"`] : []),
		...(ref.sourceName ? [`data-source-name="${escapeAttr(ref.sourceName)}"`] : []),
	].join(" ");
	return `<div ${attrs}><p>${escapeAttr(label ? `[Linked chart: ${label}]` : "[Linked chart]")}</p></div>`;
}

// The placeholder's only child is a <p>, so a non-greedy match to the
// first </div> is exact for markup we (or the Docs node) produced.
const PLACEHOLDER_PATTERN = /<div\b([^>]*\bdata-ep-linked-chart\b[^>]*)>[\s\S]*?<\/div>/g;

function refFromPlaceholderAttrs(attrs: string): LinkedChartRef | null {
	const values = new Map<string, string>();
	for (const match of attrs.matchAll(/([\w-]+)(?:\s*=\s*"([^"]*)")?/g)) {
		if (match[2] !== undefined) values.set(match[1]!.toLowerCase(), decodeAttr(match[2]));
	}
	return sanitizeLinkedChartRef({
		id: values.get("data-ref-id"),
		sourceFileId: values.get("data-source-file-id"),
		chartId: values.get("data-chart-id"),
		title: values.get("data-title"),
		sourceName: values.get("data-source-name"),
	});
}

/** Every linked-chart reference embedded in `html` (deduplicated by source + chart). */
export function extractLinkedChartRefs(html: string): LinkedChartRef[] {
	const refs: LinkedChartRef[] = [];
	const seen = new Set<string>();
	for (const match of html.matchAll(PLACEHOLDER_PATTERN)) {
		const ref = refFromPlaceholderAttrs(match[1]!);
		if (!ref) continue;
		const key = `${ref.sourceFileId}/${ref.chartId}`;
		if (seen.has(key)) continue;
		seen.add(key);
		refs.push(ref);
	}
	return refs;
}

/**
 * Swaps each linked-chart placeholder in `html` for whatever `resolve`
 * returns for its reference (typically the rendered SVG). Returning
 * null/undefined keeps the placeholder — the no-access / missing-source
 * fallback, matching the live view.
 */
export function replaceLinkedChartPlaceholders(
	html: string,
	resolve: (ref: LinkedChartRef) => string | null | undefined,
): string {
	return html.replace(PLACEHOLDER_PATTERN, (whole, attrs: string) => {
		const ref = refFromPlaceholderAttrs(attrs);
		if (!ref) return whole;
		return resolve(ref) ?? whole;
	});
}

export function newLinkedChartRef(sourceFileId: string, chart: SheetChart, sourceName: string): LinkedChartRef {
	return {
		id: `linked-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
		sourceFileId,
		chartId: chart.id,
		title: chart.title || undefined,
		sourceName: sourceName || undefined,
	};
}

/** Same categorical palette as sheet-chart-view.tsx. */
export const CHART_EXPORT_COLORS = CHART_PALETTE;

const W = 1120;
const H = 640;

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function truncate(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function round(value: number): number {
	return Math.round(value * 100) / 100;
}

/**
 * Standalone SVG document for a chart + its current data — the file behind
 * "Download SVG" and the raster source for "Download PNG". Mirrors
 * sheet-chart-view.tsx, including chart.options (background, per-series
 * colours, title/description/legend/data-label/axis visibility, axis
 * titles); without options it is the historical white chart.
 */
export function buildChartSvg(
	chart: Pick<SheetChart, "type" | "title" | "options">,
	data: ChartData,
	options: { locale?: string; untitledLabel?: string; noDataLabel?: string } = {},
): string {
	const format = new Intl.NumberFormat(options.locale, { maximumFractionDigits: 2 });
	const title = chart.title || options.untitledLabel || "Chart";
	const view = chart.options ?? {};
	const background = view.background || "#ffffff";
	const ink = chartTextOnBackground(background) ?? "#202124";
	const muted = ink === "#ffffff" ? "#d7dbe0" : "#5f6368";
	const showTitle = view.showTitle !== false;
	const showDescription = view.showDescription !== false && Boolean(view.description);
	const showDataLabels = view.showDataLabels === true;
	const showAxisLabels = view.showAxisLabels !== false;
	const showGridlines = view.showGridlines !== false;
	const isPie = chart.type === "pie";
	const showLegend =
		view.showLegend === true || (view.showLegend === undefined && (isPie || data.series.length > 1));
	const pad = {
		top: (showTitle ? 64 : 32) + (showDescription ? 34 : 0),
		right: 32,
		bottom: 72 + (!isPie && view.xAxisTitle ? 40 : 0),
		left: 96 + (!isPie && view.yAxisTitle ? 40 : 0),
	};
	const plotW = W - pad.left - pad.right;
	const plotH = H - pad.top - pad.bottom;
	const parts: string[] = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeXml(title)}">`,
		`<rect width="${W}" height="${H}" fill="${background}"/>`,
	];
	if (showTitle) {
		parts.push(
			`<text x="32" y="40" font-family="system-ui, -apple-system, sans-serif" font-size="26" font-weight="600" fill="${ink}">${escapeXml(truncate(title, 64))}</text>`,
		);
	}
	if (showDescription) {
		parts.push(
			`<text x="32" y="${showTitle ? 72 : 40}" font-family="system-ui, sans-serif" font-size="21" fill="${muted}">${escapeXml(truncate(view.description ?? "", 80))}</text>`,
		);
	}
	const empty = data.series.length === 0 || data.labels.length === 0;
	if (empty) {
		parts.push(
			`<text x="${W / 2}" y="${H / 2}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="22" fill="${muted}">${escapeXml(options.noDataLabel || "No data")}</text>`,
		);
	} else if (isPie) {
		const values = data.series[0]!.values;
		const slices = pieSlices(values);
		const cx = showLegend ? W / 2 - 140 : W / 2;
		const cy = pad.top + plotH / 2;
		const r = Math.min(plotW, plotH) / 2 - 16;
		for (const slice of slices) {
			const large = slice.end - slice.start > Math.PI ? 1 : 0;
			const x1 = round(cx + r * Math.cos(slice.start));
			const y1 = round(cy + r * Math.sin(slice.start));
			const x2 = round(cx + r * Math.cos(slice.end));
			const y2 = round(cy + r * Math.sin(slice.end));
			const path =
				slices.length === 1
					? `M ${round(cx - r)} ${round(cy)} a ${round(r)} ${round(r)} 0 1 0 ${round(2 * r)} 0 a ${round(r)} ${round(r)} 0 1 0 ${round(-2 * r)} 0`
					: `M ${round(cx)} ${round(cy)} L ${x1} ${y1} A ${round(r)} ${round(r)} 0 ${large} 1 ${x2} ${y2} Z`;
			parts.push(
				`<path d="${path}" fill="${chartSeriesColor(view, slice.index)}" stroke="${background}" stroke-width="3"><title>${escapeXml(data.labels[slice.index] ?? "")}: ${escapeXml(format.format(values[slice.index] ?? 0))} (${escapeXml(format.format(slice.fraction * 100))} %)</title></path>`,
			);
			if (showDataLabels && slice.fraction >= 0.04) {
				const mid = (slice.start + slice.end) / 2;
				parts.push(
					`<text x="${round(cx + r * 0.68 * Math.cos(mid))}" y="${round(cy + r * 0.68 * Math.sin(mid) + 8)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="22" font-weight="600" fill="#ffffff">${escapeXml(format.format(slice.fraction * 100))} %</text>`,
				);
			}
		}
		if (showLegend) {
			const legend = data.labels
				.map((label, i) => ({ label, i }))
				.filter(({ i }) => (values[i] ?? 0) > 0)
				.slice(0, 12);
			legend.forEach(({ label, i }, legendIndex) => {
				const y = pad.top + 12 + legendIndex * 40;
				parts.push(
					`<rect x="${W - 300}" y="${y}" width="22" height="22" rx="5" fill="${chartSeriesColor(view, i)}"/>`,
					`<text x="${W - 266}" y="${y + 19}" font-family="system-ui, sans-serif" font-size="22" fill="${ink}">${escapeXml(truncate(label, 18))}</text>`,
				);
			});
		}
	} else {
		const all = data.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
		const rawMax = Math.max(...all, 0);
		const rawMin = Math.min(...all, 0);
		const span = rawMax - rawMin || 1;
		const max = rawMax + span * 0.08;
		const min = rawMin - (rawMin < 0 ? span * 0.08 : 0);
		const y = (v: number) => pad.top + plotH - ((v - min) / (max - min)) * plotH;
		const band = plotW / Math.max(data.labels.length, 1);
		for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
			const tick = min + fraction * (max - min);
			if (showGridlines || tick === 0) {
				parts.push(
					`<line x1="${pad.left}" x2="${W - pad.right}" y1="${round(y(tick))}" y2="${round(y(tick))}" stroke="${ink}" stroke-opacity="${tick === 0 ? 0.35 : 0.12}"/>`,
				);
			}
			if (showAxisLabels) {
				parts.push(
					`<text x="${pad.left - 14}" y="${round(y(tick) + 7)}" text-anchor="end" font-family="system-ui, sans-serif" font-size="20" fill="${muted}">${escapeXml(format.format(tick))}</text>`,
				);
			}
		}
		if (chart.type === "box") {
			const boxes = data.series
				.map((series, sIdx) => ({ name: series.name, sIdx, stats: boxStats(series.values) }))
				.filter((entry) => entry.stats !== null);
			const boxBand = plotW / Math.max(boxes.length, 1);
			boxes.forEach((box, i) => {
				const stats = box.stats!;
				const cx = pad.left + i * boxBand + boxBand / 2;
				const boxW = Math.min(130, boxBand * 0.55);
				const color = chartSeriesColor(view, box.sIdx);
				parts.push(
					`<line x1="${round(cx)}" x2="${round(cx)}" y1="${round(y(stats.whiskerHigh))}" y2="${round(y(stats.whiskerLow))}" stroke="${color}" stroke-width="4"/>`,
					`<line x1="${round(cx - boxW / 4)}" x2="${round(cx + boxW / 4)}" y1="${round(y(stats.whiskerHigh))}" y2="${round(y(stats.whiskerHigh))}" stroke="${color}" stroke-width="4"/>`,
					`<line x1="${round(cx - boxW / 4)}" x2="${round(cx + boxW / 4)}" y1="${round(y(stats.whiskerLow))}" y2="${round(y(stats.whiskerLow))}" stroke="${color}" stroke-width="4"/>`,
					`<rect x="${round(cx - boxW / 2)}" y="${round(y(stats.q3))}" width="${round(boxW)}" height="${round(Math.max(2, y(stats.q1) - y(stats.q3)))}" rx="5" fill="${color}" fill-opacity="0.35" stroke="${color}" stroke-width="4"><title>${escapeXml(box.name)}: median ${escapeXml(format.format(stats.median))} (n=${stats.count})</title></rect>`,
					`<line x1="${round(cx - boxW / 2)}" x2="${round(cx + boxW / 2)}" y1="${round(y(stats.median))}" y2="${round(y(stats.median))}" stroke="${color}" stroke-width="5"/>`,
				);
				for (const outlier of stats.outliers) {
					parts.push(`<circle cx="${round(cx)}" cy="${round(y(outlier))}" r="6" fill="none" stroke="${color}" stroke-width="3"/>`);
				}
				if (showAxisLabels) {
					parts.push(
						`<text x="${round(cx)}" y="${H - pad.bottom + 34}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="20" fill="${ink}">${escapeXml(truncate(box.name, boxes.length > 6 ? 8 : 16))}</text>`,
					);
				}
			});
		} else if (chart.type === "bar") {
			data.series.forEach((series, sIdx) => {
				const barW = Math.min(84, (band * 0.72) / data.series.length);
				series.values.forEach((value, i) => {
					if (value === null) return;
					const x = pad.left + i * band + band / 2 - (barW * data.series.length) / 2 + sIdx * barW;
					const top = y(Math.max(value, 0));
					const height = Math.max(2, Math.abs(y(value) - y(0)));
					parts.push(
						`<rect x="${round(x)}" y="${round(top)}" width="${round(Math.max(3, barW - 3))}" height="${round(height)}" rx="5" fill="${chartSeriesColor(view, sIdx)}"><title>${escapeXml(data.labels[i] ?? "")} · ${escapeXml(series.name)}: ${escapeXml(format.format(value))}</title></rect>`,
					);
					if (showDataLabels) {
						parts.push(
							`<text x="${round(x + Math.max(3, barW - 3) / 2)}" y="${round(value >= 0 ? top - 8 : top + height + 24)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="19" fill="${ink}">${escapeXml(format.format(value))}</text>`,
						);
					}
				});
			});
		} else {
			data.series.forEach((series, sIdx) => {
				const color = chartSeriesColor(view, sIdx);
				const points = series.values
					.map((value, i) =>
						value === null ? null : { x: pad.left + i * band + band / 2, y: y(value), value, i },
					)
					.filter((p): p is NonNullable<typeof p> => p !== null);
				parts.push(
					`<polyline points="${points.map((p) => `${round(p.x)},${round(p.y)}`).join(" ")}" fill="none" stroke="${color}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`,
				);
				for (const p of points) {
					parts.push(
						`<circle cx="${round(p.x)}" cy="${round(p.y)}" r="7" fill="${color}" stroke="${background}" stroke-width="3"><title>${escapeXml(data.labels[p.i] ?? "")} · ${escapeXml(series.name)}: ${escapeXml(format.format(p.value))}</title></circle>`,
					);
					if (showDataLabels) {
						parts.push(
							`<text x="${round(p.x)}" y="${round(p.y - 16)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="19" fill="${ink}">${escapeXml(format.format(p.value))}</text>`,
						);
					}
				}
			});
		}
		if (showAxisLabels && chart.type !== "box") {
			const step = Math.max(1, Math.ceil(data.labels.length / 12));
			data.labels.forEach((label, i) => {
				if (i % step !== 0) return;
				parts.push(
					`<text x="${round(pad.left + i * band + band / 2)}" y="${H - pad.bottom + 34}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="20" fill="${ink}">${escapeXml(truncate(label, data.labels.length > 8 ? 8 : 14))}</text>`,
				);
			});
		}
		if (view.xAxisTitle) {
			parts.push(
				`<text x="${round(pad.left + plotW / 2)}" y="${H - (showLegend && data.series.length > 0 ? 58 : 18)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="22" font-weight="600" fill="${ink}">${escapeXml(truncate(view.xAxisTitle, 48))}</text>`,
			);
		}
		if (view.yAxisTitle) {
			const cy = round(pad.top + plotH / 2);
			parts.push(
				`<text x="28" y="${cy}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="22" font-weight="600" fill="${ink}" transform="rotate(-90 28 ${cy})">${escapeXml(truncate(view.yAxisTitle, 40))}</text>`,
			);
		}
		if (showLegend && data.series.length > 0) {
			let legendX = pad.left;
			data.series.slice(0, 6).forEach((series, i) => {
				const label = truncate(series.name, 18);
				parts.push(
					`<rect x="${legendX}" y="${H - 34}" width="20" height="20" rx="5" fill="${chartSeriesColor(view, i)}"/>`,
					`<text x="${legendX + 30}" y="${H - 17}" font-family="system-ui, sans-serif" font-size="20" fill="${ink}">${escapeXml(label)}</text>`,
				);
				legendX += 44 + label.length * 12;
			});
		}
	}
	parts.push("</svg>");
	return parts.join("\n");
}

/** Filesystem-safe base name for a downloaded chart. */
export function chartDownloadName(title: string, fallback = "chart"): string {
	const cleaned = title
		.trim()
		.replace(/[\\/:*?"<>|]+/g, "-")
		.replace(/\s+/g, " ")
		.slice(0, 80)
		.replace(/[. ]+$/, "");
	return cleaned || fallback;
}
