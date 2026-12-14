"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Plus, Search, Trash2, X } from "@/components/icons";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { useVisibleApps } from "@/plugins/use-visible-apps";

type RailTab = "calendar" | "keep" | "tasks" | null;

type KeepNote = {
	id: string;
	title: string;
	content: string;
	color: string;
	pinned: boolean;
	updatedAt: number;
};

type WorkspaceTask = {
	id: string;
	title: string;
	dueDate: string | null;
	completed: boolean;
	sourceUrl: string | null;
};

type MiniEvent = {
	id: string;
	title: string;
	location: string;
	startsAt: string;
	endsAt: string;
};

const HIDDEN_PREFIXES = ["/login", "/register", "/setup", "/welcome", "/book", "/d/"];

export function WorkspaceSidePanel() {
	const pathname = usePathname() ?? "/";
	const visibleApps = useVisibleApps();
	const enabledIds = visibleApps ? new Set(visibleApps.map((a) => a.id)) : null;
	const showCalendar = enabledIds ? enabledIds.has("app-calendar") : false;
	const showKeep = enabledIds ? enabledIds.has("app-keep") : false;
	const showTasks = enabledIds ? enabledIds.has("app-tasks") : false;
	const [tab, setTab] = useState<RailTab>(null);
	const [notes, setNotes] = useState<KeepNote[]>([]);
	const [tasks, setTasks] = useState<WorkspaceTask[]>([]);
	const [events, setEvents] = useState<MiniEvent[]>([]);
	const [loading, setLoading] = useState(false);

	const [noteTitle, setNoteTitle] = useState("");
	const [noteContent, setNoteContent] = useState("");
	const [taskTitle, setTaskTitle] = useState("");
	const [taskDue, setTaskDue] = useState("");
	const [linkCurrentPage, setLinkCurrentPage] = useState(false);

	const hidden = pathname === "/" || HIDDEN_PREFIXES.some((p) => pathname.startsWith(p));

	const loadTab = useCallback(async (active: RailTab) => {
		if (!active) return;
		setLoading(true);
		try {
			if (active === "keep") {
				const res = await authFetch("/api/workspace/keep", { redirectOnUnauthorized: false });
				if (res.ok) setNotes(((await res.json()) as { notes?: KeepNote[] }).notes ?? []);
			} else if (active === "tasks") {
				const res = await authFetch("/api/workspace/tasks", { redirectOnUnauthorized: false });
				if (res.ok) setTasks(((await res.json()) as { tasks?: WorkspaceTask[] }).tasks ?? []);
			} else if (active === "calendar") {
				const res = await authFetch("/api/workspace/mini-calendar", { redirectOnUnauthorized: false });
				if (res.ok) setEvents(((await res.json()) as { events?: MiniEvent[] }).events ?? []);
			}
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		if (tab) void loadTab(tab);
	}, [tab, loadTab]);

	if (hidden) return null;

	async function addNote(e: React.FormEvent) {
		e.preventDefault();
		if (!noteTitle.trim() && !noteContent.trim()) return;
		const res = await authFetch("/api/workspace/keep", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: noteTitle.trim(), content: noteContent.trim() }),
		});
		if (res.ok) {
			setNoteTitle("");
			setNoteContent("");
			await loadTab("keep");
		}
	}

	async function deleteNote(id: string) {
		await authFetch(`/api/workspace/keep?id=${encodeURIComponent(id)}`, { method: "DELETE" });
		await loadTab("keep");
	}

	async function addTask(e: React.FormEvent) {
		e.preventDefault();
		if (!taskTitle.trim()) return;
		const res = await authFetch("/api/workspace/tasks", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: taskTitle.trim(),
				dueDate: taskDue || null,
				sourceUrl: linkCurrentPage ? pathname : null,
			}),
		});
		if (res.ok) {
			setTaskTitle("");
			setTaskDue("");
			setLinkCurrentPage(false);
			await loadTab("tasks");
		}
	}

	async function toggleTask(t: WorkspaceTask) {
		await authFetch("/api/workspace/tasks", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: t.id, completed: !t.completed }),
		});
		await loadTab("tasks");
	}

	async function deleteTask(id: string) {
		await authFetch(`/api/workspace/tasks?id=${encodeURIComponent(id)}`, { method: "DELETE" });
		await loadTab("tasks");
	}

	return (
		<>
			<aside
				aria-label="Workspace companion panel"
				className="fixed right-0 top-16 bottom-0 z-[150] hidden w-11 flex-col items-center gap-2 border-l border-[var(--ep-border-subtle)] bg-white/95 py-3 backdrop-blur-xs lg:flex"
			>
				<button
					type="button"
					onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }))}
					title="Search Workspace (Ctrl+K)"
					aria-label="Search Workspace"
					className="flex h-8 w-8 items-center justify-center rounded-full text-neutral-500 transition-[transform,background-color,color] duration-150 ease-[var(--ep-ease-out)] hover:bg-neutral-100 hover:text-neutral-900 active:scale-[0.95]"
				>
					<Search size={16} />
				</button>
				{(showCalendar || showKeep || showTasks) && <div className="my-1 h-px w-5 bg-neutral-200" />}
				{showCalendar && (
					<button
						type="button"
						onClick={() => setTab((cur) => (cur === "calendar" ? null : "calendar"))}
						title="Calendar"
						aria-label="Toggle Calendar side panel"
						aria-pressed={tab === "calendar"}
						className={`flex h-8 w-8 items-center justify-center rounded-full transition-[transform,background-color,box-shadow] duration-150 ease-[var(--ep-ease-out)] active:scale-[0.95] ${tab === "calendar" ? "bg-blue-100 ring-2 ring-blue-500/40" : "hover:bg-neutral-100"}`}
					>
						<img src={WORKSPACE_APP_ICONS.calendar} alt="Calendar" className="h-5 w-5" />
					</button>
				)}
				{showKeep && (
					<button
						type="button"
						onClick={() => setTab((cur) => (cur === "keep" ? null : "keep"))}
						title="Keep"
						aria-label="Toggle Keep side panel"
						aria-pressed={tab === "keep"}
						className={`flex h-8 w-8 items-center justify-center rounded-full transition-[transform,background-color,box-shadow] duration-150 ease-[var(--ep-ease-out)] active:scale-[0.95] ${tab === "keep" ? "bg-amber-100 ring-2 ring-amber-500/40" : "hover:bg-neutral-100"}`}
					>
						<img src={WORKSPACE_APP_ICONS.keep} alt="Keep" className="h-5 w-5" />
					</button>
				)}
				{showTasks && (
					<button
						type="button"
						onClick={() => setTab((cur) => (cur === "tasks" ? null : "tasks"))}
						title="Tasks"
						aria-label="Toggle Tasks side panel"
						aria-pressed={tab === "tasks"}
						className={`flex h-8 w-8 items-center justify-center rounded-full transition-[transform,background-color,box-shadow] duration-150 ease-[var(--ep-ease-out)] active:scale-[0.95] ${tab === "tasks" ? "bg-blue-100 ring-2 ring-blue-500/40" : "hover:bg-neutral-100"}`}
					>
						<img src={WORKSPACE_APP_ICONS.tasks} alt="Tasks" className="h-5 w-5" />
					</button>
				)}
			</aside>

			{(showCalendar || showKeep || showTasks) && (
				<div
					aria-label="Workspace companion panel mobile"
					className="fixed right-3 bottom-4 z-[150] flex items-center gap-1 rounded-full border border-[var(--ep-border-subtle)] bg-white/95 px-2 py-1.5 shadow-lg backdrop-blur-xs lg:hidden"
				>
					{showCalendar && (
						<button
							type="button"
							onClick={() => setTab((cur) => (cur === "calendar" ? null : "calendar"))}
							aria-label="Toggle Calendar side panel"
							aria-pressed={tab === "calendar"}
							className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors ${tab === "calendar" ? "bg-blue-100 ring-2 ring-blue-500/40" : "hover:bg-neutral-100"}`}
						>
							<img src={WORKSPACE_APP_ICONS.calendar} alt="Calendar" className="h-5 w-5" />
						</button>
					)}
					{showKeep && (
						<button
							type="button"
							onClick={() => setTab((cur) => (cur === "keep" ? null : "keep"))}
							aria-label="Toggle Keep side panel"
							aria-pressed={tab === "keep"}
							className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors ${tab === "keep" ? "bg-amber-100 ring-2 ring-amber-500/40" : "hover:bg-neutral-100"}`}
						>
							<img src={WORKSPACE_APP_ICONS.keep} alt="Keep" className="h-5 w-5" />
						</button>
					)}
					{showTasks && (
						<button
							type="button"
							onClick={() => setTab((cur) => (cur === "tasks" ? null : "tasks"))}
							aria-label="Toggle Tasks side panel"
							aria-pressed={tab === "tasks"}
							className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors ${tab === "tasks" ? "bg-blue-100 ring-2 ring-blue-500/40" : "hover:bg-neutral-100"}`}
						>
							<img src={WORKSPACE_APP_ICONS.tasks} alt="Tasks" className="h-5 w-5" />
						</button>
					)}
				</div>
			)}

			{tab && (
				<section className="ep-drawer-in fixed inset-x-3 top-16 bottom-18 z-[155] flex flex-col rounded-2xl border border-[var(--ep-border-subtle)] bg-white shadow-xl lg:inset-x-auto lg:right-11 lg:bottom-0 lg:w-80 lg:rounded-none lg:border-y-0 lg:border-r-0 lg:border-l">
					<header className="flex items-center justify-between border-b border-neutral-200 px-4 py-3">
						<div className="flex items-center gap-2">
							<img
								src={tab === "keep" ? WORKSPACE_APP_ICONS.keep : tab === "tasks" ? WORKSPACE_APP_ICONS.tasks : WORKSPACE_APP_ICONS.calendar}
								alt=""
								className="h-5 w-5"
							/>
							<span className="text-sm font-semibold text-neutral-800">
								{tab === "keep" ? "Keep" : tab === "tasks" ? "Tasks" : "Calendar"}
							</span>
						</div>
						<div className="flex items-center gap-2">
							<Link
								href={tab === "keep" ? "/keep" : tab === "tasks" ? "/tasks" : "/calendar"}
								onClick={() => setTab(null)}
								className="text-xs font-medium text-blue-600 hover:underline"
							>
								Open
							</Link>
							<button type="button" onClick={() => setTab(null)} aria-label="Close side panel" className="rounded-full p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700">
								<X size={15} />
							</button>
						</div>
					</header>

					<div className="min-h-0 flex-1 overflow-y-auto p-3">
						{tab === "keep" && (
							<div className="space-y-3">
								<form onSubmit={(e) => void addNote(e)} className="space-y-2 rounded-xl border border-neutral-200 bg-neutral-50/70 p-2.5">
									<input
										value={noteTitle}
										onChange={(e) => setNoteTitle(e.target.value)}
										placeholder="Title"
										className="w-full bg-transparent text-xs font-semibold text-neutral-800 outline-none placeholder:text-neutral-400"
									/>
									<textarea
										rows={2}
										value={noteContent}
										onChange={(e) => setNoteContent(e.target.value)}
										onKeyDown={(e) => {
											if (e.key === "Enter" && !e.shiftKey) {
												e.preventDefault();
												void addNote(e as unknown as React.FormEvent);
											}
										}}
										placeholder="Take a note…"
										className="w-full resize-none bg-transparent text-xs text-neutral-700 outline-none placeholder:text-neutral-400"
									/>
									<div className="flex justify-end">
										<button type="submit" className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-amber-500 px-3 py-1 text-[11px] font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-amber-600 active:scale-[0.97]">
											<Plus size={12} /> Add note
										</button>
									</div>
								</form>
								{loading ? (
									<p className="text-xs text-neutral-400">Loading notes…</p>
								) : notes.length === 0 ? (
									<p className="text-xs text-neutral-400">No notes yet.</p>
								) : (
									notes.map((n) => (
										<div key={n.id} className="group rounded-xl border border-neutral-200 bg-white p-3 shadow-2xs">
											<div className="flex items-start justify-between gap-2">
												<p className="text-xs font-semibold text-neutral-800">{n.title || "Untitled"}</p>
												<button type="button" onClick={() => void deleteNote(n.id)} className="text-neutral-300 hover:text-red-600">
													<Trash2 size={13} />
												</button>
											</div>
											{n.content && <p className="mt-1 whitespace-pre-wrap text-xs text-neutral-600">{n.content}</p>}
										</div>
									))
								)}
							</div>
						)}

						{tab === "tasks" && (
							<div className="space-y-3">
								<form onSubmit={(e) => void addTask(e)} className="space-y-2 rounded-xl border border-neutral-200 bg-neutral-50/70 p-2.5">
									<input
										value={taskTitle}
										onChange={(e) => setTaskTitle(e.target.value)}
										placeholder="Add a task…"
										className="w-full bg-transparent text-xs font-medium text-neutral-800 outline-none placeholder:text-neutral-400"
									/>
									<div className="flex items-center justify-between gap-2">
										<input
											type="date"
											value={taskDue}
											onChange={(e) => setTaskDue(e.target.value)}
											className="rounded border border-neutral-200 bg-white px-2 py-0.5 text-[11px] text-neutral-600"
										/>
										<label className="flex items-center gap-1 text-[11px] text-neutral-500">
											<input type="checkbox" checked={linkCurrentPage} onChange={(e) => setLinkCurrentPage(e.target.checked)} />
											Link page
										</label>
										<button type="submit" className="whitespace-nowrap rounded-full bg-blue-600 px-3 py-1 text-[11px] font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-blue-700 active:scale-[0.97]">
											Add
										</button>
									</div>
								</form>
								{loading ? (
									<p className="text-xs text-neutral-400">Loading tasks…</p>
								) : tasks.length === 0 ? (
									<p className="text-xs text-neutral-400">All caught up!</p>
								) : (
									tasks.map((t) => (
										<div key={t.id} className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-neutral-50">
											<input
												type="checkbox"
												checked={t.completed}
												onChange={() => void toggleTask(t)}
												className="mt-0.5 rounded-full"
											/>
											<div className="min-w-0 flex-1">
												<p className={`text-xs ${t.completed ? "text-neutral-400 line-through" : "text-neutral-800"}`}>{t.title}</p>
												<div className="mt-0.5 flex flex-wrap items-center gap-2">
													{t.dueDate && <span className="text-[10px] text-neutral-500">{t.dueDate}</span>}
													{t.sourceUrl && (
														<Link href={t.sourceUrl} className="text-[10px] font-medium text-blue-600 hover:underline">
															Open linked item
														</Link>
													)}
												</div>
											</div>
											<button type="button" onClick={() => void deleteTask(t.id)} className="text-neutral-300 hover:text-red-600">
												<Trash2 size={13} />
											</button>
										</div>
									))
								)}
							</div>
						)}

						{tab === "calendar" && (
							<div className="space-y-2">
								<p className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Next 7 days</p>
								{loading ? (
									<p className="text-xs text-neutral-400">Loading events…</p>
								) : events.length === 0 ? (
									<p className="text-xs text-neutral-400">No upcoming events in the next 7 days.</p>
								) : (
									events.map((ev) => (
										<Link key={ev.id} href="/calendar" className="block rounded-xl border border-neutral-200 p-2.5 hover:bg-blue-50/60">
											<p className="text-xs font-semibold text-neutral-800">{ev.title}</p>
											<p className="mt-0.5 text-[11px] text-neutral-500">
												{new Date(ev.startsAt).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
											</p>
											{ev.location && <p className="mt-0.5 truncate text-[11px] text-neutral-400">{ev.location}</p>}
										</Link>
									))
								)}
							</div>
						)}
					</div>
				</section>
			)}
		</>
	);
}
