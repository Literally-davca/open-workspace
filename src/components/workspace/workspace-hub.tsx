"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { Checkbox } from "@/design-system";
import { useHideTemplates } from "@/hooks/use-hide-templates";
import { WORKSPACE_APP_ICONS, WORKSPACE_KIND_FORMAT_ICON } from "@/lib/apps/workspace-icons";
import { authFetch, AUTH_SESSION_CHANGED_EVENT } from "@/lib/auth/client";
import { consumeEditorFlash, type EditorFlash } from "@/components/workspace/editor-trash";
import type { TranslationKey } from "@/lib/i18n/types";
import type { WorkspaceFileKind } from "@/lib/workspace/files";

type HubFile = {
	id: string;
	name: string;
	kind: WorkspaceFileKind;
	size: number;
	url: string;
	updatedAt: string;
};

type HubTemplate = {
	id: string;
	kind: WorkspaceFileKind;
	name: string;
	description: string;
	category?: string;
	builtin: boolean;
	isShared?: boolean;
	isMine?: boolean;
	canDelete: boolean;
	preview?: string[];
};

type TemplateFilter = "all" | "builtin" | "mine" | "shared";

/**
 * Templates per kind from the last hub visit this page session: coming
 * back to a hub renders them immediately and refreshes behind the scenes
 * instead of the row popping in after the fetch.
 */
const hubTemplateCache = new Map<WorkspaceFileKind, HubTemplate[]>();

/** Same stale-while-revalidate cache for the recent-files list. */
const hubFileCache = new Map<WorkspaceFileKind, HubFile[]>();

/**
 * Warm the editor chunk for this kind. A newly created file's URL is unknown
 * until the POST returns, so Next cannot prefetch the editor route; without
 * this the navigation waited for the whole editor bundle (TipTap ~0.9 MB,
 * Univer ~5.7 MB) after the URL had already changed. Starting the import on
 * hover/focus of a create card — and at click, in parallel with the POST —
 * makes the editor render as soon as the route commits.
 */
const editorChunkWarmers: Record<WorkspaceFileKind, () => Promise<unknown>> = {
	doc: () => import("@/components/workspace/docs-editor"),
	sheet: () =>
		Promise.all([
			import("@/components/workspace/sheets-editor"),
			import("@univerjs/presets"),
			import("@univerjs/preset-sheets-core"),
		]),
	slide: () => import("@/components/workspace/slides-editor"),
};
const warmedKinds = new Set<WorkspaceFileKind>();

// Cached lists belong to the signed-in account; drop them on account switch.
if (typeof window !== "undefined") {
	window.addEventListener(AUTH_SESSION_CHANGED_EVENT, () => {
		hubFileCache.clear();
		hubTemplateCache.clear();
	});
}
function warmEditorChunk(kind: WorkspaceFileKind) {
	if (warmedKinds.has(kind)) return;
	warmedKinds.add(kind);
	void editorChunkWarmers[kind]().catch(() => warmedKinds.delete(kind));
}

const CONFIG: Record<
	WorkspaceFileKind,
	{
		title: string;
		home: string;
		icon: string;
		formatIcon: string;
		blankLabelKey: "workspace.hub.blankDoc" | "workspace.hub.blankSheet" | "workspace.hub.blankSlide";
		recentHeadingKey: "workspace.hub.recentDocs" | "workspace.hub.recentSheets" | "workspace.hub.recentSlides";
		emptyRecentKey: "workspace.hub.emptyDocs" | "workspace.hub.emptySheets" | "workspace.hub.emptySlides";
		startKey: "workspace.hub.startDoc" | "workspace.hub.startSheet" | "workspace.hub.startSlide";
		accent: string;
	}
