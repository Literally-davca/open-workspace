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
	dispose: () => void;
};

export function SheetsEditor({ fileId }: { fileId: string }) {
	const containerRef = useRef<HTMLDivElement | null>(null);
	const apiRef = useRef<UniverApiLike | null>(null);
	const [meta, setMeta] = useState<SheetMeta | null>(null);
	const [title, setTitle] = useState("Untitled spreadsheet");
	const [status, setStatus] = useState<"loading" | "saved" | "saving" | "error">("loading");
	const [error, setError] = useState<string | null>(null);
	const [templateSaved, setTemplateSaved] = useState(false);

	const saveWorkbook = useCallback(
		async (nextTitle?: string) => {
			const wb = apiRef.current?.getActiveWorkbook();
			if (!wb) return;
			setStatus("saving");
			try {
				const snapshot = wb.save();
				const rawName = (nextTitle ?? title).trim() || "Untitled spreadsheet";
				const finalName = rawName.endsWith(".epsheet") || rawName.includes(".") ? rawName : `${rawName}.epsheet`;
				const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ name: finalName, content: JSON.stringify(snapshot) }),
				});
				if (!res.ok) throw new Error("Save failed");
				setStatus("saved");
			} catch {
				setStatus("error");
			}
		},
		[fileId, title],
	);

	useEffect(() => {
		let disposed = false;
		let univerInstance: { dispose: () => void } | null = null;

		async function mount() {
			try {
				const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`);
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const data = (await res.json()) as { file: SheetMeta; content: string };
				if (disposed || !containerRef.current) return;

				setMeta(data.file);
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
				setStatus("saved");
			} catch (err) {
				if (!disposed) {
					setError(err instanceof Error ? err.message : "Failed to initialize Sheets");
					setStatus("error");
				}
			}
		}

		void mount();
		return () => {
			disposed = true;
			try {
				univerInstance?.dispose();
			} catch {
				// ignore disposal race
			}
			apiRef.current = null;
		};
	}, [fileId]);

	async function saveAsTemplate() {
		const wb = apiRef.current?.getActiveWorkbook();
		if (!wb) return;
		const res = await authFetch("/api/workspace/templates", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				kind: "sheet",
				name: title || "Spreadsheet template",
				description: "Saved from Sheets editor",
				content: JSON.stringify(wb.save()),
				isShared: true,
			}),
		});
		if (res.ok) {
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
						onChange={(e) => setTitle(e.target.value)}
						onBlur={() => void saveWorkbook(title)}
						disabled={!meta?.canWrite}
						className="min-w-0 rounded px-2 py-1 text-base font-medium text-neutral-800 outline-none hover:bg-neutral-100 focus:bg-white focus:ring-2 focus:ring-emerald-500"
					/>
					<span className="shrink-0 text-xs text-neutral-500">
						<TextStateSwap
							activeKey={status}
							states={{ loading: "Loading…", saving: "Saving…", saved: "Saved", error: "Error" }}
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
						onClick={() => void saveAsTemplate()}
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
		</div>
	);
}
