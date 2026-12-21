"use client";

import { Checkbox, Select } from "@/design-system";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@univerjs/preset-sheets-core/lib/index.css";
import { useLanguage } from "@/components/language-provider";
import { useBranding } from "@/components/branding-provider";
import { WorkspaceEditorHeader, type EditorMenuGroup } from "@/components/workspace/editor-header";
import { EditorToolbarModeToggle, useEditorToolbarMode } from "@/components/workspace/editor-ribbon";
import {
	registerSheetsRibbon,
	SHEETS_RIBBON_MENU_CONFIG,
	univerRibbonLocaleEn,
	type SheetsRibbonActions,
	type SheetsRibbonFacade,
} from "@/components/workspace/sheets-ribbon";
import type { CommentAnchor } from "@/lib/workspace/doc-review";
import { trashEditorFile } from "@/components/workspace/editor-trash";
import { EditorPrintDialog, usePrintShortcut } from "@/components/workspace/editor-print";
import { buildSheetPrintPages } from "@/lib/workspace/print-content";
import type { PrintPage, PrintSettings } from "@/lib/workspace/print";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { EditorSaveSession, makeVersionToken, parseRevisionToken, putWorkspaceFile, workspaceFilePutBody, type EditorSaveStatus } from "@/lib/editor/save-session";
import { useRemoteVersionPoll } from "@/components/workspace/use-collab-presence";
import { useEditorCollab } from "@/components/workspace/use-editor-collab";
import { collectRemoteCursors, type RemotePeerCursor } from "@/components/workspace/remote-peer-cursors";
import { clearOfflineBackup, readOfflineBackup } from "@/lib/editor/offline-backup";
import { diffWorkbook, type CollabOp } from "@/lib/editor/collab-ops";
import { createUniverWorkbook, createXlsxFromWorkbookJson } from "@/lib/workspace/files";
import { SheetChartView } from "@/components/workspace/sheet-chart-view";
import { Copy, Settings2, Trash2 } from "@/components/icons";
import { openContextMenu } from "@/components/context-menu";
import { ChartCustomize } from "@/components/workspace/chart-customize";
import { WorkspaceImagePicker, imageFileFromDrop, uploadImageFileToWorkspaceMedia, type PickedWorkspaceImage } from "@/components/workspace/workspace-image-picker";
import { registerActiveEditor, unregisterActiveEditor, type EditorClientAction } from "@/lib/agent/editor-bridge";

type SheetImageItem = {
	id: string;
	url: string;
	alt: string;
	placement: "floating" | "in-cell";
	sheetId: string;
	cellRef?: string;
	x: number;
	y: number;
	width: number;
	height: number;
};

function sanitizeSheetImages(raw: unknown): SheetImageItem[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
		.map((item, idx) => ({
			id: typeof item.id === "string" && item.id ? item.id : `simg-${idx}`,
			url: typeof item.url === "string" ? item.url : "",
			alt: typeof item.alt === "string" ? item.alt : "",
			placement: item.placement === "in-cell" ? ("in-cell" as const) : ("floating" as const),
			sheetId: typeof item.sheetId === "string" ? item.sheetId : "",
			cellRef: typeof item.cellRef === "string" ? item.cellRef : undefined,
			x: typeof item.x === "number" ? item.x : 48 + idx * 24,
			y: typeof item.y === "number" ? item.y : 64 + idx * 24,
			width: typeof item.width === "number" ? Math.max(80, Math.min(900, item.width)) : 280,
			height: typeof item.height === "number" ? Math.max(60, Math.min(700, item.height)) : 200,
		}))
		.filter((item) => Boolean(item.url));
}
import { ChartDownloadButtons } from "@/components/workspace/linked-chart";
import {
	columnLabel,
	computePivot,
	extractGrid,
	parseA1Range,
	sanitizeSheetCharts,
	type CellRange,
	type PivotAgg,
	type SheetChart,
	type SheetChartOptions,
	type SheetChartType,
} from "@/lib/workspace/sheets-charts";
import { buildUniverTheme, currentThemeId } from "@/lib/workspace/univer-theme";
import { decimalSeparator, regionalLocale } from "@/lib/i18n/regional-locale";
import {
	aiCacheKey,
	flattenAiInputs,
	MAX_AI_CALLS_PER_SESSION,
	sanitizeAiCache,
	seedAiCacheFromSnapshot,
	validateCellAiInput,
	type AiCache,
	type ChartProposal,
	type SheetsAiErrorCode,
	type TableProposal,
} from "@/lib/workspace/sheets-ai";
import {
	callSheetsAi,
	sheetsAiErrorKey,
	SheetsAiDialog,
	type SheetsAiDialogKind,
} from "@/components/workspace/sheets-ai-dialogs";
import {
	callSheetsWave1,
	SheetsWave1Dialog,
	type SheetsWave1DialogKind,
} from "@/components/workspace/sheets-wave1-panel";
import {
	connectedRefreshDue,
	sanitizeConnectedSources,
	sanitizeImportSpills,
	sanitizeSlicers,
	scanImportRangeFormulas,
	slicerHiddenRows,
	type ConnectedSource,
	type ImportRangeSpill,
	type SheetSlicer,
} from "@/lib/workspace/sheets-wave1";
import { extractGrid as extractWave1Grid, type GridValue } from "@/lib/workspace/sheets-charts";
import { wave1Text } from "@/lib/workspace/wave1-i18n";
import type { ThemeId } from "@/components/theme-utils";

type SheetMeta = {
	id: string;
	name: string;
	canWrite: boolean;
	role?: string;
	/** Opened through a public share link: no account-only surfaces. */
	publicShare?: boolean;
	updatedAt: string;
	revision: number;
	collaboraEnabled: boolean;
	collaboraUrl: string | null;
};

type UniverRangeLike = {
	getA1Notation: () => string;
	setValues: (values: (string | number | null)[][]) => unknown;
	setValue: (value: Record<string, unknown>) => unknown;
	/** sheets-ui facade: coloured selection outline drawn by Univer itself. */
	highlight?: (style: { stroke: string; strokeWidth: number; fill: string }) => { dispose: () => void };
	/** sheets-ui facade: DOM popup anchored to the range's first cell. */
	attachPopup?: (popup: {
		componentKey: unknown;
		direction?: string;
		offset?: [number, number];
		mask?: boolean;
		hideOnInvisible?: boolean;
	}) => { dispose: () => void } | null;
};

type UniverSheetLike = {
	getSheetId: () => string;
	hideRows?: (rowIndex: number, numRows?: number) => unknown;
	showRows?: (rowIndex: number, numRows?: number) => unknown;
	getActiveRange: () => UniverRangeLike | null;
	getRange: ((a1: string) => UniverRangeLike) &
		((row: number, col: number, numRows?: number, numCols?: number) => UniverRangeLike);
};

type UniverWorkbookLike = {
	save: () => Record<string, unknown>;
	getActiveSheet: () => UniverSheetLike;
	getSheetByName: (name: string) => UniverSheetLike | null;
	getSheetBySheetId: (sheetId: string) => UniverSheetLike | null;
	insertSheet: (name?: string) => UniverSheetLike;
	setActiveSheet: (sheet: UniverSheetLike | string) => unknown;
};

type UniverApiLike = {
	createWorkbook: (data: Record<string, unknown>) => unknown;
	getActiveWorkbook: () => UniverWorkbookLike | null;
	onCommandExecuted?: (callback: (command: { id?: string; type?: number }) => void) => { dispose: () => void };
	toggleDarkMode?: (isDarkMode: boolean) => void;
	/** Univer ribbon layout: "classic" = compact tab+toolbar row, "grid" = grouped ribbon. */
	setRibbonType?: (ribbonType: "classic" | "grid") => unknown;
	/** Facade menu builders used to add the Excel ribbon tabs (sheets-ribbon.ts). */
	createMenu?: SheetsRibbonFacade["createMenu"];
	createSubmenu?: SheetsRibbonFacade["createSubmenu"];
	setTheme?: (theme: ReturnType<typeof buildUniverTheme>) => void;
	executeCommand?: (id: string, params?: Record<string, unknown>) => Promise<boolean>;
	getFormula?: () => {
		registerAsyncFunction: (
			name: string,
			func: (...args: unknown[]) => Promise<string | number>,
			description?: string,
		) => { dispose: () => void };
		executeCalculation: () => void;
	};
	dispose: () => void;
};

type SaveStatus = EditorSaveStatus;

/**
 * Deep-merge a partial Univer locale catalog over the en-US one.
 * Univer's own mergeLocales is a shallow Object.assign, so untranslated
 * branches (emoji names, formula descriptions) need this to fall back
 * to English instead of disappearing.
 */
function mergeLocaleCatalog(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
	const merged: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(override)) {
		const baseValue = merged[key];
		merged[key] =
			value && typeof value === "object" && !Array.isArray(value) && baseValue && typeof baseValue === "object" && !Array.isArray(baseValue)
				? mergeLocaleCatalog(baseValue as Record<string, unknown>, value as Record<string, unknown>)
				: value;
	}
	return merged;
}

/** Workbook JSON without our chart specs / AI cache, for diffing against Univer's own snapshot. */
function stripEpCharts(json: string): string {
	try {
		const parsed = JSON.parse(json) as Record<string, unknown>;
		delete parsed.epCharts;
		delete parsed.epImages;
		delete parsed.epAiCache;
		delete parsed.epSlicers;
		delete parsed.epConnected;
		delete parsed.epImportRanges;
		return JSON.stringify(parsed);
	} catch {
		return json;
	}
}