> = {
	doc: {
		title: "OpenDocs",
		home: "/docs",
		icon: WORKSPACE_APP_ICONS.docs,
		formatIcon: WORKSPACE_KIND_FORMAT_ICON.doc,
		blankLabelKey: "workspace.hub.blankDoc",
		recentHeadingKey: "workspace.hub.recentDocs",
		emptyRecentKey: "workspace.hub.emptyDocs",
		startKey: "workspace.hub.startDoc",
		accent: "text-blue-600",
	},
	sheet: {
		title: "OpenSheets",
		home: "/sheets",
		icon: WORKSPACE_APP_ICONS.sheets,
		formatIcon: WORKSPACE_KIND_FORMAT_ICON.sheet,
		blankLabelKey: "workspace.hub.blankSheet",
		recentHeadingKey: "workspace.hub.recentSheets",
		emptyRecentKey: "workspace.hub.emptySheets",
		startKey: "workspace.hub.startSheet",
		accent: "text-emerald-600",
	},
	slide: {
		title: "OpenSlides",
		home: "/slides",
		icon: WORKSPACE_APP_ICONS.slides,
		formatIcon: WORKSPACE_KIND_FORMAT_ICON.slide,
		blankLabelKey: "workspace.hub.blankSlide",
		recentHeadingKey: "workspace.hub.recentSlides",
		emptyRecentKey: "workspace.hub.emptySlides",
		startKey: "workspace.hub.startSlide",
		accent: "text-amber-600",
	},
};

/** Display names for the built-in templates seeded by the API (ids from BUILTIN_TEMPLATES). */
const BUILTIN_TEMPLATE_KEYS: Record<string, { name: TranslationKey; description: TranslationKey }> = {
	"tpl-doc-meeting": { name: "workspace.template.meetingNotes.name", description: "workspace.template.meetingNotes.description" },
	"tpl-doc-proposal": { name: "workspace.template.projectProposal.name", description: "workspace.template.projectProposal.description" },
	"tpl-sheet-budget": { name: "workspace.template.monthlyBudget.name", description: "workspace.template.monthlyBudget.description" },
	"tpl-sheet-tracker": { name: "workspace.template.projectTracker.name", description: "workspace.template.projectTracker.description" },
	"tpl-slide-pitch": { name: "workspace.template.pitchDeck.name", description: "workspace.template.pitchDeck.description" },
	"tpl-slide-update": { name: "workspace.template.teamStatus.name", description: "workspace.template.teamStatus.description" },
	"tpl-doc-letter": { name: "workspace.template.formalLetter.name", description: "workspace.template.formalLetter.description" },
	"tpl-doc-cv": { name: "workspace.template.cv.name", description: "workspace.template.cv.description" },
	"tpl-sheet-invoice": { name: "workspace.template.invoice.name", description: "workspace.template.invoice.description" },
	"tpl-sheet-attendance": { name: "workspace.template.attendance.name", description: "workspace.template.attendance.description" },
	"tpl-slide-school": { name: "workspace.template.schoolPresentation.name", description: "workspace.template.schoolPresentation.description" },
};

const CATEGORY_KEYS: Record<string, TranslationKey> = {
	work: "workspace.templateCategory.work",
	personal: "workspace.templateCategory.personal",
	finance: "workspace.templateCategory.finance",
	education: "workspace.templateCategory.education",
	custom: "workspace.templateCategory.custom",
};

