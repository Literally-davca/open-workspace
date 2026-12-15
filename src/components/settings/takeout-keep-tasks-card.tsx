"use client";

import clsx from "clsx";
import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { Upload } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { authFetch } from "@/lib/auth/client";
import { readTakeoutSource } from "@/lib/import/takeout-data-utils";
import type { TakeoutSource } from "@/lib/import/takeout-data-types";
import { parseKeepNote } from "@/lib/import/takeout-keep-utils";
import { parseTasksExport } from "@/lib/import/takeout-tasks-utils";

type KeepNote = NonNullable<ReturnType<typeof parseKeepNote>>;
type TaskList = ReturnType<typeof parseTasksExport>[number];
type ImportedTask = TaskList["tasks"][number];

/** Items per request, and a byte ceiling so a batch of long notes stays uploadable. */
const BATCH_ITEMS = 100;
const BATCH_BYTES = 1_500_000;
const MAX_ERRORS_SHOWN = 5;

type Parsed = {
	notes: KeepNote[];
	lists: TaskList[];
	/** Keep files that held no note (label files, damaged JSON). */
	unparseable: number;
};

type RunResult = {
	mode: "import" | "preview";
	notes: number;
	tasks: number;
	lists: number;
	imported: number;
	skipped: number;
	failed: number;
	listsCreated: number;
	unparseable: number;
	stopped: boolean;
	rateLimited: boolean;
	errors: string[];
};

const TONE_CLASSES = {
	success: "border-green-100 bg-green-50 text-green-800",
	partial: "border-amber-200 bg-amber-50 text-amber-900",
	failed: "border-red-200 bg-red-50 text-red-800",
};

const encoder = new TextEncoder();
const byteLength = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

/** The Keep API's field limits; longer text is cut instead of failing the batch. */
function sanitizeNote(note: KeepNote): KeepNote {
	return {
		...note,
		title: note.title.slice(0, 200),
		content: note.content.slice(0, 20_000),
		labels: [...new Set(note.labels.map((label) => label.trim().slice(0, 40)).filter(Boolean))].slice(0, 20),
	};
}

