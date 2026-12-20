"use client";

/**
 * Sheets wave-1 dialogs: AI formula repair (explain + propose + confirm),
 * slicers, IMPORTRANGE / FINANCE insertion (+ admin finance provider
 * settings) and Connected Sheets sources. Strings come from wave1-i18n
 * (local EN/CS dictionary with English fallback) until the parent patch
 * lifts them into the locale catalogs.
 */

import { useEffect, useMemo, useState } from "react";
import { Select } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { columnLabel, extractGrid, parseA1Range, type GridValue } from "@/lib/workspace/sheets-charts";
import {
	FINANCE_ATTRIBUTES,
	slicerDistinctValues,
	type ConnectedKind,
	type ConnectedSource,
	type FinanceSettings,
	type FormulaRepairProposal,
	type SheetSlicer,
} from "@/lib/workspace/sheets-wave1";
import { wave1Text, type Wave1StringKey } from "@/lib/workspace/wave1-i18n";

export type SheetsWave1DialogKind = "repair" | "slicers" | "import" | "finance" | "connected";

const inputClass =
	"w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-emerald-500";
const labelClass = "block space-y-1 text-xs font-medium text-fg-muted";
const cancelClass =
	"whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted";
const primaryClass =
	"whitespace-nowrap rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40";

