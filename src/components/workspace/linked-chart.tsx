"use client";

/**
 * Linked-chart UI shared by Sheets (download), Slides and Docs (embed):
 * - `ChartDownloadButtons` — PNG/SVG download of a chart in the Sheets panel.
 * - `LinkedChartView` — a live embed: polls the source workbook's chart API
 *   (revision-aware, pauses in hidden tabs) so edits in Sheets show up in
 *   every deck/document the chart is inserted into. The API enforces the
 *   viewer's access to the source file; without it a placeholder with the
 *   stored title/source snapshot is shown instead of the data.
 * - `InsertLinkedChartDialog` — pick a source spreadsheet, then one of its
 *   charts (with live preview), for the Slides/Docs Insert menus.
 * - `LinkedChartNode` — the TipTap block node Docs stores the reference in
 *   (`<div data-ep-linked-chart …>` in the document HTML; no data copied).
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Node, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { Download, LockKeyhole, Trash2 } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Select } from "@/design-system";
import { SheetChartView } from "@/components/workspace/sheet-chart-view";
import { parseWrapMode, ResizableMediaFrame } from "@/components/workspace/resizable-media-frame";
import { buildSnapshotFromInlineChart, type InlineChartSpec } from "@/components/workspace/inline-chart-node";
import { authFetch } from "@/lib/auth/client";
import {
	buildChartSvg,
	chartDownloadName,
	newLinkedChartRef,
	sanitizeLinkedChartRef,
	type LinkedChartRef,
} from "@/lib/workspace/linked-chart";
import {
	chartDataFromGrid,
	extractGrid,
	type ChartData,
	type SheetChart,
} from "@/lib/workspace/sheets-charts";

type ChartPayload = {
	chart: SheetChart;
	data: ChartData;
	file: { id: string; name: string };
	revision: number;
	updatedAt: string;
};

const POLL_MS = 10_000;

function saveBlob(blob: Blob, filename: string) {
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = filename;
	a.click();
	// Revoke after the click has been dispatched; immediate revoke can
	// cancel the download in some browsers.
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** PNG + SVG download for a chart rendered from `snapshot` (Sheets panel). */
export function ChartDownloadButtons({
	chart,
	snapshot,
}: {
	chart: SheetChart;
	snapshot: Record<string, unknown> | null;
}) {
	const { t, locale } = useLanguage();
	const [busy, setBusy] = useState<"png" | "svg" | null>(null);

	const svg = useCallback(() => {
		const data = chartDataFromGrid(extractGrid(snapshot, chart.sheetId, chart.range));
		return buildChartSvg(chart, data, {
			locale: locale === "cs" ? "cs-CZ" : undefined,
			untitledLabel: t("sheets.chartUntitled"),
			noDataLabel: t("sheets.chartNoData"),
		});
	}, [chart, locale, snapshot, t]);

	const downloadSvg = useCallback(() => {
		saveBlob(
			new Blob([svg()], { type: "image/svg+xml;charset=utf-8" }),
			`${chartDownloadName(chart.title || t("sheets.chartUntitled"))}.svg`,
		);
	}, [chart.title, svg, t]);

	const downloadPng = useCallback(async () => {
		setBusy("png");
		try {
			const svgUrl = URL.createObjectURL(new Blob([svg()], { type: "image/svg+xml;charset=utf-8" }));
			try {
				const image = new Image();
				await new Promise<void>((resolve, reject) => {
					image.onload = () => resolve();
					image.onerror = () => reject(new Error("svg load failed"));
					image.src = svgUrl;
				});
				const canvas = document.createElement("canvas");
				canvas.width = image.naturalWidth * 2;
				canvas.height = image.naturalHeight * 2;
				const context = canvas.getContext("2d");
				if (!context) throw new Error("canvas unavailable");
				context.fillStyle = "#ffffff";
				context.fillRect(0, 0, canvas.width, canvas.height);
				context.drawImage(image, 0, 0, canvas.width, canvas.height);
				const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
				if (!blob) throw new Error("png encode failed");
				saveBlob(blob, `${chartDownloadName(chart.title || t("sheets.chartUntitled"))}.png`);
			} finally {
				URL.revokeObjectURL(svgUrl);
			}
		} catch {
			// Rasterising failed (exotic browser): the SVG is the same chart.
			downloadSvg();
		} finally {
			setBusy(null);
		}
	}, [chart.title, downloadSvg, svg, t]);

	const buttonClass =
		"inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted disabled:opacity-40";
	return (
		<span className="inline-flex items-center gap-0.5">
			<button type="button" className={buttonClass} disabled={busy !== null} onClick={() => void downloadPng()} title={t("sheets.chartDownloadPng")}>
				<Download size={13} /> PNG
			</button>
			<button type="button" className={buttonClass} disabled={busy !== null} onClick={downloadSvg} title={t("sheets.chartDownloadSvg")}>
				<Download size={13} /> SVG
			</button>
		</span>
	);
}

