"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Plus, Search, Trash2 } from "@/components/icons";
import { AppsMenu } from "@/components/apps-menu";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

type KeepNote = {
	id: string;
	title: string;
	content: string;
	color: string;
	pinned: boolean;
	updatedAt: number;
};

const COLOR_STYLES: Record<string, string> = {
	default: "bg-white border-neutral-200",
	yellow: "bg-amber-50 border-amber-200",
	blue: "bg-blue-50 border-blue-200",
	green: "bg-emerald-50 border-emerald-200",
	pink: "bg-rose-50 border-rose-200",
	purple: "bg-purple-50 border-purple-200",
};

export default function KeepPage() {
	const [notes, setNotes] = useState<KeepNote[]>([]);
	const [loading, setLoading] = useState(true);
	const [title, setTitle] = useState("");
	const [content, setContent] = useState("");
	const [color, setColor] = useState("default");

	const reload = useCallback(async () => {
		setLoading(true);
		try {
			const res = await authFetch("/api/workspace/keep");
			if (res.ok) setNotes(((await res.json()) as { notes?: KeepNote[] }).notes ?? []);
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void reload();
	}, [reload]);

	async function onCreate(e: React.FormEvent) {
		e.preventDefault();
		if (!title.trim() && !content.trim()) return;
		const res = await authFetch("/api/workspace/keep", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: title.trim(), content: content.trim(), color }),
		});
		if (res.ok) {
			setTitle("");
			setContent("");
			setColor("default");
			await reload();
		}
	}

	async function togglePin(n: KeepNote) {
		await authFetch("/api/workspace/keep", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: n.id, pinned: !n.pinned }),
		});
		await reload();
	}

	async function removeNote(id: string) {
		await authFetch(`/api/workspace/keep?id=${encodeURIComponent(id)}`, { method: "DELETE" });
		await reload();
	}

	return (
		<div className="min-h-dvh bg-[#f8f9fa] text-neutral-900">
			<header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-neutral-200 bg-white px-4 sm:px-6">
				<Link href="/launch" className="flex items-center gap-2.5">
					<img src={WORKSPACE_APP_ICONS.keep} alt="" className="h-9 w-9" />
					<span className="text-xl font-medium tracking-tight text-neutral-800">Keep</span>
				</Link>
				<button
					type="button"
					onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }))}
					className="hidden h-11 w-full max-w-xl items-center gap-3 rounded-full bg-[#f1f3f4] px-4 text-sm text-neutral-500 hover:bg-[#e8eaed] md:flex"
				>
					<Search size={18} />
					<span>Search Workspace…</span>
					<kbd className="ml-auto rounded bg-white px-2 py-0.5 text-xs font-medium text-neutral-500 shadow-xs">Ctrl K</kbd>
				</button>
				<AppsMenu user={null} />
			</header>

			<main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
				<form onSubmit={(e) => void onCreate(e)} className={`mx-auto mb-8 max-w-xl rounded-2xl border p-4 shadow-sm ${COLOR_STYLES[color] ?? COLOR_STYLES.default}`}>
					<input
						value={title}
						onChange={(e) => setTitle(e.target.value)}
						placeholder="Title"
						className="w-full bg-transparent text-sm font-semibold text-neutral-900 outline-none placeholder:text-neutral-400"
					/>
					<textarea
						rows={3}
						value={content}
						onChange={(e) => setContent(e.target.value)}
						placeholder="Take a note…"
						className="mt-2 w-full resize-none bg-transparent text-sm text-neutral-700 outline-none placeholder:text-neutral-400"
					/>
					<div className="mt-3 flex items-center justify-between">
						<div className="flex items-center gap-1.5">
							{Object.keys(COLOR_STYLES).map((c) => (
								<button
									key={c}
									type="button"
									onClick={() => setColor(c)}
									aria-label={c}
									className={`h-5 w-5 rounded-full border ${COLOR_STYLES[c]} ${color === c ? "ring-2 ring-blue-500" : ""}`}
								/>
							))}
						</div>
						<button type="submit" className="inline-flex items-center gap-1.5 rounded-full bg-amber-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-600">
							<Plus size={14} /> Add note
						</button>
					</div>
				</form>

				{loading ? (
					<p className="text-center text-sm text-neutral-500">Loading notes…</p>
				) : notes.length === 0 ? (
					<p className="text-center text-sm text-neutral-500">Notes you add appear here.</p>
				) : (
					<div className="columns-1 gap-4 space-y-4 sm:columns-2 md:columns-3">
						{notes.map((n) => (
							<article key={n.id} className={`break-inside-avoid rounded-xl border p-4 shadow-2xs ${COLOR_STYLES[n.color] ?? COLOR_STYLES.default}`}>
								<div className="flex items-start justify-between gap-2">
									<h2 className="text-sm font-semibold text-neutral-900">{n.title || "Untitled"}</h2>
									<div className="flex items-center gap-1">
										<button
											type="button"
											onClick={() => void togglePin(n)}
											className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${n.pinned ? "bg-amber-200 text-amber-900" : "text-neutral-400 hover:bg-black/5"}`}
										>
											{n.pinned ? "Pinned" : "Pin"}
										</button>
										<button type="button" onClick={() => void removeNote(n.id)} className="text-neutral-400 hover:text-red-600">
											<Trash2 size={14} />
										</button>
									</div>
								</div>
								{n.content && <p className="mt-2 whitespace-pre-wrap text-sm text-neutral-700">{n.content}</p>}
							</article>
						))}
					</div>
				)}
			</main>
		</div>
	);
}
