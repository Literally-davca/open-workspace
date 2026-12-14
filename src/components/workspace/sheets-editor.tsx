"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import "@univerjs/preset-sheets-core/lib/index.css";
import { TextStateSwap } from "@/components/ui/micro-interactions";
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
	dispose: () => void;
};

type SaveStatus = "loading" | "saved" | "unsaved" | "saving" | "error";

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

	const titleRef = useRef(title);
	titleRef.current = title;
	const canWriteRef = useRef(false);
	const lastSavedJsonRef = useRef<string>("");
	const dirtyRef = useRef(false);
	const savingRef = useRef(false);
	const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const checkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const buildPayload = useCallback(
		(nextTitle?: string) => {
			const wb = apiRef.current?.getActiveWorkbook();
			if (!wb) return null;
			const snapshot = wb.save();
			const content = JSON.stringify(snapshot);
			const rawName = (nextTitle ?? titleRef.current).trim() || "Untitled spreadsheet";
			const finalName = rawName.endsWith(".epsheet") || rawName.includes(".") ? rawName : `${rawName}.epsheet`;
			return { name: finalName, content };
		},
		[],
	);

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
						// Type 2 in Univer is MUTATION; also check snapshot for any non-selection command.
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
	}, [checkForSnapshotChanges, fileId, flushUnsavedOnExit]);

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

	return (
		<div className="flex h-dvh flex-col bg-white text-neutral-900">
			<header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-neutral-200 bg-white px-4">
				<div className="flex min-w-0 items-center gap-2.5">
					<Link href="/sheets" title="Back to Sheets">
						<img src={WORKSPACE_APP_ICONS.sheets} alt="" className="h-8 w-8 shrink-0" />
					</Link>
					<input
						value={title}
						onChange={(e) => {
							setTitle(e.target.value);
							scheduleAutosave();
						}}
						onBlur={() => void saveWorkbook(title)}
						disabled={!meta?.canWrite}
						className="min-w-0 rounded px-2 py-1 text-base font-medium text-neutral-800 outline-none hover:bg-neutral-100 focus:bg-white focus:ring-2 focus:ring-emerald-500"
					/>
					<span className="shrink-0 text-xs text-neutral-500" aria-live="polite">
						<TextStateSwap
							activeKey={status}
							states={{ loading: "Loading…", unsaved: "Unsaved changes", saving: "Saving…", saved: "Saved", error: "Error" }}
						/>
					</span>
				</div>

				<div className="flex shrink-0 items-center gap-2">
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
					<button
						type="button"
						onClick={() => {
							setTemplateName(title || "Spreadsheet template");
							setTemplateShared(false);
							setTemplateModalOpen(true);
						}}
						className="whitespace-nowrap rounded-full border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-neutral-100 active:scale-[0.97]"
					>
						<TextStateSwap activeKey={templateSaved ? "saved" : "idle"} states={{ idle: "Save as template", saved: "Saved as template" }} />
					</button>
					{meta?.collaboraUrl && (
						<a
							href={meta.collaboraUrl}
							target="_blank"
							rel="noopener noreferrer"
							className="rounded-full bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
						>
							Open in Collabora
						</a>
					)}
					<Link href="/drive" className="rounded-full border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100">
						Drive
					</Link>
				</div>
			</header>

			{error ? (
				<div className="m-6 rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">{error}</div>
			) : (
				<div ref={containerRef} className="min-h-0 flex-1 w-full" />
			)}
			{templateModalOpen && (
				<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
					<form onSubmit={(e) => void saveAsTemplate(e)} className="ep-palette-in w-full max-w-sm space-y-4 rounded-2xl border border-[var(--ep-border-strong)] bg-white p-5 shadow-2xl">
						<h3 className="text-base font-semibold text-neutral-900">Save as template</h3>
						<input
							required
							value={templateName}
							onChange={(e) => setTemplateName(e.target.value)}
							placeholder="Template name"
							className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-emerald-500"
						/>
						<label className="flex items-center gap-2 text-xs text-neutral-600">
							<input type="checkbox" checked={templateShared} onChange={(e) => setTemplateShared(e.target.checked)} />
							Share with all workspace users
						</label>
						<div className="flex justify-end gap-2">
							<button type="button" onClick={() => setTemplateModalOpen(false)} className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-100">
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
