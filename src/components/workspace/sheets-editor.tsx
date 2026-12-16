"use client";

import { Checkbox } from "@/design-system";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@univerjs/preset-sheets-core/lib/index.css";
import { useLanguage } from "@/components/language-provider";
import { WorkspaceEditorHeader, type EditorMenuGroup } from "@/components/workspace/editor-header";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { EditorSaveSession, makeVersionToken, putWorkspaceFile, type EditorSaveStatus } from "@/lib/editor/save-session";
import { useCollabPresence, useRemoteVersionPoll } from "@/components/workspace/use-collab-presence";
import { createUniverWorkbook, createXlsxFromWorkbookJson } from "@/lib/workspace/files";
import { buildUniverTheme, currentThemeId } from "@/lib/workspace/univer-theme";
import type { ThemeId } from "@/components/theme-utils";

type SheetMeta = {
	id: string;
	name: string;
	canWrite: boolean;
	role?: string;
	updatedAt: string;
	version: string | null;
	collaboraEnabled: boolean;
	collaboraUrl: string | null;
};

type UniverApiLike = {
	createWorkbook: (data: Record<string, unknown>) => unknown;
	getActiveWorkbook: () => { save: () => Record<string, unknown> } | null;
	onCommandExecuted?: (callback: (command: { id?: string; type?: number }) => void) => { dispose: () => void };
	toggleDarkMode?: (isDarkMode: boolean) => void;
	setTheme?: (theme: ReturnType<typeof buildUniverTheme>) => void;
	executeCommand?: (id: string, params?: Record<string, unknown>) => Promise<boolean>;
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

	const titleRef = useRef(title);
	titleRef.current = title;
	const canWriteRef = useRef(false);
	const lastSavedJsonRef = useRef<string>("");
	const checkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const buildPayload = useCallback((nextTitle?: string) => {
		const wb = apiRef.current?.getActiveWorkbook();
		if (!wb) return null;
		const snapshot = wb.save();
		const content = JSON.stringify(snapshot);
		const rawName = (nextTitle ?? titleRef.current).trim() || t("sheets.untitled");
		const finalName = rawName.endsWith(".epsheet") || rawName.includes(".") ? rawName : `${rawName}.epsheet`;
		return { name: finalName, content };
	}, [t]);

	const presence = useCollabPresence(fileId, {
		enabled: Boolean(meta),
		onRemoteSaved: (peer) => {
			if (statusRef.current === "saved") setReloadNonce((n) => n + 1);
			else if (statusRef.current !== "loading") setRemoteSavedBy(peer.name);
		},
	});
	const notifySavedRef = useRef(presence.notifySaved);
	notifySavedRef.current = presence.notifySaved;

	const sessionRef = useRef<EditorSaveSession<{ name: string; content: string }> | null>(null);
	if (!sessionRef.current) {
		sessionRef.current = new EditorSaveSession({
			debounceMs: 1500,
			save: async (payload, baseToken, force) => {
				const result = await putWorkspaceFile(fileId, payload, baseToken, force, (input, init) =>
					authFetch(input as string, init),
				);
				lastSavedJsonRef.current = payload.content;
				return result;
			},
			onStatus: setStatus,
			onSaved: (token) => {
				setRemoteSavedBy(null);
				notifySavedRef.current(token.split("|")[0] ?? "");
			},
		});
	}
	const session = sessionRef.current;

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

	const scheduleAutosave = useCallback(() => {
		if (!canWriteRef.current) return;
		const payload = buildPayload();
		if (payload) session.markDirty(payload);
	}, [buildPayload, session]);

	const checkForSnapshotChanges = useCallback(() => {
		if (!canWriteRef.current || !apiRef.current) return;
		const wb = apiRef.current.getActiveWorkbook();
		if (!wb) return;
		try {
			const currentJson = JSON.stringify(wb.save());
			if (lastSavedJsonRef.current && currentJson !== lastSavedJsonRef.current) {
				scheduleAutosave();
			}
		} catch {
			// ignore transient save read while editing
		}
	}, [scheduleAutosave]);

	// Safety net: Univer command events can miss some mutations, so also
	// diff the snapshot periodically while the editor is open.
	useEffect(() => {
		const timer = setInterval(checkForSnapshotChanges, 10_000);
		return () => clearInterval(timer);
	}, [checkForSnapshotChanges]);

	const flushUnsavedOnExit = useCallback(() => {
		if (!canWriteRef.current) return;
		const payload = session.pendingPayload ?? (session.isDirty ? buildPayload() : null);
		if (!payload) return;
		const [baseUpdatedAt, baseVersion] = (session.baseVersion ?? "").split("|");
		const body = JSON.stringify({
			...payload,
			...(baseUpdatedAt ? { baseUpdatedAt } : {}),
			...(baseVersion ? { baseVersion } : {}),
		});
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
		a.download = `${(titleRef.current || t("sheets.spreadsheetFileName")).replace(/\.epsheet$/i, "")}.csv`;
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
			a.download = `${(titleRef.current || t("sheets.spreadsheetFileName")).replace(/\.epsheet$/i, "")}.xlsx`;
			a.click();
			URL.revokeObjectURL(url);
		} catch {
			setError(t("workspace.editor.exportFailed"));
		}
	}, [t]);

	const moveToTrash = useCallback(async () => {
		if (!window.confirm(t("drive.moveToTrash") + "?")) return;
		const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ trashed: true }),
		}).catch(() => null);
		if (res?.ok) window.location.href = "/sheets";
		else setError(t("workspace.editor.exportFailed"));
	}, [fileId, t]);

	useEffect(() => {
		document.title = title ? `${title} – Sheets` : "Sheets";
	}, [title]);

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
		let themeObserver: MutationObserver | null = null;
		const containerEl = containerRef.current;

		const scheduleCheck = () => {
			if (checkTimerRef.current) clearTimeout(checkTimerRef.current);
			checkTimerRef.current = setTimeout(() => {
				checkTimerRef.current = null;
				checkForSnapshotChanges();
			}, 350);
		};

		async function mount() {
			try {
				const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`);
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const data = (await res.json()) as { file: SheetMeta; content: string };
				if (disposed || !containerRef.current) return;

				setMeta(data.file);
				canWriteRef.current = Boolean(data.file.canWrite);
				const cleanTitle = data.file.name.replace(/\.epsheet$/i, "");
				setTitle(cleanTitle);

				const [{ createUniver, LocaleType, mergeLocales, defaultTheme }, { UniverSheetsCorePreset }, enUSModule, csModule] = await Promise.all([
					import("@univerjs/presets"),
					import("@univerjs/preset-sheets-core"),
					import("@univerjs/preset-sheets-core/locales/en-US"),
					// Czech catalog only loads for Czech users.
					locale === "cs" ? import("@/lib/workspace/univer-locale-cs") : Promise.resolve(null),
				]);
				if (disposed || !containerRef.current) return;

				const enUS = (enUSModule as { default?: Record<string, unknown> }).default ?? (enUSModule as Record<string, unknown>);
				// Univer has no Czech locale and LocaleType is a closed enum;
				// the Czech catalog registers under SK_SK so number/date formats
				// follow Central European conventions. See univer-locale-cs.ts.
				const univerLocale = csModule ? LocaleType.SK_SK : LocaleType.EN_US;
				univerDefaultThemeRef.current = defaultTheme;
				appliedThemeRef.current = currentThemeId();
				const { univer, univerAPI } = createUniver({
					// Our theme scales carry the colours (see univer-theme.ts);
					// Univer's own dark-mode inversion stays off.
					theme: buildUniverTheme(appliedThemeRef.current, defaultTheme),
					darkMode: false,
					locale: univerLocale,
					locales: {
						[univerLocale]: csModule ? mergeLocaleCatalog(enUS, csModule.univerLocaleCs) : mergeLocales(enUS),
					},
					presets: [
						UniverSheetsCorePreset({
							container: containerRef.current,
						}),
					],
				});

				univerInstance = univer;
				apiRef.current = univerAPI as unknown as UniverApiLike;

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
					workbookData = data.content ? (JSON.parse(data.content) as Record<string, unknown>) : createUniverWorkbook(cleanTitle, {});
				} catch {
					workbookData = createUniverWorkbook(cleanTitle, {});
				}
				apiRef.current.createWorkbook(workbookData);

				const initialWb = apiRef.current.getActiveWorkbook();
				lastSavedJsonRef.current = initialWb ? JSON.stringify(initialWb.save()) : "";
				session.reset(makeVersionToken(data.file.updatedAt, data.file.version));
				setRemoteSavedBy(null);

				if (typeof apiRef.current.onCommandExecuted === "function") {
					commandDisposable = apiRef.current.onCommandExecuted((cmd) => {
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

		containerEl?.addEventListener("input", scheduleCheck, true);
		containerEl?.addEventListener("keyup", scheduleCheck, true);
		containerEl?.addEventListener("pointerup", scheduleCheck, true);

		void mount();
		return () => {
			disposed = true;
			themeObserver?.disconnect();
			containerEl?.removeEventListener("input", scheduleCheck, true);
			containerEl?.removeEventListener("keyup", scheduleCheck, true);
			containerEl?.removeEventListener("pointerup", scheduleCheck, true);
			if (checkTimerRef.current) clearTimeout(checkTimerRef.current);
			flushUnsavedOnExit();
			try {
				commandDisposable?.dispose();
			} catch {
				// ignore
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
				content: JSON.stringify(wb.save()),
				isShared: templateShared,
			}),
		});
		if (res.ok) {
			setTemplateModalOpen(false);
			setTemplateSaved(true);
			setTimeout(() => setTemplateSaved(false), 2500);
		}
	}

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

	const menus = useMemo<EditorMenuGroup[]>(
		() => [
			{
				label: t("workspace.menu.file"),
				items: [
					{ label: t("workspace.saveNow"), shortcut: "Ctrl+S", onClick: () => void saveWorkbook(), disabled: !meta?.canWrite },
					{ label: t("workspace.saveAsTemplate"), onClick: openTemplateModal },
					{ label: t("sheets.exportXlsx"), dividerBefore: true, onClick: exportXlsx },
					{ label: t("forms.exportCsv"), onClick: exportCsv },
					{ label: t("drive.moveToTrash"), dividerBefore: true, onClick: () => void moveToTrash(), disabled: !meta?.canWrite },
					{ label: t("workspace.print"), shortcut: "Ctrl+P", onClick: () => window.print() },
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
					{ label: t("sheets.syncTheme"), onClick: syncTheme },
				],
			},
			{
				label: t("workspace.menu.insert"),
				items: [
					{ label: t("workspace.editor.newSheet"), onClick: () => runCommand("sheet.command.insert-sheet"), disabled: !meta?.canWrite },
					{ label: t("workspace.editor.insertRowAbove"), dividerBefore: true, onClick: () => runCommand("sheet.command.insert-row-before"), disabled: !meta?.canWrite },
					{ label: t("workspace.editor.insertColumnLeft"), onClick: () => runCommand("sheet.command.insert-col-before"), disabled: !meta?.canWrite },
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
				],
			},
			{
				label: t("workspace.menu.data"),
				items: [
					{ label: t("workspace.editor.clearContent"), onClick: () => runCommand("sheet.command.clear-selection-content"), disabled: !meta?.canWrite },
					{ label: t("workspace.editor.clearFormat"), onClick: () => runCommand("sheet.command.clear-selection-format"), disabled: !meta?.canWrite },
				],
			},
			{
				label: t("workspace.menu.tools"),
				items: [
					{ label: t("workspace.saveAsTemplate"), onClick: openTemplateModal },
					{ label: t("sheets.syncTheme"), onClick: syncTheme },
				],
			},
			{
				label: t("workspace.menu.help"),
				items: [{ label: t("workspace.editor.helpCenter"), onClick: () => window.open("/help", "_blank", "noopener") }],
			},
		],
		[exportCsv, exportXlsx, meta?.canWrite, moveToTrash, openTemplateModal, runCommand, saveWorkbook, syncTheme, t],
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
				canComment={meta?.role !== "view"}
				accent="emerald"
				actions={
					<>
						{templateSaved && <span className="hidden text-xs font-medium text-emerald-600 sm:inline">{t("workspace.templateSaved")}</span>}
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
				<div className="min-h-0 flex-1 w-full lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
					<div ref={containerRef} className="ep-sheets-univer h-full w-full" />
				</div>
			)}

			{templateModalOpen && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setTemplateModalOpen(false); }}
				>
					<form onSubmit={(e) => void saveAsTemplate(e)} className="ep-palette-in w-full max-w-sm space-y-4 rounded-2xl border border-line bg-surface p-5 shadow-2xl">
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
		</div>
	);
}
