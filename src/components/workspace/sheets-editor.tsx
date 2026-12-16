"use client";

import { Checkbox } from "@/design-system";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@univerjs/preset-sheets-core/lib/index.css";
import { useLanguage } from "@/components/language-provider";
import { TextStateSwap } from "@/components/ui/micro-interactions";
import { EditorToolbar, EditorToolbarSeparator, WorkspaceEditorHeader, type EditorMenuGroup } from "@/components/workspace/editor-header";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { createUniverWorkbook } from "@/lib/workspace/files";

type SheetMeta = {
	id: string;
	name: string;
	canWrite: boolean;
	updatedAt: string;
	collaboraEnabled: boolean;
	collaboraUrl: string | null;
};

type UniverApiLike = {
	createWorkbook: (data: Record<string, unknown>) => unknown;
	getActiveWorkbook: () => { save: () => Record<string, unknown> } | null;
	onCommandExecuted?: (callback: (command: { id?: string; type?: number }) => void) => { dispose: () => void };
	toggleDarkMode?: (isDarkMode: boolean) => void;
	executeCommand?: (id: string, params?: Record<string, unknown>) => Promise<boolean>;
	dispose: () => void;
};

type SaveStatus = "loading" | "saved" | "unsaved" | "saving" | "error";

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
	const [meta, setMeta] = useState<SheetMeta | null>(null);
	const [title, setTitle] = useState(() => t("sheets.untitled"));
	const [status, setStatus] = useState<SaveStatus>("loading");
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
	const dirtyRef = useRef(false);
	const savingRef = useRef(false);
	const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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

	const saveWorkbook = useCallback(
		async (nextTitle?: string) => {
			if (!canWriteRef.current) return;
			if (autosaveTimerRef.current) {
				clearTimeout(autosaveTimerRef.current);
				autosaveTimerRef.current = null;
			}
			const payload = buildPayload(nextTitle);
			if (!payload) return;
			savingRef.current = true;
			setStatus("saving");
			try {
				const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload),
				});
				if (!res.ok) throw new Error(t("workspace.saveFailed"));
				lastSavedJsonRef.current = payload.content;
				dirtyRef.current = false;
				setStatus("saved");
			} catch {
				dirtyRef.current = true;
				setStatus("error");
			} finally {
				savingRef.current = false;
			}
		},
		[buildPayload, fileId, t],
	);

	const scheduleAutosave = useCallback(() => {
		if (!canWriteRef.current) return;
		dirtyRef.current = true;
		if (!savingRef.current) setStatus("unsaved");
		if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
		autosaveTimerRef.current = setTimeout(() => {
			autosaveTimerRef.current = null;
			void saveWorkbook();
		}, 1500);
	}, [saveWorkbook]);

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

	const flushUnsavedOnExit = useCallback(() => {
		if (!canWriteRef.current || !dirtyRef.current) return;
		const payload = buildPayload();
		if (!payload) return;
		try {
			void fetch(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
				credentials: "include",
				keepalive: true,
			});
			lastSavedJsonRef.current = payload.content;
			dirtyRef.current = false;
		} catch {
			// ignore unload errors
		}
	}, [buildPayload, fileId]);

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

	useEffect(() => {
		const onBeforeUnload = (e: BeforeUnloadEvent) => {
			if (dirtyRef.current || savingRef.current) {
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
	}, [flushUnsavedOnExit, saveWorkbook]);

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

				const [{ createUniver, LocaleType, mergeLocales }, { UniverSheetsCorePreset }, enUSModule, csModule] = await Promise.all([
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
				const { univer, univerAPI } = createUniver({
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

				// Sync native Univer dark mode with Open Workspace theme
				const syncDark = () => {
					const isDark = document.documentElement.classList.contains("dark");
					try {
						apiRef.current?.toggleDarkMode?.(isDark);
					} catch {
						// ignore
					}
				};
				syncDark();
				themeObserver = new MutationObserver(syncDark);
				themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

				let workbookData: Record<string, unknown>;
				try {
					workbookData = data.content ? (JSON.parse(data.content) as Record<string, unknown>) : createUniverWorkbook(cleanTitle, {});
				} catch {
					workbookData = createUniverWorkbook(cleanTitle, {});
				}
				apiRef.current.createWorkbook(workbookData);

				const initialWb = apiRef.current.getActiveWorkbook();
				lastSavedJsonRef.current = initialWb ? JSON.stringify(initialWb.save()) : "";
				dirtyRef.current = false;

				if (typeof apiRef.current.onCommandExecuted === "function") {
					commandDisposable = apiRef.current.onCommandExecuted((cmd) => {
						if (cmd?.type === 2 || (cmd?.id && !cmd.id.includes("selection") && !cmd.id.includes("scroll"))) {
							scheduleCheck();
						}
					});
				}

				setStatus("saved");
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
			if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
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
	}, [checkForSnapshotChanges, fileId, flushUnsavedOnExit, locale, reloadNonce, t]);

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
		const isDark = document.documentElement.classList.contains("dark");
		apiRef.current?.toggleDarkMode?.(isDark);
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
					{ label: t("forms.exportCsv"), dividerBefore: true, onClick: exportCsv },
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
					{ label: t("forms.exportCsv"), onClick: exportCsv },
					{ label: t("workspace.editor.clearContent"), dividerBefore: true, onClick: () => runCommand("sheet.command.clear-selection-content"), disabled: !meta?.canWrite },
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
		[exportCsv, meta?.canWrite, openTemplateModal, runCommand, saveWorkbook, syncTheme, t],
	);

	const toolbarBtnClass =
		"rounded-md px-2 py-1 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted hover:text-fg disabled:opacity-40";
	const sheetsToolbar = (
		<EditorToolbar label={t("workspace.editor.toolbar")}>
			<button type="button" onClick={() => runCommand("univer.command.undo")} disabled={!meta?.canWrite} title={t("workspace.undoShortcut")} className={toolbarBtnClass}>{t("workspace.undo")}</button>
			<button type="button" onClick={() => runCommand("univer.command.redo")} disabled={!meta?.canWrite} title={t("workspace.redoShortcut")} className={toolbarBtnClass}>{t("workspace.redo")}</button>
			<button type="button" onClick={() => window.print()} title={t("workspace.print")} className={toolbarBtnClass}>{t("workspace.print")}</button>
			<EditorToolbarSeparator />
			<button type="button" onClick={() => runCommand("sheet.command.set-bold")} disabled={!meta?.canWrite} title={t("docs.bold")} className={toolbarBtnClass}><strong>B</strong></button>
			<button type="button" onClick={() => runCommand("sheet.command.set-italic")} disabled={!meta?.canWrite} title={t("docs.italic")} className={toolbarBtnClass}><em>I</em></button>
			<button type="button" onClick={() => runCommand("sheet.command.set-underline")} disabled={!meta?.canWrite} title={t("docs.underline")} className={toolbarBtnClass}><u>U</u></button>
			<EditorToolbarSeparator />
			<button type="button" onClick={() => runCommand("sheet.command.insert-sheet")} disabled={!meta?.canWrite} className={toolbarBtnClass}>{t("workspace.editor.newSheet")}</button>
			<button type="button" onClick={() => runCommand("sheet.command.insert-row-before")} disabled={!meta?.canWrite} className={toolbarBtnClass}>{t("workspace.editor.insertRowAbove")}</button>
			<button type="button" onClick={() => runCommand("sheet.command.insert-col-before")} disabled={!meta?.canWrite} className={toolbarBtnClass}>{t("workspace.editor.insertColumnLeft")}</button>
			<EditorToolbarSeparator />
			<button type="button" onClick={exportCsv} className={toolbarBtnClass}>{t("forms.exportCsv")}</button>
			{meta?.canWrite && (
				<button
					type="button"
					onClick={() => void saveWorkbook()}
					className="ml-auto rounded-full bg-surface-muted px-3 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover"
				>
					{t("common.save")}
				</button>
			)}
		</EditorToolbar>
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
				accent="emerald"
				toolbar={sheetsToolbar}
				actions={
					<>
						{templateSaved && <span className="hidden text-xs font-medium text-emerald-600 sm:inline">{t("workspace.templateSaved")}</span>}
						{meta?.canWrite && (
							<button
								type="button"
								onClick={() => void saveWorkbook()}
								className="hidden whitespace-nowrap rounded-full bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white sm:inline-flex transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-emerald-700 active:scale-[0.97]"
							>
								<TextStateSwap
									activeKey={status === "saving" ? "saving" : "idle"}
									states={{ idle: t("common.save"), saving: t("workspace.status.saving") }}
								/>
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
				<div className="min-h-0 flex-1 w-full lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
					<div ref={containerRef} className="h-full w-full" />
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
