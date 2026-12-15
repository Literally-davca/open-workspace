"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
	Calendar04,
	CheckCircle2,
	ChevronDown,
	ChevronRight,
	ListChecks,
	Pencil,
	Plus,
	Search,
	Star,
	Trash2,
	X,
} from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

type Subtask = { id: string; title: string; done: boolean };

type WorkspaceTask = {
	id: string;
	listName: string;
	title: string;
	notes: string;
	dueDate: string | null;
	completed: boolean;
	starred: boolean;
	subtasks: Subtask[];
	sourceUrl: string | null;
};

const DEFAULT_LIST = "My Tasks";
type View = "all" | "starred" | `list:${string}`;

const listView = (name: string): View => `list:${name}`;
const viewListName = (view: View): string | null => (view.startsWith("list:") ? view.slice(5) : null);

function localDateString(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export default function TasksPage() {
	const { t, locale } = useLanguage();
	const [tasks, setTasks] = useState<WorkspaceTask[]>([]);
	const [lists, setLists] = useState<string[]>([DEFAULT_LIST]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [view, setView] = useState<View>("all");
	const [query, setQuery] = useState("");
	const [showCompleted, setShowCompleted] = useState(true);

	const [title, setTitle] = useState("");
	const [notes, setNotes] = useState("");
	const [dueDate, setDueDate] = useState("");
	const [newListOpen, setNewListOpen] = useState(false);
	const [newListName, setNewListName] = useState("");
	const [subtaskDrafts, setSubtaskDrafts] = useState<Record<string, string>>({});
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editDraft, setEditDraft] = useState({ title: "", notes: "", dueDate: "", listName: DEFAULT_LIST });

	const listLabel = useCallback(
		(name: string) => (name === DEFAULT_LIST ? t("tasks.defaultList") : name),
		[t],
	);

	const reload = useCallback(async () => {
		setLoading(true);
		try {
			const res = await authFetch("/api/workspace/tasks");
			if (!res.ok) throw new Error("load failed");
			const data = (await res.json()) as { tasks?: WorkspaceTask[]; lists?: string[] };
			setTasks(data.tasks ?? []);
			setLists(data.lists?.length ? data.lists : [DEFAULT_LIST]);
			setError(null);
		} catch {
			setError(t("tasks.errorLoad"));
		} finally {
			setLoading(false);
		}
	}, [t]);

	useEffect(() => {
		void reload();
	}, [reload]);

	/** Applies a patch locally first, then persists it; reloads on failure. */
	const patchTask = useCallback(
		async (task: WorkspaceTask, patch: Partial<WorkspaceTask>) => {
			setTasks((prev) => prev.map((item) => (item.id === task.id ? { ...item, ...patch } : item)));
			try {
				const res = await authFetch("/api/workspace/tasks", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ id: task.id, ...patch }),
				});
				if (!res.ok) throw new Error("save failed");
				setError(null);
			} catch {
				setError(t("tasks.errorSave"));
				await reload();
			}
		},
		[reload, t],
	);

	async function onCreate(e: React.FormEvent) {
		e.preventDefault();
		if (!title.trim()) return;
		const listName = viewListName(view) ?? DEFAULT_LIST;
		try {
			const res = await authFetch("/api/workspace/tasks", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					title: title.trim(),
					notes: notes.trim(),
					listName,
					dueDate: dueDate || null,
					starred: view === "starred",
				}),
			});
			if (!res.ok) throw new Error("save failed");
			const data = (await res.json()) as { task?: WorkspaceTask };
			if (data.task) setTasks((prev) => [data.task as WorkspaceTask, ...prev]);
			setTitle("");
			setNotes("");
			setDueDate("");
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function onCreateList(e: React.FormEvent) {
		e.preventDefault();
		const name = newListName.trim();
		if (!name) return;
		try {
			const res = await authFetch("/api/workspace/tasks", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ createList: name }),
			});
			if (!res.ok) throw new Error("save failed");
			setLists((prev) => (prev.includes(name) ? prev : [...prev, name]));
			setNewListName("");
			setNewListOpen(false);
			setView(listView(name));
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function deleteList(name: string) {
		try {
			const res = await authFetch(`/api/workspace/tasks?list=${encodeURIComponent(name)}`, { method: "DELETE" });
			if (!res.ok) throw new Error("save failed");
			setLists((prev) => prev.filter((item) => item !== name));
			if (view === listView(name)) setView("all");
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function deleteTask(id: string) {
		setTasks((prev) => prev.filter((item) => item.id !== id));
		try {
			const res = await authFetch(`/api/workspace/tasks?id=${encodeURIComponent(id)}`, { method: "DELETE" });
			if (!res.ok) throw new Error("save failed");
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
			await reload();
		}
	}

	function startEdit(task: WorkspaceTask) {
		setEditingId(task.id);
		setEditDraft({
			title: task.title,
			notes: task.notes,
			dueDate: task.dueDate ?? "",
			listName: task.listName,
		});
	}

	async function saveEdit(task: WorkspaceTask) {
		if (!editDraft.title.trim()) return;
		setEditingId(null);
		await patchTask(task, {
			title: editDraft.title.trim(),
			notes: editDraft.notes.trim(),
			dueDate: editDraft.dueDate || null,
			listName: editDraft.listName,
		});
	}

	function addSubtask(task: WorkspaceTask) {
		const text = (subtaskDrafts[task.id] ?? "").trim();
		if (!text) return;
		setSubtaskDrafts((prev) => ({ ...prev, [task.id]: "" }));
		const subtask: Subtask = {
			id: `st_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
			title: text,
			done: false,
		};
		void patchTask(task, { subtasks: [...task.subtasks, subtask] });
	}

	const visibleTasks = useMemo(() => {
		const q = query.trim().toLowerCase();
		return tasks.filter((task) => {
			if (view === "starred" && !task.starred) return false;
			const onlyList = viewListName(view);
			if (onlyList !== null && task.listName !== onlyList) return false;
			if (!q) return true;
			return (
				task.title.toLowerCase().includes(q) ||
				task.notes.toLowerCase().includes(q) ||
				task.listName.toLowerCase().includes(q) ||
				task.subtasks.some((s) => s.title.toLowerCase().includes(q))
			);
		});
	}, [tasks, view, query]);

	const activeTasks = visibleTasks.filter((task) => !task.completed);
	const completedTasks = visibleTasks.filter((task) => task.completed);
	const openCount = (predicate: (task: WorkspaceTask) => boolean) =>
		tasks.filter((task) => !task.completed && predicate(task)).length;

	const viewTitle =
		view === "all" ? t("tasks.all") : view === "starred" ? t("tasks.starred") : listLabel(viewListName(view) ?? DEFAULT_LIST);

	function dueChip(task: WorkspaceTask) {
		if (!task.dueDate) return null;
		const today = localDateString(new Date());
		const due = new Date(`${task.dueDate}T00:00:00`);
		const todayDate = new Date(`${today}T00:00:00`);
		const diffDays = Math.round((due.getTime() - todayDate.getTime()) / 86_400_000);
		const formatted = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(due);
		let label = formatted;
		let tone = "bg-surface-muted text-fg-secondary";
		if (diffDays === 0) {
			label = t("tasks.dueToday");
			tone = "bg-accent-tint text-accent-strong";
		} else if (diffDays === 1) {
			label = t("tasks.dueTomorrow");
		} else if (diffDays === -1) {
			label = t("tasks.dueYesterday");
			tone = "bg-danger-tint text-danger";
		} else if (diffDays < 0) {
			label = t("tasks.dueOverdue", { date: formatted });
			tone = "bg-danger-tint text-danger";
		}
		return (
			<span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>
				<Calendar04 size={12} /> {label}
			</span>
		);
	}

	const navItem = (active: boolean) =>
		`flex shrink-0 items-center gap-2 rounded-full px-3 py-2 text-sm transition-colors lg:w-full lg:rounded-r-full lg:rounded-l-none lg:py-2.5 lg:pl-5 lg:pr-3 ${
			active ? "bg-accent-selected font-medium text-accent-strong" : "text-fg-body hover:bg-canvas-hover"
		}`;
	const navBadge = "ml-auto rounded-full bg-surface-muted px-1.5 text-xs text-fg-muted";

	function renderTask(task: WorkspaceTask) {
		const doneSubtasks = task.subtasks.filter((s) => s.done).length;
		return (
			<div key={task.id} className="flex items-start gap-2 py-3 sm:gap-3">
				<button
					type="button"
					onClick={() => void patchTask(task, { completed: true })}
					title={t("tasks.markDone")}
					aria-label={t("tasks.markDone")}
					className="mt-0.5 shrink-0 text-fg-muted transition-colors hover:text-accent"
				>
					<span className="block h-5 w-5 rounded-full border-2 border-current" />
				</button>

				<div className="min-w-0 flex-1">
					{editingId === task.id ? (
						<form
							onSubmit={(e) => {
								e.preventDefault();
								void saveEdit(task);
							}}
							className="space-y-2 rounded-xl border border-line bg-surface-subtle p-3"
						>
							<input
								value={editDraft.title}
								onChange={(e) => setEditDraft((d) => ({ ...d, title: e.target.value }))}
								aria-label={t("tasks.titleLabel")}
								className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-fg outline-none focus:border-accent"
							/>
							<input
								value={editDraft.notes}
								onChange={(e) => setEditDraft((d) => ({ ...d, notes: e.target.value }))}
								placeholder={t("tasks.detailsPlaceholder")}
								aria-label={t("tasks.notesLabel")}
								className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-fg outline-none focus:border-accent"
							/>
							<div className="flex flex-wrap items-center gap-2">
								<input
									type="date"
									value={editDraft.dueDate}
									onChange={(e) => setEditDraft((d) => ({ ...d, dueDate: e.target.value }))}
									aria-label={t("tasks.dueDate")}
									className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-fg-secondary"
								/>
								<select
									value={editDraft.listName}
									onChange={(e) => setEditDraft((d) => ({ ...d, listName: e.target.value }))}
									aria-label={t("tasks.listLabel")}
									className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-fg-secondary"
								>
									{lists.map((name) => (
										<option key={name} value={name}>
											{listLabel(name)}
										</option>
									))}
								</select>
								<button
									type="submit"
									className="rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-fill hover:bg-primary-hover"
								>
									{t("tasks.save")}
								</button>
								<button
									type="button"
									onClick={() => setEditingId(null)}
									className="rounded-full px-3 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted"
								>
									{t("tasks.cancel")}
								</button>
							</div>
						</form>
					) : (
						<>
							<p className="text-sm font-medium text-fg">{task.title}</p>
							{task.notes && <p className="mt-0.5 text-xs text-fg-muted">{task.notes}</p>}
							<div className="mt-1.5 flex flex-wrap items-center gap-2">
								{dueChip(task)}
								{view === "all" && (
									<span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs text-fg-secondary">
										{listLabel(task.listName)}
									</span>
								)}
								{task.subtasks.length > 0 && (
									<span className="text-xs text-fg-muted">
										{t("tasks.subtasksProgress", { done: doneSubtasks, total: task.subtasks.length })}
									</span>
								)}
								{task.sourceUrl && (
									<Link href={task.sourceUrl} className="text-xs font-medium text-accent hover:underline">
										{t("tasks.linkedItem")}
									</Link>
								)}
							</div>

							{task.subtasks.length > 0 && (
								<div className="mt-2 space-y-1 pl-1">
									{task.subtasks.map((subtask) => (
										<div key={subtask.id} className="group flex items-center gap-2 text-sm">
											<input
												type="checkbox"
												checked={subtask.done}
												onChange={() =>
													void patchTask(task, {
														subtasks: task.subtasks.map((s) =>
															s.id === subtask.id ? { ...s, done: !s.done } : s,
														),
													})
												}
												className="shrink-0 accent-blue-600"
											/>
											<span className={subtask.done ? "text-fg-muted line-through" : "text-fg-body"}>
												{subtask.title}
											</span>
											<button
												type="button"
												onClick={() =>
													void patchTask(task, {
														subtasks: task.subtasks.filter((s) => s.id !== subtask.id),
													})
												}
												title={t("tasks.deleteSubtask")}
												aria-label={t("tasks.deleteSubtask")}
												className="text-fg-subtle opacity-0 transition-opacity hover:text-danger focus:opacity-100 group-hover:opacity-100"
											>
												<X size={13} />
											</button>
										</div>
									))}
								</div>
							)}

							<div className="mt-2 flex max-w-xs items-center gap-1">
								<input
									value={subtaskDrafts[task.id] ?? ""}
									onChange={(e) => setSubtaskDrafts((prev) => ({ ...prev, [task.id]: e.target.value }))}
									onKeyDown={(e) => {
										if (e.key === "Enter") {
											e.preventDefault();
											addSubtask(task);
										}
									}}
									placeholder={t("tasks.addSubtaskPlaceholder")}
									aria-label={t("tasks.addSubtask")}
									className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1 text-xs text-fg outline-none placeholder:text-fg-subtle hover:border-line focus:border-accent focus:bg-surface"
								/>
								{(subtaskDrafts[task.id] ?? "").trim() && (
									<button
										type="button"
										onClick={() => addSubtask(task)}
										title={t("tasks.addSubtask")}
										aria-label={t("tasks.addSubtask")}
										className="shrink-0 rounded-full p-1 text-accent hover:bg-accent-tint"
									>
										<Plus size={14} />
									</button>
								)}
							</div>
						</>
					)}
				</div>

				<div className="flex shrink-0 items-center gap-0.5">
					<button
						type="button"
						onClick={() => void patchTask(task, { starred: !task.starred })}
						title={task.starred ? t("tasks.unstar") : t("tasks.star")}
						aria-label={task.starred ? t("tasks.unstar") : t("tasks.star")}
						aria-pressed={task.starred}
						className={`rounded-full p-1.5 transition-colors hover:bg-surface-muted ${
							task.starred ? "text-amber-500" : "text-fg-subtle hover:text-fg-muted"
						}`}
					>
						<Star size={16} weight={task.starred ? "fill" : "regular"} />
					</button>
					<button
						type="button"
						onClick={() => startEdit(task)}
						title={t("tasks.edit")}
						aria-label={t("tasks.edit")}
						className="rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-surface-muted hover:text-fg-muted"
					>
						<Pencil size={15} />
					</button>
					<button
						type="button"
						onClick={() => void deleteTask(task.id)}
						title={t("tasks.delete")}
						aria-label={t("tasks.delete")}
						className="rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-surface-muted hover:text-danger"
					>
						<Trash2 size={15} />
					</button>
				</div>
			</div>
		);
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-line bg-surface px-4 sm:px-6 lg:pr-14">
				<Link href="/launch" className="flex shrink-0 items-center gap-2.5">
					<img src={WORKSPACE_APP_ICONS.tasks} alt="" className="h-9 w-9" />
					<span className="text-xl font-medium tracking-tight">OpenTasks</span>
				</Link>
				<button
					type="button"
					onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }))}
					className="hidden h-11 w-full max-w-xl items-center gap-3 rounded-full bg-surface-muted px-4 text-sm text-fg-muted hover:bg-surface-strong md:flex"
				>
					<Search size={18} />
					<span>{t("tasks.searchWorkspace")}</span>
					<kbd className="ml-auto rounded bg-surface px-2 py-0.5 text-xs font-medium text-fg-muted shadow-xs">Ctrl K</kbd>
				</button>
				<WorkspaceAppControls />
			</header>

			<div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-4 sm:px-6 lg:flex-row lg:gap-6 lg:py-6">
				<aside aria-label={t("tasks.myLists")} className="lg:w-64 lg:shrink-0">
					<nav className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0 lg:pr-4">
						<button type="button" onClick={() => setView("all")} className={navItem(view === "all")}>
							<ListChecks size={17} className="shrink-0" />
							<span className="whitespace-nowrap">{t("tasks.all")}</span>
							<span className={navBadge}>{openCount(() => true)}</span>
						</button>
						<button type="button" onClick={() => setView("starred")} className={navItem(view === "starred")}>
							<Star size={17} className="shrink-0" />
							<span className="whitespace-nowrap">{t("tasks.starred")}</span>
							<span className={navBadge}>{openCount((task) => task.starred)}</span>
						</button>

						<div className="mx-2 hidden border-t border-line lg:my-2 lg:block" />
						<p className="hidden px-5 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-fg-muted lg:block">
							{t("tasks.myLists")}
						</p>

						{lists.map((name) => {
							const count = openCount((task) => task.listName === name);
							const total = tasks.filter((task) => task.listName === name).length;
							return (
								<div key={name} className="group relative flex shrink-0 items-center lg:w-full">
									<button type="button" onClick={() => setView(listView(name))} className={navItem(view === listView(name))}>
										<CheckCircle2 size={16} className="shrink-0" />
										<span className="max-w-40 truncate">{listLabel(name)}</span>
										<span className={navBadge}>{count}</span>
									</button>
									{name !== DEFAULT_LIST && total === 0 && (
										<button
											type="button"
											onClick={() => void deleteList(name)}
											title={t("tasks.deleteList")}
											aria-label={t("tasks.deleteList")}
											className="absolute right-1 rounded-full p-1 text-fg-subtle opacity-0 transition-opacity hover:text-danger focus:opacity-100 group-hover:opacity-100 max-lg:hidden"
										>
											<Trash2 size={13} />
										</button>
									)}
								</div>
							);
						})}

						{newListOpen ? (
							<form onSubmit={(e) => void onCreateList(e)} className="flex shrink-0 items-center gap-1 lg:w-full lg:pl-3">
								<input
									autoFocus
									value={newListName}
									onChange={(e) => setNewListName(e.target.value)}
									placeholder={t("tasks.newListPlaceholder")}
									aria-label={t("tasks.newList")}
									maxLength={80}
									className="w-36 min-w-0 rounded-full border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent lg:flex-1"
								/>
								<button
									type="submit"
									title={t("tasks.createList")}
									aria-label={t("tasks.createList")}
									className="shrink-0 rounded-full bg-primary p-2 text-on-fill hover:bg-primary-hover"
								>
									<Plus size={15} />
								</button>
								<button
									type="button"
									onClick={() => setNewListOpen(false)}
									title={t("tasks.cancel")}
									aria-label={t("tasks.cancel")}
									className="shrink-0 rounded-full p-2 text-fg-muted hover:bg-surface-muted"
								>
									<X size={15} />
								</button>
							</form>
						) : (
							<button
								type="button"
								onClick={() => setNewListOpen(true)}
								className={`${navItem(false)} font-medium text-accent hover:bg-accent-tint`}
							>
								<Plus size={16} className="shrink-0" />
								<span className="whitespace-nowrap">{t("tasks.newList")}</span>
							</button>
						)}
					</nav>
				</aside>

				<main className="min-w-0 flex-1 rounded-2xl border border-line bg-surface p-4 shadow-2xs sm:p-5">
					<div className="mb-4 flex flex-wrap items-center justify-between gap-2">
						<h1 className="text-xl font-medium">{viewTitle}</h1>
						<span className="text-sm text-fg-muted">
							{t("tasks.counts", { active: activeTasks.length, completed: completedTasks.length })}
						</span>
					</div>

					{error && (
						<p role="alert" className="mb-4 rounded-xl border border-danger-line bg-danger-tint px-3 py-2 text-sm text-danger">
							{error}
						</p>
					)}

					<form onSubmit={(e) => void onCreate(e)} className="mb-4 space-y-2 rounded-xl border border-line bg-surface-subtle p-3">
						<div className="flex flex-wrap items-center gap-2">
							<input
								required
								value={title}
								onChange={(e) => setTitle(e.target.value)}
								placeholder={t("tasks.addPlaceholder")}
								maxLength={300}
								className="min-w-0 flex-1 basis-48 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium text-fg outline-none placeholder:font-normal placeholder:text-fg-subtle focus:border-accent"
							/>
							<input
								type="date"
								value={dueDate}
								onChange={(e) => setDueDate(e.target.value)}
								aria-label={t("tasks.dueDate")}
								className="rounded-lg border border-line bg-surface px-2.5 py-2 text-xs text-fg-secondary"
							/>
							<button
								type="submit"
								className="inline-flex items-center gap-1 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-on-fill hover:bg-primary-hover"
							>
								<Plus size={14} /> {t("tasks.add")}
							</button>
						</div>
						<input
							value={notes}
							onChange={(e) => setNotes(e.target.value)}
							placeholder={t("tasks.detailsPlaceholder")}
							className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
						/>
					</form>

					<div className="relative mb-2">
						<Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-subtle" />
						<input
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder={t("tasks.searchPlaceholder")}
							aria-label={t("tasks.searchPlaceholder")}
							className="w-full rounded-full border border-line bg-surface-subtle py-2 pl-9 pr-9 text-sm text-fg outline-none placeholder:text-fg-subtle focus:border-accent focus:bg-surface"
						/>
						{query && (
							<button
								type="button"
								onClick={() => setQuery("")}
								title={t("tasks.cancel")}
								aria-label={t("tasks.cancel")}
								className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-fg-muted hover:bg-surface-muted"
							>
								<X size={14} />
							</button>
						)}
					</div>

					{loading ? (
						<p className="py-6 text-sm text-fg-muted">{t("tasks.loading")}</p>
					) : (
						<>
							{activeTasks.length === 0 ? (
								<p className="py-8 text-center text-sm text-fg-muted">
									{query.trim()
										? t("tasks.emptySearch", { query: query.trim() })
										: view === "starred"
											? t("tasks.emptyStarred")
											: t("tasks.empty")}
								</p>
							) : (
								<div className="divide-y divide-line-subtle">{activeTasks.map(renderTask)}</div>
							)}

							{completedTasks.length > 0 && (
								<section className="mt-2 border-t border-line pt-2">
									<button
										type="button"
										onClick={() => setShowCompleted((v) => !v)}
										aria-expanded={showCompleted}
										className="flex items-center gap-1.5 py-2 text-sm font-medium text-fg-muted hover:text-fg"
									>
										{showCompleted ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
										{t("tasks.completedSection", { count: completedTasks.length })}
									</button>
									{showCompleted && (
										<div className="divide-y divide-line-subtle">
											{completedTasks.map((task) => (
												<div key={task.id} className="flex items-center gap-3 py-2.5 opacity-75">
													<button
														type="button"
														onClick={() => void patchTask(task, { completed: false })}
														title={t("tasks.markActive")}
														aria-label={t("tasks.markActive")}
														className="shrink-0 text-accent"
													>
														<CheckCircle2 size={20} />
													</button>
													<span className="min-w-0 flex-1 truncate text-sm text-fg-muted line-through">
														{task.title}
													</span>
													{task.starred && <Star size={15} weight="fill" className="shrink-0 text-amber-500" />}
													<button
														type="button"
														onClick={() => void deleteTask(task.id)}
														title={t("tasks.delete")}
														aria-label={t("tasks.delete")}
														className="shrink-0 rounded-full p-1.5 text-fg-subtle hover:bg-surface-muted hover:text-danger"
													>
														<Trash2 size={15} />
													</button>
												</div>
											))}
										</div>
									)}
								</section>
							)}
						</>
					)}
				</main>
			</div>
		</div>
	);
}
