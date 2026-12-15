"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@univerjs/preset-sheets-core/lib/index.css";
import { TextStateSwap } from "@/components/ui/micro-interactions";
import { WorkspaceEditorHeader, type EditorMenuGroup } from "@/components/workspace/editor-header";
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
	dispose: () => void;
};

type SaveStatus = "loading" | "saved" | "unsaved" | "saving" | "error";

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
	const containerRef = useRef<HTMLDivElement | null>(null);
	const apiRef = useRef<UniverApiLike | null>(null);
	const [meta, setMeta] = useState<SheetMeta | null>(null);
	const [title, setTitle] = useState("Untitled spreadsheet");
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
		const rawName = (nextTitle ?? titleRef.current).trim() || "Untitled spreadsheet";
		const finalName = rawName.endsWith(".epsheet") || rawName.includes(".") ? rawName : `${rawName}.epsheet`;
		return { name: finalName, content };
	}, []);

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
				if (!res.ok) throw new Error("Save failed");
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
		[buildPayload, fileId],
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
		a.download = `${(titleRef.current || "spreadsheet").replace(/\.epsheet$/i, "")}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}, []);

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

				const [{ createUniver, LocaleType, mergeLocales }, { UniverSheetsCorePreset }, enUSModule] = await Promise.all([
					import("@univerjs/presets"),
					import("@univerjs/preset-sheets-core"),
					import("@univerjs/preset-sheets-core/locales/en-US"),
				]);
				if (disposed || !containerRef.current) return;

				const enUS = (enUSModule as { default?: Record<string, unknown> }).default ?? (enUSModule as Record<string, unknown>);
				const { univer, univerAPI } = createUniver({
					locale: LocaleType.EN_US,
					locales: {
						[LocaleType.EN_US]: mergeLocales(enUS),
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
					setError(err instanceof Error ? err.message : "Failed to initialize Sheets");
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
	}, [checkForSnapshotChanges, fileId, flushUnsavedOnExit, reloadNonce]);

	async function saveAsTemplate(e: React.FormEvent) {
		e.preventDefault();
		const wb = apiRef.current?.getActiveWorkbook();
		if (!wb) return;
		const finalName = templateName.trim() || title || "Spreadsheet template";
		const res = await authFetch("/api/workspace/templates", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				kind: "sheet",
				name: finalName,
				description: "Saved from Sheets editor",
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

	const menus = useMemo<EditorMenuGroup[]>(
		() => [
			{
				label: "File",
				items: [
					{ label: "Save now", shortcut: "Ctrl+S", onClick: () => void saveWorkbook(), disabled: !meta?.canWrite },
					{
						label: "Save as template",
						onClick: () => {
							setTemplateName(title || "Spreadsheet template");
							setTemplateShared(false);
							setTemplateModalOpen(true);
						},
					},
					{ label: "Export as CSV", dividerBefore: true, onClick: exportCsv },
					{ label: "Print", shortcut: "Ctrl+P", onClick: () => window.print() },
				],
			},
			{
				label: "View",
				items: [
					{
						label: "Sync dark/light theme",
						onClick: () => {
							const isDark = document.documentElement.classList.contains("dark");
							apiRef.current?.toggleDarkMode?.(isDark);
						},
					},
				],
			},
		],
		[exportCsv, meta?.canWrite, saveWorkbook, title],
	);

	return (
		<div className="flex h-dvh flex-col bg-canvas text-fg">
			<WorkspaceEditorHeader
				fileId={fileId}
				backHref="/sheets"
				backTitle="Back to Sheets"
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
				statusNode={
					<span aria-live="polite">
						<TextStateSwap
							activeKey={status}
							states={{ loading: "Loading…", unsaved: "Unsaved changes", saving: "Saving…", saved: "Saved", error: "Error" }}
						/>
					</span>
				}
				actions={
					<>
						{templateSaved && <span className="hidden text-xs font-medium text-emerald-600 sm:inline">Template saved</span>}
						{meta?.canWrite && (
							<button
								type="button"
								onClick={() => void saveWorkbook()}
								className="whitespace-nowrap rounded-full bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-emerald-700 active:scale-[0.97]"
							>
								<TextStateSwap
									activeKey={status === "saving" ? "saving" : "idle"}
									states={{ idle: "Save", saving: "Saving…" }}
								/>
							</button>
						)}
						<Link
							href={`/craft/gridcraft/${fileId}`}
							className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted md:inline-flex"
						>
							GridCraft (WASM)
						</Link>
						{meta?.collaboraUrl && (
							<a
								href={meta.collaboraUrl}
								target="_blank"
								rel="noopener noreferrer"
								className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted md:inline-flex"
							>
								Collabora
							</a>
						)}
						<Link
							href="/drive"
							className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted sm:inline-flex"
						>
							Drive
						</Link>
					</>
				}
			/>

			{error ? (
				<div className="m-6 rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
					{error}
				</div>
			) : (
				<div className="min-h-0 flex-1 w-full lg:pr-12">
					<div ref={containerRef} className="h-full w-full" />
				</div>
			)}

			{templateModalOpen && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setTemplateModalOpen(false); }}
				>
					<form onSubmit={(e) => void saveAsTemplate(e)} className="ep-palette-in w-full max-w-sm space-y-4 rounded-2xl border border-line bg-surface p-5 shadow-2xl">
						<h3 className="text-base font-semibold text-fg">Save as template</h3>
						<input
							required
							value={templateName}
							onChange={(e) => setTemplateName(e.target.value)}
							placeholder="Template name"
							className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-emerald-500"
						/>
						<label className="flex items-center gap-2 text-xs text-fg-muted">
							<input type="checkbox" checked={templateShared} onChange={(e) => setTemplateShared(e.target.checked)} />
							Share with all workspace users
						</label>
						<div className="flex justify-end gap-2">
							<button type="button" onClick={() => setTemplateModalOpen(false)} className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted">
								Cancel
							</button>
							<button type="submit" className="whitespace-nowrap rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
								Save template
							</button>
						</div>
					</form>
				</div>
			)}
		</div>
	);
}
