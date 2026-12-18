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

import { pieSlices, type ChartData, type SheetChart } from "./sheets-charts";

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
export const CHART_EXPORT_COLORS = [
	"#1a73e8",
	"#e8710a",
	"#188038",
	"#a142f4",
	"#d93025",
	"#12a5af",
	"#b06000",
	"#5f6368",
];

const W = 1120;
const H = 640;
const PAD = { top: 64, right: 32, bottom: 72, left: 96 };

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
 * Standalone SVG document for a chart + its current data (white background,
 * dark text, title and legend included) — the file behind "Download SVG"
 * and the raster source for "Download PNG".
 */
export function buildChartSvg(
	chart: Pick<SheetChart, "type" | "title">,
	data: ChartData,
	options: { locale?: string; untitledLabel?: string; noDataLabel?: string } = {},
): string {
	const format = new Intl.NumberFormat(options.locale, { maximumFractionDigits: 2 });
	const title = chart.title || options.untitledLabel || "Chart";
	const plotW = W - PAD.left - PAD.right;
	const plotH = H - PAD.top - PAD.bottom;
	const parts: string[] = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeXml(title)}">`,
		`<rect width="${W}" height="${H}" fill="#ffffff"/>`,
		`<text x="32" y="40" font-family="system-ui, -apple-system, sans-serif" font-size="26" font-weight="600" fill="#202124">${escapeXml(truncate(title, 64))}</text>`,
	];
	const empty = data.series.length === 0 || data.labels.length === 0;
	if (empty) {
		parts.push(
			`<text x="${W / 2}" y="${H / 2}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="22" fill="#5f6368">${escapeXml(options.noDataLabel || "No data")}</text>`,
		);
	} else if (chart.type === "pie") {
		const values = data.series[0]!.values;
		const slices = pieSlices(values);
		const cx = W / 2 - 140;
		const cy = PAD.top + plotH / 2;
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
				`<path d="${path}" fill="${CHART_EXPORT_COLORS[slice.index % CHART_EXPORT_COLORS.length]}" stroke="#ffffff" stroke-width="3"><title>${escapeXml(data.labels[slice.index] ?? "")}: ${escapeXml(format.format(values[slice.index] ?? 0))} (${escapeXml(format.format(slice.fraction * 100))} %)</title></path>`,
			);
		}
		const legend = data.labels
			.map((label, i) => ({ label, i }))
			.filter(({ i }) => (values[i] ?? 0) > 0)
			.slice(0, 12);
		legend.forEach(({ label, i }, legendIndex) => {
			const y = PAD.top + 12 + legendIndex * 40;
			parts.push(
				`<rect x="${W - 300}" y="${y}" width="22" height="22" rx="5" fill="${CHART_EXPORT_COLORS[i % CHART_EXPORT_COLORS.length]}"/>`,
				`<text x="${W - 266}" y="${y + 19}" font-family="system-ui, sans-serif" font-size="22" fill="#202124">${escapeXml(truncate(label, 18))}</text>`,
			);
		});
	} else {
		const all = data.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
		const rawMax = Math.max(...all, 0);
		const rawMin = Math.min(...all, 0);
		const span = rawMax - rawMin || 1;
		const max = rawMax + span * 0.08;
		const min = rawMin - (rawMin < 0 ? span * 0.08 : 0);
		const y = (v: number) => PAD.top + plotH - ((v - min) / (max - min)) * plotH;
		const band = plotW / Math.max(data.labels.length, 1);
		for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
			const tick = min + fraction * (max - min);
			parts.push(
				`<line x1="${PAD.left}" x2="${W - PAD.right}" y1="${round(y(tick))}" y2="${round(y(tick))}" stroke="#202124" stroke-opacity="${tick === 0 ? 0.35 : 0.12}"/>`,
				`<text x="${PAD.left - 14}" y="${round(y(tick) + 7)}" text-anchor="end" font-family="system-ui, sans-serif" font-size="20" fill="#5f6368">${escapeXml(format.format(tick))}</text>`,
			);
		}
		if (chart.type === "bar") {
			data.series.forEach((series, sIdx) => {
				const barW = Math.min(84, (band * 0.72) / data.series.length);
				series.values.forEach((value, i) => {
					if (value === null) return;
					const x = PAD.left + i * band + band / 2 - (barW * data.series.length) / 2 + sIdx * barW;
					parts.push(
						`<rect x="${round(x)}" y="${round(y(Math.max(value, 0)))}" width="${round(Math.max(3, barW - 3))}" height="${round(Math.max(2, Math.abs(y(value) - y(0))))}" rx="5" fill="${CHART_EXPORT_COLORS[sIdx % CHART_EXPORT_COLORS.length]}"><title>${escapeXml(data.labels[i] ?? "")} · ${escapeXml(series.name)}: ${escapeXml(format.format(value))}</title></rect>`,
					);
				});
			});
		} else {
			data.series.forEach((series, sIdx) => {
				const color = CHART_EXPORT_COLORS[sIdx % CHART_EXPORT_COLORS.length];
				const points = series.values
					.map((value, i) =>
						value === null ? null : { x: PAD.left + i * band + band / 2, y: y(value), value, i },
					)
					.filter((p): p is NonNullable<typeof p> => p !== null);
				parts.push(
					`<polyline points="${points.map((p) => `${round(p.x)},${round(p.y)}`).join(" ")}" fill="none" stroke="${color}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`,
				);
				for (const p of points) {
					parts.push(
						`<circle cx="${round(p.x)}" cy="${round(p.y)}" r="7" fill="${color}" stroke="#ffffff" stroke-width="3"><title>${escapeXml(data.labels[p.i] ?? "")} · ${escapeXml(series.name)}: ${escapeXml(format.format(p.value))}</title></circle>`,
					);
				}
			});
		}
		const step = Math.max(1, Math.ceil(data.labels.length / 12));
		data.labels.forEach((label, i) => {
			if (i % step !== 0) return;
			parts.push(
				`<text x="${round(PAD.left + i * band + band / 2)}" y="${H - PAD.bottom + 34}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="20" fill="#3c4043">${escapeXml(truncate(label, data.labels.length > 8 ? 8 : 14))}</text>`,
			);
		});
		if (data.series.length > 1) {
			let legendX = PAD.left;
			data.series.slice(0, 6).forEach((series, i) => {
				const label = truncate(series.name, 18);
				parts.push(
					`<rect x="${legendX}" y="${H - 34}" width="20" height="20" rx="5" fill="${CHART_EXPORT_COLORS[i % CHART_EXPORT_COLORS.length]}"/>`,
					`<text x="${legendX + 30}" y="${H - 17}" font-family="system-ui, sans-serif" font-size="20" fill="#3c4043">${escapeXml(label)}</text>`,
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