export async function callSheetsWave1(fileId: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
	const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}/sheets-wave1`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	const data = (await res.json().catch(() => null)) as (Record<string, unknown> & { error?: string }) | null;
	if (!res.ok || !data || data.error) throw new Error(data?.error ?? "provider_failed");
	return data;
}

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

export function SheetsWave1Dialog({
	kind,
	fileId,
	snapshot,
	sheetId,
	selectionRangeText,
	selectedFormula,
	slicers,
	onSlicersChange,
	connected,
	onConnectedChange,
	onMaterializeConnected,
	onInsertFormula,
	onApplyRepairedFormula,
	onClose,
}: {
	kind: SheetsWave1DialogKind;
	fileId: string;
	snapshot: Record<string, unknown> | null;
	sheetId: string;
	selectionRangeText: string;
	/** Formula of the selected cell (repair dialog), null when it has none. */
	selectedFormula: string | null;
	slicers: SheetSlicer[];
	onSlicersChange: (next: SheetSlicer[]) => void;
	connected: ConnectedSource[];
	onConnectedChange: (next: ConnectedSource[]) => void;
	onMaterializeConnected: (source: ConnectedSource, grid: GridValue[][]) => void;
	onInsertFormula: (formula: string) => void;
	onApplyRepairedFormula: (formula: string) => void;
	onClose: () => void;
}) {
	const { locale } = useLanguage();
	const w = (key: Wave1StringKey, vars?: Record<string, string | number>) => wave1Text(locale, key, vars);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	const fail = (err: unknown) =>
		setError(w("sheets.wave1.failed", { error: err instanceof Error ? err.message : "provider_failed" }));

	/* ---------------------------------------------------------- repair */
	const [repairErrorText, setRepairErrorText] = useState("");
	const [repairProposal, setRepairProposal] = useState<FormulaRepairProposal | null>(null);
	const selection = parseA1Range(selectionRangeText);
	const cellLabel = selection ? `${columnLabel(selection.startCol)}${selection.startRow + 1}` : selectionRangeText;

	async function runRepair() {
		if (!selectedFormula) return;
		setBusy(true);
		setError(null);
		setRepairProposal(null);
		try {
			const contextRange = selection
				? {
						startRow: Math.max(0, selection.startRow - 2),
						endRow: selection.startRow + 2,
						startCol: Math.max(0, selection.startCol - 2),
						endCol: selection.startCol + 2,
					}
				: null;
			const context = contextRange
				? extractGrid(snapshot, sheetId, contextRange)
						.map((row) => row.map((cell) => (cell === null || cell === undefined ? "" : String(cell).slice(0, 80))).join(" | "))
						.join("\n")
				: undefined;
			const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}/sheets-ai`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					locale,
					request: {
						kind: "formula-repair",
						cell: cellLabel,
						formula: selectedFormula,
						...(repairErrorText.trim() ? { errorText: repairErrorText.trim() } : {}),
						...(context ? { context } : {}),
					},
				}),
			});
			const data = (await res.json().catch(() => null)) as { proposal?: FormulaRepairProposal; error?: string } | null;
			if (!res.ok || !data?.proposal) throw new Error(data?.error ?? "provider_failed");
			setRepairProposal(data.proposal);
		} catch (err) {
			fail(err);
		} finally {
			setBusy(false);
		}
	}

	/* ---------------------------------------------------------- slicers */
	const [slicerRangeText, setSlicerRangeText] = useState(selectionRangeText);
	const [slicerColumn, setSlicerColumn] = useState(0);
	const slicerDraftRange = parseA1Range(slicerRangeText);
	const slicerHeaders = useMemo(() => {
		if (!slicerDraftRange) return [];
		const grid = extractGrid(snapshot, sheetId, { ...slicerDraftRange, endRow: slicerDraftRange.startRow });
		return (grid[0] ?? []).map((cell, i) =>
			cell === null || cell === undefined || String(cell).trim() === ""
				? columnLabel(slicerDraftRange.startCol + i)
				: String(cell),
		);
	}, [snapshot, sheetId, slicerDraftRange]);

	function addSlicer() {
		if (!slicerDraftRange) return;
		onSlicersChange([
			...slicers,
			{
				id: `slicer-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
				sheetId,
				range: slicerDraftRange,
				column: Math.min(slicerColumn, Math.max(0, slicerHeaders.length - 1)),
				selected: [],
			},
		]);
	}

	/* --------------------------------------------------- import / finance */
	const [importFileId, setImportFileId] = useState("");
	const [importRangeText, setImportRangeText] = useState("Sheet1!A1:B5");
	const [financeSymbol, setFinanceSymbol] = useState("AAPL");
	const [financeAttribute, setFinanceAttribute] = useState<string>("price");
	const [financeSettings, setFinanceSettings] = useState<FinanceSettings | null>(null);
	const [financeIsAdmin, setFinanceIsAdmin] = useState(false);
	const [financeApiKey, setFinanceApiKey] = useState("");

	useEffect(() => {
		if (kind !== "finance") return;
		void callSheetsWave1(fileId, { kind: "finance-settings-get" })
			.then((data) => {
				setFinanceSettings(data.settings as FinanceSettings);
				setFinanceIsAdmin(data.isAdmin === true);
			})
			.catch(() => undefined);
	}, [kind, fileId]);

	async function saveFinanceSettings() {
		if (!financeSettings) return;
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			const data = await callSheetsWave1(fileId, {
				kind: "finance-settings-save",
				provider: financeSettings.provider,
				customUrl: financeSettings.customUrl,
				apiKeyHeader: financeSettings.apiKeyHeader,
				cacheMinutes: financeSettings.cacheMinutes,
				...(financeApiKey ? { apiKey: financeApiKey } : {}),
			});
			setFinanceSettings(data.settings as FinanceSettings);
			setFinanceApiKey("");
			setNotice(w("sheets.wave1.financeSaved"));
		} catch (err) {
			fail(err);
		} finally {
			setBusy(false);
		}
	}

	/* --------------------------------------------------------- connected */
	const [connName, setConnName] = useState("");
	const [connKind, setConnKind] = useState<ConnectedKind>("csv");
	const [connUrl, setConnUrl] = useState("");
	const [connQuery, setConnQuery] = useState("SELECT * FROM table_name LIMIT 100");
	const [connSecret, setConnSecret] = useState("");
	const [connSecretHeader, setConnSecretHeader] = useState("Authorization");
	const [connJsonPath, setConnJsonPath] = useState("");
	const [connRefreshMinutes, setConnRefreshMinutes] = useState(0);

	async function refreshConnected(source: ConnectedSource, secret?: string) {
		setBusy(true);
		setError(null);
		try {
			const data = await callSheetsWave1(fileId, {
				kind: "connected-refresh",
				source,
				...(secret ? { secret } : {}),
			});
			const grid = (data.grid as GridValue[][]) ?? [];
			const updated: ConnectedSource = {
				...source,
				hasSecret: data.hasSecret === true || source.hasSecret,
				lastRefreshedAt: typeof data.fetchedAt === "number" ? data.fetchedAt : Date.now(),
				lastRowCount: typeof data.rowCount === "number" ? data.rowCount : Math.max(0, grid.length - 1),
			};
			onMaterializeConnected(updated, grid);
			onConnectedChange(
				connected.some((entry) => entry.id === source.id)
					? connected.map((entry) => (entry.id === source.id ? updated : entry))
					: [...connected, updated],
			);
			return true;
		} catch (err) {
			fail(err);
			return false;
		} finally {
			setBusy(false);
		}
	}

	async function addConnected() {
		const name = connName.trim();
		if (!name) return;
		const source: ConnectedSource = {
			id: `conn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			name,
			kind: connKind,
			url: connKind === "sql" ? "" : connUrl.trim(),
			query: connKind === "sql" ? connQuery.trim() : "",
			secretHeader: connSecretHeader.trim() || "Authorization",
			hasSecret: Boolean(connSecret),
			jsonPath: connKind === "api" ? connJsonPath.trim() : "",
			sheetName: name.replace(/[[\]\\:*?/]/g, " ").slice(0, 31),
			refreshMinutes: connRefreshMinutes,
			lastRefreshedAt: null,
			lastRowCount: null,
		};
		if (await refreshConnected(source, connSecret || undefined)) {
			setConnName("");
			setConnSecret("");
		}
	}

	async function removeConnected(source: ConnectedSource) {
		onConnectedChange(connected.filter((entry) => entry.id !== source.id));
		if (source.hasSecret) {
			await callSheetsWave1(fileId, { kind: "connected-delete-secret", connectionId: source.id }).catch(() => undefined);
		}
	}

	const footer = (
		<div className="flex justify-end gap-2">
			<button type="button" className={cancelClass} onClick={onClose}>
				{w("common.wave1.close")}
			</button>
		</div>
	);
	const messages = (
		<>
			{error && <p className="text-xs font-medium text-red-600">{error}</p>}
			{notice && <p className="text-xs font-medium text-emerald-600">{notice}</p>}
		</>
	);

	if (kind === "repair") {
		return (
			<DialogShell title={w("sheets.wave1.repairFormula")} onClose={onClose}>
				<p className="text-xs text-fg-muted">{w("sheets.wave1.repairHint")}</p>
				{selectedFormula ? (
					<>
						<div className="space-y-1 text-xs">
							<p className="font-medium text-fg-muted">
								{w("sheets.wave1.repairCell")}: <span className="font-mono text-fg">{cellLabel}</span>
							</p>
							<p className="font-medium text-fg-muted">{w("sheets.wave1.repairCurrent")}</p>
							<code className="block overflow-x-auto rounded-lg bg-surface-muted px-3 py-2 font-mono text-xs text-fg">
								{selectedFormula}
							</code>
						</div>
						<label className={labelClass}>
							{w("sheets.wave1.repairError")}
							<input
								className={inputClass}
								value={repairErrorText}
								onChange={(e) => setRepairErrorText(e.target.value)}
								placeholder="#VALUE!"
							/>
						</label>
						{repairProposal && (
							<div className="space-y-2 rounded-xl border border-line bg-surface-subtle p-3 text-sm">
								<p className="text-xs font-semibold text-fg-muted">{w("sheets.wave1.repairExplanation")}</p>
								<p className="text-fg">{repairProposal.explanation}</p>
								{repairProposal.changes.length > 0 && (
									<ul className="list-disc space-y-0.5 pl-5 text-xs text-fg-body">
										{repairProposal.changes.map((change) => (
											<li key={change}>{change}</li>
										))}
									</ul>
								)}
								<p className="text-xs font-semibold text-fg-muted">{w("sheets.wave1.repairProposed")}</p>
								<code className="block overflow-x-auto rounded-lg bg-surface-muted px-3 py-2 font-mono text-xs text-fg">
									{repairProposal.formula}
								</code>
							</div>
						)}
						{messages}
						<div className="flex justify-end gap-2">
							<button type="button" className={cancelClass} onClick={onClose}>
								{w("common.wave1.cancel")}
							</button>
							{repairProposal ? (
								<button
									type="button"
									className={primaryClass}
									onClick={() => {
										onApplyRepairedFormula(repairProposal.formula);
										onClose();
									}}
								>
									{w("sheets.wave1.repairApply")}
								</button>
							) : (
								<button type="button" className={primaryClass} disabled={busy} onClick={() => void runRepair()}>
									{busy ? w("sheets.wave1.busy") : w("sheets.wave1.repairAsk")}
								</button>
							)}
						</div>
					</>
				) : (
					<>
						<p className="text-sm text-fg-body">{w("sheets.wave1.repairNoFormula")}</p>
						{footer}
					</>
				)}
			</DialogShell>
		);
	}

	if (kind === "slicers") {
		return (
			<DialogShell title={w("sheets.wave1.slicers")} onClose={onClose}>
				<p className="text-xs text-fg-muted">{w("sheets.wave1.slicerHint")}</p>
				{slicers.map((slicer) => {
					const grid = extractGrid(snapshot, slicer.sheetId, slicer.range);
					const values = slicerDistinctValues(grid, slicer.column);
					const header = grid[0]?.[slicer.column];
					return (
						<div key={slicer.id} className="space-y-2 rounded-xl border border-line bg-surface-subtle p-3">
							<div className="flex items-center justify-between gap-2">
								<p className="text-sm font-semibold text-fg">
									{header === null || header === undefined || String(header).trim() === ""
										? columnLabel(slicer.range.startCol + slicer.column)
										: String(header)}
								</p>
								<span className="flex gap-1">
									<button
										type="button"
										className={cancelClass}
										onClick={() =>
											onSlicersChange(slicers.map((s) => (s.id === slicer.id ? { ...s, selected: [] } : s)))
										}
									>
										{w("sheets.wave1.slicerClear")}
									</button>
									<button
										type="button"
										className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-500/10"
										onClick={() => onSlicersChange(slicers.filter((s) => s.id !== slicer.id))}
									>
										{w("sheets.wave1.slicerRemove")}
									</button>
								</span>
							</div>
							{values.length === 0 ? (
								<p className="text-xs text-fg-muted">{w("sheets.wave1.slicerEmpty")}</p>
							) : (
								<div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
									{values.map((value) => {
										const active = slicer.selected.includes(value);
										return (
											<button
												key={value}
												type="button"
												aria-pressed={active}
												onClick={() =>
													onSlicersChange(
														slicers.map((s) =>
															s.id === slicer.id
																? {
																		...s,
																		selected: active
																			? s.selected.filter((entry) => entry !== value)
																			: [...s.selected, value],
																	}
																: s,
														),
													)
												}
												className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${active ? "bg-emerald-600 text-white" : "bg-surface-muted text-fg-body hover:text-fg"}`}
											>
												{value}
											</button>
										);
									})}
								</div>
							)}
							<p className="text-[11px] text-fg-muted">
								{slicer.selected.length === 0 ? w("sheets.wave1.slicerAll") : slicer.selected.join(", ")}
							</p>
						</div>
					);
				})}
				<div className="space-y-3 rounded-xl border border-dashed border-line p-3">
					<label className={labelClass}>
						{w("sheets.wave1.slicerRange")}
						<input
							className={`${inputClass} font-mono`}
							value={slicerRangeText}
							onChange={(e) => setSlicerRangeText(e.target.value)}
							placeholder="A1:C20"
						/>
					</label>
					<label className={labelClass}>
						{w("sheets.wave1.slicerColumn")}
						<Select
							value={slicerColumn}
							onChange={(e) => setSlicerColumn(Number(e.target.value))}
							className="w-full rounded-lg border border-line bg-surface-subtle px-2 py-2 text-sm text-fg"
						>
							{slicerHeaders.map((header, i) => (
								<option key={i} value={i}>
									{header}
								</option>
							))}
						</Select>
					</label>
					<button type="button" className={primaryClass} disabled={!slicerDraftRange} onClick={addSlicer}>
						{w("sheets.wave1.slicerAdd")}
					</button>
				</div>
				{footer}
			</DialogShell>
		);
	}

	if (kind === "import") {
		const valid = /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/.test(importFileId.trim()) && importRangeText.trim().length > 0;
		return (
			<DialogShell title={w("sheets.wave1.importRange")} onClose={onClose}>
				<p className="text-xs text-fg-muted">{w("sheets.wave1.importRangeHint")}</p>
				<label className={labelClass}>
					{w("sheets.wave1.importFileId")}
					<input className={`${inputClass} font-mono`} value={importFileId} onChange={(e) => setImportFileId(e.target.value)} />
				</label>
				<label className={labelClass}>
					{w("sheets.wave1.importRangeText")}
					<input
						className={`${inputClass} font-mono`}
						value={importRangeText}
						onChange={(e) => setImportRangeText(e.target.value)}
					/>
				</label>
				<div className="flex justify-end gap-2">
					<button type="button" className={cancelClass} onClick={onClose}>
						{w("common.wave1.cancel")}
					</button>
					<button
						type="button"
						className={primaryClass}
						disabled={!valid}
						onClick={() => {
							onInsertFormula(
								`=IMPORTRANGE("${importFileId.trim().replace(/"/g, '""')}", "${importRangeText.trim().replace(/"/g, '""')}")`,
							);
							onClose();
						}}
					>
						{w("sheets.wave1.importInsert")}
					</button>
				</div>
			</DialogShell>
		);
	}

	if (kind === "finance") {
		return (
			<DialogShell title={w("sheets.wave1.finance")} onClose={onClose}>
				<p className="text-xs text-fg-muted">{w("sheets.wave1.financeHint")}</p>
				<div className="grid grid-cols-2 gap-2">
					<label className={labelClass}>
						{w("sheets.wave1.financeSymbol")}
						<input className={`${inputClass} font-mono uppercase`} value={financeSymbol} onChange={(e) => setFinanceSymbol(e.target.value)} />
					</label>
					<label className={labelClass}>
						{w("sheets.wave1.financeAttribute")}
						<Select
							value={financeAttribute}
							onChange={(e) => setFinanceAttribute(e.target.value)}
							className="w-full rounded-lg border border-line bg-surface-subtle px-2 py-2 text-sm text-fg"
						>
							{FINANCE_ATTRIBUTES.map((attribute) => (
								<option key={attribute} value={attribute}>
									{attribute}
								</option>
							))}
						</Select>
					</label>
				</div>
				{financeIsAdmin && financeSettings && (
					<div className="space-y-3 rounded-xl border border-dashed border-line p-3">
						<p className="text-xs font-semibold text-fg">{w("sheets.wave1.financeSettings")}</p>
						<label className={labelClass}>
							{w("sheets.wave1.financeProvider")}
							<Select
								value={financeSettings.provider}
								onChange={(e) =>
									setFinanceSettings({ ...financeSettings, provider: e.target.value as FinanceSettings["provider"] })
								}
								className="w-full rounded-lg border border-line bg-surface-subtle px-2 py-2 text-sm text-fg"
							>
								<option value="stooq">Stooq</option>
								<option value="frankfurter">Frankfurter (FX)</option>
								<option value="custom">Custom</option>
							</Select>
						</label>
						{financeSettings.provider === "custom" && (
							<>
								<label className={labelClass}>
									{w("sheets.wave1.financeCustomUrl")}
									<input
										className={`${inputClass} font-mono`}
										value={financeSettings.customUrl}
										onChange={(e) => setFinanceSettings({ ...financeSettings, customUrl: e.target.value })}
										placeholder="https://example.com/quote/{symbol}?attr={attribute}"
									/>
								</label>
								<label className={labelClass}>
									{w("sheets.wave1.financeHeader")}
									<input
										className={inputClass}
										value={financeSettings.apiKeyHeader}
										onChange={(e) => setFinanceSettings({ ...financeSettings, apiKeyHeader: e.target.value })}
									/>
								</label>
								<label className={labelClass}>
									{w("sheets.wave1.financeApiKey")}
									<input
										type="password"
										autoComplete="off"
										className={inputClass}
										value={financeApiKey}
										onChange={(e) => setFinanceApiKey(e.target.value)}
										placeholder={financeSettings.hasApiKey ? "••••••••" : ""}
									/>
								</label>
							</>
						)}
						<label className={labelClass}>
							{w("sheets.wave1.financeCacheMinutes")}
							<input
								type="number"
								min={0}
								max={1440}
								className={inputClass}
								value={financeSettings.cacheMinutes}
								onChange={(e) =>
									setFinanceSettings({ ...financeSettings, cacheMinutes: Number(e.target.value) || 0 })
								}
							/>
						</label>
						<button type="button" className={primaryClass} disabled={busy} onClick={() => void saveFinanceSettings()}>
							{busy ? w("sheets.wave1.busy") : w("sheets.wave1.financeSave")}
						</button>
					</div>
				)}
				{messages}
				<div className="flex justify-end gap-2">
					<button type="button" className={cancelClass} onClick={onClose}>
						{w("common.wave1.cancel")}
					</button>
					<button
						type="button"
						className={primaryClass}
						disabled={!financeSymbol.trim()}
						onClick={() => {
							onInsertFormula(
								`=FINANCE("${financeSymbol.trim().toUpperCase().replace(/"/g, '""')}", "${financeAttribute}")`,
							);
							onClose();
						}}
					>
						{w("sheets.wave1.financeInsert")}
					</button>
				</div>
			</DialogShell>
		);
	}

	// connected
	return (
		<DialogShell title={w("sheets.wave1.connected")} onClose={onClose}>
			<p className="text-xs text-fg-muted">{w("sheets.wave1.connectedHint")}</p>
			{connected.map((source) => (
				<div key={source.id} className="space-y-1 rounded-xl border border-line bg-surface-subtle p-3">
					<div className="flex items-center justify-between gap-2">
						<p className="text-sm font-semibold text-fg">
							{source.name} <span className="text-xs font-normal text-fg-muted">({source.kind.toUpperCase()} → {source.sheetName})</span>
						</p>
						<span className="flex gap-1">
							<button
								type="button"
								className={cancelClass}
								disabled={busy}
								onClick={() => void refreshConnected(source)}
							>
								{w("sheets.wave1.connectedRefresh")}
							</button>
							<button
								type="button"
								className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-500/10"
								onClick={() => void removeConnected(source)}
							>
								{w("sheets.wave1.connectedRemove")}
							</button>
						</span>
					</div>
					<p className="text-[11px] text-fg-muted">
						{source.lastRefreshedAt
							? w("sheets.wave1.connectedLast", {
									when: new Date(source.lastRefreshedAt).toLocaleString(locale),
									rows: source.lastRowCount ?? 0,
								})
							: w("sheets.wave1.connectedNever")}
					</p>
				</div>
			))}
			<div className="space-y-3 rounded-xl border border-dashed border-line p-3">
				<label className={labelClass}>
					{w("sheets.wave1.connectedName")}
					<input className={inputClass} value={connName} onChange={(e) => setConnName(e.target.value)} />
				</label>
				<label className={labelClass}>
					{w("sheets.wave1.connectedKind")}
					<Select
						value={connKind}
						onChange={(e) => setConnKind(e.target.value as ConnectedKind)}
						className="w-full rounded-lg border border-line bg-surface-subtle px-2 py-2 text-sm text-fg"
					>
						<option value="csv">CSV</option>
						<option value="api">JSON API</option>
						<option value="sql">SQL</option>
					</Select>
				</label>
				{connKind === "sql" ? (
					<>
						<label className={labelClass}>
							{w("sheets.wave1.connectedSqlUrl")}
							<input
								type="password"
								autoComplete="off"
								className={`${inputClass} font-mono`}
								value={connSecret}
								onChange={(e) => setConnSecret(e.target.value)}
								placeholder="postgres://user:…@host/db"
							/>
						</label>
						<label className={labelClass}>
							{w("sheets.wave1.connectedQuery")}
							<textarea
								className={`${inputClass} font-mono`}
								rows={3}
								value={connQuery}
								onChange={(e) => setConnQuery(e.target.value)}
							/>
						</label>
					</>
				) : (
					<>
						<label className={labelClass}>
							{w("sheets.wave1.connectedUrl")}
							<input className={`${inputClass} font-mono`} value={connUrl} onChange={(e) => setConnUrl(e.target.value)} placeholder="https://…" />
						</label>
						{connKind === "api" && (
							<label className={labelClass}>
								{w("sheets.wave1.connectedJsonPath")}
								<input className={`${inputClass} font-mono`} value={connJsonPath} onChange={(e) => setConnJsonPath(e.target.value)} />
							</label>
						)}
						<div className="grid grid-cols-2 gap-2">
							<label className={labelClass}>
								{w("sheets.wave1.connectedSecretHeader")}
								<input className={inputClass} value={connSecretHeader} onChange={(e) => setConnSecretHeader(e.target.value)} />
							</label>
							<label className={labelClass}>
								{w("sheets.wave1.connectedSecret")}
								<input
									type="password"
									autoComplete="off"
									className={inputClass}
									value={connSecret}
									onChange={(e) => setConnSecret(e.target.value)}
								/>
							</label>
						</div>
					</>
				)}
				<label className={labelClass}>
					{w("sheets.wave1.connectedRefreshMinutes")}
					<input
						type="number"
						min={0}
						max={10080}
						className={inputClass}
						value={connRefreshMinutes}
						onChange={(e) => setConnRefreshMinutes(Number(e.target.value) || 0)}
					/>
				</label>
				<button type="button" className={primaryClass} disabled={busy || !connName.trim()} onClick={() => void addConnected()}>
					{busy ? w("sheets.wave1.busy") : w("sheets.wave1.connectedAdd")}
				</button>
			</div>
			{messages}
			{footer}
		</DialogShell>
	);
}