function isValidDueDate(value: string | null): value is string {
	if (!value) return false;
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return false;
	const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** The Tasks API's field limits, or null for a task without a usable title. */
function sanitizeTask(task: ImportedTask): ImportedTask | null {
	const title = task.title.trim().slice(0, 300);
	if (!title) return null;
	return {
		title,
		notes: task.notes.slice(0, 4000),
		completed: task.completed,
		dueDate: isValidDueDate(task.dueDate) ? task.dueDate : null,
		subtasks: task.subtasks
			.map((subtask) => ({ title: subtask.title.trim().slice(0, 300), done: subtask.done }))
			.filter((subtask) => subtask.title)
			.slice(0, 100),
	};
}

function chunkNotes(notes: KeepNote[]): KeepNote[][] {
	const chunks: KeepNote[][] = [];
	let current: KeepNote[] = [];
	let bytes = 0;
	for (const note of notes) {
		const size = byteLength(note);
		if (current.length > 0 && (current.length >= BATCH_ITEMS || bytes + size > BATCH_BYTES)) {
			chunks.push(current);
			current = [];
			bytes = 0;
		}
		current.push(note);
		bytes += size;
	}
	if (current.length > 0) chunks.push(current);
	return chunks;
}

/** Requests of at most BATCH_ITEMS tasks; a long list is split across requests under the same name. */
function chunkLists(lists: TaskList[]): TaskList[][] {
	const chunks: TaskList[][] = [];
	let current: TaskList[] = [];
	let count = 0;
	for (const list of lists) {
		if (list.tasks.length === 0) {
			current.push(list);
			continue;
		}
		let offset = 0;
		while (offset < list.tasks.length) {
			if (count >= BATCH_ITEMS) {
				chunks.push(current);
				current = [];
				count = 0;
			}
			const slice = list.tasks.slice(offset, offset + (BATCH_ITEMS - count));
			current.push({ name: list.name, tasks: slice });
			count += slice.length;
			offset += slice.length;
		}
	}
	if (current.length > 0) chunks.push(current);
	return chunks;
}

async function postBatch(path: string, body: unknown, signal: AbortSignal): Promise<{ status: number; data: Record<string, unknown> }> {
	const response = await authFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
	const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
	return { status: response.status, data };
}

const countOf = (data: Record<string, unknown>, key: string) => (typeof data[key] === "number" ? data[key] : 0);

/** Google Keep notes and Google Tasks found in the picked files: Preview counts them, Import uploads them in batches. */
export function TakeoutKeepTasksCard({ keep, tasks }: { keep: TakeoutSource[]; tasks: TakeoutSource[] }) {
	const { t } = useLanguage();
	const [includeArchived, setIncludeArchived] = useState(true);
	const [includeTrashed, setIncludeTrashed] = useState(true);
	const [includeCompleted, setIncludeCompleted] = useState(true);
	const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
	const [result, setResult] = useState<RunResult | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [announce, setAnnounce] = useState("");
	const controllerRef = useRef<AbortController | null>(null);
	const running = progress !== null;

	useEffect(() => {
		if (!running) return;
		const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", onBeforeUnload);
		return () => window.removeEventListener("beforeunload", onBeforeUnload);
	}, [running]);

	// Leaving the page stops the loop; running it again skips what was imported.
	useEffect(() => () => controllerRef.current?.abort(), []);

	async function parseAll(signal: AbortSignal): Promise<Parsed> {
		const decoder = new TextDecoder();
		const notes: KeepNote[] = [];
		let unparseable = 0;
		for (const source of keep) {
			if (signal.aborted) break;
			const note = parseKeepNote(decoder.decode(await readTakeoutSource(source)));
			if (note) notes.push(note);
			else unparseable += 1;
		}
		const byName = new Map<string, TaskList>();
		for (const source of tasks) {
			if (signal.aborted) break;
			for (const list of parseTasksExport(decoder.decode(await readTakeoutSource(source)))) {
				const name = list.name.trim().slice(0, 80) || "My Tasks";
				const existing = byName.get(name);
				if (existing) existing.tasks.push(...list.tasks);
				else byName.set(name, { name, tasks: [...list.tasks] });
			}
		}
		return { notes, lists: [...byName.values()], unparseable };
	}

	async function start(mode: "import" | "preview") {
		if (running) return;
		setError(null);
		setResult(null);
		const controller = new AbortController();
		controllerRef.current = controller;
		const run: RunResult = { mode, notes: 0, tasks: 0, lists: 0, imported: 0, skipped: 0, failed: 0, listsCreated: 0, unparseable: 0, stopped: false, rateLimited: false, errors: [] };
		setProgress({ done: 0, total: 0 });
		let failed = false;
		try {
			const parsed = await parseAll(controller.signal);
			run.unparseable = parsed.unparseable;
			const notes = parsed.notes
				.filter((note) => (includeArchived || !note.archived) && (includeTrashed || !note.trashed))
				.map(sanitizeNote);
			let droppedTasks = 0;
			const lists = parsed.lists.map((list) => ({
				name: list.name,
				tasks: list.tasks
					.filter((task) => includeCompleted || !task.completed)
					.flatMap((task) => {
						const clean = sanitizeTask(task);
						if (!clean) droppedTasks += 1;
						return clean ? [clean] : [];
					}),
			}));
			run.notes = notes.length;
			run.lists = lists.length;
			run.tasks = lists.reduce((total, list) => total + list.tasks.length, 0);
			if (mode === "preview") {
				run.stopped = controller.signal.aborted;
				setResult(run);
				return;
			}
			run.failed += droppedTasks;
			const total = notes.length + run.tasks;
			let done = 0;
			setProgress({ done, total });

			const send = async (path: string, body: unknown, items: number): Promise<boolean> => {
				const { status, data } = await postBatch(path, body, controller.signal);
				done += items;
				setProgress({ done, total });
				if (status >= 200 && status < 300) {
					run.imported += countOf(data, "imported");
					run.skipped += countOf(data, "skipped");
					run.listsCreated += countOf(data, "lists");
					return true;
				}
				run.failed += items;
				const message = typeof data.error === "string" ? data.error : `HTTP ${status}`;
				if (run.errors.length < MAX_ERRORS_SHOWN && !run.errors.includes(message)) run.errors.push(message);
				// A disabled module, a lost session or a rate limit will not fix itself within this run.
				if (status === 429) run.rateLimited = true;
				return status !== 401 && status !== 403 && status !== 429;
			};

			let fatal = false;
			for (const chunk of chunkNotes(notes)) {
				if (controller.signal.aborted) break;
				if (!(await send("/api/import/keep", { notes: chunk }, chunk.length))) { fatal = true; break; }
			}
			if (!controller.signal.aborted && !fatal) {
				for (const chunk of chunkLists(lists)) {
					if (controller.signal.aborted) break;
					const items = chunk.reduce((sum, list) => sum + list.tasks.length, 0);
					if (!(await send("/api/import/tasks", { lists: chunk }, items))) break;
				}
			}
			run.stopped = controller.signal.aborted;
			setResult(run);
		} catch (caught) {
			if (controller.signal.aborted) {
				run.stopped = true;
				setResult(run);
			} else {
				failed = true;
				setError(caught instanceof Error ? caught.message : String(caught));
			}
		} finally {
			setAnnounce(failed ? "" : t(controller.signal.aborted ? "importPage.takeoutStopped" : "importPage.takeoutDataFinished"));
			controllerRef.current = null;
			setProgress(null);
		}
	}

	function onSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		void start("import");
	}

	const percent = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;
	const tone = !result || result.failed === 0 ? "success" : result.imported > 0 || result.skipped > 0 ? "partial" : "failed";

	return (
		<form onSubmit={onSubmit} className="space-y-4">
			<fieldset className="space-y-2" disabled={running}>
				<legend className="text-sm font-medium text-neutral-900">{t("importPage.takeoutKeepTasks")}</legend>
				<div className="space-y-1 rounded-lg border border-neutral-200 p-3 text-sm text-neutral-700">
					{keep.length > 0 && <p>{t("importPage.takeoutKeepSources", { count: keep.length })}</p>}
					{tasks.length > 0 && <p>{t("importPage.takeoutTasksSources", { count: tasks.length })}</p>}
				</div>
				<div className="grid gap-2 sm:grid-cols-2">
					{keep.length > 0 && (
						<label className="flex items-center gap-2 text-sm text-neutral-700">
							<Checkbox checked={includeArchived} onChange={(event) => setIncludeArchived(event.target.checked)} />
							{t("importPage.takeoutKeepIncludeArchived")}
						</label>
					)}
					{keep.length > 0 && (
						<label className="flex items-center gap-2 text-sm text-neutral-700">
							<Checkbox checked={includeTrashed} onChange={(event) => setIncludeTrashed(event.target.checked)} />
							{t("importPage.takeoutKeepIncludeTrashed")}
						</label>
					)}
					{tasks.length > 0 && (
						<label className="flex items-center gap-2 text-sm text-neutral-700">
							<Checkbox checked={includeCompleted} onChange={(event) => setIncludeCompleted(event.target.checked)} />
							{t("importPage.takeoutTasksIncludeCompleted")}
						</label>
					)}
				</div>
				<p className="text-xs leading-5 text-neutral-500">{t("importPage.takeoutKeepTasksNote")}</p>
			</fieldset>
			<p className="rounded-lg border border-neutral-200 bg-neutral-50 px-4 py-3 text-xs leading-5 text-neutral-500">{t("importPage.takeoutKeepOpen")}</p>
			<div className="flex flex-wrap gap-2">
				<Button type="submit" disabled={running}>
					<Upload className="h-4 w-4" />
					{running ? t("import.importing") : t("importPage.takeoutStart")}
				</Button>
				<Button type="button" variant="outline" disabled={running} onClick={() => void start("preview")}>
					{t("importPage.takeoutPreview")}
				</Button>
				{running && (
					<Button type="button" variant="outline" onClick={() => controllerRef.current?.abort()}>
						{t("importPage.takeoutStop")}
					</Button>
				)}
			</div>
			<p className="sr-only" role="status">{announce}</p>
			{progress && (
				<div className="space-y-1 text-xs text-neutral-500">
					<div className="flex justify-end">
						<span>{t("importPage.takeoutKeepTasksProgress", { done: progress.done, total: progress.total })}</span>
					</div>
					<div className="h-1.5 overflow-hidden rounded-full bg-neutral-100" role="progressbar" aria-label={t("importPage.takeoutKeepTasksProgress", { done: progress.done, total: progress.total })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
						<div className="h-full bg-blue-600 transition-[width] motion-reduce:transition-none" style={{ width: `${percent}%` }} />
					</div>
				</div>
			)}
			{result && (
				<div className={clsx("space-y-1 rounded-lg border px-4 py-3 text-sm", TONE_CLASSES[tone])}>
					{result.stopped && <p className="text-xs">{t("importPage.takeoutStopped")}</p>}
					{result.rateLimited && <p className="text-xs font-medium">{t("importPage.takeoutKeepTasksRateLimited")}</p>}
					{result.mode === "preview" ? (
						<p>{t("importPage.takeoutKeepTasksPreviewResult", { notes: result.notes, tasks: result.tasks, lists: result.lists })}</p>
					) : (
						<>
							<p>{t("importPage.takeoutKeepTasksCounts", { imported: result.imported, skipped: result.skipped, failed: result.failed })}</p>
							{result.listsCreated > 0 && <p className="text-xs">{t("importPage.takeoutKeepTasksListsCreated", { count: result.listsCreated })}</p>}
						</>
					)}
					{result.unparseable > 0 && <p className="text-xs">{t("importPage.takeoutKeepTasksUnparseable", { count: result.unparseable })}</p>}
					{result.errors.length > 0 && (
						<ul className="list-disc space-y-0.5 pl-5 text-xs font-medium">
							{result.errors.map((item) => <li key={item} className="break-words">{item}</li>)}
						</ul>
					)}
				</div>
			)}
			{error && <p role="alert" className="rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
		</form>
	);
}
