"use client";

import Link from "next/link";
import { confirmDestructive } from "@/design-system";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, Copy, Download, ExternalLink, Link2, List, More01, MoreVertical, Pencil, Plus, RefreshCw, Share2, Star, Trash2, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useLanguage } from "@/components/language-provider";
import { useHideTemplates } from "@/hooks/use-hide-templates";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { OPEN_FORMAT_ICONS, WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import type { TranslationKey } from "@/lib/i18n/types";
import { useVisibleApps } from "@/plugins/use-visible-apps";
import { openContextMenu } from "@/components/context-menu";

/**
 * Unified overview ("Přehled"), ported from docs-google-com HomeHub: a
 * start-a-new-file template band, recent files across Docs/Sheets/Slides/Forms
 * with kind filters, and Keep/Tasks summary boxes. Everything is wired to the
 * real workspace APIs; module visibility comes from useVisibleApps, with the
 * per-module API gates (403) as the fallback while that answer is unknown.
 */

type FileKind = "doc" | "sheet" | "slide" | "form";
type KindFilter = "all" | FileKind | "starred";

type RecentItem = {
	id: string;
	kind: FileKind;
	title: string;
	url: string;
	updatedAt: number;
	/** Drive-backed kinds only; forms have no star backend. */
	starred: boolean | null;
	/** Metadata excerpt (form description / file size), never file content. */
	detail: string;
};

type KeepNote = {
	id: string;
	title: string;
	content: string;
	color: string;
	pinned: boolean;
	updatedAt: number;
};

type TaskItem = {
	id: string;
	title: string;
	dueDate: string | null;
	completed: boolean;
	starred: boolean;
	updatedAt: number;
};

// Recent files/templates show the .open* format icon, not the launcher icon.
const KIND_ICON: Record<FileKind, string> = {
	doc: OPEN_FORMAT_ICONS.docs,
	sheet: OPEN_FORMAT_ICONS.sheets,
	slide: OPEN_FORMAT_ICONS.slides,
	form: OPEN_FORMAT_ICONS.forms,
};

const KIND_LABEL_KEY: Record<FileKind, TranslationKey> = {
	doc: "overview.kind.doc",
	sheet: "overview.kind.sheet",
	slide: "overview.kind.slide",
	form: "overview.kind.form",
};

const KIND_APP_ID: Record<FileKind, string> = {
	doc: "app-docs",
	sheet: "app-sheets",
	slide: "app-slides",
	form: "app-forms",
};

type TemplateCard = {
	kind: FileKind;
	templateId: string | null;
	titleKey: TranslationKey;
	subtitleKey: TranslationKey;
};

/** Blank + one built-in template per kind, mirroring the HomeHub gallery. */
const TEMPLATES: TemplateCard[] = [
	{ kind: "doc", templateId: null, titleKey: "overview.template.blankDoc", subtitleKey: "overview.kind.docPlural" },
	{ kind: "doc", templateId: "tpl-doc-meeting", titleKey: "overview.template.meetingNotes", subtitleKey: "overview.kind.docPlural" },
	{ kind: "sheet", templateId: null, titleKey: "overview.template.blankSheet", subtitleKey: "overview.kind.sheetPlural" },
	{ kind: "sheet", templateId: "tpl-sheet-budget", titleKey: "overview.template.monthlyBudget", subtitleKey: "overview.kind.sheetPlural" },
	{ kind: "slide", templateId: null, titleKey: "overview.template.blankSlide", subtitleKey: "overview.kind.slidePlural" },
	{ kind: "slide", templateId: "tpl-slide-pitch", titleKey: "overview.template.pitchDeck", subtitleKey: "overview.kind.slidePlural" },
	{ kind: "form", templateId: null, titleKey: "overview.template.blankForm", subtitleKey: "overview.kind.formPlural" },
	{ kind: "form", templateId: "rsvp", titleKey: "overview.template.eventRsvp", subtitleKey: "overview.kind.formPlural" },
];

const FILE_EXT: Record<Exclude<FileKind, "form">, string> = {
	doc: ".opendocs",
	sheet: ".opensheets",
	slide: ".openslides",
};

const KEEP_COLOR_STYLES: Record<string, string> = {
	default: "bg-surface border-line",
	yellow: "bg-amber-50 border-amber-200 dark:bg-amber-950/35 dark:border-amber-800/50",
	blue: "bg-blue-50 border-blue-200 dark:bg-blue-950/35 dark:border-blue-800/50",
	green: "bg-emerald-50 border-emerald-200 dark:bg-emerald-950/35 dark:border-emerald-800/50",
	pink: "bg-rose-50 border-rose-200 dark:bg-rose-950/35 dark:border-rose-800/50",
	purple: "bg-purple-50 border-purple-200 dark:bg-purple-950/35 dark:border-purple-800/50",
};

const RECENT_LIMIT = 50;

function formatSize(bytes: number, locale: string): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "";
	const units = ["B", "KB", "MB", "GB"];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	return `${new Intl.NumberFormat(locale, { maximumFractionDigits: value >= 10 || unit === 0 ? 0 : 1 }).format(value)} ${units[unit]}`;
}

function relativeDate(timestamp: number, locale: string): string {
	const diffMs = timestamp - Date.now();
	const abs = Math.abs(diffMs);
	const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	if (abs < 60_000) return rtf.format(Math.round(diffMs / 1000), "second");
	if (abs < 3_600_000) return rtf.format(Math.round(diffMs / 60_000), "minute");
	if (abs < 86_400_000) return rtf.format(Math.round(diffMs / 3_600_000), "hour");
	if (abs < 30 * 86_400_000) return rtf.format(Math.round(diffMs / 86_400_000), "day");
	return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(timestamp);
}

function dueLabel(dueDate: string, locale: string): { label: string; overdue: boolean } {
	// due_date is stored as a date (YYYY-MM-DD) or datetime string.
	const date = new Date(dueDate.length === 10 ? `${dueDate}T23:59:59` : dueDate);
	if (Number.isNaN(date.getTime())) return { label: dueDate, overdue: false };
	const today = new Date();
	const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
	const startOfDue = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
	const dayDiff = Math.round((startOfDue - startOfToday) / 86_400_000);
	const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	if (dayDiff >= -1 && dayDiff <= 6) return { label: rtf.format(dayDiff, "day"), overdue: dayDiff < 0 };
	return {
		label: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(date),
		overdue: dayDiff < 0,
	};
}