/** Synthetic workbook snapshot so SheetChartView renders API-provided data. */
function snapshotFromData(chart: SheetChart, data: ChartData): Record<string, unknown> {
	const cellData: Record<string, Record<string, { v: string | number }>> = {};
	const put = (row: number, col: number, value: string | number | null) => {
		if (value === null) return;
		(cellData[String(row)] ??= {})[String(col)] = { v: value };
	};
	// Header row + label column, exactly the shape chartDataFromGrid reads back.
	data.series.forEach((series, sIdx) => put(0, sIdx + 1, series.name));
	data.labels.forEach((label, row) => {
		put(row + 1, 0, label);
		data.series.forEach((series, sIdx) => put(row + 1, sIdx + 1, series.values[row] ?? null));
	});
	return { sheets: { [chart.sheetId]: { cellData } } };
}

type ViewState =
	| { kind: "loading" }
	| { kind: "ok"; payload: ChartPayload }
	| { kind: "forbidden" }
	| { kind: "missing" }
	| { kind: "error" };

/**
 * Live linked chart. Polls the source every {@link POLL_MS} with the last
 * seen revision (the API answers `unchanged` cheaply), refreshes on tab
 * focus, and keeps the last good render if a poll fails transiently.
 */
export function LinkedChartView({
	chartRef,
	compact = false,
	onRemove,
}: {
	chartRef: LinkedChartRef;
	compact?: boolean;
	onRemove?: () => void;
}) {
	const { t } = useLanguage();
	const [state, setState] = useState<ViewState>({ kind: "loading" });
	const revisionRef = useRef<number | null>(null);
	const stateRef = useRef(state);
	stateRef.current = state;

	const load = useCallback(async () => {
		const since = revisionRef.current;
		const query = new URLSearchParams({ chartId: chartRef.chartId });
		if (since !== null) query.set("since", String(since));
		let res: Response;
		try {
			res = await authFetch(
				`/api/workspace/files/${encodeURIComponent(chartRef.sourceFileId)}/chart?${query.toString()}`,
			);
		} catch {
			if (stateRef.current.kind !== "ok") setState({ kind: "error" });
			return;
		}
		if (res.status === 403) {
			revisionRef.current = null;
			setState({ kind: "forbidden" });
			return;
		}
		if (res.status === 404) {
			revisionRef.current = null;
			setState({ kind: "missing" });
			return;
		}
		if (!res.ok) {
			if (stateRef.current.kind !== "ok") setState({ kind: "error" });
			return;
		}
		const body = (await res.json().catch(() => null)) as
			| (ChartPayload & { unchanged?: boolean })
			| null;
		if (!body) return;
		if (body.unchanged) return;
		revisionRef.current = body.revision;
		setState({ kind: "ok", payload: body });
	}, [chartRef.chartId, chartRef.sourceFileId]);

	useEffect(() => {
		revisionRef.current = null;
		setState({ kind: "loading" });
		void load();
		const timer = setInterval(() => {
			if (document.visibilityState === "visible") void load();
		}, POLL_MS);
		const onVisible = () => {
			if (document.visibilityState === "visible") void load();
		};
		document.addEventListener("visibilitychange", onVisible);
		window.addEventListener("focus", onVisible);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisible);
			window.removeEventListener("focus", onVisible);
		};
	}, [load]);

	const title = chartRef.title || t("sheets.chartUntitled");
	const removeButton = onRemove ? (
		<button
			type="button"
			onClick={onRemove}
			title={t("sheets.chartDelete")}
			aria-label={t("sheets.chartDelete")}
			className="rounded-full p-1 text-red-600 transition-colors hover:bg-red-500/10"
		>
			<Trash2 size={13} />
		</button>
	) : null;

	if (state.kind !== "ok") {
		const message =
			state.kind === "loading"
				? t("workspace.linkedChart.loading")
				: state.kind === "forbidden"
					? t("workspace.linkedChart.noAccess")
					: state.kind === "missing"
						? t("workspace.linkedChart.missing")
						: t("workspace.linkedChart.error");
		return (
			<div className="rounded-xl border border-dashed border-line bg-surface-subtle px-4 py-6 text-center">
				<p className="flex items-center justify-center gap-1.5 text-sm font-semibold text-fg">
					{state.kind === "forbidden" && <LockKeyhole size={14} />}
					{title}
				</p>
				{chartRef.sourceName && <p className="mt-0.5 truncate text-xs text-fg-muted">{chartRef.sourceName}</p>}
				<p className="mt-2 text-xs text-fg-muted">{message}</p>
				{state.kind === "error" && (
					<button
						type="button"
						onClick={() => void load()}
						className="mt-2 whitespace-nowrap rounded-full border border-line px-3 py-1 text-xs font-medium text-fg-body hover:bg-surface-muted"
					>
						{t("workspace.linkedChart.retry")}
					</button>
				)}
				{removeButton && <div className="mt-2 flex justify-center">{removeButton}</div>}
			</div>
		);
	}

	const { payload } = state;
	// The API data is already labels+series; render it through the same view
	// Sheets uses, over a synthetic snapshot anchored at A1.
	const renderChart: SheetChart = {
		...payload.chart,
		range: { startRow: 0, startCol: 0, endRow: payload.data.labels.length, endCol: payload.data.series.length },
	};
	return (
		<div className="min-w-0 rounded-xl border border-line bg-surface p-2 text-fg">
			<SheetChartView chart={renderChart} snapshot={snapshotFromData(payload.chart, payload.data)} compact={compact} />
			<div className="flex items-center justify-between gap-2 px-1 pt-1 text-[11px] text-fg-muted">
				<Link
					href={`/sheets/${encodeURIComponent(chartRef.sourceFileId)}`}
					target="_blank"
					rel="noopener noreferrer"
					className="min-w-0 truncate hover:text-fg hover:underline"
					title={t("workspace.linkedChart.openSource")}
				>
					{t("workspace.linkedChart.source", { name: payload.file.name.replace(/\.(opensheets|epsheet)$/i, "") })}
				</Link>
				<span className="inline-flex shrink-0 items-center gap-1">
					<span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
					{t("workspace.linkedChart.live")}
					{removeButton}
				</span>
			</div>
		</div>
	);
}

