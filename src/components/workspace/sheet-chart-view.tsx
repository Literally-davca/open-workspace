"use client";

import { useMemo } from "react";
import { useLanguage } from "@/components/language-provider";
import { regionalLocale } from "@/lib/i18n/regional-locale";
import {
	chartDataFromGrid,
	extractGrid,
	formatA1Range,
	pieSlices,
	type SheetChart,
} from "@/lib/workspace/sheets-charts";

/** Categorical palette, colour-blind friendly order, works on light and dark surfaces. */
export const CHART_COLORS = [
	"#1a73e8",
	"#e8710a",
	"#188038",
	"#a142f4",
	"#d93025",
	"#12a5af",
	"#b06000",
	"#5f6368",
];

const W = 560;
const H = 320;
const PAD = { top: 16, right: 16, bottom: 44, left: 52 };

function truncate(text: string, max = 14): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Hand-rolled SVG chart (bar / line / pie) over the live values of the
 * chart's source range — no charting dependency. Bars and points animate in
 * with a short stagger; `prefers-reduced-motion` disables it in globals.css.
 */
export function SheetChartView({
	chart,
	snapshot,
	compact = false,
}: {
	chart: SheetChart;
	snapshot: Record<string, unknown> | null;
	compact?: boolean;
}) {
	const { t, locale } = useLanguage();
	const data = useMemo(
		() => chartDataFromGrid(extractGrid(snapshot, chart.sheetId, chart.range)),
		[snapshot, chart],
	);
	const format = useMemo(
		() => new Intl.NumberFormat(regionalLocale(locale), { maximumFractionDigits: 2 }),
		[locale],
	);

	const empty = data.series.length === 0 || data.labels.length === 0;
	const plotW = W - PAD.left - PAD.right;
	const plotH = H - PAD.top - PAD.bottom;

	let body: React.ReactNode = null;
	if (!empty && chart.type === "pie") {
		const values = data.series[0]!.values;
		const slices = pieSlices(values);
		const cx = W / 2 - 70;
		const cy = H / 2;
		const r = Math.min(plotW, plotH) / 2 - 8;
		body =
			slices.length === 0 ? null : (
				<>
					{slices.map((slice, i) => {
						const large = slice.end - slice.start > Math.PI ? 1 : 0;
						const x1 = cx + r * Math.cos(slice.start);
						const y1 = cy + r * Math.sin(slice.start);
						const x2 = cx + r * Math.cos(slice.end);
						const y2 = cy + r * Math.sin(slice.end);
						const path =
							slices.length === 1
								? `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0`
								: `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`;
						return (
							<path
								key={slice.index}
								d={path}
								fill={CHART_COLORS[slice.index % CHART_COLORS.length]}
								stroke="var(--surface, #fff)"
								strokeWidth={2}
								className="ep-chart-in"
								style={{ animationDelay: `${i * 40}ms`, transformOrigin: `${cx}px ${cy}px` }}
							>
								<title>
									{data.labels[slice.index]}: {format.format(values[slice.index] ?? 0)} (
									{format.format(slice.fraction * 100)} %)
								</title>
							</path>
						);
					})}
					{data.labels
						.map((label, i) => ({ label, i }))
						.filter(({ i }) => values[i] !== null && (values[i] ?? 0) > 0)
						.slice(0, 12)
						.map(({ label, i }, legendIndex) => (
							<g key={label + i} transform={`translate(${W - 150}, ${PAD.top + 6 + legendIndex * 22})`}>
								<rect width={12} height={12} rx={3} fill={CHART_COLORS[i % CHART_COLORS.length]} />
								<text x={18} y={11} fontSize={12} fill="currentColor">
									{truncate(label, 16)}
								</text>
							</g>
						))}
					{data.labels.filter((_, i) => values[i] !== null && (values[i] ?? 0) > 0).length > 12 && (
						<text x={W - 150} y={PAD.top + 6 + 12 * 22 + 11} fontSize={12} fill="currentColor" opacity={0.65}>
							+{data.labels.filter((_, i) => values[i] !== null && (values[i] ?? 0) > 0).length - 12}
						</text>
					)}
				</>
			);
	} else if (!empty) {
		const all = data.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
		const rawMax = Math.max(...all, 0);
		const rawMin = Math.min(...all, 0);
		const span = rawMax - rawMin || 1;
		const max = rawMax + span * 0.08;
		const min = rawMin - (rawMin < 0 ? span * 0.08 : 0);
		const y = (v: number) => PAD.top + plotH - ((v - min) / (max - min)) * plotH;
		const band = plotW / Math.max(data.labels.length, 1);
		const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + f * (max - min));
		body = (
			<>
				{ticks.map((tick, i) => (
					<g key={i}>
						<line
							x1={PAD.left}
							x2={W - PAD.right}
							y1={y(tick)}
							y2={y(tick)}
							stroke="currentColor"
							strokeOpacity={tick === 0 ? 0.35 : 0.12}
						/>
						<text x={PAD.left - 8} y={y(tick) + 4} textAnchor="end" fontSize={11} fill="currentColor" opacity={0.65}>
							{format.format(tick)}
						</text>
					</g>
				))}
				{chart.type === "bar"
					? data.series.map((series, sIdx) => {
							const barW = Math.min(42, (band * 0.72) / data.series.length);
							return series.values.map((value, i) => {
								if (value === null) return null;
								const x = PAD.left + i * band + band / 2 - (barW * data.series.length) / 2 + sIdx * barW;
								const top = y(Math.max(value, 0));
								const height = Math.max(1, Math.abs(y(value) - y(0)));
								return (
									<rect
										key={`${sIdx}-${i}`}
										x={x}
										y={top}
										width={Math.max(2, barW - 2)}
										height={height}
										rx={3}
										fill={CHART_COLORS[sIdx % CHART_COLORS.length]}
										className="ep-chart-in"
										style={{ animationDelay: `${i * 30}ms`, transformOrigin: `${x}px ${y(0)}px` }}
									>
										<title>
											{data.labels[i]} · {series.name}: {format.format(value)}
										</title>
									</rect>
								);
							});
						})
					: data.series.map((series, sIdx) => {
							const points = series.values
								.map((value, i) =>
									value === null ? null : { x: PAD.left + i * band + band / 2, y: y(value), value, i },
								)
								.filter((p): p is NonNullable<typeof p> => p !== null);
							const color = CHART_COLORS[sIdx % CHART_COLORS.length];
							return (
								<g key={sIdx}>
									<polyline
										points={points.map((p) => `${p.x},${p.y}`).join(" ")}
										fill="none"
										stroke={color}
										strokeWidth={2.5}
										strokeLinejoin="round"
										strokeLinecap="round"
										className="ep-chart-line"
									/>
									{points.map((p) => (
										<circle key={p.i} cx={p.x} cy={p.y} r={3.5} fill={color} stroke="var(--surface, #fff)" strokeWidth={1.5}>
											<title>
												{data.labels[p.i]} · {series.name}: {format.format(p.value)}
											</title>
										</circle>
									))}
								</g>
							);
						})}
				{data.labels.map((label, i) =>
					i % Math.max(1, Math.ceil(data.labels.length / 12)) !== 0 ? null : (
					<text
						key={label + i}
						x={PAD.left + i * band + band / 2}
						y={H - PAD.bottom + 18}
						textAnchor="middle"
						fontSize={11}
						fill="currentColor"
						opacity={0.75}
					>
						{truncate(label, data.labels.length > 8 ? 8 : 14)}
					</text>
					),
				)}
			</>
		);
	}

	return (
		<figure className="min-w-0">
			<figcaption className="flex items-baseline justify-between gap-2 px-1 pb-1">
				<span className="truncate text-sm font-semibold text-fg">
					{chart.title || t("sheets.chartUntitled")}
				</span>
				<span className="shrink-0 font-mono text-[11px] text-fg-muted">{formatA1Range(chart.range)}</span>
			</figcaption>
			{empty || body === null ? (
				<p className="rounded-lg bg-surface-muted px-3 py-6 text-center text-xs text-fg-muted">
					{t("sheets.chartNoData")}
				</p>
			) : (
				<svg
					viewBox={`0 0 ${W} ${H}`}
					role="img"
					aria-label={chart.title || t("sheets.chartUntitled")}
					className={`w-full text-fg ${compact ? "max-h-[min(14rem,38dvh)]" : ""}`}
				>
					{body}
				</svg>
			)}
			{chart.type !== "pie" && data.series.length > 1 && (
				<div className="flex flex-wrap gap-x-4 gap-y-1 px-1 pt-1">
					{data.series.map((series, i) => (
						<span key={series.name + i} className="inline-flex items-center gap-1.5 text-[11px] text-fg-muted">
							<span
								className="h-2.5 w-2.5 rounded-[3px]"
								style={{ backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }}
							/>
							{series.name}
						</span>
					))}
				</div>
			)}
		</figure>
	);
}