export function OverviewHub() {
	const { t, locale } = useLanguage();
	const { hidden: templatesHidden } = useHideTemplates();
	const router = useRouter();
	const visibleApps = useVisibleApps();

	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState(false);
	const [items, setItems] = useState<RecentItem[]>([]);
	const [filesHasMore, setFilesHasMore] = useState(false);
	const [notes, setNotes] = useState<KeepNote[] | null>(null);
	const [tasks, setTasks] = useState<TaskItem[] | null>(null);
	// Which module APIs answered at all; the fallback gate while useVisibleApps is unknown.
	const [apiOk, setApiOk] = useState<Record<string, boolean>>({});
	const [filter, setFilter] = useState<KindFilter>("all");
	const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
	const [creating, setCreating] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [newMenuOpen, setNewMenuOpen] = useState(false);
	// Card context menu (right-click or the ⋮ button), rename/share dialogs, success notice.
	const [renaming, setRenaming] = useState<{ item: RecentItem; value: string; busy: boolean } | null>(null);
	const [sharing, setSharing] = useState<RecentItem | null>(null);
	const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
	useEffect(() => {
		if (!notice) return;
		const timer = window.setTimeout(() => setNotice(null), notice.undo ? 6000 : 3200);
		return () => window.clearTimeout(timer);
	}, [notice]);

	const enabledIds = useMemo(
		() => (visibleApps ? new Set(visibleApps.map((app) => app.id)) : null),
		[visibleApps],
	);
	const moduleOn = useCallback(
		(appId: string) => {
			// visibleApps lists Forms/Keep/Tasks unconditionally; their real gate is
			// the module check inside their APIs, so trust the API answer for those.
			if (appId === "app-forms" || appId === "app-keep" || appId === "app-tasks") return Boolean(apiOk[appId]);
			if (enabledIds) return enabledIds.has(appId);
			if (appId === "app-drive") return Boolean(apiOk["app-docs"]);
			return Boolean(apiOk[appId]);
		},
		[enabledIds, apiOk],
	);

	const reload = useCallback(async () => {
		setLoading(true);
		setLoadError(false);
		const [filesRes, formsRes, keepRes, tasksRes] = await Promise.allSettled([
			authFetch(`/api/workspace/files?limit=${RECENT_LIMIT}`),
			authFetch("/api/workspace/forms"),
			authFetch("/api/workspace/keep?view=notes"),
			authFetch("/api/workspace/tasks"),
		]);

		const ok: Record<string, boolean> = {};
		const recent: RecentItem[] = [];
		let anyOk = false;

		if (filesRes.status === "fulfilled" && filesRes.value.ok) {
			anyOk = true;
			ok["app-docs"] = ok["app-sheets"] = ok["app-slides"] = true;
			const data = (await filesRes.value.json().catch(() => ({}))) as {
				files?: { id: string; name: string; kind: Exclude<FileKind, "form">; size: number; starred?: boolean; url: string; updatedAt: string }[];
				hasMore?: boolean;
			};
			setFilesHasMore(Boolean(data.hasMore));
			for (const file of data.files ?? []) {
				recent.push({
					id: file.id,
					kind: file.kind,
					title: file.name.replace(/\.(opendocs|opensheets|openslides|epdoc|epsheet|pptx)$/i, ""),
					url: file.url,
					updatedAt: new Date(file.updatedAt).getTime() || 0,
					starred: Boolean(file.starred),
					detail: formatSize(file.size, locale),
				});
			}
		}

		if (formsRes.status === "fulfilled" && formsRes.value.ok) {
			anyOk = true;
			ok["app-forms"] = true;
			const data = (await formsRes.value.json().catch(() => ({}))) as {
				forms?: { id: string; title: string; description: string; fields?: unknown[]; responseCount?: number; updatedAt: number }[];
			};
			for (const form of data.forms ?? []) {
				recent.push({
					id: form.id,
					kind: "form",
					title: form.title,
					url: `/forms/${form.id}`,
					updatedAt: Number(form.updatedAt) || 0,
					starred: null,
					detail: form.description?.trim() || t("overview.formMeta", { fields: form.fields?.length ?? 0, responses: form.responseCount ?? 0 }),
				});
			}
		}

		if (keepRes.status === "fulfilled" && keepRes.value.ok) {
			anyOk = true;
			ok["app-keep"] = true;
			const data = (await keepRes.value.json().catch(() => ({}))) as { notes?: KeepNote[] };
			setNotes(data.notes ?? []);
		} else {
			setNotes(null);
		}

		if (tasksRes.status === "fulfilled" && tasksRes.value.ok) {
			anyOk = true;
			ok["app-tasks"] = true;
			const data = (await tasksRes.value.json().catch(() => ({}))) as { tasks?: TaskItem[] };
			setTasks(data.tasks ?? []);
		} else {
			setTasks(null);
		}

		setApiOk(ok);
		setItems(recent.sort((a, b) => b.updatedAt - a.updatedAt));
		setLoadError(!anyOk);
		setLoading(false);
	}, [locale, t]);

	useEffect(() => {
		void reload();
	}, [reload]);

	const visibleItems = useMemo(
		() => items.filter((item) => moduleOn(KIND_APP_ID[item.kind])),
		[items, moduleOn],
	);
	const filteredItems = useMemo(() => {
		if (filter === "all") return visibleItems;
		if (filter === "starred") return visibleItems.filter((item) => item.starred);
		return visibleItems.filter((item) => item.kind === filter);
	}, [visibleItems, filter]);

	useEffect(() => {
		if (!newMenuOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setNewMenuOpen(false);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [newMenuOpen]);

	const templates = TEMPLATES.filter((tpl) => moduleOn(KIND_APP_ID[tpl.kind]) && (!templatesHidden || tpl.templateId === null));
	const showKeep = moduleOn("app-keep") && notes !== null;
	const showTasks = moduleOn("app-tasks") && tasks !== null;
	const upcomingTasks = useMemo(() => {
		if (!tasks) return [];
		return tasks
			.filter((task) => !task.completed)
			.sort((a, b) => {
				if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
				if (a.dueDate) return -1;
				if (b.dueDate) return 1;
				return b.updatedAt - a.updatedAt;
			})
			.slice(0, 4);
	}, [tasks]);

	async function createFrom(tpl: TemplateCard) {
		const key = `${tpl.kind}-${tpl.templateId ?? "blank"}`;
		if (creating) return;
		setCreating(key);
		setActionError(null);
		try {
			if (tpl.kind === "form") {
				const res = await authFetch("/api/workspace/forms", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(tpl.templateId ? { templateId: tpl.templateId, title: t(tpl.titleKey) } : {}),
				});
				const data = (await res.json().catch(() => ({}))) as { form?: { id: string } };
				if (res.ok && data.form?.id) {
					router.push(`/forms/${data.form.id}`);
					return;
				}
				throw new Error(`HTTP ${res.status}`);
			}
			const res = await authFetch("/api/workspace/files", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					kind: tpl.kind,
					templateId: tpl.templateId ?? undefined,
					name: tpl.templateId ? `${t(tpl.titleKey)}${FILE_EXT[tpl.kind]}` : undefined,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { file?: { url: string } };
			if (res.ok && data.file?.url) {
				router.push(data.file.url);
				return;
			}
			throw new Error(`HTTP ${res.status}`);
		} catch {
			setActionError(t("overview.createFailed"));
			setCreating(null);
		}
	}

	async function toggleStar(item: RecentItem) {
		if (item.starred === null) return;
		const next = !item.starred;
		setItems((prev) => prev.map((entry) => (entry.id === item.id && entry.kind === item.kind ? { ...entry, starred: next } : entry)));
		try {
			const res = next
				? await authFetch("/api/drive/starred", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ itemId: item.id }),
					})
				: await authFetch(`/api/drive/starred?itemId=${encodeURIComponent(item.id)}`, { method: "DELETE" });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
		} catch {
			setItems((prev) => prev.map((entry) => (entry.id === item.id && entry.kind === item.kind ? { ...entry, starred: !next } : entry)));
			setActionError(t("overview.starFailed"));
		}
	}

	function openCardMenu(event: React.MouseEvent, item: RecentItem) {
		event.preventDefault();
		event.stopPropagation();
		// The shared app context menu (keyboard navigation, focus return,
		// viewport clamping) instead of a one-off popover. A ⋮ click anchors
		// under the button (its right edge, so the menu flips leftwards onto
		// the card) and a 0,0 long-press anchors to the card — never the
		// page header corner.
		const rect = event.currentTarget.getBoundingClientRect();
		const anchor =
			event.type === "click"
				? { x: rect.right, y: rect.bottom + 4 }
				: event.clientX === 0 && event.clientY === 0
					? { x: rect.left, y: rect.bottom }
					: { x: event.clientX, y: event.clientY };
		openContextMenu({
			x: anchor.x,
			y: anchor.y,
			label: item.title,
			items: [
				{ icon: <ExternalLink size={15} />, label: t("drive.open"), onSelect: () => router.push(item.url) },
				{
					icon: <ExternalLink size={15} />,
					label: t("contextMenu.openInNewTab"),
					onSelect: () => window.open(new URL(item.url, window.location.origin).href, "_blank", "noopener"),
				},
				{
					icon: <Link2 size={15} />,
					label: t("drive.copyLink"),
					onSelect: () =>
						void navigator.clipboard
							.writeText(new URL(item.url, window.location.origin).href)
							.then(() => setNotice({ text: t("drive.linkCopied") }))
							.catch(() => setActionError(t("drive.actionFailed"))),
				},
				...(item.starred !== null
					? [{ icon: <Star size={15} />, label: item.starred ? t("workspace.editor.unstar") : t("workspace.editor.star"), onSelect: () => void toggleStar(item) }]
					: []),
				{ icon: <Pencil size={15} />, label: t("drive.rename"), onSelect: () => setRenaming({ item, value: item.title, busy: false }) },
				{ icon: <Share2 size={15} />, label: t("drive.share"), onSelect: () => shareCard(item) },
				// Drive-backed kinds only: forms have no download/copy endpoint.
				...(item.kind !== "form"
					? [
							{
								icon: <Download size={15} />,
								label: t("drive.download"),
								onSelect: () => window.open(`/api/drive/items/${encodeURIComponent(item.id)}/content?download=1`, "_blank", "noopener"),
							},
							{ icon: <Copy size={15} />, label: t("drive.makeCopy"), onSelect: () => void copyCard(item) },
						]
					: []),
				{
					icon: <Copy size={15} />,
					label: t("contextMenu.copyName"),
					onSelect: () =>
						void navigator.clipboard
							.writeText(item.title)
							.then(() => setNotice({ text: t("common.copied") }))
							.catch(() => setActionError(t("drive.actionFailed"))),
				},
				{ separator: true },
				{
					icon: <Trash2 size={15} />,
					label: item.kind === "form" ? t("drive.deleteForever") : t("drive.moveToTrash"),
					danger: true,
					onSelect: () => void trashCard(item),
				},
			],
		});
	}

	async function copyCard(item: RecentItem) {
		setActionError(null);
		try {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(item.id)}/copy`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name: t("drive.copyOf", { name: item.title }) }),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			setNotice({ text: t("common.copied") });
			await reload();
		} catch {
			setActionError(t("drive.actionFailed"));
		}
	}

	async function trashCard(item: RecentItem) {
		setActionError(null);
		try {
			if (item.kind === "form") {
				// Forms have no trash; deleting is permanent, so it asks first.
				if (!(await confirmDestructive(t("forms.deleteConfirm", { title: item.title })))) return;
				const res = await authFetch(`/api/workspace/forms/${encodeURIComponent(item.id)}`, { method: "DELETE" });
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				setItems((prev) => prev.filter((entry) => !(entry.id === item.id && entry.kind === item.kind)));
				setNotice({ text: t("drive.deleted") });
				return;
			}
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(item.id)}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ trashed: true }),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			setItems((prev) => prev.filter((entry) => !(entry.id === item.id && entry.kind === item.kind)));
			setNotice({
				text: t("drive.trashed"),
				undo: () => {
					void authFetch(`/api/drive/items/${encodeURIComponent(item.id)}`, {
						method: "PATCH",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ trashed: false }),
					}).then((restoreRes) => { if (restoreRes.ok) void reload(); else setActionError(t("drive.actionFailed")); });
				},
			});
		} catch {
			setActionError(t("drive.actionFailed"));
		}
	}

	async function submitRename(event: React.FormEvent) {
		event.preventDefault();
		if (!renaming || renaming.busy) return;
		const { item } = renaming;
		const value = renaming.value.trim();
		if (!value || value === item.title) { setRenaming(null); return; }
		setRenaming({ ...renaming, busy: true });
		setActionError(null);
		try {
			let res: Response;
			if (item.kind === "form") {
				res = await authFetch(`/api/workspace/forms/${encodeURIComponent(item.id)}`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ title: value }),
				});
			} else {
				// The card title has no extension; the Drive name keeps it.
				const ext = FILE_EXT[item.kind];
				const name = value.toLowerCase().endsWith(ext) ? value : `${value}${ext}`;
				res = await authFetch(`/api/drive/items/${encodeURIComponent(item.id)}`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ name }),
				});
			}
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			setItems((prev) => prev.map((entry) => (entry.id === item.id && entry.kind === item.kind ? { ...entry, title: value } : entry)));
			setRenaming(null);
			setNotice({
				text: t("overview.renamed"),
				undo: () => {
					const restore =
						item.kind === "form"
							? authFetch(`/api/workspace/forms/${encodeURIComponent(item.id)}`, {
									method: "PUT",
									headers: { "Content-Type": "application/json" },
									body: JSON.stringify({ title: item.title }),
								})
							: authFetch(`/api/drive/items/${encodeURIComponent(item.id)}`, {
									method: "PATCH",
									headers: { "Content-Type": "application/json" },
									body: JSON.stringify({ name: `${item.title}${FILE_EXT[item.kind]}` }),
								});
					void restore.then((restoreRes) => {
						if (restoreRes.ok) setItems((prev) => prev.map((entry) => (entry.id === item.id && entry.kind === item.kind ? { ...entry, title: item.title } : entry)));
						else setActionError(t("drive.actionFailed"));
					});
				},
			});
		} catch {
			setRenaming((current) => (current ? { ...current, busy: false } : current));
			setActionError(t("drive.actionFailed"));
		}
	}

	function shareCard(item: RecentItem) {
		if (item.kind === "form") {
			// A form is shared by its public link, like on the Forms page.
			void navigator.clipboard.writeText(`${window.location.origin}/f/${item.id}`)
				.then(() => setNotice({ text: t("drive.linkCopied") }))
				.catch(() => setActionError(t("drive.actionFailed")));
			return;
		}
		setSharing(item);
	}

	// Shared "+ New" menu: blank file kinds reuse createFrom, note/task open
	// their module page where the composer is autofocused.
	const newMenuItems: { id: string; appId: string; labelKey: TranslationKey; icon: string; run: () => void }[] = ([
		{ id: "doc", appId: "app-docs", labelKey: "overview.kind.doc", icon: KIND_ICON.doc, run: () => void createFrom({ kind: "doc", templateId: null, titleKey: "overview.template.blankDoc", subtitleKey: "overview.kind.docPlural" }) },
		{ id: "sheet", appId: "app-sheets", labelKey: "overview.kind.sheet", icon: KIND_ICON.sheet, run: () => void createFrom({ kind: "sheet", templateId: null, titleKey: "overview.template.blankSheet", subtitleKey: "overview.kind.sheetPlural" }) },
		{ id: "slide", appId: "app-slides", labelKey: "overview.kind.slide", icon: KIND_ICON.slide, run: () => void createFrom({ kind: "slide", templateId: null, titleKey: "overview.template.blankSlide", subtitleKey: "overview.kind.slidePlural" }) },
		{ id: "form", appId: "app-forms", labelKey: "overview.kind.form", icon: KIND_ICON.form, run: () => void createFrom({ kind: "form", templateId: null, titleKey: "overview.template.blankForm", subtitleKey: "overview.kind.formPlural" }) },
		{ id: "note", appId: "app-keep", labelKey: "overview.newNote", icon: WORKSPACE_APP_ICONS.keep, run: () => router.push("/keep") },
		{ id: "task", appId: "app-tasks", labelKey: "overview.newTask", icon: WORKSPACE_APP_ICONS.tasks, run: () => router.push("/tasks") },
	] as { id: string; appId: string; labelKey: TranslationKey; icon: string; run: () => void }[]).filter((item) => moduleOn(item.appId));

	const filterPills: { value: KindFilter; labelKey: TranslationKey }[] = [
		{ value: "all", labelKey: "overview.filter.all" },
		{ value: "doc", labelKey: "overview.kind.docPlural" },
		{ value: "sheet", labelKey: "overview.kind.sheetPlural" },
		{ value: "slide", labelKey: "overview.kind.slidePlural" },
		{ value: "form", labelKey: "overview.kind.formPlural" },
		{ value: "starred", labelKey: "overview.filter.starred" },
	];

	return (
		<div className="min-h-dvh bg-canvas text-fg transition-[padding-right] duration-200 motion-reduce:transition-none lg:pr-(--ep-right-rail-width)">
			<AppHeader
				sticky
				icon={WORKSPACE_APP_ICONS.overview}
				title={t("overview.title")}
				href="/overview"
				search={<HeaderPaletteSearch placeholder={t("overview.searchPlaceholder")} />}
				actions={<>
					{newMenuItems.length > 0 && (
						<div className="relative">
							<button
								type="button"
								onClick={() => setNewMenuOpen((v) => !v)}
								aria-haspopup="menu"
								aria-expanded={newMenuOpen}
								className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-400"
							>
								<Plus size={16} /> {t("overview.newMenu")}
							</button>
							{newMenuOpen && (
								<>
									<button
										type="button"
										aria-hidden="true"
										tabIndex={-1}
										onClick={() => setNewMenuOpen(false)}
										className="fixed inset-0 z-30 cursor-default"
									/>
									<div
										id="overview-new-menu"
										role="menu"
										className="ep-popover-in absolute right-0 top-full z-40 mt-2 w-56 max-h-[calc(100dvh-6rem)] overflow-y-auto max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-line bg-surface p-1.5 shadow-xl"
									>
										{newMenuItems.map((item) => (
											<button
												key={item.id}
												type="button"
												role="menuitem"
												disabled={creating !== null}
												onClick={() => {
													setNewMenuOpen(false);
													item.run();
												}}
												className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm text-fg transition-colors hover:bg-surface-muted disabled:opacity-60"
											>
												<img src={item.icon} alt="" className="h-5 w-5 shrink-0" />
												<span className="truncate">{t(item.labelKey)}</span>
											</button>
										))}
									</div>
								</>
							)}
						</div>
					)}
					{moduleOn("app-drive") && (
						<Link
							href="/drive"
							className="hidden whitespace-nowrap rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted sm:inline-flex"
						>
							{t("account.drive")}
						</Link>
					)}
				</>}
			/>

			{actionError && (
				<div role="alert" className="mx-auto mt-4 flex max-w-6xl items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200 sm:mx-6 lg:mx-auto">
					<span>{actionError}</span>
					<button type="button" onClick={() => setActionError(null)} className="shrink-0 font-medium underline">
						{t("overview.dismiss")}
					</button>
				</div>
			)}

			{notice && (
				<div role="status" className="fixed inset-x-4 top-[max(1rem,env(safe-area-inset-top,0px))] z-[500] mx-auto flex max-w-[min(24rem,calc(100vw-2rem))] items-center justify-between gap-4 rounded-xl bg-green-600 px-4 py-3 text-sm font-medium text-white shadow-lg md:inset-x-auto md:left-6 md:top-auto md:bottom-6 md:mx-0">
					<span className="min-w-0 break-words" title={notice.text}>{notice.text}</span>
					<span className="flex shrink-0 items-center gap-3">
						{notice.undo && (
							<button type="button" onClick={() => { notice.undo?.(); setNotice(null); }} className="shrink-0 rounded-md bg-white/20 px-2.5 py-1 font-semibold transition-transform duration-150 hover:bg-white/30 active:scale-[0.97] motion-reduce:transition-none">
								{t("drive.undo")}
							</button>
						)}
						<button type="button" aria-label={t("overview.dismiss")} onClick={() => setNotice(null)} className="shrink-0 rounded-md p-1 transition-transform duration-150 hover:bg-white/20 active:scale-[0.97] motion-reduce:transition-none">
							<X size={15} />
						</button>
					</span>
				</div>
			)}

			{templates.length > 0 && (
				<section aria-label={t("overview.startNew")} className="border-b border-line bg-surface-subtle py-8">
					<div className="mx-auto max-w-6xl px-4 sm:px-6">
						<div
							className="mb-5 flex flex-wrap items-end justify-between gap-2"
							onContextMenu={(event) => {
								if (newMenuItems.length === 0) return;
								event.preventDefault();
								openContextMenu({
									x: event.clientX,
									y: event.clientY,
									label: t("overview.startNew"),
									items: newMenuItems.map((item) => ({
										icon: <img src={item.icon} alt="" className="h-[15px] w-[15px]" />,
										label: t(item.labelKey),
										disabled: creating !== null,
										onSelect: item.run,
									})),
								});
							}}
						>
							<h1 className="text-2xl font-medium tracking-tight sm:text-3xl">{t("overview.startNew")}</h1>
							<span className="text-xs text-fg-muted">{t("overview.autosaveHint")}</span>
						</div>
						<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
							{templates.map((tpl) => {
								const key = `${tpl.kind}-${tpl.templateId ?? "blank"}`;
								return (
									<button
										key={key}
										type="button"
										disabled={creating !== null}
										onClick={() => void createFrom(tpl)}
										className="group flex flex-col text-left transition-transform duration-150 ease-[var(--ep-ease-out)] active:scale-[0.98] disabled:opacity-60"
									>
										<span className="flex h-28 w-full items-center justify-center rounded-2xl border border-line bg-surface transition-[transform,border-color,box-shadow] duration-150 ease-[var(--ep-ease-out)] [@media(hover:hover)]:group-hover:-translate-y-0.5 [@media(hover:hover)]:group-hover:shadow-md sm:h-32">
											<span className="relative">
												<img src={KIND_ICON[tpl.kind]} alt="" className="h-12 w-12" />
												{tpl.templateId === null && (
													<span className="absolute -bottom-1 -right-2 grid h-5 w-5 place-items-center rounded-full border border-line bg-surface text-fg-secondary">
														<Plus size={12} />
													</span>
												)}
											</span>
										</span>
										<span className="mt-2 truncate text-sm font-medium" title={t(tpl.titleKey)}>
											{creating === key ? t("overview.creating") : t(tpl.titleKey)}
										</span>
										<span className="truncate text-xs text-fg-muted" title={t(tpl.subtitleKey)}>{t(tpl.subtitleKey)}</span>
									</button>
								);
							})}
						</div>
					</div>
				</section>
			)}

			<main className="mx-auto max-w-6xl px-4 py-8 max-md:pb-24 sm:px-6">
				<section aria-label={t("overview.recent")}>
					<div
						className="mb-4 flex flex-wrap items-center justify-between gap-3"
						onContextMenu={(event) => {
							// Only the header itself; filter pills/buttons keep theirs.
							if ((event.target as Element).closest("button")) return;
							event.preventDefault();
							openContextMenu({
								x: event.clientX,
								y: event.clientY,
								label: t("overview.recent"),
								items: [
									{ icon: <More01 size={15} />, label: t("overview.viewGrid"), disabled: viewMode === "grid", onSelect: () => setViewMode("grid") },
									{ icon: <List size={15} />, label: t("overview.viewList"), disabled: viewMode === "list", onSelect: () => setViewMode("list") },
									{ separator: true },
									{ icon: <RefreshCw size={15} />, label: t("contextMenu.reload"), onSelect: () => void reload() },
								],
							});
						}}
					>
						<h2 className="text-xl font-medium tracking-tight">{t("overview.recent")}</h2>
						<div className="flex flex-wrap items-center gap-2">
							<div className="flex flex-wrap gap-1.5" role="group" aria-label={t("overview.recent")}>
								{filterPills
									.filter((pill) => pill.value === "all" || pill.value === "starred" || moduleOn(KIND_APP_ID[pill.value]))
									.map((pill) => (
										<button
											key={pill.value}
											type="button"
											onClick={() => setFilter(pill.value)}
											aria-pressed={filter === pill.value}
											className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ${
												filter === pill.value
													? "bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-100"
													: "border border-line bg-surface text-fg-body hover:bg-surface-muted"
											}`}
										>
											{t(pill.labelKey)}
										</button>
									))}
							</div>
							<div className="flex gap-1">
								<button
									type="button"
									onClick={() => setViewMode("grid")}
									aria-label={t("overview.viewGrid")}
									aria-pressed={viewMode === "grid"}
									className={`grid h-9 w-9 place-items-center rounded-full transition-colors ${viewMode === "grid" ? "bg-surface-muted text-fg" : "text-fg-muted hover:bg-surface-muted"}`}
								>
									<span aria-hidden="true" className="grid grid-cols-2 gap-0.5">
										<span className="h-1.5 w-1.5 rounded-[2px] bg-current" />
										<span className="h-1.5 w-1.5 rounded-[2px] bg-current" />
										<span className="h-1.5 w-1.5 rounded-[2px] bg-current" />
										<span className="h-1.5 w-1.5 rounded-[2px] bg-current" />
									</span>
								</button>
								<button
									type="button"
									onClick={() => setViewMode("list")}
									aria-label={t("overview.viewList")}
									aria-pressed={viewMode === "list"}
									className={`grid h-9 w-9 place-items-center rounded-full transition-colors ${viewMode === "list" ? "bg-surface-muted text-fg" : "text-fg-muted hover:bg-surface-muted"}`}
								>
									<List size={17} />
								</button>
							</div>
						</div>
					</div>

					{loading ? (
						<p className="text-sm text-fg-muted">{t("overview.loading")}</p>
					) : loadError ? (
						<div className="rounded-2xl border border-line bg-surface p-10 text-center text-sm text-fg-muted">
							<p>{t("overview.loadFailed")}</p>
							<button
								type="button"
								onClick={() => void reload()}
								className="mt-4 rounded-full bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700"
							>
								{t("overview.retry")}
							</button>
						</div>
					) : filteredItems.length === 0 ? (
						<div className="rounded-2xl border border-dashed border-line bg-surface p-10 text-center text-sm text-fg-muted">
							{t(filter === "starred" ? "overview.emptyStarred" : "overview.emptyRecent")}
						</div>
					) : viewMode === "grid" ? (
						<div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
							{filteredItems.map((item) => (
								<article key={`${item.kind}-${item.id}`} onContextMenu={(event) => openCardMenu(event, item)} className="group relative flex flex-col overflow-hidden rounded-2xl border border-line bg-surface transition-shadow duration-200 [@media(hover:hover)]:hover:shadow-md">
									<Link href={item.url} className="flex flex-1 flex-col">
										<span className="flex h-32 flex-col justify-between bg-surface-subtle p-4">
											<img src={KIND_ICON[item.kind]} alt="" className="h-9 w-9" />
											<span className="line-clamp-2 break-words text-sm font-medium" title={item.title}>{item.title}</span>
											{item.detail && <span className="line-clamp-1 text-xs text-fg-muted" title={item.detail}>{item.detail}</span>}
										</span>
										<span className="flex items-center gap-2.5 px-4 py-3">
											<img src={KIND_ICON[item.kind]} alt="" className="h-6 w-6 shrink-0" />
											<span className="min-w-0 truncate text-xs text-fg-muted" title={new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(item.updatedAt)}>
												{t(KIND_LABEL_KEY[item.kind])} · {relativeDate(item.updatedAt, locale)}
											</span>
										</span>
									</Link>
									<span className="absolute right-2 top-2 flex gap-1">
										{item.starred !== null && (
											<button
												type="button"
												onClick={() => void toggleStar(item)}
												aria-label={t(item.starred ? "overview.unstar" : "overview.star")}
												aria-pressed={item.starred}
												className={`grid h-8 w-8 place-items-center rounded-full bg-surface/90 shadow-xs transition-[color,background-color,transform] duration-150 hover:bg-surface active:scale-[0.97] motion-reduce:transition-none ${item.starred ? "text-amber-500" : "text-fg-muted"}`}
											>
												<Star size={15} weight={item.starred ? "fill" : "regular"} />
											</button>
										)}
										<button
											type="button"
											onClick={(event) => openCardMenu(event, item)}
											aria-label={t("overview.cardActions", { title: item.title })}
											aria-haspopup="menu"
											className="grid h-8 w-8 place-items-center rounded-full bg-surface/90 text-fg-muted shadow-xs transition-[color,background-color,transform] duration-150 hover:bg-surface active:scale-[0.97] motion-reduce:transition-none"
										>
											<MoreVertical size={15} />
										</button>
									</span>
								</article>
							))}
						</div>
					) : (
						<div className="overflow-hidden rounded-2xl border border-line bg-surface">
							{filteredItems.map((item, index) => (
								<div key={`${item.kind}-${item.id}`} onContextMenu={(event) => openCardMenu(event, item)} className={`flex items-center gap-3 px-4 py-3 transition-colors duration-150 hover:bg-surface-subtle ${index > 0 ? "border-t border-line" : ""}`}>
									<Link href={item.url} className="flex min-w-0 flex-1 items-center gap-3">
										<img src={KIND_ICON[item.kind]} alt="" className="h-6 w-6 shrink-0" />
										<span className="min-w-0 flex-1 truncate text-sm font-medium" title={item.title}>{item.title}</span>
										<span className="hidden shrink-0 rounded-full bg-surface-muted px-2.5 py-0.5 text-xs text-fg-secondary sm:inline">
											{t(KIND_LABEL_KEY[item.kind])}
										</span>
										<span className="shrink-0 text-xs text-fg-muted" title={new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(item.updatedAt)}>
											{relativeDate(item.updatedAt, locale)}
										</span>
									</Link>
									{item.starred !== null && (
										<button
											type="button"
											onClick={() => void toggleStar(item)}
											aria-label={t(item.starred ? "overview.unstar" : "overview.star")}
											aria-pressed={item.starred}
											className={`grid h-8 w-8 shrink-0 place-items-center rounded-full transition-[color,background-color,transform] duration-150 hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none ${item.starred ? "text-amber-500" : "text-fg-muted"}`}
										>
											<Star size={15} weight={item.starred ? "fill" : "regular"} />
										</button>
									)}
									<button
										type="button"
										onClick={(event) => openCardMenu(event, item)}
										aria-label={t("overview.cardActions", { title: item.title })}
										aria-haspopup="menu"
										className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-fg-muted transition-[color,background-color,transform] duration-150 hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none"
									>
										<MoreVertical size={15} />
									</button>
								</div>
							))}
						</div>
					)}

					{!loading && filesHasMore && filter === "all" && (
						<p className="mt-3 text-xs text-fg-muted">{t("overview.showingLatest", { count: RECENT_LIMIT })}</p>
					)}
				</section>

				{moduleOn("app-drive") && (
					<Link
						href="/drive/pdf-tools"
						className="mt-10 flex items-center gap-4 rounded-2xl border border-line bg-surface p-5 transition-shadow duration-200 [@media(hover:hover)]:hover:shadow-md"
					>
						<img src={WORKSPACE_APP_ICONS.pdfcraft} alt="" className="h-10 w-10 shrink-0" />
						<span className="min-w-0 flex-1">
							<span className="block font-semibold">{t("pdfTools.overviewCard")}</span>
							<span className="block truncate text-sm text-fg-muted">{t("pdfTools.overviewCardDesc")}</span>
						</span>
						<ArrowRight size={18} className="shrink-0 text-fg-muted" />
					</Link>
				)}

				{(showKeep || showTasks) && (
					<div className={`mt-10 grid gap-4 ${showKeep && showTasks ? "lg:grid-cols-2" : ""}`}>
						{showKeep && (
							<section aria-label={t("overview.keepNotes")} className="rounded-2xl border border-line bg-surface p-5">
								<div className="mb-4 flex items-center justify-between gap-3">
									<h3 className="flex items-center gap-2 font-semibold">
										<img src={WORKSPACE_APP_ICONS.keep} alt="" className="h-6 w-6" />
										{t("overview.keepNotes")}
									</h3>
									<Link href="/keep" className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium transition-colors hover:bg-surface-muted">
										{t("overview.openKeep")} <ArrowRight size={14} />
									</Link>
								</div>
								{notes.length === 0 ? (
									<p className="text-sm text-fg-muted">{t("overview.keepEmpty")}</p>
								) : (
									<div className="flex flex-col gap-2">
										{notes.slice(0, 3).map((note) => (
											<Link
												key={note.id}
												href="/keep"
												className={`block min-w-0 rounded-xl border px-3.5 py-2.5 transition-shadow [@media(hover:hover)]:hover:shadow-sm ${KEEP_COLOR_STYLES[note.color] ?? KEEP_COLOR_STYLES.default}`}
											>
												<span className="block truncate text-sm font-semibold" title={note.title || t("overview.untitledNote")}>{note.title || t("overview.untitledNote")}</span>
												{note.content && <span className="block truncate text-xs text-fg-secondary" title={note.content}>{note.content}</span>}
											</Link>
										))}
									</div>
								)}
							</section>
						)}

						{showTasks && (
							<section aria-label={t("overview.upcomingTasks")} className="rounded-2xl border border-line bg-surface p-5">
								<div className="mb-4 flex items-center justify-between gap-3">
									<h3 className="flex items-center gap-2 font-semibold">
										<img src={WORKSPACE_APP_ICONS.tasks} alt="" className="h-6 w-6" />
										{t("overview.upcomingTasks")}
									</h3>
									<Link href="/tasks" className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium transition-colors hover:bg-surface-muted">
										{t("overview.openTasks")} <ArrowRight size={14} />
									</Link>
								</div>
								{upcomingTasks.length === 0 ? (
									<p className="text-sm text-fg-muted">{t("overview.tasksDone")}</p>
								) : (
									<div className="flex flex-col gap-2">
										{upcomingTasks.map((task) => {
											const due = task.dueDate ? dueLabel(task.dueDate, locale) : null;
											return (
												<Link
													key={task.id}
													href="/tasks"
													className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface-subtle px-3.5 py-2.5 transition-colors hover:bg-surface-muted"
												>
													<span className="flex min-w-0 items-center gap-2">
														<span className="truncate text-sm font-medium" title={task.title}>{task.title}</span>
														{task.starred && <Star size={13} weight="fill" className="shrink-0 text-amber-500" />}
													</span>
													{due && (
														<span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${due.overdue ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200" : "bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-100"}`}>
															{due.label}
														</span>
													)}
												</Link>
											);
										})}
									</div>
								)}
							</section>
						)}
					</div>
				)}
			</main>

			<Dialog open={!!renaming} onOpenChange={(open) => { if (!open) setRenaming(null); }}>
				<DialogContent>
					<DialogHeader><DialogTitle className="truncate pr-6" title={renaming?.item.title}>{t("drive.renameTitle")}</DialogTitle></DialogHeader>
					<form onSubmit={(event) => void submitRename(event)} className="space-y-5">
						<Input
							autoFocus
							value={renaming?.value ?? ""}
							onChange={(event) => setRenaming((current) => (current ? { ...current, value: event.target.value } : current))}
							onFocus={(event) => event.currentTarget.select()}
							aria-label={t("overview.fileName")}
							maxLength={200}
						/>
						<div className="flex justify-end gap-2">
							<Button type="button" variant="ghost" onClick={() => setRenaming(null)}>{t("common.cancel")}</Button>
							<Button type="submit" disabled={!renaming?.value.trim() || renaming.busy}>{t("common.save")}</Button>
						</div>
					</form>
				</DialogContent>
			</Dialog>

			{sharing && (
				<OverviewShareDialog
					item={sharing}
					onClose={() => setSharing(null)}
					onNotice={(text) => setNotice({ text })}
					onError={() => setActionError(t("drive.actionFailed"))}
				/>
			)}
		</div>
	);
}

