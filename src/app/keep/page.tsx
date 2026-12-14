"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search, Trash2, X } from "@/components/icons";
import { AppsMenu } from "@/components/apps-menu";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

type KeepNote = {
	id: string;
	title: string;
	content: string;
	color: string;
	pinned: boolean;
	archived?: boolean;
	updatedAt: number;
};

const COLOR_STYLES: Record<string, string> = {
	default: "bg-white border-neutral-200 dark:bg-[#292a2d] dark:border-[#3c4043]",
	yellow: "bg-amber-50 border-amber-200 dark:bg-amber-950/40 dark:border-amber-800/50",
	blue: "bg-blue-50 border-blue-200 dark:bg-blue-950/40 dark:border-blue-800/50",
	green: "bg-emerald-50 border-emerald-200 dark:bg-emerald-950/40 dark:border-emerald-800/50",
	pink: "bg-rose-50 border-rose-200 dark:bg-rose-950/40 dark:border-rose-800/50",
	purple: "bg-purple-50 border-purple-200 dark:bg-purple-950/40 dark:border-purple-800/50",
};

const COLOR_DOTS: Record<string, string> = {
	default: "bg-white border-neutral-300",
	yellow: "bg-amber-200 border-amber-400",
	blue: "bg-blue-200 border-blue-400",
	green: "bg-emerald-200 border-emerald-400",
	pink: "bg-rose-200 border-rose-400",
	purple: "bg-purple-200 border-purple-400",
};

type InlineToken =
	| { type: "text"; text: string }
	| { type: "bold"; text: string }
	| { type: "italic"; text: string }
	| { type: "underline"; text: string };

function tokenizeInline(line: string): InlineToken[] {
	const tokens: InlineToken[] = [];
	const regex = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*)/g;
	let last = 0;
	let match: RegExpExecArray | null;
	while ((match = regex.exec(line)) !== null) {
		if (match.index > last) {
			tokens.push({ type: "text", text: line.slice(last, match.index) });
		}
		const seg = match[0];
		if (seg.startsWith("**") && seg.endsWith("**")) {
			tokens.push({ type: "bold", text: seg.slice(2, -2) });
		} else if (seg.startsWith("__") && seg.endsWith("__")) {
			tokens.push({ type: "underline", text: seg.slice(2, -2) });
		} else if (seg.startsWith("*") && seg.endsWith("*")) {
			tokens.push({ type: "italic", text: seg.slice(1, -1) });
		} else {
			tokens.push({ type: "text", text: seg });
		}
		last = regex.lastIndex;
	}
	if (last < line.length) {
		tokens.push({ type: "text", text: line.slice(last) });
	}
	return tokens;
}

function renderInline(line: string) {
	return tokenizeInline(line).map((tok, idx) => {
		if (tok.type === "bold") return <strong key={idx}>{tok.text}</strong>;
		if (tok.type === "italic") return <em key={idx}>{tok.text}</em>;
		if (tok.type === "underline") return <u key={idx}>{tok.text}</u>;
		return <span key={idx}>{tok.text}</span>;
	});
}

function applyTextFormat(
	textarea: HTMLTextAreaElement | null,
	value: string,
	onChange: (next: string) => void,
	kind: "bold" | "italic" | "underline" | "h1" | "h2" | "bullet" | "checkbox",
) {
	const start = textarea?.selectionStart ?? value.length;
	const end = textarea?.selectionEnd ?? value.length;
	const selected = value.slice(start, end);

	if (kind === "bold" || kind === "italic" || kind === "underline") {
		const marker = kind === "bold" ? "**" : kind === "underline" ? "__" : "*";
		const inner = selected || "text";
		const next = `${value.slice(0, start)}${marker}${inner}${marker}${value.slice(end)}`;
		onChange(next);
		requestAnimationFrame(() => {
			if (!textarea) return;
			textarea.focus();
			textarea.setSelectionRange(start + marker.length, start + marker.length + inner.length);
		});
		return;
	}

	const prefix =
		kind === "h1" ? "# " : kind === "h2" ? "## " : kind === "bullet" ? "- " : "- [ ] ";
	const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
	const lineEndIdx = value.indexOf("\n", end);
	const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
	const block = value.slice(lineStart, lineEnd);
	const transformed = block
		.split("\n")
		.map((line) => (line.startsWith(prefix) ? line.slice(prefix.length) : `${prefix}${line}`))
		.join("\n");
	const next = `${value.slice(0, lineStart)}${transformed}${value.slice(lineEnd)}`;
	onChange(next);
	requestAnimationFrame(() => {
		textarea?.focus();
	});
}

