"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, Bell, CheckSquare2, ChevronDown, ChevronRight, Copy, Image, Menu, Palette, Pencil, Plus, RefreshCw, RotateCcw, Tag, Trash2, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { openContextMenu, type ContextMenuItem } from "@/components/context-menu";
import { Select, Checkbox, DateTimeField } from "@/design-system";
import { AppHeader } from "@/components/app-header";
import { HeaderSearch } from "@/components/header-search";
import type { TranslationKey } from "@/lib/i18n/types";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { WorkspaceImagePicker } from "@/components/workspace/workspace-image-picker";
import { LocationRemindersPanel } from "./location-panel";

function resolveKeepImageSrc(key: string): string {
	return key.startsWith("/") || key.startsWith("http://") || key.startsWith("https://")
		? key
		: `/api/workspace/keep/image?key=${encodeURIComponent(key)}`;
}

type KeepView = "notes" | "reminders" | "archive" | "trash";

type KeepNote = {
	id: string;
	title: string;
	content: string;
	color: string;
	pinned: boolean;
	archived: boolean;
	labels: string[];
	reminderAt: string | null;
	imageKey: string | null;
	trashedAt: number | null;
	updatedAt: number;
};

const COLOR_STYLES: Record<string, string> = {
	default: "bg-surface border-line",
	yellow: "bg-amber-50 border-amber-200 dark:bg-amber-950/35 dark:border-amber-800/50",
	blue: "bg-blue-50 border-blue-200 dark:bg-blue-950/35 dark:border-blue-800/50",
	green: "bg-emerald-50 border-emerald-200 dark:bg-emerald-950/35 dark:border-emerald-800/50",
	pink: "bg-rose-50 border-rose-200 dark:bg-rose-950/35 dark:border-rose-800/50",
	purple: "bg-purple-50 border-purple-200 dark:bg-purple-950/35 dark:border-purple-800/50",
};

const COLOR_DOTS: Record<string, string> = {
	default: "bg-white border-neutral-300 dark:bg-[#202124] dark:border-neutral-600",
	yellow: "bg-amber-200 border-amber-400",
	blue: "bg-blue-200 border-blue-400",
	green: "bg-emerald-200 border-emerald-400",
	pink: "bg-rose-200 border-rose-400",
	purple: "bg-purple-200 border-purple-400",
};

const COLOR_NAME_KEYS: Record<string, TranslationKey> = {
	default: "keep.color.default",
	yellow: "keep.color.yellow",
	blue: "keep.color.blue",
	green: "keep.color.green",
	pink: "keep.color.pink",
	purple: "keep.color.purple",
};

const CUSTOM_LABELS_KEY = "ep-workspace:keep-labels";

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
		if (match.index > last) tokens.push({ type: "text", text: line.slice(last, match.index) });
		const seg = match[0];
		if (seg.startsWith("**") && seg.endsWith("**")) tokens.push({ type: "bold", text: seg.slice(2, -2) });
		else if (seg.startsWith("__") && seg.endsWith("__")) tokens.push({ type: "underline", text: seg.slice(2, -2) });
		else if (seg.startsWith("*") && seg.endsWith("*")) tokens.push({ type: "italic", text: seg.slice(1, -1) });
		else tokens.push({ type: "text", text: seg });
		last = regex.lastIndex;
	}
	if (last < line.length) tokens.push({ type: "text", text: line.slice(last) });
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

	const prefix = kind === "h1" ? "# " : kind === "h2" ? "## " : kind === "bullet" ? "- " : "- [ ] ";
	const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
	const lineEndIdx = value.indexOf("\n", end);
	const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
	const block = value.slice(lineStart, lineEnd);
	const transformed = block
		.split("\n")
		.map((line) => (line.startsWith(prefix) ? line.slice(prefix.length) : `${prefix}${line}`))
		.join("\n");
	onChange(`${value.slice(0, lineStart)}${transformed}${value.slice(lineEnd)}`);
	requestAnimationFrame(() => textarea?.focus());
}