type SourceFile = { id: string; name: string; updatedAt: string };
type SourceChart = { chart: SheetChart; data: ChartData };

/** Picker: source spreadsheet → one of its charts, with live previews. */
export function InsertLinkedChartDialog({
	onClose,
	onInsert,
	onInsertInline,
}: {
	onClose: () => void;
	onInsert: (ref: LinkedChartRef) => void;
	onInsertInline?: (spec: InlineChartSpec) => void;
}) {
	const { t, locale } = useLanguage();
	const cs = locale === "cs";
	const [dialogTab, setDialogTab] = useState<"create" | "link">(onInsertInline ? "create" : "link");
	const [inlineTitle, setInlineTitle] = useState(cs ? "Můj graf" : "My chart");
	const [inlineType, setInlineType] = useState<"bar" | "line" | "pie">("bar");
	const [inlineRows, setInlineRows] = useState<Array<{ label: string; value: string }>>([
		{ label: "Q1", value: "12" },
		{ label: "Q2", value: "19" },
		{ label: "Q3", value: "15" },
		{ label: "Q4", value: "26" },
	]);
	const [files, setFiles] = useState<SourceFile[] | null>(null);
	const [search, setSearch] = useState("");
	const [selected, setSelected] = useState<SourceFile | null>(null);
	const [charts, setCharts] = useState<SourceChart[] | null>(null);
	const [error, setError] = useState(false);

	useEffect(() => {
		let active = true;
		void authFetch("/api/workspace/files?kind=sheet&limit=50")
			.then(async (res) => {
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				return (await res.json()) as { files: SourceFile[] };
			})
			.then((body) => {
				if (active) setFiles(body.files);
			})
			.catch(() => {
				if (active) setError(true);
			});
		return () => {
			active = false;
		};
	}, []);

	const pickFile = useCallback((file: SourceFile) => {
		setSelected(file);
		setCharts(null);
		setError(false);
		void authFetch(`/api/workspace/files/${encodeURIComponent(file.id)}/chart`)
			.then(async (res) => {
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				return (await res.json()) as { charts: SourceChart[] };
			})
			.then((body) => setCharts(body.charts))
			.catch(() => setError(true));
	}, []);

	const visibleFiles = useMemo(() => {
		const needle = search.trim().toLowerCase();
		return (files ?? []).filter((file) => !needle || file.name.toLowerCase().includes(needle));
	}, [files, search]);

	return (
		<div
			className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div className="ep-palette-in flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl">
				<div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5 pb-4">
					<h3 className="text-base font-semibold text-fg">{t("workspace.linkedChart.insertTitle")}</h3>
					{onInsertInline && (
						<div className="flex rounded-xl border border-line bg-surface-subtle p-0.5 text-xs font-medium">
							<button
								type="button"
								onClick={() => setDialogTab("create")}
								className={`flex-1 rounded-lg py-1.5 transition ${dialogTab === "create" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted"}`}
							>
								{cs ? "Vytvořit nový graf" : "Create new chart"}
							</button>
							<button
								type="button"
								onClick={() => setDialogTab("link")}
								className={`flex-1 rounded-lg py-1.5 transition ${dialogTab === "link" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted"}`}
							>
								{cs ? "Propojit z existujícího Sheets" : "Link from Sheets"}
							</button>
						</div>
					)}
					{dialogTab === "create" && onInsertInline ? (
						<div className="space-y-3">
							<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
								<input
									value={inlineTitle}
									onChange={(e) => setInlineTitle(e.target.value)}
									placeholder={cs ? "Název grafu" : "Chart title"}
									className="rounded-lg border border-line bg-surface-subtle px-3 py-1.5 text-sm text-fg outline-none focus:border-accent"
								/>
								<Select
									value={inlineType}
									onChange={(e) => setInlineType(e.target.value as "bar" | "line" | "pie")}
									containerClassName="bg-surface-subtle px-3" className="py-1.5 text-sm"
								>
									<option value="bar">{cs ? "Sloupcový graf" : "Bar chart"}</option>
									<option value="line">{cs ? "Čárový graf" : "Line chart"}</option>
									<option value="pie">{cs ? "Koláčový graf" : "Pie chart"}</option>
								</Select>
							</div>
							<div className="space-y-1.5 rounded-xl border border-line bg-surface-subtle p-2.5">
								<div className="grid grid-cols-[1fr_90px_28px] gap-1.5 text-[11px] font-semibold text-fg-muted">
									<span>{cs ? "Kategorie" : "Label"}</span>
									<span>{cs ? "Hodnota" : "Value"}</span>
									<span />
								</div>
								{inlineRows.map((row, idx) => (
									<div key={idx} className="grid grid-cols-[1fr_90px_28px] gap-1.5">
										<input
											value={row.label}
											onChange={(e) =>
												setInlineRows((prev) => prev.map((r, i) => (i === idx ? { ...r, label: e.target.value } : r)))
											}
											className="rounded-md border border-line bg-surface px-2 py-1 text-xs text-fg"
										/>
										<input
											type="number"
											value={row.value}
											onChange={(e) =>
												setInlineRows((prev) => prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))
											}
											className="rounded-md border border-line bg-surface px-2 py-1 text-xs text-fg"
										/>
										<button
											type="button"
											disabled={inlineRows.length <= 2}
											onClick={() => setInlineRows((prev) => prev.filter((_, i) => i !== idx))}
											className="rounded-md text-xs text-fg-muted hover:bg-red-500/10 hover:text-red-600 disabled:opacity-30"
										>
											×
										</button>
									</div>
								))}
								<button
									type="button"
									onClick={() => setInlineRows((prev) => [...prev, { label: `Bod ${prev.length + 1}`, value: "10" }])}
									className="text-xs font-medium text-accent hover:underline"
								>
									+ {cs ? "Přidat řádek" : "Add row"}
								</button>
							</div>
							{(() => {
								const previewSpec: InlineChartSpec = {
									id: "preview",
									title: inlineTitle.trim() || (cs ? "Graf" : "Chart"),
									chartType: inlineType,
									labels: inlineRows.map((r) => r.label.trim() || "—"),
									values: inlineRows.map((r) => Number(r.value) || 0),
								};
								const built = buildSnapshotFromInlineChart(previewSpec);
								return (
									<div className="rounded-xl border border-line bg-surface p-2">
										<SheetChartView chart={built.chart} snapshot={built.snapshot} compact />
									</div>
								);
							})()}
							<div className="flex justify-end">
								<button
									type="button"
									onClick={() => {
										onInsertInline({
											id: `ichart-${Date.now()}`,
											title: inlineTitle.trim() || (cs ? "Graf" : "Chart"),
											chartType: inlineType,
											labels: inlineRows.map((r) => r.label.trim() || "—"),
											values: inlineRows.map((r) => Number(r.value) || 0),
										});
										onClose();
									}}
									className="rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90"
								>
									{cs ? "Vložit graf" : "Insert chart"}
								</button>
							</div>
						</div>
					) : (
					<>
					<p className="text-xs text-fg-muted">{t("workspace.linkedChart.insertHint")}</p>
					{error && <p className="text-xs font-medium text-red-600">{t("workspace.linkedChart.error")}</p>}
					{!selected ? (
						<>
							<input
								value={search}
								onChange={(e) => setSearch(e.target.value)}
								placeholder={t("workspace.linkedChart.searchSheets")}
								className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-emerald-500"
							/>
							{files === null && !error ? (
								<p className="py-4 text-center text-xs text-fg-muted">{t("workspace.linkedChart.loading")}</p>
							) : visibleFiles.length === 0 ? (
								<p className="py-4 text-center text-xs text-fg-muted">{t("workspace.linkedChart.noSheets")}</p>
							) : (
								<ul className="divide-y divide-line/60 rounded-xl border border-line">
									{visibleFiles.map((file) => (
										<li key={file.id}>
											<button
												type="button"
												onClick={() => pickFile(file)}
												className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm text-fg transition-colors hover:bg-surface-muted"
											>
												<span className="min-w-0 truncate">{file.name.replace(/\.(opensheets|epsheet)$/i, "")}</span>
												<span className="shrink-0 text-[11px] text-fg-muted">
													{new Date(file.updatedAt).toLocaleDateString()}
												</span>
											</button>
										</li>
									))}
								</ul>
							)}
						</>
					) : (
						<>
							<button
								type="button"
								onClick={() => {
									setSelected(null);
									setCharts(null);
								}}
								className="whitespace-nowrap text-xs font-medium text-fg-muted hover:text-fg"
							>
								← {selected.name.replace(/\.(opensheets|epsheet)$/i, "")}
							</button>
							{charts === null && !error ? (
								<p className="py-4 text-center text-xs text-fg-muted">{t("workspace.linkedChart.loading")}</p>
							) : charts !== null && charts.length === 0 ? (
								<p className="py-4 text-center text-xs text-fg-muted">{t("workspace.linkedChart.noCharts")}</p>
							) : (
								<div className="space-y-3">
									{(charts ?? []).map(({ chart, data }) => (
										<button
											key={chart.id}
											type="button"
											onClick={() =>
												onInsert(newLinkedChartRef(selected.id, chart, selected.name.replace(/\.(opensheets|epsheet)$/i, "")))
											}
											className="block w-full rounded-xl border border-line bg-surface-subtle p-2 text-left transition-colors hover:border-emerald-500/60 hover:bg-surface-muted"
										>
											<SheetChartView
												chart={{
													...chart,
													range: { startRow: 0, startCol: 0, endRow: data.labels.length, endCol: data.series.length },
												}}
												snapshot={snapshotFromData(chart, data)}
												compact
											/>
										</button>
									))}
								</div>
							)}
						</>
					)}
					</>
					)}
				</div>
				<div className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-4">
					<button
						type="button"
						onClick={onClose}
						className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted"
					>
						{t("common.cancel")}
					</button>
				</div>
			</div>
		</div>
	);
}