function KeepNoteBody({
	content,
	onToggleCheck,
}: {
	content: string;
	onToggleCheck?: (lineIndex: number) => void;
}) {
	if (!content) return null;
	const lines = content.split("\n");
	return (
		<div className="mt-2 space-y-1 text-sm text-neutral-700">
			{lines.map((raw, idx) => {
				const checkMatch = /^- \[([ xX])\] (.*)$/.exec(raw);
				if (checkMatch) {
					const checked = checkMatch[1]!.toLowerCase() === "x";
					return (
						<label
							key={idx}
							onClick={(e) => e.stopPropagation()}
							className="flex cursor-pointer items-start gap-2 text-sm"
						>
							<input
								type="checkbox"
								checked={checked}
								onChange={() => onToggleCheck?.(idx)}
								className="mt-1 shrink-0 rounded"
							/>
							<span className={checked ? "text-neutral-400 line-through" : ""}>
								{renderInline(checkMatch[2]!)}
							</span>
						</label>
					);
				}
				if (raw.startsWith("## ")) {
					return (
						<h4 key={idx} className="text-sm font-semibold text-neutral-900">
							{renderInline(raw.slice(3))}
						</h4>
					);
				}
				if (raw.startsWith("# ")) {
					return (
						<h3 key={idx} className="text-base font-semibold text-neutral-900">
							{renderInline(raw.slice(2))}
						</h3>
					);
				}
				if (raw.startsWith("- ")) {
					return (
						<div key={idx} className="flex items-start gap-2">
							<span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-neutral-400" />
							<span>{renderInline(raw.slice(2))}</span>
						</div>
					);
				}
				if (!raw.trim()) return <div key={idx} className="h-2" />;
				return (
					<p key={idx} className="whitespace-pre-wrap">
						{renderInline(raw)}
					</p>
				);
			})}
		</div>
	);
}

function FormatToolbar({
	textareaRef,
	value,
	onChange,
}: {
	textareaRef: React.RefObject<HTMLTextAreaElement | null>;
	value: string;
	onChange: (next: string) => void;
}) {
	const btn =
		"rounded px-2 py-1 text-xs font-medium text-neutral-600 transition-colors hover:bg-black/5 hover:text-neutral-900";
	return (
		<div className="flex flex-wrap items-center gap-0.5 border-y border-black/8 py-1">
			<button type="button" title="Heading 1" onClick={() => applyTextFormat(textareaRef.current, value, onChange, "h1")} className={btn}>
				H1
			</button>
			<button type="button" title="Heading 2" onClick={() => applyTextFormat(textareaRef.current, value, onChange, "h2")} className={btn}>
				H2
			</button>
			<span className="mx-1 h-3.5 w-px bg-black/10" />
			<button type="button" title="Bold (Ctrl+B)" onClick={() => applyTextFormat(textareaRef.current, value, onChange, "bold")} className={btn}>
				<strong>B</strong>
			</button>
			<button type="button" title="Italic (Ctrl+I)" onClick={() => applyTextFormat(textareaRef.current, value, onChange, "italic")} className={btn}>
				<em>I</em>
			</button>
			<button type="button" title="Underline" onClick={() => applyTextFormat(textareaRef.current, value, onChange, "underline")} className={btn}>
				<u>U</u>
			</button>
			<span className="mx-1 h-3.5 w-px bg-black/10" />
			<button type="button" title="Bullet list" onClick={() => applyTextFormat(textareaRef.current, value, onChange, "bullet")} className={btn}>
				• List
			</button>
			<button type="button" title="Checklist" onClick={() => applyTextFormat(textareaRef.current, value, onChange, "checkbox")} className={btn}>
				☑ Checklist
			</button>
		</div>
	);
}

