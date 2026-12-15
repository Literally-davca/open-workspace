import type { ImportedTask, ImportedTaskList } from "./takeout-tasks-types";

/** The Tasks API's limits; longer values are cut, never refused. */
const MAX_TITLE = 300;
const MAX_NOTES = 4000;
const MAX_LIST_NAME = 80;
const MAX_SUBTASKS = 100;

/** The list flat task shapes (no list of their own) are gathered into. */
const DEFAULT_LIST_NAME = "Tasks";

type Raw = Record<string, unknown>;

const isRecord = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The array a list keeps its tasks in, or a wrapper keeps its lists/tasks in. */
function itemsOf(value: Raw): unknown[] | null {
	for (const key of ["items", "tasks", "taskLists", "lists"]) {
		if (Array.isArray(value[key])) return value[key];
	}
	return null;
}

/** A list carries its tasks; a task does not. */
const isListShape = (value: unknown): value is Raw => isRecord(value) && itemsOf(value) !== null;

/**
 * Whether a parsed JSON value is shaped like a Tasks Takeout export: a `tasks#…` kind, a wrapper whose items are
 * lists or tasks, a bare list of them, or one list. A lone `{ items: [] }` is too generic to claim.
 */
export function isTasksExportShape(value: unknown): boolean {
	if (Array.isArray(value)) return value.some((item) => isListShape(item) || (isRecord(item) && typeof item.title === "string"));
	if (!isRecord(value)) return false;
	if (typeof value.kind === "string" && value.kind.startsWith("tasks#")) return true;
	const items = itemsOf(value);
	if (items) return items.some((item) => isListShape(item) || (isRecord(item) && typeof item.title === "string"));
	return typeof value.title === "string" && ("status" in value || "due" in value || "parent" in value);
}

/** `YYYY-MM-DD` from an RFC 3339 due timestamp (Google writes midnight UTC for the day); null when unusable. */
function dueDate(value: unknown): string | null {
	const match = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})(?:[T ]|$)/.exec(value.trim()) : null;
	if (!match) return null;
	const [, year, month, day] = match;
	const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
	const real = date.getUTCFullYear() === Number(year) && date.getUTCMonth() === Number(month) - 1 && date.getUTCDate() === Number(day);
	return real ? `${year}-${month}-${day}` : null;
}

function isCompleted(task: Raw): boolean {
	if (typeof task.status === "string") return task.status === "completed";
	return task.completed === true || (typeof task.completed === "string" && task.completed.trim() !== "");
}

type Entry = { id: string; parentId: string; task: ImportedTask };

/** A task without its subtasks, or null when it has no title to import under. Nested subtasks ride along. */
function parseTask(raw: Raw): Entry | null {
	const title = text(raw.title).trim().slice(0, MAX_TITLE).trim();
	if (!title) return null;
	const subtasks: ImportedTask["subtasks"] = [];
	if (Array.isArray(raw.subtasks)) {
		for (const item of raw.subtasks) {
			if (!isRecord(item)) continue;
			const subTitle = text(item.title).trim().slice(0, MAX_TITLE).trim();
			if (subTitle && subtasks.length < MAX_SUBTASKS) subtasks.push({ title: subTitle, done: item.done === true || isCompleted(item) });
		}
	}
	return {
		id: text(raw.id),
		parentId: text(raw.parent),
		task: {
			title,
			notes: text(raw.notes).slice(0, MAX_NOTES),
			completed: isCompleted(raw),
			dueDate: dueDate(raw.due),
			subtasks,
		},
	};
}

/**
 * One list: its tasks, with `parent`-linked tasks folded into their parent's subtasks. Nesting deeper than one
 * level flattens onto the root task; a task whose parent is missing (or titleless, so skipped) stands alone.
 * A named list is kept even when empty; an unnamed, empty one is dropped.
 */
function parseList(raw: Raw): ImportedTaskList | null {
	const name = text(raw.title ?? raw.name).trim().slice(0, MAX_LIST_NAME).trim();
	const entries: Entry[] = [];
	for (const item of itemsOf(raw) ?? []) {
		const entry = isRecord(item) ? parseTask(item) : null;
		if (entry) entries.push(entry);
	}
	const byId = new Map<string, Entry>();
	for (const entry of entries) if (entry.id && !byId.has(entry.id)) byId.set(entry.id, entry);
	const rootOf = (entry: Entry): Entry => {
		const seen = new Set<Entry>([entry]);
		let current = entry;
		while (current.parentId && byId.has(current.parentId)) {
			const parent = byId.get(current.parentId)!;
			// A parent cycle has no root; the task stands alone rather than vanishing into it.
			if (seen.has(parent)) return entry;
			seen.add(parent);
			current = parent;
		}
		return current;
	};
	const tasks: ImportedTask[] = [];
	for (const entry of entries) {
		const parent = entry.parentId ? byId.get(entry.parentId) : undefined;
		if (!parent || parent === entry) {
			tasks.push(entry.task);
			continue;
		}
		const root = rootOf(entry);
		if (root === entry) {
			tasks.push(entry.task);
		} else if (root.task.subtasks.length < MAX_SUBTASKS) {
			root.task.subtasks.push({ title: entry.task.title, done: entry.task.completed });
		}
	}
	if (!name && tasks.length === 0) return null;
	return { name: name || DEFAULT_LIST_NAME, tasks };
}

/** Lists and loose tasks side by side: loose tasks gather into one default list where the first of them stood. */
function parseItems(items: unknown[]): ImportedTaskList[] {
	const lists: ImportedTaskList[] = [];
	let flatAt = -1;
	const flat: unknown[] = [];
	for (const item of items) {
		if (isListShape(item)) {
			const list = parseList(item);
			if (list) lists.push(list);
		} else if (isRecord(item)) {
			if (flatAt < 0) flatAt = lists.length;
			flat.push(item);
		}
	}
	if (flat.length) {
		const list = parseList({ title: DEFAULT_LIST_NAME, items: flat });
		if (list && list.tasks.length) lists.splice(flatAt, 0, list);
	}
	return lists;
}

/**
 * A Tasks Takeout export (`Takeout/Tasks/Tasks.json`) as importable lists. Tolerant of the shapes Google has
 * shipped: `{ items: [list, …] }` with each list's tasks in its own `items`, a flat task list under `items` or
 * at the top level, and wrappers under `tasks`/`taskLists`/`lists`. Anything else, and invalid JSON, is no lists.
 */
export function parseTasksExport(text: string): ImportedTaskList[] {
	let value: unknown;
	try {
		value = JSON.parse(text.replace(/^\uFEFF/, ""));
	} catch {
		return [];
	}
	if (Array.isArray(value)) return parseItems(value);
	if (!isRecord(value)) return [];
	const items = itemsOf(value);
	if (items) return parseItems(items);
	if (typeof value.title === "string" && ("status" in value || "due" in value || "parent" in value)) return parseItems([value]);
	return [];
}