type ShareEntry = { id: string; name: string; email: string; role: "view" | "comment" | "edit" };

/** Sharing for a Drive-backed card, through the same shares API as the Drive page. */
function OverviewShareDialog({ item, onClose, onNotice, onError }: { item: RecentItem; onClose: () => void; onNotice: (text: string) => void; onError: () => void }) {
	const { t } = useLanguage();
	const [shares, setShares] = useState<ShareEntry[]>([]);
	const [linkToken, setLinkToken] = useState<string | null>(null);
	const [email, setEmail] = useState("");
	const [role, setRole] = useState<ShareEntry["role"]>("view");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		let active = true;
		void authFetch(`/api/drive/items/${encodeURIComponent(item.id)}/shares`).then(async (response) => {
			if (!response.ok) { if (active) onError(); return; }
			const data = (await response.json()) as { shares: ShareEntry[]; linkToken: string | null };
			if (!active) return;
			setShares(data.shares);
			setLinkToken(data.linkToken);
		}).catch(() => { if (active) onError(); });
		return () => { active = false; };
		// onError is a fresh closure each render; the fetch is per item only.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [item.id]);

	async function request(input: string, init: RequestInit) {
		setBusy(true);
		try {
			const response = await authFetch(input, init);
			const data = (await response.json().catch(() => ({}))) as { shares?: ShareEntry[]; linkToken?: string | null };
			if (!response.ok) { onError(); return null; }
			return data;
		} catch {
			onError();
			return null;
		} finally {
			setBusy(false);
		}
	}

	async function addPerson(event: React.FormEvent) {
		event.preventDefault();
		if (!email.trim()) return;
		const data = await request(`/api/drive/items/${encodeURIComponent(item.id)}/shares`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: email.trim(), role }),
		});
		if (data?.shares) { setShares(data.shares); setEmail(""); }
	}

	async function removePerson(shareId: string) {
		const data = await request(`/api/drive/items/${encodeURIComponent(item.id)}/shares?shareId=${encodeURIComponent(shareId)}`, { method: "DELETE" });
		if (data?.shares) setShares(data.shares);
	}

	async function toggleLink() {
		const data = await request(`/api/drive/items/${encodeURIComponent(item.id)}/link`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ enabled: !linkToken }),
		});
		if (data) setLinkToken(data.linkToken ?? null);
	}

	const linkUrl = linkToken ? `${window.location.origin}/d/${linkToken}` : "";

	return (
		<Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
			<DialogContent className="max-h-[calc(100dvh-4rem)] overflow-y-auto">
				<DialogHeader><DialogTitle className="truncate pr-6" title={item.title}>{t("drive.shareTitle", { name: item.title })}</DialogTitle></DialogHeader>
				<form onSubmit={(event) => void addPerson(event)} className="flex flex-wrap gap-2">
					<Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder={t("drive.shareEmail")} aria-label={t("drive.shareEmail")} className="min-w-0 flex-1" />
					<Select value={role} onChange={(event) => setRole(event.target.value as ShareEntry["role"])} className="h-10 shrink-0 text-sm" aria-label={t("drive.peopleWithAccess")}>
						<option value="view">{t("drive.canView")}</option>
						<option value="comment">{t("drive.canComment")}</option>
						<option value="edit">{t("drive.canEdit")}</option>
					</Select>
					<Button type="submit" disabled={busy || !email.trim()}>{t("drive.shareAdd")}</Button>
				</form>
				<h3 className="mb-2 mt-6 text-sm font-medium">{t("drive.peopleWithAccess")}</h3>
				{shares.length === 0 ? <p className="text-sm text-fg-muted">{t("drive.noPeople")}</p> : (
					<ul className="space-y-1">
						{shares.map((share) => (
							<li key={share.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-muted">
								<span className="min-w-0 flex-1">
									<span className="block truncate" title={share.name}>{share.name}</span>
									<span className="block truncate text-xs text-fg-muted" title={share.email}>{share.email}</span>
								</span>
								<span className="shrink-0 text-xs text-fg-muted">{t(share.role === "edit" ? "drive.canEdit" : share.role === "comment" ? "drive.canComment" : "drive.canView")}</span>
								<button type="button" onClick={() => void removePerson(share.id)} disabled={busy} aria-label={t("drive.remove")} className="rounded-full p-1 text-fg-muted transition-[background-color,transform] duration-150 hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none"><X size={14} /></button>
							</li>
						))}
					</ul>
				)}
				<h3 className="mb-2 mt-6 text-sm font-medium">{t("drive.generalAccess")}</h3>
				<div className="flex items-center gap-3 rounded-lg border border-line p-3 text-sm">
					<Link2 size={18} className="shrink-0 text-fg-muted" />
					<span className="min-w-0 flex-1">{linkToken ? t("drive.linkOn") : t("drive.linkOff")}</span>
					<Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void toggleLink()}>{linkToken ? t("drive.linkDisable") : t("drive.linkEnable")}</Button>
				</div>
				{linkToken && (
					<div className="mt-2 flex gap-2">
						<Input readOnly value={linkUrl} onFocus={(event) => event.currentTarget.select()} aria-label={t("drive.copyLink")} className="min-w-0 flex-1" />
						<Button type="button" variant="outline" onClick={() => { void navigator.clipboard.writeText(linkUrl).then(() => onNotice(t("drive.linkCopied"))).catch(onError); }}><Copy size={16} />{t("drive.copyLink")}</Button>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