function csvEscape(value: string): string {
	if (/[",\r\n]/.test(value)) {
		return `"${value.replace(/"/g, '""')}"`;
	}
	return value;
}

function workbookSnapshotToCsv(snapshot: Record<string, unknown>): string {
	const sheets = snapshot.sheets as Record<string, { cellData?: Record<string, Record<string, { v?: unknown; f?: string }>> }> | undefined;
	if (!sheets) return "";
	const firstSheet = Object.values(sheets)[0];
	const cellData = firstSheet?.cellData;
	if (!cellData) return "";

	let maxRow = 0;
	let maxCol = 0;
	for (const [rKey, cols] of Object.entries(cellData)) {
		const r = Number(rKey);
		if (Number.isFinite(r) && r > maxRow) maxRow = r;
		if (!cols || typeof cols !== "object") continue;
		for (const cKey of Object.keys(cols)) {
			const c = Number(cKey);
			if (Number.isFinite(c) && c > maxCol) maxCol = c;
		}
	}

	const rows: string[] = [];
	for (let r = 0; r <= maxRow; r++) {
		const rowObj = cellData[String(r)] ?? {};
		const line: string[] = [];
		for (let c = 0; c <= maxCol; c++) {
			const cell = rowObj[String(c)];
			const raw = cell?.v !== undefined && cell?.v !== null ? String(cell.v) : cell?.f ?? "";
			line.push(csvEscape(raw));
		}
		rows.push(line.join(","));
	}
	return rows.join("\r\n");
}

export function SheetsEditor({ fileId }: { fileId: string }) {
	const { t, locale } = useLanguage();
	const { appName } = useBranding();
	const containerRef = useRef<HTMLDivElement | null>(null);
	const apiRef = useRef<UniverApiLike | null>(null);
	const univerDefaultThemeRef = useRef<Parameters<typeof buildUniverTheme>[1] | null>(null);
	const appliedThemeRef = useRef<ThemeId | null>(null);
	const [meta, setMeta] = useState<SheetMeta | null>(null);
	const [title, setTitle] = useState(() => t("sheets.untitled"));
	const [status, setStatus] = useState<SaveStatus>("loading");
	const [remoteSavedBy, setRemoteSavedBy] = useState<string | null>(null);
	const statusRef = useRef(status);
	statusRef.current = status;
	const [error, setError] = useState<string | null>(null);
	const [templateSaved, setTemplateSaved] = useState(false);
	const [templateModalOpen, setTemplateModalOpen] = useState(false);
	const [templateName, setTemplateName] = useState("");
	const [templateShared, setTemplateShared] = useState(false);
	const [reloadNonce, setReloadNonce] = useState(0);
	const [charts, setCharts] = useState<SheetChart[]>([]);
	const chartsRef = useRef<SheetChart[]>([]);
	const [chartsPanelOpen, setChartsPanelOpen] = useState(false);
	const [snapshot, setSnapshot] = useState<Record<string, unknown> | null>(null);
	// Latest workbook snapshot, always current in the ref. The React state
	// copy only updates while something renders from it (charts panel or a
	// chart/pivot/AI dialog): publishing on every edit re-rendered the whole
	// editor (header menus, ribbon actions) for a value nobody was reading.
	const snapshotRef = useRef<Record<string, unknown> | null>(null);
	const [printOpen, setPrintOpen] = useState(false);
	const [printPreset, setPrintPreset] = useState<Partial<PrintSettings> | undefined>(undefined);
	// Revize ribbon tab: comment anchored to the active cell/range, and
	// opening the header's comments/version-history panel.
	const [pendingAnchor, setPendingAnchor] = useState<{ anchor: CommentAnchor; nonce: number } | null>(null);
	const [panelRequest, setPanelRequest] = useState<{ tab: "versions" | "comments"; nonce: number } | null>(null);
	const [toolbarMode, setToolbarMode] = useEditorToolbarMode();
	const toolbarModeRef = useRef(toolbarMode);
	toolbarModeRef.current = toolbarMode;
	// Ribbon action handlers, refreshed every render below (the Univer
	// facade registration captures only this ref).
	const ribbonActionsRef = useRef<SheetsRibbonActions>(null as unknown as SheetsRibbonActions);
	const [printActiveSheet, setPrintActiveSheet] = useState<{ id: string | null; label: string }>({
		id: null,
		label: "",
	});
	const snapshotJsonRef = useRef("");
	const [chartDialog, setChartDialog] = useState<{ type: SheetChartType; sheetId: string; rangeText: string; title: string; options?: SheetChartOptions } | null>(null);
	const [pivotDialog, setPivotDialog] = useState<{ sheetId: string; rangeText: string; groupCol: number; valueCol: number; agg: PivotAgg } | null>(null);
	const [aiDialog, setAiDialog] = useState<{ kind: SheetsAiDialogKind; sheetId: string; rangeText: string } | null>(null);
	// Wave 1 extras ride along in the workbook JSON like epCharts:
	// epSlicers (filters), epConnected (source configs, never secrets) and
	// epImportRanges (materialised IMPORTRANGE spill bookkeeping).
	const [wave1Dialog, setWave1Dialog] = useState<{ kind: SheetsWave1DialogKind; sheetId: string; rangeText: string } | null>(null);
	const [slicers, setSlicers] = useState<SheetSlicer[]>([]);
	const slicersRef = useRef<SheetSlicer[]>([]);
	const [connected, setConnected] = useState<ConnectedSource[]>([]);
	const connectedRef = useRef<ConnectedSource[]>([]);
	const importSpillsRef = useRef<ImportRangeSpill[]>([]);
	const financeCacheRef = useRef(new Map<string, { value: string | number; at: number }>());
	const importRefreshRef = useRef<(() => Promise<void>) | null>(null);
	// =AI() result cache, persisted in the workbook JSON as epAiCache (like
	// epCharts) so reopening a file does not call the provider again.
	const snapshotConsumersOpenRef = useRef(false);
	snapshotConsumersOpenRef.current = chartsPanelOpen || chartDialog !== null || pivotDialog !== null || aiDialog !== null || wave1Dialog !== null;
	const aiCacheRef = useRef<AiCache>({});
	const aiInflightRef = useRef(new Map<string, Promise<string>>());
	const aiFailedRef = useRef(new Map<string, string>());
	const aiCallsRef = useRef(0);
	const aiActiveRef = useRef(0);
	const aiWaitersRef = useRef<(() => void)[]>([]);
	const scrollGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	/**
	 * Univer occasionally loses the active cell on Tab/Enter/arrow moves (and
	 * when the charts panel resizes the grid): the viewport ends up scrolled
	 * to the far columns (Y/Z) while the selection sits near A1. Asking Univer
	 * to scroll the active range into view is a no-op when it is already
	 * visible, and pulls the viewport back when it is not.
	 */
	const scrollActiveRangeIntoView = useCallback(() => {
		if (scrollGuardTimerRef.current) clearTimeout(scrollGuardTimerRef.current);
		scrollGuardTimerRef.current = setTimeout(() => {
			scrollGuardTimerRef.current = null;
			try {
				const notation = apiRef.current?.getActiveWorkbook()?.getActiveSheet().getActiveRange()?.getA1Notation();
				const range = notation ? parseA1Range(notation) : null;
				if (!range) return;
				void apiRef.current?.executeCommand?.("sheet.operation.scroll-to-range", {
					range: {
						startRow: range.startRow,
						startColumn: range.startCol,
						endRow: range.endRow,
						endColumn: range.endCol,
					},
				}).catch(() => undefined);
			} catch {
				// selection read is transient while Univer remounts
			}
		}, 60);
	}, []);
	const scrollActiveRangeIntoViewRef = useRef(scrollActiveRangeIntoView);
	scrollActiveRangeIntoViewRef.current = scrollActiveRangeIntoView;

	// Opening/closing the charts panel resizes the Univer container; once the
	// resize settles, make sure the active cell is still in view.
	useEffect(() => {
		const timer = setTimeout(() => scrollActiveRangeIntoView(), 260);
		return () => clearTimeout(timer);
	}, [chartsPanelOpen, scrollActiveRangeIntoView]);

	// Compact vs ribbon in Sheets is Univer's own ribbon layout: the
	// compact choice keeps the classic single toolbar row (its Excel tab
	// row is hidden by the data-toolbar-mode CSS in globals.css, like
	// Docs/Slides compact), the ribbon choice switches Univer to its
	// grouped grid ribbon with the tabs registered in sheets-ribbon.ts
	// (Domů, Vložení, Rozložení stránky, Vzorce, Data, Revize,
	// Zobrazení). The initial layout comes from the preset config below
	// (toolbarModeRef, so toggling never remounts Univer); this effect
	// applies later changes to the live instance.
	useEffect(() => {
		try {
			apiRef.current?.setRibbonType?.(toolbarMode === "ribbon" || toolbarMode === "tabs-only" ? "grid" : "classic");
		} catch {
			// Univer not mounted yet; the preset config picks the mode up.
		}
	}, [toolbarMode]);

	const titleRef = useRef(title);
	titleRef.current = title;
	const canWriteRef = useRef(false);
	const lastSavedJsonRef = useRef<string>("");
	const checkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [sheetImages, setSheetImages] = useState<SheetImageItem[]>([]);
	const sheetImagesRef = useRef<SheetImageItem[]>([]);
	const [imagePickerOpen, setImagePickerOpen] = useState(false);

	// Co-editing state: serialized workbook (without epCharts), locally
	// normalized through Univer's own snapshot after every remote apply.
	const collabStateRef = useRef<string | null>(null);
	const pendingRemoteStateRef = useRef<string | null>(null);

	// `prebuilt` lets the change check hand over the snapshot it already
	// serialized, instead of save()+stringify()ing the whole workbook a
	// second (and third, in stripEpCharts) time per edit burst.
	const buildPayload = useCallback((nextTitle?: string, prebuilt?: { snapshot: Record<string, unknown>; json: string }) => {
		const wb = apiRef.current?.getActiveWorkbook();
		if (!wb) return null;
		const snapshot = prebuilt?.snapshot ?? wb.save();
		// Chart specs and the =AI() cache ride along in the workbook JSON;
		// Univer never sees them.
		const hasExtras =
			chartsRef.current.length > 0 ||
			sheetImagesRef.current.length > 0 ||
			Object.keys(aiCacheRef.current).length > 0 ||
			slicersRef.current.length > 0 ||
			connectedRef.current.length > 0 ||
			importSpillsRef.current.length > 0;
		const content =
			prebuilt && !hasExtras
				? prebuilt.json
				: JSON.stringify({
						...snapshot,
						...(chartsRef.current.length ? { epCharts: chartsRef.current } : {}),
						...(sheetImagesRef.current.length ? { epImages: sheetImagesRef.current } : {}),
						...(Object.keys(aiCacheRef.current).length ? { epAiCache: aiCacheRef.current } : {}),
						...(slicersRef.current.length ? { epSlicers: slicersRef.current } : {}),
						...(connectedRef.current.length ? { epConnected: connectedRef.current } : {}),
						...(importSpillsRef.current.length ? { epImportRanges: importSpillsRef.current } : {}),
					});
		const rawName = (nextTitle ?? titleRef.current).trim() || t("sheets.untitled");
		const finalName = /\.(opensheets|epsheet)$/i.test(rawName) ? rawName.replace(/\.epsheet$/i, ".opensheets") : rawName.includes(".") ? rawName : `${rawName}.opensheets`;
		return { name: finalName, content };
	}, [t]);

	const applySheetImages = useCallback((next: SheetImageItem[]) => {
		sheetImagesRef.current = next;
		setSheetImages(next);
		const payload = buildPayload();
		if (payload) sessionRef.current?.markDirty(payload);
	}, [buildPayload]);

	const notifySavedRef = useRef<(revision: number | null) => void>(() => undefined);
	const sessionRef = useRef<EditorSaveSession<{ name: string; content: string }> | null>(null);
	if (!sessionRef.current) {
		sessionRef.current = new EditorSaveSession({
			debounceMs: 1500,
			backupFileId: fileId,
			isOnline: () => navigator.onLine,
			save: async (payload, baseToken, force) => {
				const result = await putWorkspaceFile(fileId, payload, baseToken, force, (input, init) =>
					authFetch(input as string, init),
				);
				lastSavedJsonRef.current = stripEpCharts(payload.content);
				return result;
			},
			onStatus: setStatus,
			onBackupFailed: () => setError(t("workspace.editor.offlineBackupFailed")),
			onSaved: (token) => {
				setRemoteSavedBy(null);
				notifySavedRef.current(parseRevisionToken(token));
			},
		});
	}
	const session = sessionRef.current;

	const collab = useEditorCollab(fileId, {
		// Link visitors have no collab socket identity; the revision
		// poll below covers peer saves for them.
		enabled: Boolean(meta) && !meta?.publicShare,
		canWrite: Boolean(meta?.canWrite),
		session,
		getState: () => collabStateRef.current,
		getBaseRevision: () => parseRevisionToken(session.baseVersion),
		applyRemoteDoc: (doc, op: CollabOp | null) => {
			const wb = apiRef.current?.getActiveWorkbook();
			if (!wb || op?.kind === "snapshot" || op === null) {
				// Structural change (or Univer not mounted yet): remount with
				// the room state instead of refetching the last saved file.
				if (collabStateRef.current === doc) return;
				pendingRemoteStateRef.current = doc;
				collabStateRef.current = doc;
				if (wb) setReloadNonce((n) => n + 1);
				return;
			}
			if (op.kind === "cells") {
				for (const change of op.cells) {
					try {
						wb.getSheetBySheetId(change.sheet)
							?.getRange(change.row, change.col)
							.setValue(change.cell ?? { v: null, f: null, p: null });
					} catch {
						// sheet vanished locally; snapshot resync will follow
					}
				}
			}
			// Re-baseline to Univer's local normalization so change detection
			// does not echo the remote edit back as a local op/autosave.
			try {
				const current = wb.save();
				const currentJson = JSON.stringify(current);
				collabStateRef.current = currentJson;
				lastSavedJsonRef.current = currentJson;
				snapshotJsonRef.current = currentJson;
				snapshotRef.current = current;
				if (snapshotConsumersOpenRef.current) setSnapshot(current);
			} catch {
				collabStateRef.current = doc;
			}
		},
		onExternalSave: (peer) => {
			if (statusRef.current === "saved") setReloadNonce((n) => n + 1);
			else if (statusRef.current !== "loading") setRemoteSavedBy(peer.name);
		},
		onDiverged: () => {
			const payload = buildPayload();
			if (payload && statusRef.current !== "conflict") {
				session.restoreBackup(payload, "conflict");
			}
		},
	});
	const presence = collab.presence;
	notifySavedRef.current = collab.notifySaved;
	const collabRef = useRef(collab);
	collabRef.current = collab;

	// Remote cursors: outline each peer's selected range in their colour with
	// a name flag, drawn by Univer (highlight + cell popup) so it tracks
	// scroll/zoom. Re-applied on an interval because Univer mounts/remounts
	// asynchronously and the active sheet can change under us; a signature
	// per peer avoids re-attaching (and flickering) when nothing changed.
	const remoteSheetCursors = useMemo(
		() => collectRemoteCursors(presence.peers, presence.cursors, presence.selfId, "sheet"),
		[presence.peers, presence.cursors, presence.selfId],
	);
	const remoteSheetCursorsRef = useRef<RemotePeerCursor[]>([]);
	remoteSheetCursorsRef.current = remoteSheetCursors;
	const remoteSheetMarksRef = useRef(new Map<string, { sig: string; dispose: () => void }>());
	useEffect(() => {
		// Univer is about to remount: old marks belong to the dead instance.
		for (const mark of remoteSheetMarksRef.current.values()) {
			try {
				mark.dispose();
			} catch {
				// already gone with the old Univer instance
			}
		}
		remoteSheetMarksRef.current.clear();
	}, [reloadNonce]);
	useEffect(() => {
		const apply = () => {
			const marks = remoteSheetMarksRef.current;
			let sheet: UniverSheetLike | null = null;
			try {
				sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet() ?? null;
			} catch {
				sheet = null;
			}
			const desired = new Map<string, { sig: string; peer: RemotePeerCursor; range: CellRange }>();
			if (sheet) {
				for (const peer of remoteSheetCursorsRef.current) {
					const cursor = peer.cursor;
					if (cursor.sheetId && cursor.sheetId !== sheet.getSheetId()) continue;
					const range: CellRange | null =
						typeof cursor.row === "number" && typeof cursor.col === "number"
							? {
									startRow: cursor.row,
									startCol: cursor.col,
									endRow: cursor.endRow ?? cursor.row,
									endCol: cursor.endCol ?? cursor.col,
								}
							: parseA1Range(cursor.label);
					if (!range) continue;
					desired.set(peer.clientId, {
						sig: `${sheet.getSheetId()}:${range.startRow},${range.startCol}-${range.endRow},${range.endCol}:${peer.color}:${peer.name}`,
						peer,
						range,
					});
				}
			}
			for (const [clientId, mark] of marks) {
				if (desired.get(clientId)?.sig !== mark.sig) {
					try {
						mark.dispose();
					} catch {
						// ignore
					}
					marks.delete(clientId);
				}
			}
			if (!sheet) return;
			for (const [clientId, want] of desired) {
				if (marks.has(clientId)) continue;
				try {
					const range = sheet.getRange(
						want.range.startRow,
						want.range.startCol,
						want.range.endRow - want.range.startRow + 1,
						want.range.endCol - want.range.startCol + 1,
					);
					const disposables: { dispose: () => void }[] = [];
					const outline = range.highlight?.({
						stroke: want.peer.color,
						strokeWidth: 2,
						fill: `${want.peer.color}26`,
					});
					if (outline) disposables.push(outline);
					const flag = range.attachPopup?.({
						componentKey: () => (
							<span
								style={{
									backgroundColor: want.peer.color,
									color: "#fff",
									borderRadius: "4px 4px 4px 0",
									padding: "1px 6px",
									fontSize: 11,
									fontWeight: 600,
									lineHeight: "16px",
									whiteSpace: "nowrap",
									pointerEvents: "none",
								}}
							>
								{want.peer.name}
							</span>
						),
						direction: "top-left",
						offset: [0, -2],
						mask: false,
						hideOnInvisible: true,
					});
					if (flag) disposables.push(flag);
					if (disposables.length) {
						marks.set(clientId, {
							sig: want.sig,
							dispose: () => disposables.forEach((d) => d.dispose()),
						});
					}
				} catch {
					// Univer not ready / range invalid; interval retries.
				}
			}
		};
		apply();
		// No peers: nothing to re-apply, so no interval waking the grid.
		if (remoteSheetCursors.length === 0) return;
		const timer = setInterval(apply, 1_500);
		return () => clearInterval(timer);
	}, [remoteSheetCursors, reloadNonce]);
	useEffect(
		() => () => {
			for (const mark of remoteSheetMarksRef.current.values()) {
				try {
					mark.dispose();
				} catch {
					// ignore
				}
			}
			remoteSheetMarksRef.current.clear();
		},
		[],
	);
	// Re-broadcast our cell when a peer joins so they see it immediately.
	const sheetPeerCount = presence.peers.filter((peer) => peer.clientId !== presence.selfId).length;
	useEffect(() => {
		if (sheetPeerCount === 0) return;
		try {
			const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
			const range = sheet?.getActiveRange();
			if (!sheet || !range) return;
			const label = range.getA1Notation();
			const parsed = parseA1Range(label);
			collabRef.current.sendCursor({
				kind: "sheet",
				label,
				sheetId: sheet.getSheetId(),
				...(parsed
					? { row: parsed.startRow, col: parsed.startCol, endRow: parsed.endRow, endCol: parsed.endCol }
					: {}),
			});
		} catch {
			// Univer not mounted yet; next selection change broadcasts.
		}
	}, [sheetPeerCount]);

	// Without the collab socket, poll for peer saves (clean editor only).
	useRemoteVersionPoll(fileId, {
		enabled: Boolean(meta) && !presence.online && status === "saved",
		getBaseToken: () => session.baseVersion,
		onRemoteChange: () => setReloadNonce((n) => n + 1),
	});

	const saveWorkbook = useCallback(
		async (nextTitle?: string) => {
			if (!canWriteRef.current) return;
			const payload = buildPayload(nextTitle);
			if (!payload) return;
			await session.saveNow(payload);
		},
		[buildPayload, session],
	);

	const scheduleAutosave = useCallback((prebuilt?: { snapshot: Record<string, unknown>; json: string }) => {
		if (!canWriteRef.current) return;
		const payload = buildPayload(undefined, prebuilt);
		if (!payload) return;
		// The prebuilt JSON is Univer's own snapshot: already ep*-free, so
		// no parse+stringify round-trip to strip the extras back out.
		const stripped = prebuilt ? prebuilt.json : stripEpCharts(payload.content);
		if (collabStateRef.current !== null && stripped !== collabStateRef.current) {
			collabRef.current.localEdit(stripped, diffWorkbook(collabStateRef.current, stripped));
			collabStateRef.current = stripped;
		}
		session.markDirty(payload);
	}, [buildPayload, session]);

	const scheduleAutosaveRef = useRef(scheduleAutosave);
	scheduleAutosaveRef.current = scheduleAutosave;
	const tRef = useRef(t);
	tRef.current = t;

	const lastSnapshotCheckRef = useRef(0);
	const editHintRef = useRef(false);
	const checkForSnapshotChanges = useCallback(
		(publish = false) => {
			lastSnapshotCheckRef.current = Date.now();
			editHintRef.current = false;
			// Viewers never edit: only an explicit publish (opening the
			// charts panel) is worth serializing the workbook for.
			if (!apiRef.current || (!canWriteRef.current && !publish)) return;
			const wb = apiRef.current.getActiveWorkbook();
			if (!wb) return;
			try {
				const current = wb.save();
				const currentJson = JSON.stringify(current);
				if (currentJson !== snapshotJsonRef.current) {
					snapshotJsonRef.current = currentJson;
					snapshotRef.current = current;
					if (publish || snapshotConsumersOpenRef.current) setSnapshot(current);
				} else if (publish && snapshotRef.current) {
					setSnapshot(snapshotRef.current);
				}
				if (canWriteRef.current && lastSavedJsonRef.current && currentJson !== lastSavedJsonRef.current) {
					scheduleAutosave({ snapshot: current, json: currentJson });
				}
			} catch {
				// ignore transient save read while editing
			}
		},
		[scheduleAutosave],
	);

	// Safety net: Univer command events can miss some mutations, so also
	// diff the snapshot periodically while the editor is open — but only
	// when an edit hint arrived since the last check, or once a minute as
	// the true fallback. Serializing the whole workbook every 10 s
	// regardless stalled scrolling on large sheets; running it in idle
	// time keeps even the fallback check out of the scroll path.
	useEffect(() => {
		const timer = setInterval(() => {
			if (document.visibilityState !== "visible") return;
			if (!editHintRef.current && Date.now() - lastSnapshotCheckRef.current < 60_000) return;
			if (typeof requestIdleCallback === "function") {
				requestIdleCallback(() => checkForSnapshotChanges(), { timeout: 2_000 });
			} else {
				checkForSnapshotChanges();
			}
		}, 10_000);
		return () => clearInterval(timer);
	}, [checkForSnapshotChanges]);

	const flushUnsavedOnExit = useCallback(() => {
		if (!canWriteRef.current) return;
		const payload = session.pendingPayload ?? (session.isDirty ? buildPayload() : null);
		if (!payload) return;
		const body = JSON.stringify(workspaceFilePutBody(payload, session.baseVersion));
		try {
			void fetch(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body,
				credentials: "include",
				keepalive: body.length < 60_000,
			});
		} catch {
			// ignore unload errors
		}
	}, [buildPayload, fileId, session]);

	const exportCsv = useCallback(() => {
		const wb = apiRef.current?.getActiveWorkbook();
		if (!wb) return;
		const csv = workbookSnapshotToCsv(wb.save());
		const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `${(titleRef.current || t("sheets.spreadsheetFileName")).replace(/\.(opensheets|epsheet)$/i, "")}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}, [t]);

	const exportXlsx = useCallback(() => {
		const wb = apiRef.current?.getActiveWorkbook();
		if (!wb) return;
		try {
			const bytes = createXlsxFromWorkbookJson(JSON.stringify(wb.save()));
			const blob = new Blob([bytes as BlobPart], {
				type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
			});
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = `${(titleRef.current || t("sheets.spreadsheetFileName")).replace(/\.(opensheets|epsheet)$/i, "")}.xlsx`;
			a.click();
			URL.revokeObjectURL(url);
		} catch {
			setError(t("workspace.editor.exportFailed"));
		}
	}, [t]);

	const moveToTrash = useCallback(async () => {
		setError(null);
		await trashEditorFile({
			fileId,
			backHref: "/sheets",
			toastText: t("drive.trashed"),
			// Drop pending autosave so leaving does not prompt or re-save.
			onTrashed: () => session.reset(null),
			onError: () => setError(t("drive.actionFailed")),
		});
	}, [fileId, session, t]);

	useEffect(() => {
		document.title = title ? `${title} – ${t("module.sheets")} – ${appName}` : `${t("module.sheets")} – ${appName}`;
	}, [title, t, appName]);

	useEffect(() => {
		const onBeforeUnload = (e: BeforeUnloadEvent) => {
			if (session.isDirty || session.isSaving) {
				flushUnsavedOnExit();
				e.preventDefault();
				e.returnValue = "";
			}
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
				e.preventDefault();
				void saveWorkbook();
			}
		};
		window.addEventListener("beforeunload", onBeforeUnload);
		window.addEventListener("pagehide", flushUnsavedOnExit);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("beforeunload", onBeforeUnload);
			window.removeEventListener("pagehide", flushUnsavedOnExit);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [flushUnsavedOnExit, saveWorkbook, session]);

	useEffect(() => {
		let disposed = false;
		let univerInstance: { dispose: () => void } | null = null;
		let commandDisposable: { dispose: () => void } | null = null;
		let aiFunctionDisposable: { dispose: () => void } | null = null;
		const wave1Disposables: { dispose: () => void }[] = [];
		let themeObserver: MutationObserver | null = null;
		const containerEl = containerRef.current;

		const scheduleCheck = () => {
			editHintRef.current = true;
			if (checkTimerRef.current) clearTimeout(checkTimerRef.current);
			checkTimerRef.current = setTimeout(() => {
				checkTimerRef.current = null;
				checkForSnapshotChanges();
			}, 350);
		};
		const scheduleCheckAfterEdit = () => {
			if (editHintRef.current) scheduleCheck();
		};

		async function mount() {
			try {
				// Start the (multi-MB) Univer chunk download in parallel with the
				// file fetch instead of after it; the two are independent.
				const univerModules = Promise.all([
					import("@univerjs/presets"),
					import("@univerjs/preset-sheets-core"),
					import("@univerjs/preset-sheets-core/locales/en-US"),
					// Czech catalog only loads for Czech users.
					locale === "cs" ? import("@/lib/workspace/univer-locale-cs") : Promise.resolve(null),
				]);
				const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`);
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const data = (await res.json()) as { file: SheetMeta; content: string };
				if (disposed || !containerRef.current) return;

				setMeta(data.file);
				canWriteRef.current = Boolean(data.file.canWrite);
				const cleanTitle = data.file.name.replace(/\.(opensheets|epsheet)$/i, "");
				setTitle(cleanTitle);
				const token = makeVersionToken(data.file.revision);
				const backup = data.file.canWrite
					? readOfflineBackup<{ name: string; content: string }>(fileId)
					: null;
				const backupIsCurrent =
					backup !== null && backup.payload.content === data.content && backup.payload.name === data.file.name;
				if (backupIsCurrent) clearOfflineBackup(fileId);
				const pendingRemote = pendingRemoteStateRef.current;
				pendingRemoteStateRef.current = null;
				const initialContent =
					pendingRemote ?? (backup && !backupIsCurrent ? backup.payload.content : data.content);
				if (backup && !backupIsCurrent && !pendingRemote) {
					setTitle(backup.payload.name.replace(/\.(opensheets|epsheet)$/i, ""));
				}

				const [{ createUniver, LocaleType, mergeLocales, defaultTheme }, { UniverSheetsCorePreset }, enUSModule, csModule] =
					await univerModules;
				if (disposed || !containerRef.current) return;

				const enUS = (enUSModule as { default?: Record<string, unknown> }).default ?? (enUSModule as Record<string, unknown>);
				// Univer has no Czech locale and LocaleType is a closed enum;
				// the Czech catalog registers under SK_SK so number/date formats
				// follow Central European conventions. See univer-locale-cs.ts.
				// The same SK_SK slot carries the English catalog when the UI is
				// English but the device region writes decimals with a comma, so
				// the grid, chart axes and pivot agree on the separator instead
				// of mixing `1.5` in cells with `1,5` in the chart.
				const commaDecimals = decimalSeparator(regionalLocale(locale)) === ",";
				const univerLocale = csModule || commaDecimals ? LocaleType.SK_SK : LocaleType.EN_US;
				univerDefaultThemeRef.current = defaultTheme;
				appliedThemeRef.current = currentThemeId();
				const { univer, univerAPI } = createUniver({
					// Our theme scales carry the colours (see univer-theme.ts);
					// Univer's own dark-mode inversion stays off.
					theme: buildUniverTheme(appliedThemeRef.current, defaultTheme),
					darkMode: false,
					locale: univerLocale,
					locales: {
						// English gets the Excel tab names (Start → Home, plus
						// the Page Layout/Review tabs we add); Czech carries
						// the same strings in univer-locale-cs.ts.
						[univerLocale]: csModule
							? mergeLocaleCatalog(enUS, csModule.univerLocaleCs)
							: (mergeLocaleCatalog(
									mergeLocales(enUS) as Record<string, unknown>,
									univerRibbonLocaleEn,
								) as ReturnType<typeof mergeLocales>),
					},
					presets: [
						UniverSheetsCorePreset({
							container: containerRef.current,
							ribbonType: toolbarModeRef.current === "ribbon" ? "grid" : "classic",
							// Excel tab/group order; menu config cannot rename
							// tabs, that goes through the locale catalogs.
							menu: SHEETS_RIBBON_MENU_CONFIG,
						}),
					],
				});

				univerInstance = univer;
				apiRef.current = univerAPI as unknown as UniverApiLike;

				// Excel ribbon tabs/actions (Vložení grafů/AI, Rozložení
				// stránky, Data pivot/Smart Fill, Revize komentáře/historie…)
				// on top of Univer's own Domů/Vzorce/Zobrazení items. Write
				// actions are not registered for read-only shares (facade
				// items have no disabled state). A registration failure must
				// not take the editor down with it.
				try {
					if (apiRef.current.createMenu && apiRef.current.createSubmenu) {
						registerSheetsRibbon(apiRef.current as SheetsRibbonFacade, {
							canWrite: Boolean(data.file.canWrite),
							canComment: data.file.role !== "view",
							t: (key) => t(key as Parameters<typeof t>[0]),
							actionsRef: ribbonActionsRef,
						});
					}
				} catch {
					// Ribbon extras are additive; the header menus still work.
				}

				// Follow the workspace theme (global or the sheets override):
				// theme-utils stamps it on <html data-theme>, we swap the whole
				// Univer theme so canvas cells, gridlines, headers, toolbar and
				// formula bar repaint in the theme's colours.
				const syncUniverTheme = () => {
					const themeId = currentThemeId();
					if (themeId === appliedThemeRef.current) return;
					appliedThemeRef.current = themeId;
					try {
						if (univerDefaultThemeRef.current) {
							apiRef.current?.setTheme?.(buildUniverTheme(themeId, univerDefaultThemeRef.current));
						}
						apiRef.current?.toggleDarkMode?.(false);
					} catch {
						// ignore
					}
				};
				themeObserver = new MutationObserver(syncUniverTheme);
				themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });

				let workbookData: Record<string, unknown>;
				try {
					workbookData = initialContent ? (JSON.parse(initialContent) as Record<string, unknown>) : createUniverWorkbook(cleanTitle, {});
				} catch {
					workbookData = createUniverWorkbook(cleanTitle, {});
				}
				const loadedCharts = sanitizeSheetCharts(workbookData.epCharts);
				delete workbookData.epCharts;
				const loadedImages = sanitizeSheetImages(workbookData.epImages);
				delete workbookData.epImages;
				sheetImagesRef.current = loadedImages;
				setSheetImages(loadedImages);
				chartsRef.current = loadedCharts;
				setCharts(loadedCharts);
				setChartsPanelOpen(loadedCharts.length > 0);
				// =AI() cache: stored results first, then seed from the last
				// computed cell values so nothing recomputes on open.
				aiCacheRef.current = seedAiCacheFromSnapshot(
					workbookData,
					sanitizeAiCache(workbookData.epAiCache),
				);
				delete workbookData.epAiCache;
				aiFailedRef.current.clear();
				const loadedSlicers = sanitizeSlicers(workbookData.epSlicers);
				delete workbookData.epSlicers;
				slicersRef.current = loadedSlicers;
				setSlicers(loadedSlicers);
				const loadedConnected = sanitizeConnectedSources(workbookData.epConnected);
				delete workbookData.epConnected;
				connectedRef.current = loadedConnected;
				setConnected(loadedConnected);
				importSpillsRef.current = sanitizeImportSpills(workbookData.epImportRanges);
				delete workbookData.epImportRanges;

				// Register =AI("prompt", refs...) before the workbook loads so
				// the initial calculation already resolves through the cache.
				// Fresh calls are deduped, concurrency-capped and budgeted per
				// session; failures are remembered per input hash so a broken
				// provider is not retried on every recalculation (Tools → Retry
				// AI cells clears that). Only editors may spend provider calls —
				// viewers see the cached result or an explanatory error text.
				const canWriteAi = Boolean(data.file.canWrite);
				try {
					aiFunctionDisposable = apiRef.current.getFormula?.().registerAsyncFunction(
						"AI",
						async (...args: unknown[]) => {
							const translate = tRef.current;
							const prompt = typeof args[0] === "string" ? args[0] : "";
							const inputs = flattenAiInputs(args.slice(1));
							const invalid = validateCellAiInput(prompt, inputs);
							if (invalid) return translate(sheetsAiErrorKey(invalid));
							const key = aiCacheKey(prompt, inputs);
							const cached = aiCacheRef.current[key];
							if (cached) return cached.result;
							const failed = aiFailedRef.current.get(key);
							if (failed) return failed;
							if (!canWriteAi) return translate(sheetsAiErrorKey("forbidden"));
							const inflight = aiInflightRef.current.get(key);
							if (inflight) return inflight;
							if (aiCallsRef.current >= MAX_AI_CALLS_PER_SESSION) {
								const text = translate("sheets.aiErrorSessionLimit");
								aiFailedRef.current.set(key, text);
								return text;
							}
							aiCallsRef.current += 1;
							const run = (async () => {
								// At most 3 provider calls at once, however many
								// =AI cells the sheet holds.
								while (aiActiveRef.current >= 3) {
									await new Promise<void>((resolve) => aiWaitersRef.current.push(resolve));
								}
								aiActiveRef.current += 1;
								try {
									const data = await callSheetsAi(fileId, locale, { kind: "cell", prompt, inputs });
									if (data.kind !== "cell") throw new Error("provider_failed");
									aiCacheRef.current = sanitizeAiCache({
										...aiCacheRef.current,
										[key]: { result: data.result, at: Date.now() },
									});
									scheduleAutosaveRef.current();
									return data.result;
								} catch (err) {
									const code = (err instanceof Error ? err.message : "provider_failed") as SheetsAiErrorCode;
									const text = translate(sheetsAiErrorKey(code));
									aiFailedRef.current.set(key, text);
									return text;
								} finally {
									aiActiveRef.current -= 1;
									aiInflightRef.current.delete(key);
									aiWaitersRef.current.shift()?.();
								}
							})();
							aiInflightRef.current.set(key, run);
							return run;
						},
						'AI("prompt", A1:B5) — generate, categorise or summarise text with the configured AI provider',
					) ?? null;
				} catch {
					// Older Univer without async functions: =AI cells show the
					// engine's own error; the dialogs still work.
					aiFunctionDisposable = null;
				}
				// Wave 1 formula functions. FINANCE/GOOGLEFINANCE return one
				// value from the admin-configured provider (server-cached);
				// IMPORTRANGE returns the top-left imported value and the
				// spill refresh below materialises the rest of the range
				// into the neighbouring cells. Only editors may call them —
				// the server re-checks access to both files for imports.
				try {
					const formulaApi = apiRef.current.getFormula?.();
					if (formulaApi) {
						const financeFn = async (...args: unknown[]) => {
							const symbol = typeof args[0] === "string" ? args[0].trim().toUpperCase() : "";
							const rawAttribute = typeof args[1] === "string" && args[1].trim() ? args[1].trim().toLowerCase().replace(/[\s_-]/g, "") : "price";
							const attribute = rawAttribute === "close" ? "price" : rawAttribute;
							if (!symbol) return "#FINANCE: symbol";
							if (!canWriteAi) return "#FINANCE: forbidden";
							const cacheKey = `${symbol}:${attribute}`;
							const cached = financeCacheRef.current.get(cacheKey);
							if (cached && Date.now() - cached.at < 60_000) return cached.value;
							try {
								const data = await callSheetsWave1(fileId, { kind: "finance", symbol, attribute });
								const value = typeof data.value === "number" || typeof data.value === "string" ? data.value : "";
								financeCacheRef.current.set(cacheKey, { value, at: Date.now() });
								return value;
							} catch (err) {
								return `#FINANCE: ${err instanceof Error ? err.message : "provider_failed"}`;
							}
						};
						wave1Disposables.push(
							formulaApi.registerAsyncFunction("FINANCE", financeFn, 'FINANCE("AAPL", "price") — quote from the configured finance provider'),
							formulaApi.registerAsyncFunction("GOOGLEFINANCE", financeFn, 'GOOGLEFINANCE("AAPL", "price") — alias of FINANCE'),
							formulaApi.registerAsyncFunction(
								"IMPORTRANGE",
								async (...args: unknown[]) => {
									const sourceId = typeof args[0] === "string" ? args[0].trim() : "";
									const rangeText = typeof args[1] === "string" ? args[1].trim() : "";
									if (!sourceId || !rangeText) return "#IMPORTRANGE: arguments";
									if (!canWriteAi) return "#IMPORTRANGE: forbidden";
									try {
										const data = await callSheetsWave1(fileId, {
											kind: "importrange",
											formula: `=IMPORTRANGE("${sourceId.replace(/"/g, '""')}", "${rangeText.replace(/"/g, '""')}")`,
										});
										const grid = (data.grid as GridValue[][]) ?? [];
										// Materialise the spill once the formula cell
										// itself is in the snapshot.
										setTimeout(() => void importRefreshRef.current?.(), 800);
										const topLeft = grid[0]?.[0];
										return typeof topLeft === "number" || typeof topLeft === "string" ? topLeft : "";
									} catch (err) {
										return `#IMPORTRANGE: ${err instanceof Error ? err.message : "provider_failed"}`;
									}
								},
								'IMPORTRANGE("fileId", "Sheet!A1:B5") — import a range from another spreadsheet you can view',
							),
						);
					}
				} catch {
					// Older Univer without async functions: the dialogs still work.
				}
				apiRef.current.createWorkbook(workbookData);

				// Jump to #sheet=<name>&range=<A1> when opened via an OW
				// document link anchor (docs/slides already honour their
				// fragments; sheets silently opened on the first sheet).
				// Done before the initial snapshot below so merely
				// following a link does not dirty the workbook.
				try {
					const hash = window.location.hash;
					const sheetMatch = hash.match(/sheet=([^&]+)/);
					const rangeMatch = hash.match(/range=([^&]+)/);
					const wb = apiRef.current.getActiveWorkbook();
					if (wb && sheetMatch) {
						const sheet = wb.getSheetByName(decodeURIComponent(sheetMatch[1]));
						if (sheet) wb.setActiveSheet(sheet);
					}
					if (wb && rangeMatch) {
						const range = parseA1Range(decodeURIComponent(rangeMatch[1]).toUpperCase());
						if (range) {
							void apiRef.current
								.executeCommand?.("sheet.operation.scroll-to-range", {
									range: {
										startRow: range.startRow,
										startColumn: range.startCol,
										endRow: range.endRow,
										endColumn: range.endCol,
									},
								})
								.catch(() => undefined);
						}
					}
				} catch {
					// anchor sheet/range vanished since the link was made
				}

				const initialWb = apiRef.current.getActiveWorkbook();
				const initialSnapshot = initialWb ? initialWb.save() : null;
				lastSavedJsonRef.current = initialSnapshot ? JSON.stringify(initialSnapshot) : "";
				snapshotJsonRef.current = lastSavedJsonRef.current;
				collabStateRef.current = lastSavedJsonRef.current || null;
				snapshotRef.current = initialSnapshot;
				setSnapshot(initialSnapshot);
				session.reset(token);
				if (backup && !backupIsCurrent) {
					// pendingRemote = structural peer change remounted us while
					// local work was unsaved: surface it as a conflict.
					session.restoreBackup(
						backup.payload,
						pendingRemote || backup.baseToken !== token ? "conflict" : "sync",
					);
				}
				if (collabStateRef.current) {
					collabRef.current.seedIfNeeded(collabStateRef.current, data.file.revision);
					collabRef.current.reseed(collabStateRef.current, data.file.revision);
				}
				setRemoteSavedBy(null);

				if (typeof apiRef.current.onCommandExecuted === "function") {
					commandDisposable = apiRef.current.onCommandExecuted((cmd) => {
						if (
							cmd?.id === "sheet.command.move-selection" ||
							cmd?.id === "sheet.command.move-selection-enter-tab" ||
							cmd?.id === "sheet.command.expand-selection"
						) {
							scrollActiveRangeIntoViewRef.current();
						}
						if (cmd?.id?.includes("selection")) {
							// Republish the assistant context chip now; the 1.5s
							// interval below left it a cell behind (A2 vs A3).
							window.dispatchEvent(new Event("ep:sheets-selection"));
							try {
								const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
								const range = sheet?.getActiveRange();
								if (sheet && range) {
									const label = range.getA1Notation();
									const parsed = parseA1Range(label);
									collabRef.current.sendCursor({
										kind: "sheet",
										label,
										sheetId: sheet.getSheetId(),
										...(parsed
											? {
													row: parsed.startRow,
													col: parsed.startCol,
													endRow: parsed.endRow,
													endCol: parsed.endCol,
												}
											: {}),
									});
								}
							} catch {
								// ignore transient selection read
							}
						}
						if (cmd?.type === 2 || (cmd?.id && !cmd.id.includes("selection") && !cmd.id.includes("scroll"))) {
							scheduleCheck();
						}
					});
				}

			} catch (err) {
				if (!disposed) {
					setError(err instanceof Error ? err.message : t("sheets.errorInit"));
					setStatus("error");
				}
			}
		}

		const onNavigationKey = (event: KeyboardEvent) => {
			if (["Tab", "Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
				scrollActiveRangeIntoViewRef.current();
			}
		};
		containerEl?.addEventListener("keydown", onNavigationKey, true);
		containerEl?.addEventListener("input", scheduleCheck, true);
		// keyup/pointerup alone are navigation, selection and scrollbar
		// gestures: scheduling a whole-workbook serialize for them made
		// arrow-key movement and cell clicks jank 350 ms later. They only
		// count as the commit gesture after actual typing (edit hint set).
		containerEl?.addEventListener("keyup", scheduleCheckAfterEdit, true);
		containerEl?.addEventListener("pointerup", scheduleCheckAfterEdit, true);

		void mount();
		return () => {
			disposed = true;
			themeObserver?.disconnect();
			containerEl?.removeEventListener("keydown", onNavigationKey, true);
			containerEl?.removeEventListener("input", scheduleCheck, true);
			containerEl?.removeEventListener("keyup", scheduleCheckAfterEdit, true);
			containerEl?.removeEventListener("pointerup", scheduleCheckAfterEdit, true);
			if (checkTimerRef.current) clearTimeout(checkTimerRef.current);
			flushUnsavedOnExit();
			try {
				commandDisposable?.dispose();
			} catch {
				// ignore
			}
			try {
				aiFunctionDisposable?.dispose();
			} catch {
				// ignore
			}
			for (const disposable of wave1Disposables) {
				try {
					disposable.dispose();
				} catch {
					// ignore
				}
			}
			try {
				univerInstance?.dispose();
			} catch {
				// ignore disposal race
			}
			apiRef.current = null;
		};
	}, [checkForSnapshotChanges, fileId, flushUnsavedOnExit, locale, reloadNonce, session, t]);

	async function saveAsTemplate(e: React.FormEvent) {
		e.preventDefault();
		const wb = apiRef.current?.getActiveWorkbook();
		if (!wb) return;
		const finalName = templateName.trim() || title || t("sheets.templateDefault");
		const res = await authFetch("/api/workspace/templates", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				kind: "sheet",
				name: finalName,
				description: t("sheets.templateDescription"),
				content: JSON.stringify({
					...wb.save(),
					...(chartsRef.current.length ? { epCharts: chartsRef.current } : {}),
					...(Object.keys(aiCacheRef.current).length ? { epAiCache: aiCacheRef.current } : {}),
					...(slicersRef.current.length ? { epSlicers: slicersRef.current } : {}),
					...(connectedRef.current.length ? { epConnected: connectedRef.current } : {}),
				}),
				isShared: templateShared,
			}),
		});
		if (res.ok) {
			setTemplateModalOpen(false);
			setTemplateSaved(true);
			setTimeout(() => setTemplateSaved(false), 2500);
		}
	}

	const activeSelection = useCallback((): { sheetId: string; rangeText: string } => {
		try {
			const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
			if (sheet) {
				return { sheetId: sheet.getSheetId(), rangeText: sheet.getActiveRange()?.getA1Notation() ?? "A1:B5" };
			}
		} catch {
			// fall through to the snapshot's first sheet
		}
		const order = (snapshot?.sheetOrder as string[] | undefined) ?? [];
		return { sheetId: order[0] ?? "sheet-01", rangeText: "A1:B5" };
	}, [snapshot]);

	const handlePickedSheetImage = useCallback(
		(img: PickedWorkspaceImage) => {
			const sel = activeSelection();
			const placement = img.placement ?? "floating";
			if (placement === "in-cell") {
				try {
					const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
					const range = sheet?.getActiveRange() as { setValue?: (v: unknown) => void } | null | undefined;
					if (range && typeof range.setValue === "function") {
						const safeUrl = img.url.replace(/"/g, '""');
						range.setValue(`=IMAGE("${safeUrl}")`);
					}
				} catch {
					// Fallback to recording in epImages list
				}
			}
			const next: SheetImageItem = {
				id: img.id || `simg-${Date.now()}`,
				url: img.url,
				alt: img.alt,
				placement,
				sheetId: sel.sheetId,
				cellRef: sel.rangeText.split(":")[0],
				x: 64 + (sheetImagesRef.current.length % 5) * 28,
				y: 80 + (sheetImagesRef.current.length % 5) * 28,
				width: 280,
				height: 200,
			};
			applySheetImages([...sheetImagesRef.current, next]);
		},
		[activeSelection, applySheetImages],
	);

	const applyCharts = useCallback(
		(next: SheetChart[]) => {
			chartsRef.current = next;
			setCharts(next);
			scheduleAutosave();
		},
		[scheduleAutosave],
	);

	/* ------------------------------------------------------ wave 1 extras */

	const applySlicerVisibility = useCallback((next: SheetSlicer[], prev: SheetSlicer[]) => {
		const wb = apiRef.current?.getActiveWorkbook();
		if (!wb || !snapshotRef.current) return;
		try {
			const sheetIds = new Set([...prev, ...next].map((slicer) => slicer.sheetId));
			for (const sheetId of sheetIds) {
				const sheet = wb.getSheetBySheetId(sheetId);
				if (!sheet?.hideRows || !sheet.showRows) continue;
				// Show everything any slicer on this sheet may have hidden,
				// then hide the union of the current slicers' filtered rows.
				for (const slicer of [...prev, ...next].filter((entry) => entry.sheetId === sheetId)) {
					sheet.showRows(slicer.range.startRow, slicer.range.endRow - slicer.range.startRow + 1);
				}
				const hidden = new Set<number>();
				for (const slicer of next.filter((entry) => entry.sheetId === sheetId)) {
					const grid = extractWave1Grid(snapshotRef.current, sheetId, slicer.range);
					for (const row of slicerHiddenRows(slicer, grid)) hidden.add(row);
				}
				for (const row of [...hidden].sort((a, b) => a - b)) sheet.hideRows(row, 1);
			}
		} catch {
			// Univer not mounted yet; visibility reapplies on dialog change.
		}
	}, []);

	const applySlicers = useCallback(
		(next: SheetSlicer[]) => {
			const prev = slicersRef.current;
			slicersRef.current = next;
			setSlicers(next);
			applySlicerVisibility(next, prev);
			scheduleAutosave();
		},
		[applySlicerVisibility, scheduleAutosave],
	);

	const applyConnected = useCallback(
		(next: ConnectedSource[]) => {
			connectedRef.current = next;
			setConnected(next);
			scheduleAutosave();
		},
		[scheduleAutosave],
	);

	/** Writes a connected source grid into its sheet, clearing the old tail. */
	const materializeConnected = useCallback(
		(source: ConnectedSource, grid: GridValue[][]) => {
			const wb = apiRef.current?.getActiveWorkbook();
			if (!wb) return;
			try {
				const previous = connectedRef.current.find((entry) => entry.id === source.id);
				const previousRows = (previous?.lastRowCount ?? 0) + 1;
				let sheet = wb.getSheetByName(source.sheetName);
				if (!sheet) sheet = wb.insertSheet(source.sheetName);
				const width = Math.max(1, ...grid.map((row) => row.length));
				if (grid.length > 0) {
					sheet
						.getRange(0, 0, grid.length, width)
						.setValues(
						grid.map((row) =>
							Array.from({ length: width }, (_, i) => {
								const cell = row[i] ?? null;
								return typeof cell === "boolean" ? String(cell) : cell;
							}),
						),
					);
					// Values starting with "=" must stay values, not formulas.
					grid.forEach((row, r) => {
						row.forEach((cell, c) => {
							if (typeof cell === "string" && cell.startsWith("=")) {
								sheet!.getRange(r, c).setValue({ v: cell });
							}
						});
					});
				}
				if (previousRows > grid.length) {
					sheet
						.getRange(grid.length, 0, previousRows - grid.length, width)
						.setValues(
							Array.from({ length: previousRows - grid.length }, () => Array.from({ length: width }, () => null)),
						);
				}
				checkForSnapshotChanges();
				scheduleAutosave();
			} catch {
				setError(t("workspace.editor.exportFailed"));
			}
		},
		[checkForSnapshotChanges, scheduleAutosave, t],
	);

	/**
	 * Refreshes every IMPORTRANGE spill: fetches each source range (the
	 * server checks access to both files) and writes the values next to /
	 * below the formula cell, clearing cells a previous larger spill used.
	 * Only cells whose value actually changes are written.
	 */
	const refreshImports = useCallback(async () => {
		const wb = apiRef.current?.getActiveWorkbook();
		if (!wb || !canWriteRef.current) return;
		const snapshotNow = wb.save();
		const anchors = scanImportRangeFormulas(snapshotNow);
		if (anchors.length === 0) return;
		const cellValue = (sheetId: string, row: number, col: number): unknown => {
			const sheets = (snapshotNow.sheets ?? {}) as Record<
				string,
				{ cellData?: Record<string, Record<string, { v?: unknown }>> }
			>;
			return sheets[sheetId]?.cellData?.[String(row)]?.[String(col)]?.v;
		};
		const nextSpills: ImportRangeSpill[] = [];
		let changed = false;
		for (const anchor of anchors) {
			try {
				const data = await callSheetsWave1(fileId, {
					kind: "importrange",
					formula: `=IMPORTRANGE("${anchor.call.fileId}", "${anchor.call.rangeText.replace(/"/g, '""')}")`,
				});
				const grid = (data.grid as GridValue[][]) ?? [];
				const sheet = wb.getSheetBySheetId(anchor.sheetId);
				if (!sheet) continue;
				const previous = importSpillsRef.current.find(
					(spill) => spill.sheetId === anchor.sheetId && spill.row === anchor.row && spill.col === anchor.col,
				);
				const rows = grid.length;
				const cols = Math.max(0, ...grid.map((row) => row.length));
				// Never overwrite the user's own cells: if a spill target
				// outside the previous spill already holds a value, skip
				// this import (Google Sheets shows #REF! in that case).
				let conflict = false;
				for (let r = 0; r < rows && !conflict; r += 1) {
					for (let c = 0; c < cols; c += 1) {
						if (r === 0 && c === 0) continue;
						if (previous && r < previous.rows && c < previous.cols) continue;
						const existing = cellValue(anchor.sheetId, anchor.row + r, anchor.col + c);
						if (existing !== undefined && existing !== null && existing !== "") conflict = true;
					}
				}
				if (conflict) {
					if (previous) nextSpills.push(previous);
					continue;
				}
				for (let r = 0; r < Math.max(rows, previous?.rows ?? 0); r += 1) {
					for (let c = 0; c < Math.max(cols, previous?.cols ?? 0); c += 1) {
						if (r === 0 && c === 0) continue; // the formula cell itself
						const value = r < rows && c < cols ? (grid[r]?.[c] ?? null) : null;
						if (cellValue(anchor.sheetId, anchor.row + r, anchor.col + c) === value) continue;
						sheet.getRange(anchor.row + r, anchor.col + c).setValue({ v: value });
						changed = true;
					}
				}
				nextSpills.push({
					sheetId: anchor.sheetId,
					row: anchor.row,
					col: anchor.col,
					fileId: anchor.call.fileId,
					rangeText: anchor.call.rangeText,
					rows,
					cols,
					fetchedAt: Date.now(),
				});
			} catch {
				// Keep the previous spill bookkeeping so a later refresh can
				// still clear it; the formula cell shows the error itself.
				const previous = importSpillsRef.current.find(
					(spill) => spill.sheetId === anchor.sheetId && spill.row === anchor.row && spill.col === anchor.col,
				);
				if (previous) nextSpills.push(previous);
			}
		}
		importSpillsRef.current = nextSpills;
		if (changed) {
			checkForSnapshotChanges();
			scheduleAutosave();
		}
	}, [checkForSnapshotChanges, fileId, scheduleAutosave]);
	importRefreshRef.current = refreshImports;

	const openWave1Dialog = useCallback(
		(kind: SheetsWave1DialogKind) => {
			checkForSnapshotChanges(true);
			const { sheetId, rangeText } = activeSelection();
			setWave1Dialog({ kind, sheetId, rangeText });
		},
		[activeSelection, checkForSnapshotChanges],
	);

	const insertWave1Formula = useCallback(
		(formula: string) => {
			if (!wave1Dialog) return;
			const wb = apiRef.current?.getActiveWorkbook();
			const range = parseA1Range(wave1Dialog.rangeText);
			if (!wb || !range) return;
			try {
				wb.getSheetBySheetId(wave1Dialog.sheetId)
					?.getRange(range.startRow, range.startCol)
					.setValue({ f: formula });
				checkForSnapshotChanges();
				scheduleAutosave();
				if (/^=IMPORTRANGE/i.test(formula)) {
					setTimeout(() => void refreshImports(), 600);
				}
			} catch {
				setError(t("workspace.editor.exportFailed"));
			}
		},
		[checkForSnapshotChanges, refreshImports, scheduleAutosave, t, wave1Dialog],
	);

	// Formula of the cell the repair dialog was opened on.
	const wave1SelectedFormula = useMemo(() => {
		if (!wave1Dialog || wave1Dialog.kind !== "repair") return null;
		const range = parseA1Range(wave1Dialog.rangeText);
		if (!range) return null;
		const sheets = (snapshot?.sheets ?? {}) as Record<
			string,
			{ cellData?: Record<string, Record<string, { f?: string }>> }
		>;
		return sheets[wave1Dialog.sheetId]?.cellData?.[String(range.startRow)]?.[String(range.startCol)]?.f ?? null;
	}, [snapshot, wave1Dialog]);

	// On open (editors only): reapply slicer visibility, refresh imports
	// and any connected source whose auto-refresh interval has elapsed.
	const wave1OpenedForRef = useRef(-1);
	useEffect(() => {
		if (!meta?.canWrite || wave1OpenedForRef.current === reloadNonce) return;
		const timer = setTimeout(() => {
			if (wave1OpenedForRef.current === reloadNonce) return;
			wave1OpenedForRef.current = reloadNonce;
			applySlicerVisibility(slicersRef.current, []);
			void refreshImports();
			for (const source of connectedRef.current) {
				if (!connectedRefreshDue(source, Date.now())) continue;
				void callSheetsWave1(fileId, { kind: "connected-refresh", source })
					.then((data) => {
						const grid = (data.grid as GridValue[][]) ?? [];
						const updated: ConnectedSource = {
							...source,
							lastRefreshedAt: typeof data.fetchedAt === "number" ? data.fetchedAt : Date.now(),
							lastRowCount: typeof data.rowCount === "number" ? data.rowCount : Math.max(0, grid.length - 1),
						};
						materializeConnected(updated, grid);
						applyConnected(connectedRef.current.map((entry) => (entry.id === source.id ? updated : entry)));
					})
					.catch(() => undefined);
			}
		}, 1_800);
		return () => clearTimeout(timer);
	}, [applyConnected, applySlicerVisibility, fileId, materializeConnected, meta?.canWrite, refreshImports, reloadNonce]);

	// Publish live Sheets selection (highlighted cells) & charts to the AI assistant bridge
	const publishedSelectionRef = useRef("");
	useEffect(() => {
		const publish = () => {
			try {
				const sheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet() as {
					getSheetName?: () => string;
					getActiveRange?: () => { getValues?: () => unknown } | null;
					getRange?: (row: number, col: number, numRows: number, numCols: number) => { getValues?: () => unknown };
				} | null | undefined;
				const sel = activeSelection();
				// Read at most the 30x12 window the bridge keeps. Calling
				// getValues() on the whole selection first materialised a
				// full column/sheet (Ctrl+A) before slicing — a freeze on
				// every publish tick.
				const parsed = parseA1Range(sel.rangeText);
				const boundedRange = parsed && sheet?.getRange
					? sheet.getRange(
							parsed.startRow,
							parsed.startCol,
							Math.min(parsed.endRow - parsed.startRow + 1, 30),
							Math.min(parsed.endCol - parsed.startCol + 1, 12),
						)
					: sheet?.getActiveRange?.();
				const rawValues = typeof boundedRange?.getValues === "function" ? (boundedRange.getValues() as (string | number | boolean | null)[][]) : [];
				const trimmedValues = rawValues.slice(0, 30).map((row) => (Array.isArray(row) ? row.slice(0, 12) : []));
				// registerActiveEditor notifies every subscriber (assistant
				// panel re-render) even for an identical snapshot; the 1.5 s
				// interval below therefore re-rendered the panel forever.
				// Publish only when something the bridge carries changed.
				const signature = JSON.stringify([
					fileId, title, sel.sheetId, sel.rangeText, trimmedValues,
					chartsRef.current.map((c) => [c.id, c.title, c.range.startRow, c.range.endRow]), Boolean(meta?.canWrite),
				]);
				if (signature === publishedSelectionRef.current) return;
				publishedSelectionRef.current = signature;
				registerActiveEditor(
					{
						kind: "sheet",
						fileId,
						title,
						sheetName: typeof sheet?.getSheetName === "function" ? sheet.getSheetName() : sel.sheetId,
						sheetId: sel.sheetId,
						selectionRange: sel.rangeText,
						selectionValues: trimmedValues,
						existingCharts: chartsRef.current.map((c) => ({
							id: c.id,
							title: c.title,
							type: c.type,
							range: `${c.range.startRow}:${c.range.endRow}`,
						})),
					},
					(action: EditorClientAction) => {
						if (!meta?.canWrite) return { ok: false, message: "Read-only spreadsheet" };
						if (action.type === "create_chart") {
							const parsedRange = parseA1Range(action.range);
							if (!parsedRange) return { ok: false, message: "Invalid A1 range" };
							const prevCharts = [...chartsRef.current];
							const nextChart: SheetChart = {
								id: `cht-${Date.now()}`,
								title: action.title,
								type: action.chartType,
								sheetId: action.sheetId || activeSelection().sheetId,
								range: parsedRange,
							};
							applyCharts([...prevCharts, nextChart]);
							setChartsPanelOpen(true);
							return { ok: true, undo: () => applyCharts(prevCharts) };
						}
						if (action.type === "insert_image") {
							const prevImages = [...sheetImagesRef.current];
							handlePickedSheetImage({
								id: `aiimg-${Date.now()}`,
								url: action.url,
								alt: action.alt,
								placement: action.placement ?? "floating",
							});
							return { ok: true, undo: () => applySheetImages(prevImages) };
						}
						if (action.type === "insert_link") {
							try {
								const s = apiRef.current?.getActiveWorkbook()?.getActiveSheet();
								const r = s?.getActiveRange() as { setValue?: (v: unknown) => void } | null | undefined;
								if (r && typeof r.setValue === "function") {
									const safeUrl = action.url.replace(/"/g, '""');
									const safeLabel = action.label.replace(/"/g, '""');
									r.setValue(`=HYPERLINK("${safeUrl}", "${safeLabel}")`);
									return { ok: true };
								}
							} catch {
								// ignore
							}
						}
						return { ok: false, message: "Unsupported action for Sheets" };
					},
				);
			} catch {
				// ignore until Univer finishes mounting
			}
		};
		publish();
		const timer = setInterval(() => {
			if (document.visibilityState === "visible") publish();
		}, 1500);
		// Selection commands republish immediately (rAF: after Univer applied
		// the move), so the assistant chip never lags a cell behind. Coalesce
		// bursts (drag-select fires per cell) into one publish per frame.
		let selectionFrame = 0;
		const onSelection = () => {
			if (selectionFrame) return;
			selectionFrame = requestAnimationFrame(() => {
				selectionFrame = 0;
				publish();
			});
		};
		window.addEventListener("ep:sheets-selection", onSelection);
		return () => {
			clearInterval(timer);
			if (selectionFrame) cancelAnimationFrame(selectionFrame);
			window.removeEventListener("ep:sheets-selection", onSelection);
			publishedSelectionRef.current = "";
			unregisterActiveEditor(fileId);
		};
	}, [activeSelection, applyCharts, applySheetImages, fileId, handlePickedSheetImage, meta?.canWrite, title]);

	const openChartDialog = useCallback(
		(type: SheetChartType) => {
			checkForSnapshotChanges(true);
			const { sheetId, rangeText } = activeSelection();
			setChartDialog({ type, sheetId, rangeText, title: "" });
		},
		[activeSelection, checkForSnapshotChanges],
	);

	const insertChart = useCallback(() => {
		if (!chartDialog) return;
		const range = parseA1Range(chartDialog.rangeText);
		if (!range) return;
		const chart: SheetChart = {
			id: `chart-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			type: chartDialog.type,
			title: chartDialog.title.trim(),
			sheetId: chartDialog.sheetId,
			range,
			...(chartDialog.options ? { options: chartDialog.options } : {}),
		};
		applyCharts([...chartsRef.current, chart]);
		setChartsPanelOpen(true);
		setChartDialog(null);
	}, [applyCharts, chartDialog]);

	const openPivotDialog = useCallback(() => {
		checkForSnapshotChanges(true);
		const { sheetId, rangeText } = activeSelection();
		setPivotDialog({ sheetId, rangeText, groupCol: 0, valueCol: 1, agg: "sum" });
	}, [activeSelection, checkForSnapshotChanges]);

	const pivotPreview = useMemo(() => {
		if (!pivotDialog) return null;
		const range = parseA1Range(pivotDialog.rangeText);
		if (!range) return null;
		const grid = extractGrid(snapshot, pivotDialog.sheetId, range);
		const width = range.endCol - range.startCol + 1;
		const headers = Array.from({ length: width }, (_, i) => {
			const raw = grid[0]?.[i];
			return raw === null || raw === undefined || String(raw).trim() === ""
				? columnLabel(range.startCol + i)
				: String(raw);
		});
		const groupCol = Math.min(pivotDialog.groupCol, width - 1);
		const valueCol = Math.min(pivotDialog.valueCol, width - 1);
		const result = computePivot(grid, {
			groupCol,
			valueCol,
			agg: pivotDialog.agg,
			emptyLabel: t("sheets.pivotEmpty"),
		});
		return { range, headers, groupCol, valueCol, result };
	}, [pivotDialog, snapshot, t]);

	const insertPivot = useCallback(() => {
		if (!pivotDialog || !pivotPreview) return;
		const wb = apiRef.current?.getActiveWorkbook();
		if (!wb) return;
		try {
			const base = t("sheets.pivotSheetName");
			let name = base;
			for (let suffix = 2; wb.getSheetByName(name); suffix += 1) name = `${base} ${suffix}`;
			const sheet = wb.insertSheet(name);
			const aggLabel = t(
				pivotDialog.agg === "sum"
					? "sheets.pivotAggSum"
					: pivotDialog.agg === "count"
						? "sheets.pivotAggCount"
						: "sheets.pivotAggAvg",
			);
			const rows: (string | number | null)[][] = [
				[
					pivotPreview.headers[pivotPreview.groupCol] ?? "",
					`${aggLabel}: ${pivotPreview.headers[pivotPreview.valueCol] ?? ""}`,
				],
				...pivotPreview.result.rows.map((row) => [row.key, row.value]),
				[t("sheets.pivotTotal"), pivotPreview.result.total.value],
			];
			sheet.getRange(`A1:B${rows.length}`).setValues(rows);
			wb.setActiveSheet(sheet);
			setPivotDialog(null);
			checkForSnapshotChanges();
			scheduleAutosave();
		} catch {
			setError(t("workspace.editor.exportFailed"));
		}
	}, [checkForSnapshotChanges, pivotDialog, pivotPreview, scheduleAutosave, t]);

	const openAiDialog = useCallback(
		(kind: SheetsAiDialogKind) => {
			checkForSnapshotChanges();
			const { sheetId, rangeText } = activeSelection();
			setAiDialog({ kind, sheetId, rangeText });
		},
		[activeSelection, checkForSnapshotChanges],
	);

	const retryAiCells = useCallback(() => {
		aiFailedRef.current.clear();
		try {
			apiRef.current?.getFormula?.().executeCalculation();
		} catch {
			// ignore; editing a cell also retriggers calculation
		}
	}, []);

	const insertAiFormula = useCallback(
		(formula: string) => {
			if (!aiDialog) return;
			const wb = apiRef.current?.getActiveWorkbook();
			const range = parseA1Range(aiDialog.rangeText);
			if (!wb || !range) return;
			try {
				wb.getSheetBySheetId(aiDialog.sheetId)
					?.getRange(range.startRow, range.startCol)
					.setValue({ f: formula });
				setAiDialog(null);
				checkForSnapshotChanges();
				scheduleAutosave();
			} catch {
				setError(t("workspace.editor.exportFailed"));
			}
		},
		[aiDialog, checkForSnapshotChanges, scheduleAutosave, t],
	);

	const applySmartFill = useCallback(
		(targetCol: number, valuesByRow: Map<number, string>) => {
			if (!aiDialog) return;
			const wb = apiRef.current?.getActiveWorkbook();
			const sheet = wb?.getSheetBySheetId(aiDialog.sheetId);
			if (!sheet) return;
			try {
				// Only the proposed empty cells are written; examples and any
				// other filled cells in the column stay untouched.
				for (const [row, value] of valuesByRow) {
					sheet.getRange(row, targetCol).setValue({ v: value });
				}
				setAiDialog(null);
				checkForSnapshotChanges();
				scheduleAutosave();
			} catch {
				setError(t("workspace.editor.exportFailed"));
			}
		},
		[aiDialog, checkForSnapshotChanges, scheduleAutosave, t],
	);

	const insertAiTable = useCallback(
		(proposal: TableProposal) => {
			const wb = apiRef.current?.getActiveWorkbook();
			if (!wb) return;
			try {
				const base =
					proposal.title.replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31) || t("sheets.aiTableSheetName");
				let name = base;
				for (let suffix = 2; wb.getSheetByName(name); suffix += 1) name = `${base} ${suffix}`;
				const sheet = wb.insertSheet(name);
				const rows: (string | number | null)[][] = [
					proposal.columns,
					...proposal.rows.map((row) =>
						row.map((cell) => (typeof cell === "string" && cell.startsWith("=") ? null : cell)),
					),
				];
				sheet
					.getRange(`A1:${columnLabel(proposal.columns.length - 1)}${rows.length}`)
					.setValues(rows);
				proposal.rows.forEach((row, r) => {
					row.forEach((cell, c) => {
						if (typeof cell === "string" && cell.startsWith("=")) {
							sheet.getRange(r + 1, c).setValue({ f: cell });
						}
					});
				});
				wb.setActiveSheet(sheet);
				setAiDialog(null);
				checkForSnapshotChanges();
				scheduleAutosave();
			} catch {
				setError(t("workspace.editor.exportFailed"));
			}
		},
		[checkForSnapshotChanges, scheduleAutosave, t],
	);

	const insertAiChart = useCallback(
		(proposal: ChartProposal) => {
			if (!aiDialog) return;
			applyCharts([
				...chartsRef.current,
				{
					id: `chart-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
					type: proposal.type,
					title: proposal.title,
					sheetId: aiDialog.sheetId,
					range: proposal.range,
				},
			]);
			setChartsPanelOpen(true);
			setAiDialog(null);
		},
		[aiDialog, applyCharts],
	);

	const chartDraft = useMemo<SheetChart | null>(() => {
		if (!chartDialog) return null;
		const range = parseA1Range(chartDialog.rangeText);
		if (!range) return null;
		return { id: "draft", type: chartDialog.type, title: chartDialog.title.trim(), sheetId: chartDialog.sheetId, range, options: chartDialog.options };
	}, [chartDialog]);

	const runCommand = useCallback((id: string) => {
		// Univer facade command ids (verified against the installed
		// @univerjs/sheets + core packages); a rejected command is a no-op
		// rather than a crash when the selection cannot take it.
		void apiRef.current?.executeCommand?.(id).catch(() => undefined);
	}, []);

	const syncTheme = useCallback(() => {
		const themeId = currentThemeId();
		appliedThemeRef.current = themeId;
		if (univerDefaultThemeRef.current) {
			apiRef.current?.setTheme?.(buildUniverTheme(themeId, univerDefaultThemeRef.current));
		}
		apiRef.current?.toggleDarkMode?.(false);
	}, []);

	const openTemplateModal = useCallback(() => {
		setTemplateName(title || t("sheets.templateDefault"));
		setTemplateShared(false);
		setTemplateModalOpen(true);
	}, [title, t]);

	const openPrint = useCallback(
		(preset?: Partial<PrintSettings>) => {
			const workbook = apiRef.current?.getActiveWorkbook();
			const activeId = workbook?.getActiveSheet().getSheetId() ?? null;
			const fresh = workbook?.save() ?? snapshot;
			const sheets = (fresh?.sheets ?? {}) as Record<string, { name?: string }>;
			setPrintActiveSheet({ id: activeId, label: (activeId && sheets[activeId]?.name) || "" });
			setPrintPreset(preset);
			setPrintOpen(true);
		},
		[snapshot],
	);
	usePrintShortcut(() => openPrint());

	// Revize → Nový komentář: anchor the thread to the active cell/range.
	const commentOnCell = useCallback(() => {
		const { sheetId, rangeText } = activeSelection();
		const sheets = (snapshot?.sheets ?? {}) as Record<string, { name?: string }>;
		const cell = /^[A-Za-z]{1,3}[0-9]{1,7}(:[A-Za-z]{1,3}[0-9]{1,7})?$/.test(rangeText) ? rangeText.toUpperCase() : "A1";
		setPendingAnchor({
			anchor: { kind: "cell", sheet: sheets[sheetId]?.name, cell },
			nonce: Date.now(),
		});
	}, [activeSelection, snapshot]);

	// Clicking an anchored comment thread jumps to that sheet/cell.
	const revealCommentAnchor = useCallback((anchor: CommentAnchor) => {
		if (anchor.kind !== "cell") return;
		const wb = apiRef.current?.getActiveWorkbook();
		if (!wb) return;
		try {
			if (anchor.sheet) {
				const sheet = wb.getSheetByName(anchor.sheet);
				if (sheet) wb.setActiveSheet(sheet);
			}
			const range = parseA1Range(anchor.cell);
			if (range) {
				void apiRef.current?.executeCommand?.("sheet.operation.scroll-to-range", {
					range: {
						startRow: range.startRow,
						startColumn: range.startCol,
						endRow: range.endRow,
						endColumn: range.endCol,
					},
				}).catch(() => undefined);
			}
		} catch {
			// sheet vanished since the comment was anchored
		}
	}, []);

	const buildPrintPages = useCallback(
		(settings: PrintSettings): PrintPage[] => {
			const fresh = apiRef.current?.getActiveWorkbook()?.save() ?? snapshot;
			return buildSheetPrintPages(fresh, settings, printActiveSheet.id).pages;
		},
		[snapshot, printActiveSheet.id],
	);

	// Excel ribbon actions: the same handlers as the header menus below,
	// refreshed every render for the facade registration in mount().
	ribbonActionsRef.current = {
		saveNow: () => void saveWorkbook(),
		print: () => openPrint(),
		printPortrait: () => openPrint({ orientation: "portrait" }),
		printLandscape: () => openPrint({ orientation: "landscape" }),
		printPaperA4: () => openPrint({ paper: "a4" }),
		printPaperA5: () => openPrint({ paper: "a5" }),
		printPaperLetter: () => openPrint({ paper: "letter" }),
		printMarginsNone: () => openPrint({ margins: "none" }),
		printMarginsNarrow: () => openPrint({ margins: "narrow" }),
		printMarginsNormal: () => openPrint({ margins: "normal" }),
		printMarginsWide: () => openPrint({ margins: "wide" }),
		exportXlsx,
		exportCsv,
		saveTemplate: openTemplateModal,
		chartBar: () => openChartDialog("bar"),
		chartLine: () => openChartDialog("line"),
		chartPie: () => openChartDialog("pie"),
		aiChart: () => openAiDialog("chart"),
		aiTable: () => openAiDialog("table"),
		insertImage: () => setImagePickerOpen(true),
		newSheet: () => runCommand("sheet.command.insert-sheet"),
		duplicateSheet: () => runCommand("sheet.command.copy-sheet"),
		insertRowAbove: () => runCommand("sheet.command.insert-row-before"),
		insertRowBelow: () => runCommand("sheet.command.insert-row-after"),
		insertColumnLeft: () => runCommand("sheet.command.insert-col-before"),
		insertColumnRight: () => runCommand("sheet.command.insert-col-after"),
		aiFunction: () => openAiDialog("function"),
		aiRetry: retryAiCells,
		pivot: openPivotDialog,
		smartFill: () => openAiDialog("smart-fill"),
		pasteValues: () => runCommand("sheet.command.paste-value"),
		clearContent: () => runCommand("sheet.command.clear-selection-content"),
		clearFormat: () => runCommand("sheet.command.clear-selection-format"),
		deleteRow: () => runCommand("sheet.command.remove-row"),
		deleteColumn: () => runCommand("sheet.command.remove-col"),
		commentNew: commentOnCell,
		commentsPanel: () => setPanelRequest({ tab: "comments", nonce: Date.now() }),
		historyPanel: () => setPanelRequest({ tab: "versions", nonce: Date.now() }),
		syncTheme,
		toolbarCompact: () => setToolbarMode("compact"),
		toolbarRibbon: () => setToolbarMode("ribbon"),
	};

	const menus = useMemo<EditorMenuGroup[]>(
		() => [
			{
				label: t("workspace.menu.file"),
				items: [
					{ label: t("workspace.saveNow"), shortcut: "Ctrl+S", onClick: () => void saveWorkbook(), disabled: !meta?.canWrite },
					{ label: t("workspace.saveAsTemplate"), onClick: openTemplateModal },
					{ label: t("sheets.exportXlsx"), dividerBefore: true, onClick: exportXlsx },
					{ label: t("forms.exportCsv"), onClick: exportCsv },
					{ label: t("drive.moveToTrash"), dividerBefore: true, onClick: () => void moveToTrash(), disabled: !meta?.canWrite || meta?.publicShare },
					{ label: t("workspace.print"), shortcut: "Ctrl+P", onClick: openPrint },
				],
			},
			{
				label: t("workspace.menu.edit"),
				items: [
					{ label: t("workspace.undo"), shortcut: "Ctrl+Z", onClick: () => runCommand("univer.command.undo"), disabled: !meta?.canWrite },
					{ label: t("workspace.redo"), shortcut: "Ctrl+Y", onClick: () => runCommand("univer.command.redo"), disabled: !meta?.canWrite },
				],
			},
			{
				label: t("workspace.menu.view"),
				items: [
					{ label: t("workspace.editor.toggleGridlines"), onClick: () => runCommand("sheet.command.toggle-gridlines") },
					{
						label: `${toolbarMode === "compact" ? "✓ " : ""}${t("workspace.toolbar.compact")}`,
						dividerBefore: true,
						onClick: () => setToolbarMode("compact"),
					},
					{
						label: `${toolbarMode === "ribbon" ? "✓ " : ""}${t("workspace.toolbar.ribbon")}`,
						onClick: () => setToolbarMode("ribbon"),
					},
					{ label: t("sheets.syncTheme"), onClick: syncTheme },
					{ label: t("sheets.freezeFirstRow"), dividerBefore: true, onClick: () => runCommand("sheet.command.set-first-row-frozen"), disabled: !meta?.canWrite },
					{ label: t("sheets.freezeFirstColumn"), onClick: () => runCommand("sheet.command.set-first-column-frozen"), disabled: !meta?.canWrite },
					{ label: t("sheets.unfreeze"), onClick: () => runCommand("sheet.command.cancel-frozen"), disabled: !meta?.canWrite },
				],
			},
			{
				label: t("workspace.menu.insert"),
				items: [
					{ label: t("workspace.editor.newSheet"), onClick: () => runCommand("sheet.command.insert-sheet"), disabled: !meta?.canWrite },
					{ label: t("workspace.editor.insertRowAbove"), dividerBefore: true, onClick: () => runCommand("sheet.command.insert-row-before"), disabled: !meta?.canWrite },
					{ label: t("workspace.editor.insertColumnLeft"), onClick: () => runCommand("sheet.command.insert-col-before"), disabled: !meta?.canWrite },
					{ label: t("sheets.insertRowBelow"), onClick: () => runCommand("sheet.command.insert-row-after"), disabled: !meta?.canWrite },
					{ label: t("sheets.insertColumnRight"), onClick: () => runCommand("sheet.command.insert-col-after"), disabled: !meta?.canWrite },
					{ label: t("sheets.duplicateSheet"), dividerBefore: true, onClick: () => runCommand("sheet.command.copy-sheet"), disabled: !meta?.canWrite },
					{ label: t("sheets.chartBar"), dividerBefore: true, onClick: () => openChartDialog("bar"), disabled: !meta?.canWrite },
					{ label: t("sheets.chartLine"), onClick: () => openChartDialog("line"), disabled: !meta?.canWrite },
					{ label: t("sheets.chartPie"), onClick: () => openChartDialog("pie"), disabled: !meta?.canWrite },
					{ label: wave1Text(locale, "sheets.wave1.chartBox"), onClick: () => openChartDialog("box"), disabled: !meta?.canWrite },
					{ label: wave1Text(locale, "sheets.wave1.importRange"), dividerBefore: true, onClick: () => openWave1Dialog("import"), disabled: !meta?.canWrite },
					{ label: wave1Text(locale, "sheets.wave1.finance"), onClick: () => openWave1Dialog("finance"), disabled: !meta?.canWrite },
					{ label: t("sheets.aiGenerateTable"), dividerBefore: true, onClick: () => openAiDialog("table"), disabled: !meta?.canWrite },
					{ label: t("sheets.aiGenerateChart"), onClick: () => openAiDialog("chart"), disabled: !meta?.canWrite },
					{ label: t("sheets.aiFunction"), onClick: () => openAiDialog("function"), disabled: !meta?.canWrite },
				],
			},
			{
				label: t("workspace.menu.format"),
				items: [
					{ label: t("docs.bold"), shortcut: "Ctrl+B", onClick: () => runCommand("sheet.command.set-bold"), disabled: !meta?.canWrite },
					{ label: t("docs.italic"), shortcut: "Ctrl+I", onClick: () => runCommand("sheet.command.set-italic"), disabled: !meta?.canWrite },
					{ label: t("docs.underline"), shortcut: "Ctrl+U", onClick: () => runCommand("sheet.command.set-underline"), disabled: !meta?.canWrite },
					{ label: t("workspace.editor.textWrap"), dividerBefore: true, onClick: () => runCommand("sheet.command.set-text-wrap"), disabled: !meta?.canWrite },
					{ label: t("workspace.editor.mergeCells"), onClick: () => runCommand("sheet.command.add-worksheet-merge"), disabled: !meta?.canWrite },
					{ label: t("sheets.strikethrough"), dividerBefore: true, onClick: () => runCommand("sheet.command.set-stroke"), disabled: !meta?.canWrite },
					{ label: t("sheets.superscript"), onClick: () => runCommand("sheet.command.set-range-superscript"), disabled: !meta?.canWrite },
					{ label: t("sheets.subscript"), onClick: () => runCommand("sheet.command.set-range-subscript"), disabled: !meta?.canWrite },
				],
			},
			{
				label: t("workspace.menu.data"),
				items: [
					{ label: t("sheets.pivot"), onClick: openPivotDialog, disabled: !meta?.canWrite },
					{ label: t("sheets.smartFill"), onClick: () => openAiDialog("smart-fill"), disabled: !meta?.canWrite },
					{ label: wave1Text(locale, "sheets.wave1.slicers"), dividerBefore: true, onClick: () => openWave1Dialog("slicers"), disabled: !meta?.canWrite },
					{ label: wave1Text(locale, "sheets.wave1.connected"), onClick: () => openWave1Dialog("connected"), disabled: !meta?.canWrite },
					{ label: wave1Text(locale, "sheets.wave1.importRefresh"), onClick: () => void refreshImports(), disabled: !meta?.canWrite },
					{ label: t("workspace.editor.clearContent"), dividerBefore: true, onClick: () => runCommand("sheet.command.clear-selection-content"), disabled: !meta?.canWrite },
					{ label: t("workspace.editor.clearFormat"), onClick: () => runCommand("sheet.command.clear-selection-format"), disabled: !meta?.canWrite },
					{ label: t("sheets.deleteRow"), dividerBefore: true, onClick: () => runCommand("sheet.command.remove-row"), disabled: !meta?.canWrite },
					{ label: t("sheets.deleteColumn"), onClick: () => runCommand("sheet.command.remove-col"), disabled: !meta?.canWrite },
					{ label: t("sheets.pasteValues"), dividerBefore: true, onClick: () => runCommand("sheet.command.paste-value"), disabled: !meta?.canWrite },
				],
			},
			{
				label: t("workspace.menu.tools"),
				items: [
					{ label: t("sheets.aiFunction"), onClick: () => openAiDialog("function"), disabled: !meta?.canWrite },
					{ label: t("sheets.smartFill"), onClick: () => openAiDialog("smart-fill"), disabled: !meta?.canWrite },
					{ label: t("sheets.aiRetry"), onClick: retryAiCells, disabled: !meta?.canWrite },
					{ label: wave1Text(locale, "sheets.wave1.repairFormula"), onClick: () => openWave1Dialog("repair"), disabled: !meta?.canWrite },
					{ label: t("workspace.saveAsTemplate"), dividerBefore: true, onClick: openTemplateModal },
					{ label: t("sheets.syncTheme"), onClick: syncTheme },
				],
			},
			{
				label: t("workspace.menu.help"),
				items: [{ label: t("workspace.editor.helpCenter"), onClick: () => window.open("/help", "_blank", "noopener") }],
			},
		],
		[exportCsv, exportXlsx, locale, meta?.canWrite, moveToTrash, openAiDialog, openChartDialog, openPivotDialog, openPrint, openTemplateModal, openWave1Dialog, refreshImports, retryAiCells, runCommand, saveWorkbook, setToolbarMode, syncTheme, t, toolbarMode],
	);

	return (
		<div className="flex h-dvh flex-col bg-canvas text-fg">
			<WorkspaceEditorHeader
				fileId={fileId}
				backHref="/sheets"
				backTitle={t("sheets.backToSheets")}
				icon={WORKSPACE_APP_ICONS.sheets}
				title={title}
				onTitleChange={(next) => {
					setTitle(next);
					scheduleAutosave();
				}}
				onTitleBlur={() => void saveWorkbook(title)}
				canWrite={Boolean(meta?.canWrite)}
				focusRingClass="focus:ring-emerald-500"
				menus={menus}
				onVersionRestored={() => setReloadNonce((n) => n + 1)}
				saveStatus={status}
				presencePeers={presence.peers}
				presenceSelfId={presence.selfId}
				presenceCursors={presence.cursors}
				onSaveRetry={() => void session.retryNow()}
				onConflictReload={() => {
					void session.resolveConflict("discard");
					setRemoteSavedBy(null);
					setReloadNonce((n) => n + 1);
				}}
				onConflictOverwrite={() => void session.resolveConflict("overwrite")}
				remoteSavedBy={remoteSavedBy}
				onRemoteSavedReload={() => {
					void session.resolveConflict("discard");
					setRemoteSavedBy(null);
					setReloadNonce((n) => n + 1);
				}}
				onRemoteSavedDismiss={() => setRemoteSavedBy(null)}
				canComment={meta?.role !== "view" && !meta?.publicShare}
				pendingCommentAnchor={pendingAnchor}
				onPendingAnchorConsumed={() => setPendingAnchor(null)}
				onAnchorClick={revealCommentAnchor}
				panelRequest={panelRequest}
				accent="emerald"
				actions={
					<>
						<EditorToolbarModeToggle mode={toolbarMode} onChange={setToolbarMode} />
						{templateSaved && <span className="hidden text-xs font-medium text-emerald-600 sm:inline">{t("workspace.templateSaved")}</span>}
						{charts.length > 0 && (
							<button
								type="button"
								onClick={() => {
								if (!chartsPanelOpen) checkForSnapshotChanges(true);
								setChartsPanelOpen((open) => !open);
							}}
								aria-pressed={chartsPanelOpen}
								className={`inline-flex whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${chartsPanelOpen ? "border-emerald-600/50 bg-emerald-600/10 text-fg" : "border-line text-fg-body hover:bg-surface-muted"}`}
							>
								{t("sheets.chartsPanel")} ({charts.length})
							</button>
						)}
						<Link
							href={`/craft/gridcraft/${fileId}`}
							className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted xl:inline-flex"
						>
							GridCraft (WASM)
						</Link>
						{meta?.collaboraUrl && (
							<a
								href={meta.collaboraUrl}
								target="_blank"
								rel="noopener noreferrer"
								className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted xl:inline-flex"
							>
								Collabora
							</a>
						)}
						<Link
							href="/drive"
							className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted xl:inline-flex"
						>
							{t("drive.title")}
						</Link>
					</>
				}
			/>

			{error ? (
				<div className="m-6 rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
					{error}
				</div>
			) : (
				<div className="relative flex min-h-0 w-full min-w-0 flex-1 lg:pr-[calc(var(--ep-right-rail-width)+var(--ep-assistant-offset,0px))] transition-[padding-right] duration-200 motion-reduce:transition-none">
					<div
						ref={containerRef}
						data-toolbar-mode={toolbarMode}
						onDragOver={(e) => {
							if (meta?.canWrite && e.dataTransfer.types.includes("Files")) e.preventDefault();
						}}
						onDrop={(e) => {
							if (!meta?.canWrite) return;
							const file = imageFileFromDrop(e.dataTransfer);
							if (!file) return;
							e.preventDefault();
							void uploadImageFileToWorkspaceMedia(file, { contextType: "sheet", contextId: fileId, alt: file.name })
								.then((picked) => handlePickedSheetImage({ ...picked, placement: "floating" }))
								.catch(() => undefined);
						}}
						className="ep-sheets-univer relative h-full min-w-0 flex-1 overflow-hidden"
					/>
					{/* Floating images over grid */}
					{sheetImages
						.filter((img) => img.placement === "floating")
						.map((img) => (
							<div
								key={img.id}
								style={{ left: img.x, top: img.y, width: img.width, height: img.height }}
								className="group absolute z-10 overflow-hidden rounded-xl border border-line bg-surface shadow-lg"
							>
								{/* eslint-disable-next-line @next/next/no-img-element */}
								<img src={img.url} alt={img.alt} className="h-full w-full object-contain" />
								{meta?.canWrite && (
									<button
										type="button"
										onClick={() => applySheetImages(sheetImagesRef.current.filter((i) => i.id !== img.id))}
										aria-label={t("contextMenu.deleteImage")}
										title={t("contextMenu.deleteImage")}
										className="absolute top-1.5 right-1.5 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white opacity-0 transition focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
									>
										×
									</button>
								)}
							</div>
						))}
					{chartsPanelOpen && charts.length > 0 && (
						<aside className="ep-drawer-in absolute inset-y-0 right-0 z-20 flex w-[min(20rem,100vw)] shrink-0 flex-col gap-4 overflow-y-auto border-l border-line bg-surface p-3 shadow-xl sm:relative sm:w-80 sm:shadow-none">
							<h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
								{t("sheets.chartsPanel")}
							</h2>
							{charts.map((chart) => (
								<div
									key={chart.id}
									className="rounded-xl border border-line bg-surface-subtle p-2"
									onContextMenu={(event) => {
										if ((event.target as Element).closest("input, textarea, select, [contenteditable]")) return;
										event.preventDefault();
										event.stopPropagation();
										const card = event.currentTarget;
										openContextMenu({
											x: event.clientX,
											y: event.clientY,
											label: chart.title || t("sheets.chartUntitled"),
											items: [
												...(meta?.canWrite
													? [
															{
																label: t("sheets.chartCustomize"),
																icon: <Settings2 size={15} />,
																onSelect: () => {
																	const details = card.querySelector("details");
																	if (details) details.open = true;
																	card.scrollIntoView({ block: "nearest" });
																},
															},
															{
																label: t("contextMenu.duplicateChart"),
																icon: <Copy size={15} />,
																onSelect: () =>
																	applyCharts([...chartsRef.current, { ...chart, id: `chart-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` }]),
															},
														]
													: []),
												{ label: t("contextMenu.copyName"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(chart.title || t("sheets.chartUntitled")).catch(() => undefined) },
												...(meta?.canWrite
													? [
															{ separator: true } as const,
															{ label: t("sheets.chartDelete"), icon: <Trash2 size={15} />, danger: true, onSelect: () => applyCharts(chartsRef.current.filter((c) => c.id !== chart.id)) },
														]
													: []),
											],
										});
									}}
								>
									<SheetChartView chart={chart} snapshot={snapshot} compact />
									<div className="mt-1 flex items-center justify-end px-1">
										<ChartDownloadButtons chart={chart} snapshot={snapshot} />
									</div>
									{meta?.canWrite && (
										<div className="mt-1 px-1">
											<details>
												<summary className="cursor-pointer rounded-md px-1.5 py-1 text-xs font-medium text-fg-body hover:bg-surface-muted">
													{t("sheets.chartCustomize")}
												</summary>
												<div className="px-1.5 py-2">
													<ChartCustomize
														chart={chart}
														snapshot={snapshot}
														variant="panel"
														onChange={(next) =>
															applyCharts(chartsRef.current.map((c) => (c.id === chart.id ? next : c)))
														}
													/>
												</div>
											</details>
											<div className="flex justify-end">
												<button
													type="button"
													onClick={() => applyCharts(chartsRef.current.filter((c) => c.id !== chart.id))}
													className="whitespace-nowrap rounded-full px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-500/10"
												>
													{t("sheets.chartDelete")}
												</button>
											</div>
										</div>
									)}
								</div>
							))}
						</aside>
					)}
				</div>
			)}

			{templateModalOpen && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setTemplateModalOpen(false); }}
				>
					<form onSubmit={(e) => void saveAsTemplate(e)} className="ep-palette-in max-h-[calc(100dvh-2rem)] w-full max-w-sm space-y-4 overflow-y-auto rounded-2xl border border-line bg-surface p-5 shadow-2xl">
						<h3 className="text-base font-semibold text-fg">{t("workspace.saveAsTemplate")}</h3>
						<input
							required
							value={templateName}
							onChange={(e) => setTemplateName(e.target.value)}
							placeholder={t("workspace.templateNamePlaceholder")}
							className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-emerald-500"
						/>
						<label className="flex items-center gap-2 text-xs text-fg-muted">
							<Checkbox  checked={templateShared} onChange={(e) => setTemplateShared(e.target.checked)} />
							{t("workspace.shareWithAll")}
						</label>
						<div className="flex justify-end gap-2">
							<button type="button" onClick={() => setTemplateModalOpen(false)} className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted">
								{t("common.cancel")}
							</button>
							<button type="submit" className="whitespace-nowrap rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
								{t("workspace.hub.saveTemplate")}
							</button>
						</div>
					</form>
				</div>
			)}

			{chartDialog && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setChartDialog(null); }}
				>
					<div className="ep-palette-in flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl">
						<div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5 pb-4">
						<h3 className="text-base font-semibold text-fg">{t("sheets.insertChart")}</h3>
						<div className="flex flex-wrap gap-1.5" role="group" aria-label={t("sheets.insertChart")}>
							{(["bar", "line", "pie", "box"] as SheetChartType[]).map((type) => (
								<button
									key={type}
									type="button"
									aria-pressed={chartDialog.type === type}
									onClick={() => setChartDialog({ ...chartDialog, type })}
									className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${chartDialog.type === type ? "bg-emerald-600 text-white" : "bg-surface-muted text-fg-body hover:text-fg"}`}
								>
									{type === "box"
									? wave1Text(locale, "sheets.wave1.chartBox")
									: t(type === "bar" ? "sheets.chartBar" : type === "line" ? "sheets.chartLine" : "sheets.chartPie")}
								</button>
							))}
						</div>
						<label className="block space-y-1 text-xs font-medium text-fg-muted">
							{t("sheets.chartTitle")}
							<input
								value={chartDialog.title}
								onChange={(e) => setChartDialog({ ...chartDialog, title: e.target.value })}
								placeholder={t("sheets.chartUntitled")}
								className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-emerald-500"
							/>
						</label>
						<label className="block space-y-1 text-xs font-medium text-fg-muted">
							{t("sheets.chartRange")}
							<input
								value={chartDialog.rangeText}
								onChange={(e) => setChartDialog({ ...chartDialog, rangeText: e.target.value })}
								placeholder="A1:B5"
								className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 font-mono text-sm text-fg outline-none focus:border-emerald-500"
							/>
						</label>
						<p className="text-xs text-fg-muted">{t("sheets.chartRangeHint")}</p>
						{chartDraft ? (
							<>
								<div className="rounded-xl border border-line bg-surface-subtle p-2">
									<SheetChartView chart={chartDraft} snapshot={snapshot} compact />
								</div>
								<details>
									<summary className="cursor-pointer rounded-md px-1.5 py-1 text-xs font-semibold text-fg-body hover:bg-surface-muted">
										{t("sheets.chartCustomize")}
									</summary>
									<div className="px-1.5 py-2">
										<ChartCustomize
											chart={chartDraft}
											snapshot={snapshot}
											variant="dialog"
											onChange={(next) => setChartDialog({ ...chartDialog, options: next.options })}
										/>
									</div>
								</details>
							</>
						) : (
							<p className="text-xs font-medium text-red-600">{t("sheets.chartInvalidRange")}</p>
						)}
						</div>
						<div className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-4">
							<button type="button" onClick={() => setChartDialog(null)} className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted">
								{t("common.cancel")}
							</button>
							<button
								type="button"
								disabled={!chartDraft}
								onClick={insertChart}
								className="whitespace-nowrap rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
							>
								{t("sheets.chartInsert")}
							</button>
						</div>
					</div>
				</div>
			)}

			{pivotDialog && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setPivotDialog(null); }}
				>
					<div className="ep-palette-in flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl">
						<div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5 pb-4">
						<h3 className="text-base font-semibold text-fg">{t("sheets.pivot")}</h3>
						<label className="block space-y-1 text-xs font-medium text-fg-muted">
							{t("sheets.pivotRange")}
							<input
								value={pivotDialog.rangeText}
								onChange={(e) => setPivotDialog({ ...pivotDialog, rangeText: e.target.value })}
								placeholder="A1:C10"
								className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 font-mono text-sm text-fg outline-none focus:border-emerald-500"
							/>
						</label>
						<p className="text-xs text-fg-muted">{t("sheets.pivotHint")}</p>
						{pivotPreview ? (
							<>
								<div className="grid grid-cols-3 gap-2">
									<label className="space-y-1 text-xs font-medium text-fg-muted">
										{t("sheets.pivotGroupBy")}
										<Select
											value={pivotPreview.groupCol}
											onChange={(e) => setPivotDialog({ ...pivotDialog, groupCol: Number(e.target.value) })}
											className="w-full rounded-lg border border-line bg-surface-subtle px-2 py-2 text-sm text-fg"
										>
											{pivotPreview.headers.map((header, i) => (
												<option key={i} value={i}>{header}</option>
											))}
										</Select>
									</label>
									<label className="space-y-1 text-xs font-medium text-fg-muted">
										{t("sheets.pivotValue")}
										<Select
											value={pivotPreview.valueCol}
											onChange={(e) => setPivotDialog({ ...pivotDialog, valueCol: Number(e.target.value) })}
											className="w-full rounded-lg border border-line bg-surface-subtle px-2 py-2 text-sm text-fg"
										>
											{pivotPreview.headers.map((header, i) => (
												<option key={i} value={i}>{header}</option>
											))}
										</Select>
									</label>
									<label className="space-y-1 text-xs font-medium text-fg-muted">
										{t("sheets.pivotValue")}
										<Select
											aria-label={t("sheets.pivot")}
											value={pivotDialog.agg}
											onChange={(e) => setPivotDialog({ ...pivotDialog, agg: e.target.value as PivotAgg })}
											className="w-full rounded-lg border border-line bg-surface-subtle px-2 py-2 text-sm text-fg"
										>
											<option value="sum">{t("sheets.pivotAggSum")}</option>
											<option value="count">{t("sheets.pivotAggCount")}</option>
											<option value="avg">{t("sheets.pivotAggAvg")}</option>
										</Select>
									</label>
								</div>
								<div className="max-h-56 overflow-y-auto rounded-xl border border-line">
									<table className="w-full text-sm">
										<thead>
											<tr className="bg-surface-muted text-left text-xs text-fg-muted">
												<th className="px-3 py-2 font-semibold">{pivotPreview.headers[pivotPreview.groupCol]}</th>
												<th className="px-3 py-2 text-right font-semibold">{pivotPreview.headers[pivotPreview.valueCol]}</th>
											</tr>
										</thead>
										<tbody>
											{pivotPreview.result.rows.map((row) => (
												<tr key={row.key} className="border-t border-line/60">
													<td className="px-3 py-1.5 text-fg">{row.key}</td>
													<td className="px-3 py-1.5 text-right tabular-nums text-fg">
														{row.value === null ? "—" : row.value.toLocaleString(regionalLocale(locale), { maximumFractionDigits: 2 })}
													</td>
												</tr>
											))}
											<tr className="border-t border-line bg-surface-subtle font-semibold">
												<td className="px-3 py-1.5 text-fg">{t("sheets.pivotTotal")}</td>
												<td className="px-3 py-1.5 text-right tabular-nums text-fg">
													{pivotPreview.result.total.value === null
														? "—"
														: pivotPreview.result.total.value.toLocaleString(regionalLocale(locale), { maximumFractionDigits: 2 })}
												</td>
											</tr>
										</tbody>
									</table>
								</div>
							</>
						) : (
							<p className="text-xs font-medium text-red-600">{t("sheets.chartInvalidRange")}</p>
						)}
						</div>
						<div className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-4">
							<button type="button" onClick={() => setPivotDialog(null)} className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted">
								{t("common.cancel")}
							</button>
							<button
								type="button"
								disabled={!pivotPreview || pivotPreview.result.rows.length === 0}
								onClick={insertPivot}
								className="whitespace-nowrap rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
							>
								{t("sheets.pivotInsert")}
							</button>
						</div>
					</div>
				</div>
			)}

			<WorkspaceImagePicker
				open={imagePickerOpen}
				onClose={() => setImagePickerOpen(false)}
				contextType="sheet"
				contextId={fileId}
				allowPlacement
				onPick={handlePickedSheetImage}
			/>

			<EditorPrintDialog
				open={printOpen}
				onClose={() => setPrintOpen(false)}
				kind="sheets"
				title={title}
				buildPages={buildPrintPages}
				currentLabel={printActiveSheet.label || undefined}
				initialSettings={printPreset}
			/>

			{wave1Dialog && (
				<SheetsWave1Dialog
					key={`${wave1Dialog.kind}-${wave1Dialog.sheetId}-${wave1Dialog.rangeText}`}
					kind={wave1Dialog.kind}
					fileId={fileId}
					snapshot={snapshot}
					sheetId={wave1Dialog.sheetId}
					selectionRangeText={wave1Dialog.rangeText}
					selectedFormula={wave1SelectedFormula}
					slicers={slicers}
					onSlicersChange={applySlicers}
					connected={connected}
					onConnectedChange={applyConnected}
					onMaterializeConnected={materializeConnected}
					onInsertFormula={insertWave1Formula}
					onApplyRepairedFormula={insertWave1Formula}
					onClose={() => setWave1Dialog(null)}
				/>
			)}

			{aiDialog && (
				<SheetsAiDialog
					key={`${aiDialog.kind}-${aiDialog.sheetId}-${aiDialog.rangeText}`}
					kind={aiDialog.kind}
					fileId={fileId}
					snapshot={snapshot}
					sheetId={aiDialog.sheetId}
					selectionRangeText={aiDialog.rangeText}
					onClose={() => setAiDialog(null)}
					onInsertFormula={insertAiFormula}
					onApplySmartFill={applySmartFill}
					onInsertTable={insertAiTable}
					onInsertChart={insertAiChart}
				/>
			)}
		</div>
	);
}