function LinkedChartNodeView({ node, deleteNode, editor, selected, updateAttributes }: NodeViewProps) {
	const chartRef = sanitizeLinkedChartRef({
		id: node.attrs.refId,
		sourceFileId: node.attrs.sourceFileId,
		chartId: node.attrs.chartId,
		title: node.attrs.title,
		sourceName: node.attrs.sourceName,
	});
	return (
		<NodeViewWrapper contentEditable={false}>
			{chartRef ? (
				<ResizableMediaFrame
					editable={editor.isEditable}
					selected={selected}
					widthPx={node.attrs.widthPx ? Number(node.attrs.widthPx) : 520}
					wrapMode={parseWrapMode(node.attrs.wrapMode)}
					offsetX={Number(node.attrs.offsetX ?? 0)}
					offsetY={Number(node.attrs.offsetY ?? 0)}
					onChange={(patch) => updateAttributes(patch)}
					onDelete={editor.isEditable ? () => deleteNode() : undefined}
				>
					<LinkedChartView chartRef={chartRef} />
				</ResizableMediaFrame>
			) : null}
		</NodeViewWrapper>
	);
}

/**
 * Docs block node for a linked chart. Serializes to a plain div carrying
 * only the reference (source file + chart id + placeholder snapshots), so
 * the stored HTML, exports and co-editing payloads never contain chart data.
 */