/** Google Keep-style note body: separates completed checklist items into a collapsible "N completed items" section. */
function KeepNoteBody({
	content,
	onToggleCheck,
}: {
	content: string;
	onToggleCheck?: (lineIndex: number) => void;
}) {
	const { t } = useLanguage();
	const [showCompleted, setShowCompleted] = useState(false);
	if (!content) return null;

	const lines = content.split("\n");
	const regularOrOpen: { idx: number; raw: string; checkText?: string }[] = [];
	const completed: { idx: number; text: string }[] = [];

	lines.forEach((raw, idx) => {
		const m = /^- \[([ xX])\] (.*)$/.exec(raw);
		if (m) {
			if (m[1]!.toLowerCase() === "x") {
				completed.push({ idx, text: m[2]! });
			} else {
				regularOrOpen.push({ idx, raw, checkText: m[2]! });
			}
		} else {
			regularOrOpen.push({ idx, raw });
		}
	});

	return (
		<div className="mt-2 space-y-1 text-sm text-fg-body">
			{regularOrOpen.map((entry) => {
				if (entry.checkText !== undefined) {
					return (
						<label
							key={entry.idx}
							onClick={(e) => e.stopPropagation()}
							className="flex cursor-pointer items-start gap-2 text-sm"
						>
							<Checkbox
								checked={false}
								onChange={() => onToggleCheck?.(entry.idx)}
								className="mt-1 shrink-0 rounded"
							/>
							<span>{renderInline(entry.checkText)}</span>
						</label>
					);
				}
				const raw = entry.raw;
				if (raw.startsWith("## ")) return <h4 key={entry.idx} className="text-sm font-semibold text-fg">{renderInline(raw.slice(3))}</h4>;
				if (raw.startsWith("# ")) return <h3 key={entry.idx} className="text-base font-semibold text-fg">{renderInline(raw.slice(2))}</h3>;
				if (raw.startsWith("- ")) {
					return (
						<div key={entry.idx} className="flex items-start gap-2">
							<span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-fg-muted" />
							<span>{renderInline(raw.slice(2))}</span>
						</div>
					);
				}
				if (!raw.trim()) return <div key={entry.idx} className="h-1.5" />;
				return <p key={entry.idx} className="whitespace-pre-wrap">{renderInline(raw)}</p>;
			})}

			{completed.length > 0 && (
				<div className="pt-2" onClick={(e) => e.stopPropagation()}>
					<button
						type="button"
						onClick={() => setShowCompleted((v) => !v)}
						className="flex items-center gap-1 text-xs font-medium text-fg-muted hover:text-fg"
					>
						{showCompleted ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
						{t("keep.completedItems", { count: completed.length })}
					</button>
					{showCompleted && (
						<div className="mt-1.5 space-y-1 pl-0.5">
							{completed.map((item) => (
								<label key={item.idx} className="flex cursor-pointer items-start gap-2 text-sm">
									<Checkbox
										checked={true}
										onChange={() => onToggleCheck?.(item.idx)}
										className="mt-1 shrink-0 rounded"
									/>
									<span className="text-fg-muted line-through">{renderInline(item.text)}</span>
								</label>
							))}
						</div>
					)}
				</div>
			)}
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
	const { t } = useLanguage();
	const btn = "rounded px-2 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-black/5 hover:text-fg dark:hover:bg-white/10";
	return (
		<div className="flex flex-wrap items-center gap-0.5 border-y border-line py-1">
			<button type="button" title={t("keep.format.heading1")} onClick={() => applyTextFormat(textareaRef.current, value, onChange, "h1")} className={btn}>H1</button>
			<button type="button" title={t("keep.format.heading2")} onClick={() => applyTextFormat(textareaRef.current, value, onChange, "h2")} className={btn}>H2</button>
			<span className="mx-1 h-3.5 w-px bg-line" />
			<button type="button" title={t("keep.format.bold")} onClick={() => applyTextFormat(textareaRef.current, value, onChange, "bold")} className={btn}><strong>B</strong></button>
			<button type="button" title={t("keep.format.italic")} onClick={() => applyTextFormat(textareaRef.current, value, onChange, "italic")} className={btn}><em>I</em></button>
			<button type="button" title={t("keep.format.underline")} onClick={() => applyTextFormat(textareaRef.current, value, onChange, "underline")} className={btn}><u>U</u></button>
			<span className="mx-1 h-3.5 w-px bg-line" />
			<button type="button" title={t("keep.format.bulletList")} onClick={() => applyTextFormat(textareaRef.current, value, onChange, "bullet")} className={btn}>• {t("keep.list")}</button>
			<button type="button" title={t("keep.format.checklist")} onClick={() => applyTextFormat(textareaRef.current, value, onChange, "checkbox")} className={btn}>☑ {t("keep.format.checklist")}</button>
		</div>
	);
}

export default function KeepPage() {
	const { t, locale } = useLanguage();
	const [view, setView] = useState<KeepView>("notes");
	const [activeLabel, setActiveLabel] = useState<string | null>(null);
	const [sidebarOpen, setSidebarOpen] = useState(true);
	const [layoutMode, setLayoutMode] = useState<"grid" | "list">("grid");
	const [notes, setNotes] = useState<KeepNote[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [searchQuery, setSearchQuery] = useState("");
	const [savedLabels, setSavedLabels] = useState<string[]>([]);
	const [editLabelsOpen, setEditLabelsOpen] = useState(false);
	const [newLabelDraft, setNewLabelDraft] = useState("");

	// Collapsed-by-default create bar (Google Keep style)
	const [composerOpen, setComposerOpen] = useState(false);
	const [title, setTitle] = useState("");
	const [content, setContent] = useState("");
	const [color, setColor] = useState("default");
	const [createLabels, setCreateLabels] = useState<string[]>([]);
	const [createReminder, setCreateReminder] = useState("");
	const [createImageKey, setCreateImageKey] = useState<string | null>(null);
	const [imagePickerTarget, setImagePickerTarget] = useState<"create" | "edit" | null>(null);
	const createTextareaRef = useRef<HTMLTextAreaElement | null>(null);

	// Edit modal
	const [editing, setEditing] = useState<KeepNote | null>(null);
	const [editTitle, setEditTitle] = useState("");
	const [editContent, setEditContent] = useState("");
	const [editColor, setEditColor] = useState("default");
	const [editPinned, setEditPinned] = useState(false);
	const [editNoteLabels, setEditNoteLabels] = useState<string[]>([]);
	const [editReminder, setEditReminder] = useState("");
	const [editImageKey, setEditImageKey] = useState<string | null>(null);
	const [savingEdit, setSavingEdit] = useState(false);
	const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);

	// The sidebar starts open on desktop; on mobile it is a drawer, so start
	// closed and let the hamburger open it over the notes.
	useEffect(() => {
		if (window.matchMedia("(max-width: 767px)").matches) setSidebarOpen(false);
	}, []);

	useEffect(() => {
		try {
			const raw = localStorage.getItem(CUSTOM_LABELS_KEY);
			if (raw) {
				const parsed = JSON.parse(raw);
				if (Array.isArray(parsed)) setSavedLabels(parsed.filter((v): v is string => typeof v === "string"));
			}
		} catch {
			// ignore
		}
	}, []);

	const persistSavedLabels = useCallback((next: string[]) => {
		const unique = [...new Set(next.map((l) => l.trim()).filter(Boolean))];
		setSavedLabels(unique);
		try {
			localStorage.setItem(CUSTOM_LABELS_KEY, JSON.stringify(unique));
		} catch {
			// ignore
		}
	}, []);

	const reload = useCallback(async (notifyPanel = true) => {
		setLoading(true);
		try {
			const queryView = activeLabel ? "notes" : view;
			const res = await authFetch(`/api/workspace/keep?view=${encodeURIComponent(queryView)}`);
			if (!res.ok) throw new Error("load failed");
			setNotes(((await res.json()) as { notes?: KeepNote[] }).notes ?? []);
			setError(null);
			// The companion side panel caches notes; tell it to refetch so it
			// never shows notes deleted/edited here. Suppressed when this
			// reload was itself triggered by that event (no ping-pong).
			if (notifyPanel) window.dispatchEvent(new Event("ep:keep-changed"));
		} catch {
			setError(t("keep.errorLoad"));
		} finally {
			setLoading(false);
		}
	}, [activeLabel, t, view]);

	useEffect(() => {
		void reload();
	}, [reload]);

	// Notes changed from the companion side panel while this page is open.
	useEffect(() => {
		const onKeepChanged = () => void reload(false);
		window.addEventListener("ep:keep-changed", onKeepChanged);
		return () => window.removeEventListener("ep:keep-changed", onKeepChanged);
	}, [reload]);

	const allLabels = useMemo(() => {
		const set = new Set<string>(savedLabels);
		for (const n of notes) {
			for (const l of n.labels ?? []) set.add(l);
		}
		return [...set].sort((a, b) => a.localeCompare(b));
	}, [notes, savedLabels]);


	async function onCreate(e: React.FormEvent) {
		e.preventDefault();
		if (!title.trim() && !content.trim() && !createImageKey) {
			setComposerOpen(false);
			return;
		}
		const labels = activeLabel && !createLabels.includes(activeLabel) ? [...createLabels, activeLabel] : createLabels;
		const res = await authFetch("/api/workspace/keep", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: title.trim(),
				content: content.trim(),
				color,
				labels,
				reminderAt: createReminder || null,
				imageKey: createImageKey,
			}),
		});
		if (!res.ok) {
			setError(t("keep.errorSave"));
			return;
		}
		setTitle("");
		setContent("");
		setColor("default");
		setCreateLabels([]);
		setCreateReminder("");
		setCreateImageKey(null);
		setComposerOpen(false);
		await reload();
	}

	function openEditor(note: KeepNote) {
		setEditing(note);
		setEditTitle(note.title);
		setEditContent(note.content);
		setEditColor(note.color || "default");
		setEditPinned(note.pinned);
		setEditNoteLabels(note.labels ?? []);
		setEditReminder(note.reminderAt ?? "");
		setEditImageKey(note.imageKey ?? null);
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
						labels: editNoteLabels,
						reminderAt: editReminder || null,
						imageKey: editImageKey,
					}),
				});
				if (!res.ok) {
					setError(t("keep.errorSave"));
					return;
				}
				if (closeAfter) setEditing(null);
				await reload();
			} catch {
				setError(t("keep.errorSave"));
			} finally {
				setSavingEdit(false);
			}
		},
		[editColor, editContent, editImageKey, editNoteLabels, editPinned, editReminder, editTitle, editing, reload, savingEdit, t],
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

	async function patchNote(id: string, body: Record<string, unknown>, e?: React.MouseEvent) {
		e?.stopPropagation();
		const res = await authFetch("/api/workspace/keep", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id, ...body }),
		}).catch(() => null);
		if (!res?.ok) {
			setError(t("keep.errorSave"));
			return;
		}
		if (editing?.id === id && (body.archived || body.trashed)) setEditing(null);
		await reload();
	}

	async function deleteForever(id: string, e?: React.MouseEvent) {
		e?.stopPropagation();
		const res = await authFetch(`/api/workspace/keep?id=${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
		if (!res?.ok) {
			setError(t("keep.errorSave"));
			return;
		}
		if (editing?.id === id) setEditing(null);
		await reload();
	}

	async function toggleChecklistLine(n: KeepNote, lineIndex: number) {
		const lines = n.content.split("\n");
		const line = lines[lineIndex];
		if (!line) return;
		if (/^- \[ \] /.test(line)) lines[lineIndex] = line.replace(/^- \[ \] /, "- [x] ");
		else if (/^- \[[xX]\] /.test(line)) lines[lineIndex] = line.replace(/^- \[[xX]\] /, "- [ ] ");
		else return;
		const nextContent = lines.join("\n");
		setNotes((prev) => prev.map((item) => (item.id === n.id ? { ...item, content: nextContent } : item)));
		const res = await authFetch("/api/workspace/keep", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: n.id, content: nextContent }),
		}).catch(() => null);
		if (!res?.ok) {
			await reload();
			setError(t("keep.errorSave"));
		}
	}

	const filtered = useMemo(() => {
		let list = notes;
		if (activeLabel) list = list.filter((n) => (n.labels ?? []).includes(activeLabel));
		const q = searchQuery.trim().toLowerCase();
		if (q) list = list.filter((n) => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q));
		return list;
	}, [activeLabel, notes, searchQuery]);

	const pinnedNotes = view === "notes" ? filtered.filter((n) => n.pinned) : [];
	const otherNotes = view === "notes" ? filtered.filter((n) => !n.pinned) : filtered;

	const gridClass =
		layoutMode === "list"
			? "mx-auto max-w-2xl space-y-3"
			: "columns-1 gap-4 space-y-4 sm:columns-2 lg:columns-3 xl:columns-4";

	async function duplicateNote(n: KeepNote) {
		const res = await authFetch("/api/workspace/keep", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: n.title, content: n.content, color: n.color, pinned: n.pinned,
				labels: n.labels ?? [], reminderAt: n.reminderAt, imageKey: n.imageKey,
			}),
		}).catch(() => null);
		if (!res?.ok) {
			setError(t("keep.errorSave"));
			return;
		}
		await reload();
	}

	// Right-click menu for a note card; same handlers as the card buttons and
	// the editor (exact reminder time / new labels stay in the editor).
	const noteContextMenu = (n: KeepNote) => (event: React.MouseEvent) => {
		event.preventDefault();
		event.stopPropagation();
		const items: ContextMenuItem[] = [];
		if (view === "trash") {
			items.push(
				{ label: t("common.restore"), icon: <RotateCcw size={16} />, onSelect: () => void patchNote(n.id, { trashed: false }) },
				{ label: t("contextMenu.copyText"), icon: <Copy size={16} />, onSelect: () => void navigator.clipboard?.writeText([n.title, n.content].filter(Boolean).join("\n")).catch(() => undefined) },
				{ separator: true },
				{ label: t("common.deleteForever"), icon: <Trash2 size={16} />, danger: true, onSelect: () => void deleteForever(n.id) },
			);
			openContextMenu({ x: event.clientX, y: event.clientY, items, label: n.title || t("keep.untitled") });
			return;
		}
		const colors = Object.keys(COLOR_DOTS);
		const nextColor = colors[(colors.indexOf(n.color) + 1) % colors.length] ?? "default";
		const tomorrow = new Date(Date.now() + 86_400_000);
		const tomorrowKey = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}T09:00`;
		items.push(
			{ label: t("contextMenu.open"), icon: <Pencil size={16} />, onSelect: () => openEditor(n) },
			{ label: n.pinned ? t("contextMenu.unpin") : t("keep.pin"), onSelect: () => void patchNote(n.id, { pinned: !n.pinned }) },
			{ label: t("contextMenu.duplicate"), icon: <Copy size={16} />, onSelect: () => void duplicateNote(n) },
			{ separator: true },
			{
				label: t("keep.color", { color: t(COLOR_NAME_KEYS[nextColor] ?? "keep.color.default") }),
				icon: <Palette size={16} />,
				onSelect: () => void patchNote(n.id, { color: nextColor }),
			},
			...allLabels.slice(0, 3).map((label) => ({
				label,
				icon: <Tag size={16} />,
				shortcut: (n.labels ?? []).includes(label) ? "✓" : undefined,
				onSelect: () => void patchNote(n.id, {
					labels: (n.labels ?? []).includes(label)
						? (n.labels ?? []).filter((entry) => entry !== label)
						: [...(n.labels ?? []), label],
				}),
			})),
			{ separator: true },
			n.reminderAt
				? { label: `${t("keep.reminder")}: ${t("contextMenu.clearDueDate")}`, icon: <Bell size={16} />, onSelect: () => void patchNote(n.id, { reminderAt: null }) }
				: { label: `${t("keep.reminder")}: ${t("tasks.dueTomorrow")}`, icon: <Bell size={16} />, onSelect: () => void patchNote(n.id, { reminderAt: tomorrowKey }) },
			{
				label: n.archived ? t("common.unarchive") : t("common.archive"),
				icon: <Archive size={16} />,
				onSelect: () => void patchNote(n.id, { archived: !n.archived }),
			},
			{ separator: true },
			{ label: t("keep.moveToTrash"), icon: <Trash2 size={16} />, danger: true, onSelect: () => void patchNote(n.id, { trashed: true }) },
		);
		openContextMenu({ x: event.clientX, y: event.clientY, items, label: n.title || t("keep.untitled") });
	};

	const renderCard = (n: KeepNote) => (
		<article
			key={n.id}
			data-keep-note={n.id}
			tabIndex={0}
			aria-label={n.title || t("keep.untitled")}
			onContextMenu={noteContextMenu(n)}
			onClick={() => openEditor(n)}
			onKeyDown={(e) => {
				if (e.target !== e.currentTarget) return;
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					openEditor(n);
				}
			}}
			className={`group break-inside-avoid cursor-pointer overflow-hidden rounded-2xl border shadow-2xs focus-visible:outline-2 focus-visible:outline-focus transition-[transform,box-shadow] duration-150 ease-[var(--ep-ease-out)] [@media(hover:hover)]:hover:-translate-y-0.5 [@media(hover:hover)]:hover:shadow-md ${COLOR_STYLES[n.color] ?? COLOR_STYLES.default}`}
		>
			{n.imageKey && (
				<img
					src={resolveKeepImageSrc(n.imageKey)}
					alt=""
					className="max-h-48 w-full object-cover"
				/>
			)}
			<div className="p-4">
				<div className="flex items-start justify-between gap-2">
					<h2 className="text-sm font-semibold text-fg">{n.title || t("keep.untitled")}</h2>
					{view !== "trash" && (
						<button
							type="button"
							onClick={(e) => void patchNote(n.id, { pinned: !n.pinned }, e)}
							className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors ${n.pinned ? "bg-amber-200 text-amber-900" : "text-fg-muted hover:bg-black/5"}`}
						>
							{n.pinned ? t("keep.pinned") : t("keep.pin")}
						</button>
					)}
				</div>

				<KeepNoteBody content={n.content} onToggleCheck={(idx) => void toggleChecklistLine(n, idx)} />

				{(n.reminderAt || (n.labels && n.labels.length > 0)) && (
					<div className="mt-3 flex flex-wrap items-center gap-1.5">
						{n.reminderAt && (
							<span className="inline-flex items-center gap-1 rounded-full bg-black/5 px-2 py-0.5 text-[11px] text-fg-secondary dark:bg-white/10">
								<Bell size={11} />
								{new Date(n.reminderAt).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
							</span>
						)}
						{(n.labels ?? []).map((lbl) => (
							<span key={lbl} className="rounded-full bg-black/5 px-2 py-0.5 text-[11px] font-medium text-fg-secondary dark:bg-white/10">
								{lbl}
							</span>
						))}
					</div>
				)}

				<div
					onClick={(e) => e.stopPropagation()}
					className="mt-3 flex items-center justify-between gap-2 pt-2 opacity-100 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100"
				>
					{view === "trash" ? (
						<div className="flex items-center gap-2">
							<button
								type="button"
								onClick={(e) => void patchNote(n.id, { trashed: false }, e)}
								className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium text-fg-secondary hover:bg-black/5"
							>
								<RotateCcw size={12} /> {t("common.restore")}
							</button>
							<button
								type="button"
								onClick={(e) => void deleteForever(n.id, e)}
								className="whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium text-red-600 hover:bg-red-500/10"
							>
								{t("common.deleteForever")}
							</button>
						</div>
					) : (
						<>
							<div className="flex items-center gap-1">
								{Object.keys(COLOR_DOTS).map((c) => (
									<button
										key={c}
										type="button"
										onClick={(e) => void patchNote(n.id, { color: c }, e)}
										aria-label={t("keep.color", { color: t(COLOR_NAME_KEYS[c] ?? "keep.color.default") })}
										className={`h-4 w-4 rounded-full border ${COLOR_DOTS[c]} ${n.color === c ? "ring-2 ring-blue-500" : ""}`}
									/>
								))}
							</div>
							<div className="flex items-center gap-1">
								<button
									type="button"
									onClick={(e) => void patchNote(n.id, { archived: !n.archived }, e)}
									title={n.archived ? t("common.unarchive") : t("common.archive")}
									aria-label={n.archived ? t("common.unarchive") : t("common.archive")}
									className="rounded-full p-1 text-fg-muted hover:bg-black/5 hover:text-fg"
								>
									<Archive size={14} />
								</button>
								<button
									type="button"
									onClick={(e) => void patchNote(n.id, { trashed: true }, e)}
									title={t("keep.moveToTrash")}
									aria-label={t("keep.moveToTrash")}
									className="rounded-full p-1 text-fg-muted hover:bg-black/5 hover:text-red-600"
								>
									<Trash2 size={14} />
								</button>
							</div>
						</>
					)}
				</div>
			</div>
		</article>
	);

	// On mobile the sidebar is an overlay drawer; picking a section closes it
	// so the notes get the full width back. On desktop it stays put.
	const closeSidebarOnMobile = () => {
		if (window.matchMedia("(max-width: 767px)").matches) setSidebarOpen(false);
	};

	const navItemClass = (active: boolean) =>
		`flex w-full items-center gap-4 rounded-r-full py-2.5 pl-6 pr-4 text-sm font-medium transition-colors ${
			active ? "bg-amber-100 text-amber-950 dark:bg-amber-500/20 dark:text-amber-200" : "text-fg-body hover:bg-surface-muted"
		}`;

	return (
		<div className="flex min-h-dvh flex-col bg-canvas text-fg">
			<AppHeader
				sticky
				className="lg:pr-[calc(var(--ep-right-rail-width)+0.5rem)] transition-[padding-right] duration-200 motion-reduce:transition-none"
				leading={(
					<button
						type="button"
						onClick={() => setSidebarOpen((v) => !v)}
						aria-label={t("keep.toggleMenu")}
						aria-expanded={sidebarOpen}
						className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-fg-secondary hover:bg-surface-strong"
					>
						<Menu size={20} />
					</button>
				)}
				icon={WORKSPACE_APP_ICONS.keep}
				title={activeLabel ?? t("apps.keep")}
				href="/keep"
				search={(
					<HeaderSearch
						value={searchQuery}
						onChange={setSearchQuery}
						label={t("keep.searchPlaceholder")}
						mobileEnd
						trailing={searchQuery ? (
							<button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setSearchQuery("")} aria-label={t("keep.clearSearch")} className="shrink-0 rounded-full p-1 text-fg-muted hover:bg-surface-strong">
								<X size={14} />
							</button>
						) : null}
					/>
				)}
				actions={(
					<button
						type="button"
						onClick={() => setLayoutMode((m) => (m === "grid" ? "list" : "grid"))}
						title={layoutMode === "grid" ? t("keep.listView") : t("keep.gridView")}
						className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted hover:text-fg sm:inline-flex"
					>
						{layoutMode === "grid" ? t("keep.list") : t("keep.grid")}
					</button>
				)}
			/>

			<div className="flex min-h-0 flex-1 lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
				{sidebarOpen && (
					<>
					{/* Mobile: dimmed backdrop behind the drawer; desktop keeps the
					    sidebar in flow, so no backdrop there. */}
					<button
						type="button"
						aria-label={t("navigation.close")}
						onClick={() => setSidebarOpen(false)}
						className="fixed inset-0 z-40 bg-black/40 md:hidden"
					/>
					<aside className="w-60 shrink-0 py-3 pr-3 max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:overflow-y-auto max-md:bg-canvas max-md:shadow-xl">
						<nav aria-label={t("keep.sections")} className="space-y-0.5">
							<button type="button" onClick={() => { setView("notes"); setActiveLabel(null); closeSidebarOnMobile(); }} className={navItemClass(view === "notes" && !activeLabel)}>
								<img src={WORKSPACE_APP_ICONS.keep} alt="" className="h-4 w-4" />
								{t("keep.notes")}
							</button>
							<button type="button" onClick={() => { setView("reminders"); setActiveLabel(null); closeSidebarOnMobile(); }} className={navItemClass(view === "reminders")}>
								<Bell size={16} />
								{t("keep.reminders")}
							</button>
							{allLabels.map((lbl) => (
								<button
									key={lbl}
									type="button"
									onClick={() => { setView("notes"); setActiveLabel(lbl); closeSidebarOnMobile(); }}
								onContextMenu={(event) => {
									event.preventDefault();
									openContextMenu({
										x: event.clientX, y: event.clientY, label: lbl,
										items: [
											{ label: t("contextMenu.open"), onSelect: () => { setView("notes"); setActiveLabel(lbl); } },
											{ label: t("keep.editLabels"), icon: <Pencil size={16} />, onSelect: () => setEditLabelsOpen(true) },
											{ separator: true },
											{ label: t("keep.deleteLabel", { label: lbl }), icon: <Trash2 size={16} />, danger: true, onSelect: () => persistSavedLabels(allLabels.filter((x) => x !== lbl)) },
										],
									});
								}}
									className={navItemClass(activeLabel === lbl)}
								>
									<Tag size={16} />
									<span className="truncate">{lbl}</span>
								</button>
							))}
							<button type="button" onClick={() => setEditLabelsOpen(true)} className={navItemClass(false)}>
								<Pencil size={16} />
								{t("keep.editLabels")}
							</button>
							<button type="button" onClick={() => { setView("archive"); setActiveLabel(null); closeSidebarOnMobile(); }} className={navItemClass(view === "archive")}>
								<Archive size={16} />
								{t("keep.archive")}
							</button>
							<button type="button" onClick={() => { setView("trash"); setActiveLabel(null); closeSidebarOnMobile(); }} className={navItemClass(view === "trash")}>
								<Trash2 size={16} />
								{t("common.trash")}
							</button>
						</nav>
					</aside>
					</>
				)}

				<main
					className="min-w-0 flex-1 px-4 py-6 max-md:pb-24 sm:px-8"
					onContextMenu={(event) => {
						if ((event.target as Element).closest("[data-keep-note], [data-keep-composer], input, textarea, select, [contenteditable], button, a")) return;
						event.preventDefault();
						openContextMenu({
							x: event.clientX, y: event.clientY, label: activeLabel ?? t("apps.keep"),
							items: [
								...(view !== "archive" && view !== "trash" ? [
									{ label: t("contextMenu.newNote"), icon: <Plus size={16} />, onSelect: () => setComposerOpen(true) },
									{ label: t("keep.newChecklistNote"), icon: <CheckSquare2 size={16} />, onSelect: () => { setContent("- [ ] "); setComposerOpen(true); requestAnimationFrame(() => createTextareaRef.current?.focus()); } },
									{ label: t("keep.newNoteWithImage"), icon: <Image size={16} />, onSelect: () => { setComposerOpen(true); setImagePickerTarget("create"); } },
									{ separator: true } as ContextMenuItem,
								] : []),
								{ label: t("keep.gridView"), shortcut: layoutMode === "grid" ? "✓" : undefined, onSelect: () => setLayoutMode("grid") },
								{ label: t("keep.listView"), shortcut: layoutMode === "list" ? "✓" : undefined, onSelect: () => setLayoutMode("list") },
								{ label: t("keep.editLabels"), icon: <Tag size={16} />, onSelect: () => setEditLabelsOpen(true) },
								{ separator: true },
								{ label: t("contextMenu.reload"), icon: <RefreshCw size={16} />, onSelect: () => void reload() },
							],
						});
					}}
				>
					{error && (
						<div role="alert" className="mx-auto mb-4 flex max-w-xl items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
							<span>{error}</span>
							<button type="button" onClick={() => setError(null)} aria-label={t("navigation.close")} className="shrink-0 rounded-full p-1 hover:bg-red-100 dark:hover:bg-red-900/40"><X size={14} /></button>
						</div>
					)}
					<LocationRemindersPanel targetKind="keep" targets={notes.map((n) => ({ id: n.id, title: n.title || n.content.slice(0, 60) }))} />
					{/* Google Keep collapsed-by-default Create Bar */}
					{view !== "archive" && view !== "trash" && (
						<div data-keep-composer className="mx-auto mb-8 max-w-xl">
							{!composerOpen ? (
								<div
									onClick={() => setComposerOpen(true)}
									className="flex cursor-text items-center justify-between gap-2 rounded-xl border border-line bg-surface px-4 py-3 shadow-sm transition-shadow hover:shadow-md"
								>
									<button type="button" onClick={() => setComposerOpen(true)} className="min-w-0 flex-1 cursor-text text-left text-sm text-fg-muted focus-visible:outline-2 focus-visible:outline-focus">{t("keep.takeNote")}</button>
									<div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
										<button
											type="button"
											title={t("keep.newList")}
											aria-label={t("keep.newChecklistNote")}
											onClick={() => {
												setContent("- [ ] ");
												setComposerOpen(true);
												requestAnimationFrame(() => createTextareaRef.current?.focus());
											}}
											className="flex h-9 w-9 items-center justify-center rounded-full text-fg-muted hover:bg-surface-muted hover:text-fg"
										>
											<CheckSquare2 size={18} />
										</button>
										<button
											type="button"
											title={t("keep.newNoteWithImage")}
											aria-label={t("keep.newNoteWithImage")}
											onClick={() => { setComposerOpen(true); setImagePickerTarget("create"); }}
											className="flex h-9 w-9 items-center justify-center rounded-full text-fg-muted hover:bg-surface-muted hover:text-fg"
										>
											<Image size={18} />
										</button>
									</div>
								</div>
							) : (
								<form
									onSubmit={(e) => void onCreate(e)}
									className={`overflow-hidden rounded-2xl border shadow-md ${COLOR_STYLES[color] ?? COLOR_STYLES.default}`}
								>
									{createImageKey && (
										<div className="relative">
											<img src={resolveKeepImageSrc(createImageKey)} alt="" className="max-h-56 w-full object-cover" />
											<button
												type="button"
												onClick={() => setCreateImageKey(null)}
												aria-label={t("keep.removeImage")}
												className="absolute right-2 top-2 rounded-full bg-black/60 p-1 text-white hover:bg-black/80"
											>
												<X size={14} />
											</button>
										</div>
									)}
									<div className="space-y-2.5 p-4">
										<input
											value={title}
											onChange={(e) => setTitle(e.target.value)}
											placeholder={t("tasks.titleLabel")}
											className="w-full bg-transparent text-sm font-semibold text-fg outline-none placeholder:text-fg-muted"
										/>
										<FormatToolbar textareaRef={createTextareaRef} value={content} onChange={setContent} />
										<textarea
											ref={createTextareaRef}
											rows={3}
											autoFocus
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
											placeholder={t("keep.takeNote")}
											className="w-full resize-y bg-transparent text-sm text-fg-body outline-none placeholder:text-fg-muted"
										/>
										<div className="flex flex-wrap items-center gap-2 text-xs">
											<span className="inline-flex items-center gap-1 text-fg-muted">
												<Bell size={13} />
												<DateTimeField
												aria-label={t("keep.reminder")}
													value={createReminder}
													onChange={(e) => setCreateReminder(e.target.value)}
													containerClassName="w-auto" className="h-7 px-2 text-[11px]"
												/>
											</span>
											{allLabels.length > 0 && (
												<Select
													value=""
													onChange={(e) => {
														const v = e.target.value;
														if (v && !createLabels.includes(v)) setCreateLabels([...createLabels, v]);
													}}
													className="py-0.5 text-[11px]"
												>
													<option value="">{t("keep.addLabel")}</option>
													{allLabels.map((l) => (
														<option key={l} value={l}>{l}</option>
													))}
												</Select>
											)}
											{createLabels.map((l) => (
												<span key={l} className="inline-flex items-center gap-1 rounded-full bg-black/5 px-2 py-0.5 text-[11px] dark:bg-white/10">
													{l}
													<button type="button" onClick={() => setCreateLabels(createLabels.filter((x) => x !== l))} aria-label={t("keep.removeLabel", { label: l })}>
														<X size={10} />
													</button>
												</span>
											))}
										</div>
										<div className="flex flex-wrap items-center justify-between gap-2 pt-1">
											<div className="flex items-center gap-1.5">
												{Object.keys(COLOR_DOTS).map((c) => (
													<button
														key={c}
														type="button"
														onClick={() => setColor(c)}
														aria-label={t("keep.color", { color: t(COLOR_NAME_KEYS[c] ?? "keep.color.default") })}
														className={`h-5 w-5 rounded-full border ${COLOR_DOTS[c]} ${color === c ? "ring-2 ring-blue-500" : ""}`}
													/>
												))}
												<button
													type="button"
													onClick={() => { setComposerOpen(true); setImagePickerTarget("create"); }}
													title={t("keep.attachImage")}
													className="ml-1 rounded-full p-1 text-fg-muted hover:bg-black/5 hover:text-fg"
												>
													<Image size={15} />
												</button>
											</div>
											<div className="flex items-center gap-2">
												<button
													type="button"
													onClick={() => setComposerOpen(false)}
													className="whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium text-fg-muted hover:bg-black/5"
												>
													{t("navigation.close")}
												</button>
												<button
													type="submit"
													className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-amber-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-600"
												>
													<Plus size={14} /> {t("keep.addNote")}
												</button>
											</div>
										</div>
									</div>
								</form>
							)}
						</div>
					)}

					{loading ? (
						<p className="text-center text-sm text-fg-muted">{t("keep.loadingNotes")}</p>
					) : filtered.length === 0 ? (
						<p className="py-12 text-center text-sm text-fg-muted">
							{searchQuery
								? t("keep.emptySearch")
								: view === "trash"
									? t("keep.emptyTrash")
									: view === "archive"
										? t("keep.emptyArchive")
										: view === "reminders"
											? t("keep.emptyReminders")
											: t("keep.emptyNotesPage")}
						</p>
					) : (
						<div className="space-y-8">
							{pinnedNotes.length > 0 && (
								<section>
									<p className="mb-3 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">{t("keep.pinned")}</p>
									<div className={gridClass}>{pinnedNotes.map(renderCard)}</div>
								</section>
							)}
							{otherNotes.length > 0 && (
								<section>
									{pinnedNotes.length > 0 && (
										<p className="mb-3 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">{t("keep.others")}</p>
									)}
									<div className={gridClass}>{otherNotes.map(renderCard)}</div>
								</section>
							)}
						</div>
					)}
				</main>
			</div>

			{/* Edit Labels Modal */}
			{editLabelsOpen && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setEditLabelsOpen(false); }}
				>
					<div className="ep-palette-in w-full max-w-xs space-y-3 rounded-2xl border border-line bg-surface p-5 shadow-2xl">
						<h3 className="text-sm font-semibold text-fg">{t("keep.editLabels")}</h3>
						<form
							onSubmit={(e) => {
								e.preventDefault();
								if (!newLabelDraft.trim()) return;
								persistSavedLabels([...allLabels, newLabelDraft.trim()]);
								setNewLabelDraft("");
							}}
							className="flex gap-2"
						>
							<input
								value={newLabelDraft}
								onChange={(e) => setNewLabelDraft(e.target.value)}
								placeholder={t("keep.createLabelPlaceholder")}
								className="min-w-0 flex-1 rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-fg outline-none focus:border-blue-500"
							/>
							<button type="submit" className="whitespace-nowrap rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white">
								{t("tasks.add")}
							</button>
						</form>
						<ul className="max-h-48 space-y-1 overflow-y-auto text-xs">
							{allLabels.length === 0 ? (
								<li className="text-fg-muted">{t("keep.noLabels")}</li>
							) : (
								allLabels.map((lbl) => (
									<li key={lbl} className="flex items-center justify-between rounded-lg px-2 py-1.5 hover:bg-surface-muted">
										<span className="truncate text-fg">{lbl}</span>
										<button
											type="button"
											onClick={() => persistSavedLabels(allLabels.filter((x) => x !== lbl))}
											aria-label={t("keep.deleteLabel", { label: lbl })}
											className="text-fg-muted hover:text-red-600"
										>
											<Trash2 size={13} />
										</button>
									</li>
								))
							)}
						</ul>
						<div className="flex justify-end">
							<button type="button" onClick={() => setEditLabelsOpen(false)} className="whitespace-nowrap rounded-full px-4 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted">
								{t("common.done")}
							</button>
						</div>
					</div>
				</div>
			)}

			{/* Edit Note Modal */}
			{editing && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) void saveEdit(true); }}
				>
					<div className={`ep-palette-in max-h-[85dvh] w-full max-w-xl overflow-y-auto rounded-2xl border shadow-2xl ${COLOR_STYLES[editColor] ?? COLOR_STYLES.default}`}>
						{editImageKey && (
							<div className="relative">
								<img src={resolveKeepImageSrc(editImageKey)} alt="" className="max-h-60 w-full object-cover" />
								<button
									type="button"
									onClick={() => setEditImageKey(null)}
									aria-label={t("keep.removeImage")}
									className="absolute right-2 top-2 rounded-full bg-black/60 p-1 text-white hover:bg-black/80"
								>
									<X size={14} />
								</button>
							</div>
						)}
						<div className="space-y-3 p-5">
							<div className="flex items-center justify-between gap-2">
								<input
									value={editTitle}
									onChange={(e) => setEditTitle(e.target.value)}
									placeholder={t("tasks.titleLabel")}
									className="min-w-0 flex-1 bg-transparent text-base font-semibold text-fg outline-none placeholder:text-fg-muted"
								/>
								<button
									type="button"
									onClick={() => setEditPinned((v) => !v)}
									className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${editPinned ? "bg-amber-200 text-amber-900" : "text-fg-muted hover:bg-black/5"}`}
								>
									{editPinned ? t("keep.pinned") : t("keep.pin")}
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
								placeholder={t("keep.writeNote")}
								className="w-full resize-y bg-transparent text-sm leading-relaxed text-fg-body outline-none placeholder:text-fg-muted"
							/>

							<div className="flex flex-wrap items-center gap-2 text-xs">
								<span className="inline-flex items-center gap-1 text-fg-muted">
									<Bell size={13} />
									<DateTimeField
										aria-label={t("keep.reminder")}
										value={editReminder}
										onChange={(e) => setEditReminder(e.target.value)}
										containerClassName="w-auto" className="h-7 px-2 text-[11px]"
									/>
								</span>
								{allLabels.length > 0 && (
									<Select
										value=""
										onChange={(e) => {
											const v = e.target.value;
											if (v && !editNoteLabels.includes(v)) setEditNoteLabels([...editNoteLabels, v]);
										}}
										className="py-0.5 text-[11px]"
									>
										<option value="">{t("keep.addLabel")}</option>
										{allLabels.map((l) => (
											<option key={l} value={l}>{l}</option>
										))}
									</Select>
								)}
								{editNoteLabels.map((l) => (
									<span key={l} className="inline-flex items-center gap-1 rounded-full bg-black/5 px-2 py-0.5 text-[11px] dark:bg-white/10">
										{l}
										<button type="button" onClick={() => setEditNoteLabels(editNoteLabels.filter((x) => x !== l))} aria-label={t("keep.removeLabel", { label: l })}>
											<X size={10} />
										</button>
									</span>
								))}
							</div>

							<div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
								<div className="flex items-center gap-1.5">
									{Object.keys(COLOR_DOTS).map((c) => (
										<button
											key={c}
											type="button"
											onClick={() => setEditColor(c)}
											aria-label={t("keep.color", { color: t(COLOR_NAME_KEYS[c] ?? "keep.color.default") })}
											className={`h-5 w-5 rounded-full border ${COLOR_DOTS[c]} ${editColor === c ? "ring-2 ring-blue-500" : ""}`}
										/>
									))}
									<button
										type="button"
										onClick={() => setImagePickerTarget("edit")}
										title={t("keep.attachImage")}
										className="ml-1 rounded-full p-1 text-fg-muted hover:bg-black/5 hover:text-fg"
									>
										<Image size={15} />
									</button>
								</div>
								<div className="flex items-center gap-2">
									<button
										type="button"
										onClick={() => void patchNote(editing.id, { archived: !editing.archived })}
										className="whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium text-fg-muted hover:bg-black/5"
									>
										{editing.archived ? t("common.unarchive") : t("common.archive")}
									</button>
									<button
										type="button"
										onClick={() => void patchNote(editing.id, { trashed: true })}
										className="whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-500/10"
									>
										{t("common.trash")}
									</button>
									<button
										type="button"
										disabled={savingEdit}
										onClick={() => void saveEdit(true)}
										className="whitespace-nowrap rounded-full bg-amber-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-50"
									>
										{savingEdit ? t("workspace.status.saving") : t("keep.saveAndClose")}
									</button>
								</div>
							</div>
						</div>
					</div>
				</div>
			)}
			<WorkspaceImagePicker
				open={imagePickerTarget !== null}
				onClose={() => setImagePickerTarget(null)}
				contextType="keep"
				contextId={imagePickerTarget === "edit" ? editing?.id : undefined}
				onPick={(img) => {
					if (imagePickerTarget === "edit") {
						setEditImageKey(img.url);
					} else {
						setComposerOpen(true);
						setCreateImageKey(img.url);
					}
				}}
			/>
		</div>
	);
}
