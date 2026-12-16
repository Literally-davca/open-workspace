"use client";

import { useMemo, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { SheetChartView } from "@/components/workspace/sheet-chart-view";
import { authFetch } from "@/lib/auth/client";
import type { TranslationKey } from "@/lib/i18n/types";
import {
	columnLabel,
	extractGrid,
	parseA1Range,
	type GridValue,
	type SheetChart,
} from "@/lib/workspace/sheets-charts";
import {
	inferSmartFill,
	MAX_SMART_FILL_ROWS,
	type ChartProposal,
	type SheetsAiErrorCode,
	type SmartFillExample,
	type TableProposal,
} from "@/lib/workspace/sheets-ai";

export type SheetsAiDialogKind = "function" | "smart-fill" | "table" | "chart";

/** i18n key for a Sheets AI error code (cell text and dialog messages share it). */
export function sheetsAiErrorKey(code: SheetsAiErrorCode): TranslationKey {
	switch (code) {
		case "invalid_prompt":
			return "sheets.aiErrorInvalidPrompt";
		case "prompt_too_long":
			return "sheets.aiErrorPromptTooLong";
		case "input_too_large":
			return "sheets.aiErrorInputTooLarge";
		case "disabled":
			return "sheets.aiErrorDisabled";
		case "not_configured":
			return "sheets.aiErrorNotConfigured";
		case "rate_limited":
			return "sheets.aiErrorRateLimited";
		case "forbidden":
			return "sheets.aiErrorForbidden";
		default:
			return "sheets.aiErrorFailed";
	}
}

type SheetsAiResponse =
	| { kind: "cell"; result: string }
	| { kind: "smart-fill"; values: (string | null)[] }
	| { kind: "table"; proposal: TableProposal }
	| { kind: "chart"; proposal: ChartProposal };

/** One Sheets AI call; throws the server's error code as a SheetsAiErrorCode. */
export async function callSheetsAi(
	fileId: string,
	locale: string,
	request: Record<string, unknown>,
): Promise<SheetsAiResponse> {
	const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}/sheets-ai`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ locale, request }),
	});
	const data = (await res.json().catch(() => null)) as (SheetsAiResponse & { error?: string }) | null;
	if (!res.ok || !data || data.error) {
		throw new Error(data?.error ?? "provider_failed");
	}
	return data;
}

function errorKeyOf(error: unknown): TranslationKey {
	return sheetsAiErrorKey((error instanceof Error ? error.message : "provider_failed") as SheetsAiErrorCode);
}

const inputClass =
	"w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-emerald-500";
const labelClass = "block space-y-1 text-xs font-medium text-fg-muted";
const cancelClass =
	"whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted";
const primaryClass =
	"whitespace-nowrap rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40";

function DialogShell({
	title,
	onClose,
	children,
}: {
	title: string;
	onClose: () => void;
	children: React.ReactNode;
}) {
	return (
		<div
			className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div className="ep-palette-in max-h-full w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl border border-line bg-surface p-5 shadow-2xl">
				<h3 className="text-base font-semibold text-fg">{title}</h3>
				{children}
			</div>
		</div>
	);
}

function parseColumnLetters(text: string): number | null {
	const match = /^\$?([A-Za-z]{1,3})$/.exec(text.trim());
	if (!match) return null;
	let col = 0;
	for (const ch of match[1]!.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
	return col - 1;
}

export function SheetsAiDialog({
	kind,
	fileId,
	snapshot,
	sheetId,
	selectionRangeText,
	onClose,
	onInsertFormula,
	onApplySmartFill,
	onInsertTable,
	onInsertChart,
}: {
	kind: SheetsAiDialogKind;
	fileId: string;
	snapshot: Record<string, unknown> | null;
	sheetId: string;
	selectionRangeText: string;
	onClose: () => void;
	onInsertFormula: (formula: string) => void;
	onApplySmartFill: (targetCol: number, valuesByRow: Map<number, string>) => void;
	onInsertTable: (proposal: TableProposal) => void;
	onInsertChart: (proposal: ChartProposal) => void;
}) {
	const { t, locale } = useLanguage();
	const [prompt, setPrompt] = useState("");
	const [refRange, setRefRange] = useState(selectionRangeText.includes(":") ? selectionRangeText : "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [tableProposal, setTableProposal] = useState<TableProposal | null>(null);
	const [chartProposal, setChartProposal] = useState<ChartProposal | null>(null);

	const selection = parseA1Range(selectionRangeText);
	const [sourceRangeText, setSourceRangeText] = useState(selectionRangeText);
	const [targetColumnText, setTargetColumnText] = useState(
		selection ? columnLabel(selection.endCol + 1) : "B",
	);
	const [aiValues, setAiValues] = useState<(string | null)[] | null>(null);
	const [aiTriedFor, setAiTriedFor] = useState("");

	const smartFill = useMemo(() => {
		const range = parseA1Range(sourceRangeText);
		const targetCol = parseColumnLetters(targetColumnText);
		// The target is a neighbouring column, never part of the source.
		if (!range || targetCol === null || (targetCol >= range.startCol && targetCol <= range.endCol)) return null;
		const rows = Math.min(range.endRow - range.startRow + 1, MAX_SMART_FILL_ROWS);
		const sourceGrid = extractGrid(snapshot, sheetId, { ...range, endRow: range.startRow + rows - 1 });
		const targetGrid = extractGrid(snapshot, sheetId, {
			startRow: range.startRow,
			endRow: range.startRow + rows - 1,
			startCol: targetCol,
			endCol: targetCol,
		});
		const examples: SmartFillExample[] = [];
		const fillRows: { row: number; source: GridValue[] }[] = [];
		sourceGrid.forEach((source, i) => {
			const target = targetGrid[i]?.[0];
			const sourceBlank = source.every((value) => value === null || value === undefined || String(value).trim() === "");
			if (sourceBlank) return;
			if (target !== null && target !== undefined && String(target).trim() !== "") {
				examples.push({ source, target: String(target) });
			} else {
				fillRows.push({ row: range.startRow + i, source });
			}
		});
		const local = examples.length && fillRows.length ? inferSmartFill(examples, fillRows.map((r) => r.source)) : null;
		return { range, targetCol, examples, fillRows, local };
	}, [snapshot, sheetId, sourceRangeText, targetColumnText]);

	const smartFillKey = `${sourceRangeText}|${targetColumnText}`;
	const smartFillValues =
		smartFill?.local?.values ?? (aiTriedFor === smartFillKey ? aiValues : null);
	const smartFillFilled = smartFillValues?.filter((value) => value !== null && value !== "").length ?? 0;

	async function runSmartFillAi() {
		if (!smartFill) return;
		setBusy(true);
		setError(null);
		try {
			const capRow = (row: GridValue[]) =>
				row.slice(0, 16).map((value) => (typeof value === "string" ? value.slice(0, 500) : value));
			const data = await callSheetsAi(fileId, locale, {
				kind: "smart-fill",
				examples: smartFill.examples
					.slice(0, 10)
					.map((e) => ({ source: capRow(e.source), target: e.target.slice(0, 500) })),
				rows: smartFill.fillRows.map((r) => capRow(r.source)),
			});
			if (data.kind === "smart-fill") {
				setAiValues(data.values);
				setAiTriedFor(smartFillKey);
			}
		} catch (err) {
			setError(t(errorKeyOf(err)));
			setAiValues(null);
			setAiTriedFor(smartFillKey);
		} finally {
			setBusy(false);
		}
	}

	async function runGenerate() {
		setBusy(true);
		setError(null);
		setTableProposal(null);
		setChartProposal(null);
		try {
			if (kind === "table") {
				const data = await callSheetsAi(fileId, locale, { kind: "table", prompt: prompt.trim() });
				if (data.kind === "table") setTableProposal(data.proposal);
			} else {
				const range = parseA1Range(selectionRangeText);
				const grid = range
					? extractGrid(snapshot, sheetId, range)
							.slice(0, 200)
							.map((row) => row.slice(0, 16).map((value) => (typeof value === "string" ? value.slice(0, 500) : value)))
					: [];
				const data = await callSheetsAi(fileId, locale, {
					kind: "chart",
					prompt: prompt.trim(),
					rangeText: selectionRangeText,
					grid,
				});
				if (data.kind === "chart") setChartProposal(data.proposal);
			}
		} catch (err) {
			const key = errorKeyOf(err);
			setError(key === "sheets.aiErrorFailed" ? t("sheets.aiGenerateFailed") : t(key));
		} finally {
			setBusy(false);
		}
	}

	if (kind === "function") {
		const refValid = refRange.trim() === "" || parseA1Range(refRange) !== null;
		return (
			<DialogShell title={t("sheets.aiFunctionTitle")} onClose={onClose}>
				<p className="text-xs text-fg-muted">{t("sheets.aiFunctionHint")}</p>
				<label className={labelClass}>
					{t("sheets.aiPrompt")}
					<textarea
						value={prompt}
						onChange={(e) => setPrompt(e.target.value)}
						placeholder={t("sheets.aiPromptPlaceholder")}
						rows={3}
						className={inputClass}
					/>
				</label>
				<label className={labelClass}>
					{t("sheets.aiRefRange")}
					<input
						value={refRange}
						onChange={(e) => setRefRange(e.target.value)}
						placeholder={t("sheets.aiRefRangePlaceholder")}
						className={`${inputClass} font-mono`}
					/>
				</label>
				{!refValid && <p className="text-xs font-medium text-red-600">{t("sheets.chartInvalidRange")}</p>}
				<div className="flex justify-end gap-2">
					<button type="button" onClick={onClose} className={cancelClass}>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						disabled={!prompt.trim() || !refValid}
						onClick={() => {
							const escaped = prompt.trim().replace(/"/g, '""');
							const ref = refRange.trim() ? `, ${refRange.trim().toUpperCase()}` : "";
							onInsertFormula(`=AI("${escaped}"${ref})`);
						}}
						className={primaryClass}
					>
						{t("sheets.aiInsert")}
					</button>
				</div>
			</DialogShell>
		);
	}

	if (kind === "smart-fill") {
		return (
			<DialogShell title={t("sheets.smartFillTitle")} onClose={onClose}>
				<p className="text-xs text-fg-muted">{t("sheets.smartFillHint")}</p>
				<div className="grid grid-cols-2 gap-2">
					<label className={labelClass}>
						{t("sheets.smartFillSource")}
						<input
							value={sourceRangeText}
							onChange={(e) => setSourceRangeText(e.target.value)}
							placeholder="A2:B20"
							className={`${inputClass} font-mono`}
						/>
					</label>
					<label className={labelClass}>
						{t("sheets.smartFillTarget")}
						<input
							value={targetColumnText}
							onChange={(e) => setTargetColumnText(e.target.value)}
							placeholder="C"
							className={`${inputClass} font-mono`}
						/>
					</label>
				</div>
				{!smartFill ? (
					<p className="text-xs font-medium text-red-600">{t("sheets.chartInvalidRange")}</p>
				) : smartFill.examples.length === 0 ? (
					<p className="text-xs font-medium text-red-600">{t("sheets.smartFillNoExamples")}</p>
				) : (
					<>
						<p className="text-xs text-fg-muted">
							{smartFill.local
								? t("sheets.smartFillPatternLocal")
								: smartFillValues
									? t("sheets.smartFillPatternAi")
									: t("sheets.smartFillNoPattern")}{" "}
							{smartFillFilled > 0 && `(${smartFillFilled} ${t("sheets.smartFillFilled")})`}
						</p>
						{smartFillValues && (
							<div className="max-h-56 overflow-y-auto rounded-xl border border-line">
								<table className="w-full text-sm">
									<thead>
										<tr className="bg-surface-muted text-left text-xs text-fg-muted">
											<th className="px-3 py-2 font-semibold">{t("sheets.smartFillSource")}</th>
											<th className="px-3 py-2 font-semibold">
												{columnLabel(smartFill.targetCol)} · {t("sheets.smartFillPreview")}
											</th>
										</tr>
									</thead>
									<tbody>
										{smartFill.fillRows.map((fillRow, i) => (
											<tr key={fillRow.row} className="border-t border-line/60">
												<td className="px-3 py-1.5 text-fg-muted">
													{fillRow.source.map((value) => (value === null || value === undefined ? "" : String(value))).join(" | ")}
												</td>
												<td className="px-3 py-1.5 font-medium text-fg">{smartFillValues[i] ?? "—"}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</>
				)}
				{error && <p className="text-xs font-medium text-red-600">{error}</p>}
				<div className="flex justify-end gap-2">
					<button type="button" onClick={onClose} className={cancelClass}>
						{t("common.cancel")}
					</button>
					{smartFill && !smartFill.local && smartFill.examples.length > 0 && smartFill.fillRows.length > 0 && (
						<button type="button" disabled={busy} onClick={() => void runSmartFillAi()} className={primaryClass}>
							{busy ? t("sheets.aiWorking") : t("sheets.aiGenerate")}
						</button>
					)}
					<button
						type="button"
						disabled={!smartFill || smartFillFilled === 0}
						onClick={() => {
							if (!smartFill || !smartFillValues) return;
							const valuesByRow = new Map<number, string>();
							smartFill.fillRows.forEach((fillRow, i) => {
								const value = smartFillValues[i];
								if (value !== null && value !== undefined && value !== "") valuesByRow.set(fillRow.row, value);
							});
							onApplySmartFill(smartFill.targetCol, valuesByRow);
						}}
						className={primaryClass}
					>
						{t("sheets.smartFillAccept")}
					</button>
				</div>
			</DialogShell>
		);
	}

	// table / chart generation
	const chartDraft: SheetChart | null = chartProposal
		? { id: "draft", type: chartProposal.type, title: chartProposal.title, sheetId, range: chartProposal.range }
		: null;
	return (
		<DialogShell title={t("sheets.aiGenerateTitle")} onClose={onClose}>
			<p className="text-xs text-fg-muted">
				{t(kind === "table" ? "sheets.aiGenerateTableHint" : "sheets.aiGenerateChartHint")}
			</p>
			<label className={labelClass}>
				{t("sheets.aiPrompt")}
				<textarea
					value={prompt}
					onChange={(e) => setPrompt(e.target.value)}
					placeholder={t(kind === "table" ? "sheets.aiGeneratePlaceholderTable" : "sheets.aiGeneratePlaceholderChart")}
					rows={3}
					className={inputClass}
				/>
			</label>
			{error && <p className="text-xs font-medium text-red-600">{error}</p>}
			{tableProposal && (
				<div className="max-h-64 overflow-auto rounded-xl border border-line">
					<table className="w-full text-sm">
						<thead>
							<tr className="bg-surface-muted text-left text-xs text-fg-muted">
								{tableProposal.columns.map((column, i) => (
									<th key={i} className="px-3 py-2 font-semibold">{column}</th>
								))}
							</tr>
						</thead>
						<tbody>
							{tableProposal.rows.map((row, r) => (
								<tr key={r} className="border-t border-line/60">
									{row.map((cell, c) => (
										<td key={c} className={`px-3 py-1.5 text-fg ${typeof cell === "string" && cell.startsWith("=") ? "font-mono text-xs" : ""}`}>
											{cell === null ? "" : String(cell)}
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{chartDraft && (
				<div className="rounded-xl border border-line bg-surface-subtle p-2">
					<SheetChartView chart={chartDraft} snapshot={snapshot} compact />
				</div>
			)}
			<div className="flex justify-end gap-2">
				<button type="button" onClick={onClose} className={cancelClass}>
					{t("common.cancel")}
				</button>
				<button
					type="button"
					disabled={busy || !prompt.trim()}
					onClick={() => void runGenerate()}
					className={primaryClass}
				>
					{busy ? t("sheets.aiWorking") : t("sheets.aiGenerate")}
				</button>
				{kind === "table" && tableProposal && (
					<button type="button" onClick={() => onInsertTable(tableProposal)} className={primaryClass}>
						{t("sheets.aiGenerateInsertTable")}
					</button>
				)}
				{kind === "chart" && chartProposal && (
					<button type="button" onClick={() => onInsertChart(chartProposal)} className={primaryClass}>
						{t("sheets.aiGenerateInsertChart")}
					</button>
				)}
			</div>
		</DialogShell>
	);
}
