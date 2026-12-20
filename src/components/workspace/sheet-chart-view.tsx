"use client";

import { useMemo } from "react";
import { useLanguage } from "@/components/language-provider";
import { regionalLocale } from "@/lib/i18n/regional-locale";
import {
	CHART_PALETTE,
	chartDataFromGrid,
	chartSeriesColor,
	chartTextOnBackground,
	extractGrid,
	formatA1Range,
	pieSlices,
	type SheetChart,
} from "@/lib/workspace/sheets-charts";
import { boxStats } from "@/lib/workspace/sheets-wave1";

/** Categorical palette, colour-blind friendly order, works on light and dark surfaces. */
export const CHART_COLORS = CHART_PALETTE;

const W = 560;
const H = 320;

function truncate(text: string, max = 14): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Hand-rolled SVG chart (bar / line / pie) over the live values of the
 * chart's source range — no charting dependency. Bars and points animate in
 * with a short stagger; `prefers-reduced-motion` disables it in globals.css.
 * Appearance follows chart.options (background, per-series colours,
 * title/description/legend/data-label/axis visibility, axis titles);
 * absent options are the historical defaults.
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

	const options = chart.options ?? {};
	const background = options.background || undefined;
	const textOnBackground = chartTextOnBackground(background);
	const showTitle = options.showTitle !== false;
	const showDescription = options.showDescription !== false && Boolean(options.description);
	const showDataLabels = options.showDataLabels === true;
	const showAxisLabels = options.showAxisLabels !== false;
	const showGridlines = options.showGridlines !== false;
	const isPie = chart.type === "pie";
	const showLegend =
		options.showLegend === true ||
		(options.showLegend === undefined && (isPie || data.series.length > 1));

	// Axis titles need room the historical padding does not have.
	const pad = {
		top: 16,
		right: 16,
		bottom: 44 + (!isPie && options.xAxisTitle ? 20 : 0),
		left: 52 + (!isPie && options.yAxisTitle ? 18 : 0),
	};

	const empty = data.series.length === 0 || data.labels.length === 0;
	const plotW = W - pad.left - pad.right;
	const plotH = H - pad.top - pad.bottom;

	let body: React.ReactNode = null;
	if (!empty && isPie) {
		const values = data.series[0]!.values;
		const slices = pieSlices(values);
		const cx = showLegend ? W / 2 - 70 : W / 2;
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
						const mid = (slice.start + slice.end) / 2;
						return (
							<g key={slice.index}>
								<path
									d={path}
									fill={chartSeriesColor(options, slice.index)}
									stroke={background ?? "var(--surface, #fff)"}
									strokeWidth={2}
									className="ep-chart-in"
									style={{ animationDelay: `${i * 40}ms`, transformOrigin: `${cx}px ${cy}px` }}
								>
									<title>
										{data.labels[slice.index]}: {format.format(values[slice.index] ?? 0)} (
										{format.format(slice.fraction * 100)} %)
									</title>
								</path>
								{showDataLabels && slice.fraction >= 0.04 && (
									<text
										x={cx + r * 0.68 * Math.cos(mid)}
										y={cy + r * 0.68 * Math.sin(mid) + 4}
										textAnchor="middle"
										fontSize={12}
										fontWeight={600}
										fill="#ffffff"
										style={{ pointerEvents: "none" }}
									>
										{format.format(slice.fraction * 100)} %
									</text>
								)}
							</g>
						);
					})}
					{showLegend &&
						data.labels
							.map((label, i) => ({ label, i }))
							.filter(({ i }) => values[i] !== null && (values[i] ?? 0) > 0)
							.slice(0, 12)
							.map(({ label, i }, legendIndex) => (
								<g key={label + i} transform={`translate(${W - 150}, ${pad.top + 6 + legendIndex * 22})`}>
									<rect width={12} height={12} rx={3} fill={chartSeriesColor(options, i)} />
									<text x={18} y={11} fontSize={12} fill="currentColor">
										{truncate(label, 16)}
									</text>
								</g>
							))}
					{showLegend && data.labels.filter((_, i) => values[i] !== null && (values[i] ?? 0) > 0).length > 12 && (
						<text x={W - 150} y={pad.top + 6 + 12 * 22 + 11} fontSize={12} fill="currentColor" opacity={0.65}>
							+{data.labels.filter((_, i) => values[i] !== null && (values[i] ?? 0) > 0).length - 12}
						</text>
					)}
				</>
			);
	} else if (!empty && chart.type === "box") {
		// Box plot: one box per series (column), Tukey 1.5·IQR whiskers,
		// outliers as dots. Statistics live in sheets-wave1.boxStats.
		const boxes = data.series
			.map((series, sIdx) => ({ name: series.name, sIdx, stats: boxStats(series.values) }))
			.filter((entry): entry is { name: string; sIdx: number; stats: NonNullable<ReturnType<typeof boxStats>> } => entry.stats !== null);
		if (boxes.length === 0) {
			body = null;
		} else {
			const rawMax = Math.max(...boxes.map((b) => b.stats.max));
			const rawMin = Math.min(...boxes.map((b) => b.stats.min));
			const span = rawMax - rawMin || 1;
			const max = rawMax + span * 0.08;
			const min = rawMin - span * 0.08;
			const y = (v: number) => pad.top + plotH - ((v - min) / (max - min)) * plotH;
			const band = plotW / boxes.length;
			const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + f * (max - min));
			body = (
				<>
					{ticks.map((tick, i) => (
						<g key={i}>
							{showGridlines && (
								<line x1={pad.left} x2={W - pad.right} y1={y(tick)} y2={y(tick)} stroke="currentColor" strokeOpacity={0.12} />
							)}
							{showAxisLabels && (
								<text x={pad.left - 8} y={y(tick) + 4} textAnchor="end" fontSize={11} fill="currentColor" opacity={0.65}>
									{format.format(tick)}
								</text>
							)}
						</g>
					))}
					{boxes.map((box, i) => {
						const cx = pad.left + i * band + band / 2;
						const boxW = Math.min(72, band * 0.55);
						const color = chartSeriesColor(options, box.sIdx);
						const s = box.stats;
						return (
							<g key={box.name + i}>
								<title>
									{box.name}: min {format.format(s.min)} · Q1 {format.format(s.q1)} · median {format.format(s.median)} · Q3 {format.format(s.q3)} · max {format.format(s.max)} (n={s.count})
								</title>
								<line x1={cx} x2={cx} y1={y(s.whiskerHigh)} y2={y(s.whiskerLow)} stroke={color} strokeWidth={2} />
								<line x1={cx - boxW / 4} x2={cx + boxW / 4} y1={y(s.whiskerHigh)} y2={y(s.whiskerHigh)} stroke={color} strokeWidth={2} />
								<line x1={cx - boxW / 4} x2={cx + boxW / 4} y1={y(s.whiskerLow)} y2={y(s.whiskerLow)} stroke={color} strokeWidth={2} />
								<rect
									x={cx - boxW / 2}
									y={y(s.q3)}
									width={boxW}
									height={Math.max(1, y(s.q1) - y(s.q3))}
									rx={3}
									fill={color}
									fillOpacity={0.35}
									stroke={color}
									strokeWidth={2}
									className="ep-chart-in"
									style={{ animationDelay: `${i * 40}ms`, transformOrigin: `${cx}px ${y(s.median)}px` }}
								/>
								<line x1={cx - boxW / 2} x2={cx + boxW / 2} y1={y(s.median)} y2={y(s.median)} stroke={color} strokeWidth={2.5} />
								{s.outliers.map((value, oIdx) => (
									<circle key={oIdx} cx={cx} cy={y(value)} r={3} fill="none" stroke={color} strokeWidth={1.8} />
								))}
								{showDataLabels && (
									<text x={cx} y={y(s.whiskerHigh) - 6} textAnchor="middle" fontSize={10} fill="currentColor" opacity={0.8}>
										{format.format(s.median)}
									</text>
								)}
								{showAxisLabels && (
									<text x={cx} y={H - pad.bottom + 18} textAnchor="middle" fontSize={11} fill="currentColor" opacity={0.75}>
										{truncate(box.name, boxes.length > 6 ? 8 : 16)}
									</text>
								)}
							</g>
						);
					})}
				</>
			);
		}
	} else if (!empty) {
		const all = data.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
		const rawMax = Math.max(...all, 0);
		const rawMin = Math.min(...all, 0);
		const span = rawMax - rawMin || 1;
		const max = rawMax + span * 0.08;
		const min = rawMin - (rawMin < 0 ? span * 0.08 : 0);
		const y = (v: number) => pad.top + plotH - ((v - min) / (max - min)) * plotH;
		const band = plotW / Math.max(data.labels.length, 1);
		const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + f * (max - min));
		body = (
			<>
				{ticks.map((tick, i) => (
					<g key={i}>
						{(showGridlines || tick === 0) && (
							<line
								x1={pad.left}
								x2={W - pad.right}
								y1={y(tick)}
								y2={y(tick)}
								stroke="currentColor"
								strokeOpacity={tick === 0 ? 0.35 : 0.12}
							/>
						)}
						{showAxisLabels && (
							<text x={pad.left - 8} y={y(tick) + 4} textAnchor="end" fontSize={11} fill="currentColor" opacity={0.65}>
								{format.format(tick)}
							</text>
						)}
					</g>
				))}
				{chart.type === "bar"
					? data.series.map((series, sIdx) => {
							const barW = Math.min(42, (band * 0.72) / data.series.length);
							return series.values.map((value, i) => {
								if (value === null) return null;
								const x = pad.left + i * band + band / 2 - (barW * data.series.length) / 2 + sIdx * barW;
								const top = y(Math.max(value, 0));
								const height = Math.max(1, Math.abs(y(value) - y(0)));
								return (
									<g key={`${sIdx}-${i}`}>
										<rect
											x={x}
											y={top}
											width={Math.max(2, barW - 2)}
											height={height}
											rx={3}
											fill={chartSeriesColor(options, sIdx)}
											className="ep-chart-in"
											style={{ animationDelay: `${i * 30}ms`, transformOrigin: `${x}px ${y(0)}px` }}
										>
											<title>
												{data.labels[i]} · {series.name}: {format.format(value)}
											</title>
										</rect>
										{showDataLabels && (
											<text
												x={x + Math.max(2, barW - 2) / 2}
												y={value >= 0 ? top - 4 : top + height + 13}
												textAnchor="middle"
												fontSize={10}
												fill="currentColor"
												opacity={0.8}
											>
												{format.format(value)}
											</text>
										)}
									</g>
								);
							});
						})
					: data.series.map((series, sIdx) => {
							const points = series.values
								.map((value, i) =>
									value === null ? null : { x: pad.left + i * band + band / 2, y: y(value), value, i },
								)
								.filter((p): p is NonNullable<typeof p> => p !== null);
							const color = chartSeriesColor(options, sIdx);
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
										<g key={p.i}>
											<circle cx={p.x} cy={p.y} r={3.5} fill={color} stroke={background ?? "var(--surface, #fff)"} strokeWidth={1.5}>
												<title>
													{data.labels[p.i]} · {series.name}: {format.format(p.value)}
												</title>
											</circle>
											{showDataLabels && (
												<text x={p.x} y={p.y - 8} textAnchor="middle" fontSize={10} fill="currentColor" opacity={0.8}>
													{format.format(p.value)}
												</text>
											)}
										</g>
									))}
								</g>
							);
						})}
				{showAxisLabels &&
					data.labels.map((label, i) =>
						i % Math.max(1, Math.ceil(data.labels.length / 12)) !== 0 ? null : (
							<text
								key={label + i}
								x={pad.left + i * band + band / 2}
								y={H - pad.bottom + 18}
								textAnchor="middle"
								fontSize={11}
								fill="currentColor"
								opacity={0.75}
							>
								{truncate(label, data.labels.length > 8 ? 8 : 14)}
							</text>
						),
					)}
				{options.xAxisTitle && (
					<text
						x={pad.left + plotW / 2}
						y={H - 8}
						textAnchor="middle"
						fontSize={12}
						fontWeight={600}
						fill="currentColor"
						opacity={0.85}
					>
						{truncate(options.xAxisTitle, 48)}
					</text>
				)}
				{options.yAxisTitle && (
					<text
						x={14}
						y={pad.top + plotH / 2}
						textAnchor="middle"
						fontSize={12}
						fontWeight={600}
						fill="currentColor"
						opacity={0.85}
						transform={`rotate(-90 14 ${pad.top + plotH / 2})`}
					>
						{truncate(options.yAxisTitle, 40)}
					</text>
				)}
			</>
		);
	}

	return (
		<figure
			className={`min-w-0 ${background ? "rounded-lg p-2" : ""}`}
			style={background ? { backgroundColor: background, color: textOnBackground } : undefined}
		>
			{(showTitle || showDescription) && (
				<figcaption className="px-1 pb-1">
					{showTitle && (
						<span className="flex items-baseline justify-between gap-2">
							<span className={`truncate text-sm font-semibold ${background ? "" : "text-fg"}`}>
								{chart.title || t("sheets.chartUntitled")}
							</span>
							<span className={`shrink-0 font-mono text-[11px] ${background ? "opacity-65" : "text-fg-muted"}`}>
								{formatA1Range(chart.range)}
							</span>
						</span>
					)}
					{showDescription && (
						<span className={`block truncate text-xs ${background ? "opacity-75" : "text-fg-muted"}`}>
							{options.description}
						</span>
					)}
				</figcaption>
			)}
			{empty || body === null ? (
				<p className={`rounded-lg px-3 py-6 text-center text-xs ${background ? "" : "bg-surface-muted text-fg-muted"}`}>
					{t("sheets.chartNoData")}
				</p>
			) : (
				<svg
					viewBox={`0 0 ${W} ${H}`}
					role="img"
					aria-label={chart.title || t("sheets.chartUntitled")}
					className={`w-full ${background ? "" : "text-fg"} ${compact ? "max-h-[min(14rem,38dvh)]" : ""}`}
				>
					{background && <rect width={W} height={H} fill={background} />}
					{body}
				</svg>
			)}
			{!isPie && showLegend && data.series.length > 0 && (
				<div className="flex flex-wrap gap-x-4 gap-y-1 px-1 pt-1">
					{data.series.map((series, i) => (
						<span
							key={series.name + i}
							className={`inline-flex items-center gap-1.5 text-[11px] ${background ? "opacity-80" : "text-fg-muted"}`}
						>
							<span
								className="h-2.5 w-2.5 rounded-[3px]"
								style={{ backgroundColor: chartSeriesColor(options, i) }}
							/>
							{series.name}
						</span>
					))}
				</div>
			)}
		</figure>
	);
}
