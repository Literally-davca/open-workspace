"use client";

import { useEffect, useMemo, useState } from "react";
import { Checkbox } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import {
	CHART_PALETTE,
	chartDataFromGrid,
	chartSeriesColor,
	extractGrid,
	formatA1Range,
	parseA1Range,
	type SheetChart,
	type SheetChartOptions,
	type SheetChartType,
} from "@/lib/workspace/sheets-charts";
import { wave1Text } from "@/lib/workspace/wave1-i18n";

const BACKGROUND_SWATCHES = ["#ffffff", "#f1f3f4", "#fef7e0", "#e6f4ea", "#e8f0fe", "#202124", "#0b3d2e", "#172554"];

/**
 * Chart appearance editor shared by the Insert chart dialog and the
 * charts panel: background colour, per-series (pie: per-slice) colours,
 * title/description/legend/data-label/axis visibility, axis titles, and
 * in the panel also chart type, title text and the data range (widening
 * the range is how data is added to an existing chart). Every change
 * emits the whole chart; the parent persists it into epCharts, so linked
 * charts in Docs/Slides pick the same options up.
 */
export function ChartCustomize({
	chart,
	snapshot,
	onChange,
	variant,
}: {
	chart: SheetChart;
	snapshot: Record<string, unknown> | null;
	onChange: (chart: SheetChart) => void;
	variant: "dialog" | "panel";
}) {
	const { t, locale } = useLanguage();
	const options = chart.options ?? {};
	const data = useMemo(
		() => chartDataFromGrid(extractGrid(snapshot, chart.sheetId, chart.range)),
		[snapshot, chart.sheetId, chart.range],
	);
	const colorRows = useMemo(() => {
		if (chart.type === "pie") {
			const values = data.series[0]?.values ?? [];
			return data.labels
				.map((label, index) => ({ label, index }))
				.filter(({ index }) => (values[index] ?? 0) > 0)
				.slice(0, 12);
		}
		return data.series.map((series, index) => ({ label: series.name, index })).slice(0, 12);
	}, [chart.type, data]);

	const setOptions = (patch: Partial<SheetChartOptions>) => {
		const next: SheetChartOptions = { ...options, ...patch };
		for (const key of Object.keys(next) as (keyof SheetChartOptions)[]) {
			if (next[key] === undefined) delete next[key];
		}
		onChange({ ...chart, options: Object.keys(next).length ? next : undefined });
	};
	const setSeriesColor = (index: number, color: string | null) => {
		const colors = [...(options.seriesColors ?? [])];
		while (colors.length <= index) colors.push(null);
		colors[index] = color;
		while (colors.length && colors[colors.length - 1] === null) colors.pop();
		setOptions({ seriesColors: colors.length ? colors : undefined });
	};

	const [rangeText, setRangeText] = useState(() => formatA1Range(chart.range));
	useEffect(() => {
		setRangeText(formatA1Range(chart.range));
	}, [chart.id, chart.range]);
	const rangeInvalid = variant === "panel" && parseA1Range(rangeText) === null;

	const toggle = (
		key: "showTitle" | "showDescription" | "showLegend" | "showDataLabels" | "showAxisLabels" | "showGridlines",
		label: string,
		defaultOn: boolean,
	) => (
		<label key={key} className="flex items-center gap-2 text-xs font-medium text-fg-body">
			<Checkbox
				checked={options[key] ?? defaultOn}
				onChange={(e) => setOptions({ [key]: e.target.checked })}
			/>
			{label}
		</label>
	);

	const swatchRow = (
		current: string | undefined,
		onPick: (color: string | null) => void,
		swatches: string[],
		autoLabel: string,
	) => (
		<span className="flex flex-wrap items-center gap-1">
			<button
				type="button"
				title={autoLabel}
				aria-label={autoLabel}
				aria-pressed={!current}
				onClick={() => onPick(null)}
				className={`flex h-6 items-center rounded-md border px-1.5 text-[10px] font-medium ${
					!current ? "border-emerald-600 bg-emerald-600/10 text-fg" : "border-line text-fg-muted hover:bg-surface-muted"
				}`}
			>
				{autoLabel}
			</button>
			{swatches.map((color) => (
				<button
					key={color}
					type="button"
					title={color}
					aria-label={color}
					aria-pressed={current === color}
					onClick={() => onPick(color)}
					className={`h-6 w-6 rounded-md border ${current === color ? "ring-2 ring-emerald-600 ring-offset-1" : "border-line"}`}
					style={{ backgroundColor: color }}
				/>
			))}
			<input
				type="color"
				aria-label={autoLabel}
				value={current ?? "#1a73e8"}
				onChange={(e) => onPick(e.target.value)}
				className="h-6 w-8 shrink-0 cursor-pointer rounded-md border border-line bg-transparent p-0.5"
			/>
		</span>
	);

	return (
		<div className="space-y-3">
			{variant === "panel" && (
				<>
					<div className="flex flex-wrap gap-1.5" role="group" aria-label={t("sheets.chartType")}>
						{(["bar", "line", "pie", "box"] as SheetChartType[]).map((type) => (
							<button
								key={type}
								type="button"
								aria-pressed={chart.type === type}
								onClick={() => onChange({ ...chart, type })}
								className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${chart.type === type ? "bg-emerald-600 text-white" : "bg-surface-muted text-fg-body hover:text-fg"}`}
							>
								{type === "box" ? wave1Text(locale, "sheets.wave1.chartBox") : t(type === "bar" ? "sheets.chartBar" : type === "line" ? "sheets.chartLine" : "sheets.chartPie")}
							</button>
						))}
					</div>
					<label className="block space-y-1 text-xs font-medium text-fg-muted">
						{t("sheets.chartTitle")}
						<input
							value={chart.title}
							onChange={(e) => onChange({ ...chart, title: e.target.value })}
							placeholder={t("sheets.chartUntitled")}
							className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-emerald-500"
						/>
					</label>
					<label className="block space-y-1 text-xs font-medium text-fg-muted">
						{t("sheets.chartAddData")}
						<input
							value={rangeText}
							onChange={(e) => {
								setRangeText(e.target.value);
								const range = parseA1Range(e.target.value);
								if (range) onChange({ ...chart, range });
							}}
							placeholder="A1:B5"
							className={`w-full rounded-lg border bg-surface-subtle px-3 py-2 font-mono text-sm text-fg outline-none focus:border-emerald-500 ${rangeInvalid ? "border-red-500" : "border-line"}`}
						/>
						{rangeInvalid && <span className="block text-xs font-medium text-red-600">{t("sheets.chartInvalidRange")}</span>}
					</label>
				</>
			)}

			<div className="space-y-1">
				<p className="text-xs font-medium text-fg-muted">{t("sheets.chartBackground")}</p>
				{swatchRow(
					options.background || undefined,
					(color) => setOptions({ background: color ?? undefined }),
					BACKGROUND_SWATCHES,
					t("sheets.chartColorAuto"),
				)}
			</div>

			{colorRows.length > 0 && (
				<div className="space-y-1.5">
					<p className="text-xs font-medium text-fg-muted">
						{t(chart.type === "pie" ? "sheets.chartSliceColors" : "sheets.chartSeriesColors")}
					</p>
					{colorRows.map(({ label, index }) => (
						<div key={index} className="flex flex-wrap items-center gap-x-2 gap-y-1">
							<span className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-xs text-fg-body">
								<span
									className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
									style={{ backgroundColor: chartSeriesColor(options, index) }}
								/>
								<span className="truncate">{label}</span>
							</span>
							{swatchRow(
								options.seriesColors?.[index] ?? undefined,
								(color) => setSeriesColor(index, color),
								CHART_PALETTE,
								t("sheets.chartColorAuto"),
							)}
						</div>
					))}
				</div>
			)}

			<label className="block space-y-1 text-xs font-medium text-fg-muted">
				{t("sheets.chartDescription")}
				<input
					value={options.description ?? ""}
					onChange={(e) => setOptions({ description: e.target.value || undefined })}
					placeholder={t("sheets.chartDescriptionPlaceholder")}
					className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-emerald-500"
				/>
			</label>

			<div className="grid grid-cols-2 gap-x-3 gap-y-2">
				{toggle("showTitle", t("sheets.chartShowTitle"), true)}
				{toggle("showDescription", t("sheets.chartShowDescription"), true)}
				{toggle("showLegend", t("sheets.chartShowLegend"), chart.type === "pie" || data.series.length > 1)}
				{toggle("showDataLabels", t("sheets.chartDataLabels"), false)}
				{chart.type !== "pie" && toggle("showAxisLabels", t("sheets.chartAxisLabels"), true)}
				{chart.type !== "pie" && toggle("showGridlines", t("sheets.chartGridlines"), true)}
			</div>

			{chart.type !== "pie" && (
				<div className="grid grid-cols-2 gap-2">
					<label className="block space-y-1 text-xs font-medium text-fg-muted">
						{t("sheets.chartXAxisTitle")}
						<input
							value={options.xAxisTitle ?? ""}
							onChange={(e) => setOptions({ xAxisTitle: e.target.value || undefined })}
							className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-emerald-500"
						/>
					</label>
					<label className="block space-y-1 text-xs font-medium text-fg-muted">
						{t("sheets.chartYAxisTitle")}
						<input
							value={options.yAxisTitle ?? ""}
							onChange={(e) => setOptions({ yAxisTitle: e.target.value || undefined })}
							className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-emerald-500"
						/>
					</label>
				</div>
			)}
		</div>
	);
}
