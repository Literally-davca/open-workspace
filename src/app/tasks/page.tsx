"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Plus, Search, Trash2 } from "@/components/icons";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

type WorkspaceTask = {
	id: string;
	listName: string;
	title: string;
	notes: string;
	dueDate: string | null;
	completed: boolean;
	sourceUrl: string | null;
};

export default function TasksPage() {
	const [tasks, setTasks] = useState<WorkspaceTask[]>([]);
	const [loading, setLoading] = useState(true);
	const [title, setTitle] = useState("");
	const [notes, setNotes] = useState("");
	const [dueDate, setDueDate] = useState("");

	const reload = useCallback(async () => {
		setLoading(true);
		try {
			const res = await authFetch("/api/workspace/tasks");
			if (res.ok) setTasks(((await res.json()) as { tasks?: WorkspaceTask[] }).tasks ?? []);
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void reload();
	}, [reload]);

	async function onCreate(e: React.FormEvent) {
		e.preventDefault();
		if (!title.trim()) return;
		const res = await authFetch("/api/workspace/tasks", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: title.trim(), notes: notes.trim(), dueDate: dueDate || null }),
		});
		if (res.ok) {
			setTitle("");
			setNotes("");
			setDueDate("");
			await reload();
		}
	}

	async function toggleTask(t: WorkspaceTask) {
		await authFetch("/api/workspace/tasks", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: t.id, completed: !t.completed }),
		});
		await reload();
	}

	async function deleteTask(id: string) {
		await authFetch(`/api/workspace/tasks?id=${encodeURIComponent(id)}`, { method: "DELETE" });
		await reload();
	}

	const openTasks = tasks.filter((t) => !t.completed);
	const doneTasks = tasks.filter((t) => t.completed);

	return (
		<div className="min-h-dvh bg-[#f8f9fa] text-neutral-900">
			<header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-line bg-surface px-4 sm:px-6 lg:pr-14">
				<Link href="/launch" className="flex items-center gap-2.5">
					<img src={WORKSPACE_APP_ICONS.tasks} alt="" className="h-9 w-9" />
					<span className="text-xl font-medium tracking-tight">OpenTasks</span>
				</Link>
				<button
					type="button"
					onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }))}
					className="hidden h-11 w-full max-w-xl items-center gap-3 rounded-full bg-surface-muted px-4 text-sm text-fg-muted hover:bg-surface-strong md:flex"
				>
					<Search size={18} />
					<span>Search Workspace…</span>
					<kbd className="ml-auto rounded bg-surface px-2 py-0.5 text-xs font-medium text-fg-muted shadow-xs">Ctrl K</kbd>
				</button>
				<WorkspaceAppControls />
			</header>

			<main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
				<form onSubmit={(e) => void onCreate(e)} className="mb-6 space-y-3 rounded-2xl border border-neutral-200 bg-white p-4 shadow-2xs">
					<input
						required
						value={title}
						onChange={(e) => setTitle(e.target.value)}
						placeholder="Add a task…"
						className="w-full text-sm font-medium text-neutral-900 outline-none placeholder:text-neutral-400"
					/>
					<div className="flex flex-wrap items-center gap-3">
						<input
							value={notes}
							onChange={(e) => setNotes(e.target.value)}
							placeholder="Details (optional)"
							className="min-w-0 flex-1 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs outline-none focus:border-blue-500"
						/>
						<input
							type="date"
							value={dueDate}
							onChange={(e) => setDueDate(e.target.value)}
							className="rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs text-neutral-600"
						/>
						<button type="submit" className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700">
							<Plus size={14} /> Add task
						</button>
					</div>
				</form>

				{loading ? (
					<p className="text-sm text-neutral-500">Loading tasks…</p>
				) : (
					<div className="space-y-6">
						<section className="rounded-2xl border border-neutral-200 bg-white p-4">
							<h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-neutral-500">My Tasks ({openTasks.length})</h2>
							{openTasks.length === 0 ? (
								<p className="py-4 text-center text-sm text-neutral-400">No open tasks.</p>
							) : (
								<div className="divide-y divide-neutral-100">
									{openTasks.map((t) => (
										<div key={t.id} className="flex items-start gap-3 py-2.5">
											<input type="checkbox" checked={false} onChange={() => void toggleTask(t)} className="mt-1" />
											<div className="min-w-0 flex-1">
												<p className="text-sm font-medium text-neutral-900">{t.title}</p>
												{t.notes && <p className="text-xs text-neutral-500">{t.notes}</p>}
												<div className="mt-1 flex items-center gap-3 text-xs">
													{t.dueDate && <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-neutral-600">{t.dueDate}</span>}
													{t.sourceUrl && <Link href={t.sourceUrl} className="font-medium text-blue-600 hover:underline">Linked item</Link>}
												</div>
											</div>
											<button type="button" onClick={() => void deleteTask(t.id)} className="text-neutral-300 hover:text-red-600">
												<Trash2 size={15} />
											</button>
										</div>
									))}
								</div>
							)}
						</section>

						{doneTasks.length > 0 && (
							<section className="rounded-2xl border border-neutral-200 bg-white/80 p-4">
								<h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-neutral-400">Completed ({doneTasks.length})</h2>
								<div className="divide-y divide-neutral-100">
									{doneTasks.map((t) => (
										<div key={t.id} className="flex items-center gap-3 py-2">
											<input type="checkbox" checked onChange={() => void toggleTask(t)} />
											<span className="flex-1 text-sm text-neutral-400 line-through">{t.title}</span>
											<button type="button" onClick={() => void deleteTask(t.id)} className="text-neutral-300 hover:text-red-600">
												<Trash2 size={14} />
											</button>
										</div>
									))}
								</div>
							</section>
						)}
					</div>
				)}
			</main>
		</div>
	);
}