export function WorkspaceHub({ kind }: { kind: WorkspaceFileKind }) {
	const { t, locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const { hidden: templatesHidden, setHidden: setTemplatesHidden } = useHideTemplates();
	const cfg = CONFIG[kind];
	const router = useRouter();
	const [files, setFiles] = useState<HubFile[]>(() => hubFileCache.get(kind) ?? []);
	const [templates, setTemplates] = useState<HubTemplate[]>(() => hubTemplateCache.get(kind) ?? []);
	const [loading, setLoading] = useState(() => !hubFileCache.has(kind));
	const [creating, setCreating] = useState<string | null>(null);
	const [showTemplateModal, setShowTemplateModal] = useState(false);
	const [tplName, setTplName] = useState("");
	const [tplDesc, setTplDesc] = useState("");
	const [tplContent, setTplContent] = useState("");
	const [savingTpl, setSavingTpl] = useState(false);
	const [tplShared, setTplShared] = useState(false);
	const [tplQuery, setTplQuery] = useState("");
	const [tplFilter, setTplFilter] = useState<TemplateFilter>("all");
	const [managing, setManaging] = useState<HubTemplate | null>(null);
	const [manageName, setManageName] = useState("");
	const [manageDesc, setManageDesc] = useState("");
	const [manageShared, setManageShared] = useState(false);
	const [manageBusy, setManageBusy] = useState(false);
	const [flash, setFlash] = useState<EditorFlash | null>(null);

	const reload = useCallback(async () => {
		// Files and templates load independently: the recent list used to wait
		// for the (heavier) templates endpoint before rendering anything.
		if (!hubFileCache.has(kind)) setLoading(true);
		const filesDone = authFetch(`/api/workspace/files?kind=${kind}`)
			.then(async (res) => {
				if (!res.ok) return;
				const d = (await res.json()) as { files?: HubFile[] };
				hubFileCache.set(kind, d.files ?? []);
				setFiles(d.files ?? []);
			})
			.catch(() => undefined)
			.finally(() => setLoading(false));
		const templatesDone = authFetch(`/api/workspace/templates?kind=${kind}`)
			.then(async (res) => {
				if (!res.ok) return;
				const d = (await res.json()) as { templates?: HubTemplate[] };
				hubTemplateCache.set(kind, d.templates ?? []);
				setTemplates(d.templates ?? []);
			})
			.catch(() => undefined);
		await Promise.all([filesDone, templatesDone]);
	}, [kind]);

	useEffect(() => {
		void reload();
	}, [reload]);

	// Toast carried over from an editor's "Move to trash" (with Undo).
	useEffect(() => {
		const next = consumeEditorFlash();
		if (!next) return;
		setFlash(next);
		const timer = setTimeout(() => setFlash(null), 6000); // Undo toast: same 6s as AppToaster/overview
		return () => clearTimeout(timer);
	}, []);

	async function createFrom(templateId?: string) {
		if (creating) return;
		warmEditorChunk(kind);
		setCreating(templateId ?? "blank");
		try {
			const res = await authFetch("/api/workspace/files", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ kind, templateId }),
			});
			const data = (await res.json().catch(() => ({}))) as { file?: { url: string } };
			if (res.ok && data.file?.url) {
				// Keep the creating state until the editor replaces this page;
				// clearing it here made the hub look idle while navigation ran.
				router.push(data.file.url);
				return;
			}
		} catch {
			// Creation failed; fall through to clear the creating state.
		}
		setCreating(null);
	}

	async function createCustomTemplate(e: React.FormEvent) {
		e.preventDefault();
		if (!tplName.trim() || savingTpl) return;
		setSavingTpl(true);
		try {
			const content =
				kind === "doc"
					? tplContent.trim() || `<h1>${tplName.trim()}</h1><p></p>`
					: tplContent.trim();
			const res = await authFetch("/api/workspace/templates", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					kind,
					name: tplName.trim(),
					description: tplDesc.trim(),
					content,
					isShared: tplShared,
				}),
			});
			if (res.ok) {
				setShowTemplateModal(false);
				setTplName("");
				setTplDesc("");
				setTplContent("");
				setTplShared(false);
				await reload();
			}
		} finally {
			setSavingTpl(false);
		}
	}

	async function deleteTemplate(id: string) {
		await authFetch(`/api/workspace/templates/${encodeURIComponent(id)}`, { method: "DELETE" });
		setManaging(null);
		await reload();
	}

	function openManage(tpl: HubTemplate) {
		setManaging(tpl);
		setManageName(tpl.name);
		setManageDesc(tpl.description);
		setManageShared(Boolean(tpl.isShared));
	}

	async function saveManage(e: React.FormEvent) {
		e.preventDefault();
		if (!managing || manageBusy || !manageName.trim()) return;
		setManageBusy(true);
		try {
			const res = await authFetch(`/api/workspace/templates/${encodeURIComponent(managing.id)}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name: manageName.trim(), description: manageDesc.trim(), isShared: manageShared }),
			});
			if (res.ok) {
				setManaging(null);
				await reload();
			}
		} finally {
			setManageBusy(false);
		}
	}

	const visibleTemplates = templatesHidden ? [] : templates.filter((tpl) => {
		if (tplFilter === "builtin" && !tpl.builtin) return false;
		if (tplFilter === "mine" && !tpl.isMine) return false;
		if (tplFilter === "shared" && !tpl.isShared) return false;
		const q = tplQuery.trim().toLowerCase();
		if (!q) return true;
		const keys = tpl.builtin ? BUILTIN_TEMPLATE_KEYS[tpl.id] : undefined;
		const haystack = `${keys ? t(keys.name) : tpl.name} ${keys ? t(keys.description) : tpl.description}`.toLowerCase();
		return haystack.includes(q);
	});

	return (
		<div className="min-h-dvh bg-canvas text-fg transition-[padding-right] duration-200 motion-reduce:transition-none lg:pr-(--ep-right-rail-width)">
			<AppHeader
				sticky
				icon={cfg.icon}
				title={cfg.title}
				href={cfg.home}
				search={<HeaderPaletteSearch />}
				actions={(
					<Link
						href="/drive"
						className="hidden whitespace-nowrap rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted sm:inline-flex"
					>
						{t("drive.title")}
					</Link>
				)}
			/>

			<section className="border-b border-line bg-surface-subtle py-6">
				<div className="mx-auto max-w-5xl px-4 sm:px-6">
					<div className="mb-4 flex items-center justify-between">
						<h2 className="text-sm font-medium text-neutral-700">{t(cfg.startKey)}</h2>
						{templatesHidden ? (
							<button
								type="button"
								onClick={() => void setTemplatesHidden(false)}
								className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
							>
								{isCs ? "Zobrazit šablony" : "Show templates"}
							</button>
						) : (
						<button
							type="button"
							onClick={() => setShowTemplateModal(true)}
							className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-neutral-50 active:scale-[0.97]"
						>
							<Plus size={14} />
							{t("workspace.hub.createTemplate")}
						</button>
						)}
					</div>

					{!templatesHidden && (
					<div className="mb-4 flex flex-wrap items-center gap-2">
						<input
							value={tplQuery}
							onChange={(e) => setTplQuery(e.target.value)}
							placeholder={t("workspace.hub.templateSearchPlaceholder")}
							aria-label={t("workspace.hub.templateSearchPlaceholder")}
							className="w-56 rounded-full border border-neutral-300 bg-white px-3.5 py-1.5 text-xs text-neutral-800 outline-none transition-[border-color] duration-150 focus:border-blue-500"
						/>
						{(
							[
								["all", "workspace.hub.templateFilterAll"],
								["builtin", "workspace.hub.templateFilterBuiltin"],
								["mine", "workspace.hub.templateFilterMine"],
								["shared", "workspace.hub.templateFilterShared"],
							] as [TemplateFilter, TranslationKey][]
						).map(([value, labelKey]) => (
							<button
								key={value}
								type="button"
								onClick={() => setTplFilter(value)}
								aria-pressed={tplFilter === value}
								className={`whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-[transform,background-color,border-color] duration-150 ease-[var(--ep-ease-out)] active:scale-[0.97] ${tplFilter === value ? "border-blue-600 bg-blue-600 text-white" : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"}`}
							>
								{t(labelKey)}
							</button>
						))}
						<button
							type="button"
							onClick={() => void setTemplatesHidden(true)}
							className="ml-auto rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
						>
							{isCs ? "Skrýt šablony" : "Hide templates"}
						</button>
					</div>
					)}

					<div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5">
						<button
							type="button"
							disabled={!!creating}
							onPointerEnter={() => warmEditorChunk(kind)}
							onFocus={() => warmEditorChunk(kind)}
							onClick={() => void createFrom(undefined)}
							className="group flex flex-col text-left active:scale-[0.98] transition-transform duration-150 ease-[var(--ep-ease-out)]"
						>
							<div className="flex h-36 w-full items-center justify-center rounded-xl border border-neutral-200 bg-white transition-[transform,border-color,box-shadow] duration-150 ease-[var(--ep-ease-out)] [@media(hover:hover)]:group-hover:-translate-y-0.5 [@media(hover:hover)]:group-hover:border-blue-500 [@media(hover:hover)]:group-hover:shadow-md">
								<Plus size={36} className={cfg.accent} />
							</div>
							<span className="mt-2 text-sm font-medium text-neutral-800">{creating === "blank" ? t("workspace.creating") : t(cfg.blankLabelKey)}</span>
						</button>

						{!templatesHidden && loading && templates.length === 0 &&
							[0, 1, 2, 3].map((i) => (
								<div key={`skeleton-${i}`} aria-hidden="true" className="flex animate-pulse flex-col motion-reduce:animate-none">
									<div className="flex h-36 w-full flex-col gap-2 rounded-xl border border-neutral-200 bg-white p-3">
										<div className="h-6 w-6 rounded bg-neutral-100" />
										<div className="h-2 w-3/4 rounded bg-neutral-100" />
										<div className="h-2 w-full rounded bg-neutral-100" />
										<div className="h-2 w-5/6 rounded bg-neutral-100" />
									</div>
									<div className="mt-2 h-4 w-2/3 rounded bg-neutral-200/70" />
								</div>
							))}
						{visibleTemplates.map((tpl) => (
							<div key={tpl.id} className="group relative flex flex-col">
								<button
									type="button"
									disabled={!!creating}
									onPointerEnter={() => warmEditorChunk(kind)}
									onFocus={() => warmEditorChunk(kind)}
									onClick={() => void createFrom(tpl.id)}
									className="flex flex-col text-left active:scale-[0.98] transition-transform duration-150 ease-[var(--ep-ease-out)]"
								>
									<div className="flex h-36 w-full flex-col justify-between overflow-hidden rounded-xl border border-neutral-200 bg-white p-3 transition-[transform,border-color,box-shadow] duration-150 ease-[var(--ep-ease-out)] [@media(hover:hover)]:group-hover:-translate-y-0.5 [@media(hover:hover)]:group-hover:border-blue-500 [@media(hover:hover)]:group-hover:shadow-md">
										<div className="flex items-center justify-between gap-2">
											<img src={cfg.icon} alt="" className="h-6 w-6 opacity-90" />
											<span className="h-1.5 w-10 rounded-full bg-neutral-200" />
										</div>
										{tpl.preview && tpl.preview.length > 0 ? (
										<div className="my-1 min-h-0 flex-1 space-y-0.5 overflow-hidden" aria-hidden="true">
											{tpl.preview.slice(0, 5).map((line, i) => (
												<p key={i} className={`truncate text-[10px] leading-tight ${i === 0 ? "font-semibold text-neutral-700" : "text-neutral-500"}`}>
													{line}
												</p>
											))}
										</div>
									) : kind === "sheet" ? (
											<div className="my-1 grid grid-cols-3 gap-1 opacity-70" aria-hidden="true">
												<span className="h-2.5 rounded-xs bg-emerald-100" />
												<span className="h-2.5 rounded-xs bg-emerald-100" />
												<span className="h-2.5 rounded-xs bg-emerald-100" />
												<span className="h-2 rounded-xs bg-neutral-100" />
												<span className="h-2 rounded-xs bg-neutral-100" />
												<span className="h-2 rounded-xs bg-neutral-100" />
											</div>
										) : kind === "slide" ? (
											<div className="my-1 rounded-md border border-amber-200/70 bg-amber-50/50 p-1.5" aria-hidden="true">
												<span className="block h-2 w-2/3 rounded-xs bg-amber-300/70" />
												<span className="mt-1 block h-1.5 w-1/2 rounded-xs bg-neutral-200" />
											</div>
										) : (
											<div className="my-1 space-y-1 opacity-75" aria-hidden="true">
												<span className="block h-2 w-3/4 rounded-xs bg-blue-100" />
												<span className="block h-1.5 w-full rounded-xs bg-neutral-100" />
												<span className="block h-1.5 w-5/6 rounded-xs bg-neutral-100" />
											</div>
										)}
										<p className="line-clamp-2 text-[11px] text-neutral-500">{tpl.builtin && BUILTIN_TEMPLATE_KEYS[tpl.id] ? t(BUILTIN_TEMPLATE_KEYS[tpl.id]!.description) : tpl.description || t("workspace.hub.customTemplate")}</p>
									</div>
									<span className="mt-2 truncate text-sm font-medium text-neutral-800">
										{creating === tpl.id ? t("workspace.creating") : tpl.builtin && BUILTIN_TEMPLATE_KEYS[tpl.id] ? t(BUILTIN_TEMPLATE_KEYS[tpl.id]!.name) : tpl.name}
									</span>
									<span className="text-[11px] text-neutral-500">
									{tpl.builtin ? t("workspace.hub.builtinTemplate") : t("workspace.hub.customTemplate")}
									{tpl.category && CATEGORY_KEYS[tpl.category] ? ` · ${t(CATEGORY_KEYS[tpl.category]!)}` : ""}
									{tpl.isShared ? ` · ${t("workspace.hub.templateSharedBadge")}` : tpl.isMine ? ` · ${t("workspace.hub.templateMineBadge")}` : ""}
								</span>
								</button>
								{tpl.canDelete && (
									<button
										type="button"
										onClick={() => openManage(tpl)}
										title={t("workspace.hub.editTemplate")}
										aria-label={t("workspace.hub.editTemplate")}
										className="absolute right-10 top-2 rounded-full bg-white/90 p-1.5 text-neutral-400 opacity-100 shadow-xs transition-opacity hover:text-blue-600 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
									>
										<Pencil size={13} />
									</button>
								)}
								{tpl.canDelete && (
									<button
										type="button"
										onClick={() => void deleteTemplate(tpl.id)}
										title={t("workspace.hub.deleteTemplate")}
										aria-label={t("workspace.hub.deleteTemplateNamed", { name: tpl.name })}
										className="absolute right-2 top-2 rounded-full bg-white/90 p-1.5 text-neutral-400 opacity-100 shadow-xs transition-opacity hover:text-red-600 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
									>
										<Trash2 size={13} />
									</button>
								)}
							</div>
						))}
					</div>
					{visibleTemplates.length === 0 && (tplQuery.trim() || tplFilter !== "all") && (
						<p className="mt-4 text-sm text-neutral-500">{t("workspace.hub.noTemplatesFound")}</p>
					)}
				</div>
			</section>

			<main className="mx-auto max-w-5xl px-4 py-8 max-md:pb-24 sm:px-6">
				<h2 className="mb-4 text-sm font-semibold text-neutral-700">{t(cfg.recentHeadingKey)}</h2>
				{loading ? (
					<p className="text-sm text-neutral-500">{t("workspace.hub.loadingRecent")}</p>
				) : files.length === 0 ? (
					<div className="rounded-xl border border-dashed border-neutral-300 bg-white p-10 text-center text-sm text-neutral-500">
						{t(cfg.emptyRecentKey)}
					</div>
				) : (
					<div className="overflow-hidden rounded-xl border border-neutral-200 bg-white">
						{files.map((file, idx) => (
							<Link
								key={file.id}
								href={file.url}
								className={`flex items-center justify-between gap-4 px-4 py-3 text-sm transition-colors hover:bg-blue-50/60 ${idx > 0 ? "border-t border-neutral-100" : ""}`}
							>
								<div className="flex min-w-0 items-center gap-3">
									<img src={cfg.formatIcon} alt="" className="h-6 w-6 shrink-0" />
									<span className="truncate font-medium text-neutral-800">{file.name.replace(/\.(opendocs|opensheets|openslides|epdoc|epsheet)$/i, "")}</span>
								</div>
								<span className="shrink-0 text-xs text-neutral-500">
									{new Date(file.updatedAt).toLocaleString(locale)}
								</span>
							</Link>
						))}
					</div>
				)}
			</main>

			{flash && (
				<div
					role="status"
					className="fixed inset-x-4 top-[max(1rem,env(safe-area-inset-top,0px))] z-50 mx-auto flex max-w-[min(24rem,calc(100vw-2rem))] items-center gap-4 rounded-xl bg-neutral-900 px-4 py-3 text-sm font-medium text-white shadow-lg dark:bg-neutral-100 dark:text-neutral-900 md:inset-x-auto md:left-6 md:top-auto md:bottom-[max(1.5rem,env(safe-area-inset-bottom,0px))] md:mx-0"
				>
					<span className="min-w-0 break-words">{flash.text}</span>
					<button
						type="button"
						onClick={() => {
							const fileId = flash.fileId;
							setFlash(null);
							void authFetch(`/api/drive/items/${encodeURIComponent(fileId)}`, {
								method: "PATCH",
								headers: { "Content-Type": "application/json" },
								body: JSON.stringify({ trashed: false }),
							}).then((res) => { if (res.ok) void reload(); });
						}}
						className="shrink-0 font-semibold text-amber-300 transition-transform duration-150 active:scale-[0.97] motion-reduce:transition-none dark:text-amber-700"
					>
						{t("drive.undo")}
					</button>
					<button
						type="button"
						onClick={() => setFlash(null)}
						aria-label={t("overview.dismiss")}
						className="shrink-0 opacity-70 transition-opacity hover:opacity-100"
					>
						×
					</button>
				</div>
			)}

			{showTemplateModal && (
				<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
					<form onSubmit={(e) => void createCustomTemplate(e)} className="ep-palette-in w-full max-w-md space-y-4 rounded-2xl border border-[var(--ep-border-strong)] bg-white p-6 shadow-2xl">
						<h3 className="text-base font-semibold text-neutral-900">{t("workspace.hub.createCustomTemplate", { app: cfg.title })}</h3>
						<input
							required
							value={tplName}
							onChange={(e) => setTplName(e.target.value)}
							placeholder={t("workspace.hub.templateNamePlaceholder")}
							className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
						/>
						<input
							value={tplDesc}
							onChange={(e) => setTplDesc(e.target.value)}
							placeholder={t("workspace.hub.templateDescPlaceholder")}
							className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
						/>
						{kind === "doc" && (
							<textarea
								rows={5}
								value={tplContent}
								onChange={(e) => setTplContent(e.target.value)}
								placeholder={t("workspace.hub.templateContentPlaceholder")}
								className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-xs outline-none focus:border-blue-500"
							/>
						)}
						<label className="flex cursor-pointer items-start gap-2 text-sm text-neutral-700">
							<Checkbox checked={tplShared} onChange={(e) => setTplShared(e.target.checked)} className="mt-0.5" />
							<span>
								{t("workspace.hub.shareWithWorkspace")}
								<span className="block text-xs text-neutral-500">{t("workspace.hub.shareWithWorkspaceHint")}</span>
							</span>
						</label>
						<div className="flex justify-end gap-2 pt-2">
							<button type="button" onClick={() => setShowTemplateModal(false)} className="whitespace-nowrap rounded-lg px-4 py-2 text-sm text-neutral-600 transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-neutral-100 active:scale-[0.97]">
								{t("common.cancel")}
							</button>
							<button type="submit" disabled={savingTpl || !tplName.trim()} className="whitespace-nowrap rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-blue-700 active:scale-[0.97] disabled:opacity-50">
								{savingTpl ? t("workspace.status.saving") : t("workspace.hub.saveTemplate")}
							</button>
						</div>
					</form>
				</div>
			)}

			{managing && (
				<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
					<form onSubmit={(e) => void saveManage(e)} className="ep-palette-in w-full max-w-md space-y-4 rounded-2xl border border-[var(--ep-border-strong)] bg-white p-6 shadow-2xl">
						<h3 className="text-base font-semibold text-neutral-900">{t("workspace.hub.editTemplate")}</h3>
						<input
							required
							value={manageName}
							onChange={(e) => setManageName(e.target.value)}
							placeholder={t("workspace.hub.templateNamePlaceholder")}
							className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
						/>
						<input
							value={manageDesc}
							onChange={(e) => setManageDesc(e.target.value)}
							placeholder={t("workspace.hub.templateDescPlaceholder")}
							className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
						/>
						{managing.preview && managing.preview.length > 0 && (
							<div className="rounded-lg bg-neutral-50 p-3">
								{managing.preview.map((line, i) => (
									<p key={i} className={`truncate text-xs ${i === 0 ? "font-semibold text-neutral-700" : "text-neutral-500"}`}>
										{line}
									</p>
								))}
							</div>
						)}
						<label className="flex cursor-pointer items-start gap-2 text-sm text-neutral-700">
							<Checkbox checked={manageShared} onChange={(e) => setManageShared(e.target.checked)} className="mt-0.5" />
							<span>
								{t("workspace.hub.shareWithWorkspace")}
								<span className="block text-xs text-neutral-500">{t("workspace.hub.shareWithWorkspaceHint")}</span>
							</span>
						</label>
						<div className="flex items-center justify-between gap-2 pt-2">
							<button
								type="button"
								onClick={() => void deleteTemplate(managing.id)}
								className="whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium text-red-600 transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-red-50 active:scale-[0.97]"
							>
								{t("workspace.hub.deleteTemplate")}
							</button>
							<div className="flex gap-2">
								<button type="button" onClick={() => setManaging(null)} className="whitespace-nowrap rounded-lg px-4 py-2 text-sm text-neutral-600 transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-neutral-100 active:scale-[0.97]">
									{t("common.cancel")}
								</button>
								<button type="submit" disabled={manageBusy || !manageName.trim()} className="whitespace-nowrap rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-blue-700 active:scale-[0.97] disabled:opacity-50">
									{t("common.save")}
								</button>
							</div>
						</div>
					</form>
				</div>
			)}
		</div>
	);
}