export default function KeepPage() {
	const [notes, setNotes] = useState<KeepNote[]>([]);
	const [loading, setLoading] = useState(true);
	const [searchQuery, setSearchQuery] = useState("");
	const [title, setTitle] = useState("");
	const [content, setContent] = useState("");
	const [color, setColor] = useState("default");
	const createTextareaRef = useRef<HTMLTextAreaElement | null>(null);

	// Edit modal state
	const [editing, setEditing] = useState<KeepNote | null>(null);
	const [editTitle, setEditTitle] = useState("");
	const [editContent, setEditContent] = useState("");
	const [editColor, setEditColor] = useState("default");
	const [editPinned, setEditPinned] = useState(false);
	const [savingEdit, setSavingEdit] = useState(false);
	const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);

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

	function openEditor(note: KeepNote) {
		setEditing(note);
		setEditTitle(note.title);
		setEditContent(note.content);
		setEditColor(note.color || "default");
		setEditPinned(note.pinned);
	}

	const saveEdit = useCallback(
		async (closeAfter = true) => {
			if (!editing || savingEdit) return;
			setSavingEdit(true);
			try {
				const res = await authFetch("/api/workspace/keep", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						id: editing.id,
						title: editTitle.trim(),
						content: editContent,
						color: editColor,
						pinned: editPinned,
					}),
				});
				if (res.ok) {
					if (closeAfter) setEditing(null);
					await reload();
				}
			} finally {
				setSavingEdit(false);
			}
		},
		[editColor, editContent, editPinned, editTitle, editing, reload, savingEdit],
	);

	useEffect(() => {
		if (!editing) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				void saveEdit(true);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [editing, saveEdit]);

	async function togglePin(n: KeepNote, e?: React.MouseEvent) {
		e?.stopPropagation();
		await authFetch("/api/workspace/keep", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: n.id, pinned: !n.pinned }),
		});
		await reload();
	}

	async function changeNoteColor(n: KeepNote, nextColor: string, e: React.MouseEvent) {
		e.stopPropagation();
		await authFetch("/api/workspace/keep", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: n.id, color: nextColor }),
		});
		await reload();
	}

	async function archiveNote(n: KeepNote, e?: React.MouseEvent) {
		e?.stopPropagation();
		await authFetch("/api/workspace/keep", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: n.id, archived: true }),
		});
		if (editing?.id === n.id) setEditing(null);
		await reload();
	}

	async function toggleChecklistLine(n: KeepNote, lineIndex: number) {
		const lines = n.content.split("\n");
		const line = lines[lineIndex];
		if (!line) return;
		if (/^- \[ \] /.test(line)) {
			lines[lineIndex] = line.replace(/^- \[ \] /, "- [x] ");
		} else if (/^- \[[xX]\] /.test(line)) {
			lines[lineIndex] = line.replace(/^- \[[xX]\] /, "- [ ] ");
		} else {
			return;
		}
		const nextContent = lines.join("\n");
		setNotes((prev) => prev.map((item) => (item.id === n.id ? { ...item, content: nextContent } : item)));
		await authFetch("/api/workspace/keep", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: n.id, content: nextContent }),
		});
	}

	async function removeNote(id: string, e?: React.MouseEvent) {
		e?.stopPropagation();
		await authFetch(`/api/workspace/keep?id=${encodeURIComponent(id)}`, { method: "DELETE" });
		if (editing?.id === id) setEditing(null);
		await reload();
	}

	const filtered = useMemo(() => {
		const q = searchQuery.trim().toLowerCase();
		if (!q) return notes;
		return notes.filter(
			(n) => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q),
		);
	}, [notes, searchQuery]);

	const pinnedNotes = filtered.filter((n) => n.pinned);
	const otherNotes = filtered.filter((n) => !n.pinned);

	const renderCard = (n: KeepNote) => (
		<article
			key={n.id}
			onClick={() => openEditor(n)}
			className={`group break-inside-avoid cursor-pointer rounded-2xl border p-4 shadow-2xs transition-[transform,box-shadow] duration-150 ease-[var(--ep-ease-out)] [@media(hover:hover)]:hover:-translate-y-0.5 [@media(hover:hover)]:hover:shadow-md ${COLOR_STYLES[n.color] ?? COLOR_STYLES.default}`}
		>
			<div className="flex items-start justify-between gap-2">
				<h2 className="text-sm font-semibold text-neutral-900">{n.title || "Untitled"}</h2>
				<div className="flex shrink-0 items-center gap-1">
					<button
						type="button"
						onClick={(e) => void togglePin(n, e)}
						className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors ${n.pinned ? "bg-amber-200 text-amber-900" : "text-neutral-400 hover:bg-black/5"}`}
					>
						{n.pinned ? "Pinned" : "Pin"}
					</button>
					<button
						type="button"
						onClick={(e) => void removeNote(n.id, e)}
						aria-label="Delete note"
						className="rounded-full p-1 text-neutral-400 hover:bg-black/5 hover:text-red-600"
					>
						<Trash2 size={14} />
					</button>
				</div>
			</div>
			<KeepNoteBody content={n.content} onToggleCheck={(idx) => void toggleChecklistLine(n, idx)} />
			<div
				onClick={(e) => e.stopPropagation()}
				className="mt-3 flex items-center justify-between gap-2 pt-2 opacity-100 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
			>
				<div className="flex items-center gap-1">
					{Object.keys(COLOR_DOTS).map((c) => (
						<button
							key={c}
							type="button"
							onClick={(e) => void changeNoteColor(n, c, e)}
							aria-label={`Color ${c}`}
							className={`h-4 w-4 rounded-full border ${COLOR_DOTS[c]} ${n.color === c ? "ring-2 ring-blue-500" : ""}`}
						/>
					))}
				</div>
				<button
					type="button"
					onClick={(e) => void archiveNote(n, e)}
					className="whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium text-neutral-500 hover:bg-black/5 hover:text-neutral-800"
				>
					Archive
				</button>
			</div>
		</article>
	);

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-line bg-surface px-4 sm:px-6">
				<Link href="/launch" className="flex items-center gap-2.5">
					<img src={WORKSPACE_APP_ICONS.keep} alt="" className="h-9 w-9" />
					<span className="text-xl font-medium tracking-tight">Keep</span>
				</Link>
				<div className="hidden h-11 w-full max-w-xl items-center gap-3 rounded-full bg-surface-muted px-4 text-sm md:flex">
					<Search size={18} className="shrink-0 text-fg-muted" />
					<input
						value={searchQuery}
						onChange={(e) => setSearchQuery(e.target.value)}
						placeholder="Search your notes…"
						className="min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-muted"
					/>
					{searchQuery && (
						<button type="button" onClick={() => setSearchQuery("")} aria-label="Clear search" className="rounded-full p-1 text-fg-muted hover:bg-surface-strong">
							<X size={14} />
						</button>
					)}
				</div>
				<AppsMenu user={null} />
			</header>

			<main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:pr-16">
				<form
					onSubmit={(e) => void onCreate(e)}
					className={`mx-auto mb-8 max-w-xl space-y-2.5 rounded-2xl border p-4 shadow-sm ${COLOR_STYLES[color] ?? COLOR_STYLES.default}`}
				>
					<input
						value={title}
						onChange={(e) => setTitle(e.target.value)}
						placeholder="Title"
						className="w-full bg-transparent text-sm font-semibold text-neutral-900 outline-none placeholder:text-neutral-400"
					/>
					<FormatToolbar textareaRef={createTextareaRef} value={content} onChange={setContent} />
					<textarea
						ref={createTextareaRef}
						rows={3}
						value={content}
						onChange={(e) => setContent(e.target.value)}
						onKeyDown={(e) => {
							if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
								e.preventDefault();
								applyTextFormat(createTextareaRef.current, content, setContent, "bold");
							} else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
								e.preventDefault();
								applyTextFormat(createTextareaRef.current, content, setContent, "italic");
							}
						}}
						placeholder="Take a note… (supports headings, bold, italic, lists, and checklists)"
						className="w-full resize-y bg-transparent text-sm text-neutral-700 outline-none placeholder:text-neutral-400"
					/>
					<div className="flex flex-wrap items-center justify-between gap-2 pt-1">
						<div className="flex items-center gap-1.5">
							{Object.keys(COLOR_DOTS).map((c) => (
								<button
									key={c}
									type="button"
									onClick={() => setColor(c)}
									aria-label={c}
									className={`h-5 w-5 rounded-full border ${COLOR_DOTS[c]} ${color === c ? "ring-2 ring-blue-500" : ""}`}
								/>
							))}
						</div>
						<button
							type="submit"
							className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-amber-500 px-4 py-1.5 text-xs font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-amber-600 active:scale-[0.97]"
						>
							<Plus size={14} /> Add note
						</button>
					</div>
				</form>

				{loading ? (
					<p className="text-center text-sm text-fg-muted">Loading notes…</p>
				) : filtered.length === 0 ? (
					<p className="text-center text-sm text-fg-muted">
						{searchQuery ? "No matching notes." : "Notes you add appear here."}
					</p>
				) : (
					<div className="space-y-8">
						{pinnedNotes.length > 0 && (
							<section>
								<p className="mb-3 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">Pinned</p>
								<div className="columns-1 gap-4 space-y-4 sm:columns-2 md:columns-3">
									{pinnedNotes.map(renderCard)}
								</div>
							</section>
						)}
						{otherNotes.length > 0 && (
							<section>
								{pinnedNotes.length > 0 && (
									<p className="mb-3 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">Others</p>
								)}
								<div className="columns-1 gap-4 space-y-4 sm:columns-2 md:columns-3">
									{otherNotes.map(renderCard)}
								</div>
							</section>
						)}
					</div>
				)}
			</main>

			{editing && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => {
						if (e.target === e.currentTarget) void saveEdit(true);
					}}
				>
					<div
						className={`ep-palette-in w-full max-w-xl space-y-3 rounded-2xl border p-5 shadow-2xl ${COLOR_STYLES[editColor] ?? COLOR_STYLES.default}`}
					>
						<div className="flex items-center justify-between gap-2">
							<input
								value={editTitle}
								onChange={(e) => setEditTitle(e.target.value)}
								placeholder="Title"
								className="min-w-0 flex-1 bg-transparent text-base font-semibold text-neutral-900 outline-none placeholder:text-neutral-400"
							/>
							<button
								type="button"
								onClick={() => setEditPinned((v) => !v)}
								className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${editPinned ? "bg-amber-200 text-amber-900" : "text-neutral-500 hover:bg-black/5"}`}
							>
								{editPinned ? "Pinned" : "Pin"}
							</button>
						</div>

						<FormatToolbar textareaRef={editTextareaRef} value={editContent} onChange={setEditContent} />

						<textarea
							ref={editTextareaRef}
							rows={8}
							value={editContent}
							onChange={(e) => setEditContent(e.target.value)}
							onKeyDown={(e) => {
								if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
									e.preventDefault();
									applyTextFormat(editTextareaRef.current, editContent, setEditContent, "bold");
								} else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
									e.preventDefault();
									applyTextFormat(editTextareaRef.current, editContent, setEditContent, "italic");
								} else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
									e.preventDefault();
									void saveEdit(false);
								}
							}}
							placeholder="Write your note…"
							className="w-full resize-y bg-transparent text-sm leading-relaxed text-neutral-800 outline-none placeholder:text-neutral-400"
						/>

						<div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/8 pt-3">
							<div className="flex items-center gap-1.5">
								{Object.keys(COLOR_DOTS).map((c) => (
									<button
										key={c}
										type="button"
										onClick={() => setEditColor(c)}
										aria-label={`Color ${c}`}
										className={`h-5 w-5 rounded-full border ${COLOR_DOTS[c]} ${editColor === c ? "ring-2 ring-blue-500" : ""}`}
									/>
								))}
							</div>
							<div className="flex items-center gap-2">
								<button
									type="button"
									onClick={() => void archiveNote(editing)}
									className="whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium text-neutral-600 hover:bg-black/5"
								>
									Archive
								</button>
								<button
									type="button"
									onClick={() => void removeNote(editing.id)}
									className="whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-500/10"
								>
									Delete
								</button>
								<button
									type="button"
									disabled={savingEdit}
									onClick={() => void saveEdit(true)}
									className="whitespace-nowrap rounded-full bg-amber-500 px-4 py-1.5 text-xs font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-amber-600 active:scale-[0.97] disabled:opacity-50"
								>
									{savingEdit ? "Saving…" : "Save & Close"}
								</button>
							</div>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}