export const LinkedChartNode = Node.create({
	name: "linkedChart",
	group: "block",
	atom: true,
	selectable: true,
	draggable: true,
	addAttributes() {
		return {
			refId: { default: null },
			sourceFileId: { default: null },
			chartId: { default: null },
			title: { default: null },
			sourceName: { default: null },
			widthPx: { default: 520 },
			wrapMode: { default: "inline" },
			offsetX: { default: 0 },
			offsetY: { default: 0 },
		};
	},
	parseHTML() {
		return [
			{
				tag: "div[data-ep-linked-chart]",
				getAttrs: (element) => {
					const el = element as HTMLElement;
					const ref = sanitizeLinkedChartRef({
						id: el.getAttribute("data-ref-id") ?? undefined,
						sourceFileId: el.getAttribute("data-source-file-id") ?? undefined,
						chartId: el.getAttribute("data-chart-id") ?? undefined,
						title: el.getAttribute("data-title") ?? undefined,
						sourceName: el.getAttribute("data-source-name") ?? undefined,
					});
					return ref
						? {
								refId: ref.id,
								sourceFileId: ref.sourceFileId,
								chartId: ref.chartId,
								title: ref.title ?? null,
								sourceName: ref.sourceName ?? null,
							}
						: false;
				},
			},
		];
	},
	renderHTML({ node }) {
		const attrs: Record<string, string> = {
			"data-ep-linked-chart": "",
			"data-ref-id": String(node.attrs.refId ?? ""),
			"data-source-file-id": String(node.attrs.sourceFileId ?? ""),
			"data-chart-id": String(node.attrs.chartId ?? ""),
		};
		if (node.attrs.title) attrs["data-title"] = String(node.attrs.title);
		if (node.attrs.sourceName) attrs["data-source-name"] = String(node.attrs.sourceName);
		// Fallback text for HTML/Markdown/DOCX exports, which cannot render
		// the live chart; the editor replaces it with the node view.
		const label = [node.attrs.title, node.attrs.sourceName].filter(Boolean).join(" — ");
		return ["div", attrs, ["p", {}, label ? `[Linked chart: ${label}]` : "[Linked chart]"]];
	},
	addNodeView() {
		return ReactNodeViewRenderer(LinkedChartNodeView);
	},
});
