"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Checkbox } from "@/design-system";
import { useHideTemplates } from "@/hooks/use-hide-templates";
import { authFetch } from "@/lib/auth/client";
import type { TranslationKey } from "@/lib/i18n/types";
import type { TemplateKind } from "@/lib/workspace/files";

/**
 * Shared template gallery for Forms and Tasks, mirroring the Docs/Sheets/
 * Slides hub: built-in templates (localized server-side), the caller's own
 * and workspace-shared custom templates from /api/workspace/templates, with
 * search, ownership/category filters, plain-text previews, and rename /
 * re-describe / share / delete for own templates.
 */

export type GalleryTemplate = {
	id: string;
	kind: TemplateKind;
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
 * Last fetched templates per kind, kept for the page session: reopening
 * the gallery (Forms/Tasks tab switch, back navigation) renders instantly
 * from cache and refreshes in the background instead of popping in late.
 */
const templateCache = new Map<TemplateKind, GalleryTemplate[]>();
const templateInflight = new Map<TemplateKind, Promise<GalleryTemplate[] | null>>();

function fetchTemplates(kind: TemplateKind): Promise<GalleryTemplate[] | null> {
	const inflight = templateInflight.get(kind);
	if (inflight) return inflight;
	const request = authFetch(`/api/workspace/templates?kind=${kind}`)
		.then(async (res) => {
			if (!res.ok) return null;
			const data = (await res.json()) as { templates?: GalleryTemplate[] };
			const templates = data.templates ?? [];
			templateCache.set(kind, templates);
			return templates;
		})
		.catch(() => null)
		.finally(() => templateInflight.delete(kind));
	templateInflight.set(kind, request);
	return request;
}

/** Warm the cache before the gallery mounts (e.g. on tab hover/mount). */
export function prefetchTemplates(kind: TemplateKind): void {
	if (!templateCache.has(kind)) void fetchTemplates(kind);
}

const CATEGORY_KEYS: Record<string, TranslationKey> = {
	work: "workspace.templateCategory.work",
	personal: "workspace.templateCategory.personal",
	finance: "workspace.templateCategory.finance",
	education: "workspace.templateCategory.education",
	custom: "workspace.templateCategory.custom",
};

const FILTERS: [TemplateFilter, TranslationKey][] = [
	["all", "workspace.hub.templateFilterAll"],
	["builtin", "workspace.hub.templateFilterBuiltin"],
	["mine", "workspace.hub.templateFilterMine"],
	["shared", "workspace.hub.templateFilterShared"],
];

export function TemplateGallery({
	kind,
	onUse,
	creatingId,
	blank,
	nameKeys,
	reloadKey = 0,
}: {
	kind: TemplateKind;
	onUse: (template: GalleryTemplate) => void;
	creatingId: string | null;
	/** Optional blank-start card rendered first, like the file hubs. */
	blank?: { label: string; description?: string; onClick: () => void };
	/** Display-name i18n keys for built-in templates, by template id. */
	nameKeys?: Record<string, { name: TranslationKey; description: TranslationKey }>;
	reloadKey?: number;
}) {
	const { t, locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const { hidden: templatesHidden, setHidden: setTemplatesHidden } = useHideTemplates();
	const [templates, setTemplates] = useState<GalleryTemplate[]>(() => templateCache.get(kind) ?? []);
	const [loading, setLoading] = useState(() => !templateCache.has(kind));
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<TemplateFilter>("all");
	const [category, setCategory] = useState<string>("all");
	const [managing, setManaging] = useState<GalleryTemplate | null>(null);
	const [manageName, setManageName] = useState("");
	const [manageDesc, setManageDesc] = useState("");
	const [manageShared, setManageShared] = useState(false);
	const [manageBusy, setManageBusy] = useState(false);

	const reload = useCallback(async () => {
		// Skeleton only on a cold cache; a warm one refreshes silently.
		if (!templateCache.has(kind)) setLoading(true);
		try {
			const fresh = await fetchTemplates(kind);
			if (fresh) setTemplates(fresh);
		} finally {
			setLoading(false);
		}
	}, [kind]);

	useEffect(() => {
		void reload();
	}, [reload, reloadKey]);

	const displayName = (tpl: GalleryTemplate) =>
		tpl.builtin && nameKeys?.[tpl.id] ? t(nameKeys[tpl.id]!.name) : tpl.name;
	const displayDescription = (tpl: GalleryTemplate) =>
		tpl.builtin && nameKeys?.[tpl.id] ? t(nameKeys[tpl.id]!.description) : tpl.description;

	const categories = [...new Set(templates.map((tpl) => tpl.category).filter(Boolean))] as string[];
	const visible = templates.filter((tpl) => {
		if (filter === "builtin" && !tpl.builtin) return false;
		if (filter === "mine" && !tpl.isMine) return false;
		if (filter === "shared" && !tpl.isShared) return false;
		if (category !== "all" && tpl.category !== category) return false;
		const q = query.trim().toLowerCase();
		if (!q) return true;
		const haystack =
			`${displayName(tpl)} ${displayDescription(tpl)} ${(tpl.preview ?? []).join(" ")}`.toLowerCase();
		return haystack.includes(q);
	});

	function openManage(tpl: GalleryTemplate) {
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

	async function deleteTemplate(id: string) {
		await authFetch(`/api/workspace/templates/${encodeURIComponent(id)}`, { method: "DELETE" });
		setManaging(null);
		await reload();
	}

	const chipClass = (active: boolean) =>
		`whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-[transform,background-color,border-color] duration-150 active:scale-[0.97] motion-reduce:transition-none ${
			active
				? "border-accent bg-primary text-on-fill"
				: "border-line bg-surface text-fg-body hover:bg-surface-muted"
		}`;

	if (templatesHidden) {
		return (
			<div className="flex flex-wrap items-center justify-between gap-3">
				{blank ? (
					<button
						type="button"
						disabled={creatingId !== null}
						onClick={blank.onClick}
						className="inline-flex items-center gap-2 rounded-full bg-teal-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-teal-700 disabled:opacity-60"
					>
						<Plus size={16} />
						<span>{creatingId === "blank" ? t("workspace.creating") : blank.label}</span>
					</button>
				) : <div />}
				<button
					type="button"
					onClick={() => void setTemplatesHidden(false)}
					className="rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
				>
					{isCs ? "Zobrazit šablony" : "Show templates"}
				</button>
			</div>
		);
	}

	return (
		<div>
			<div className="mb-4 flex flex-wrap items-center gap-2">
				<input
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					placeholder={t("workspace.hub.templateSearchPlaceholder")}
					aria-label={t("workspace.hub.templateSearchPlaceholder")}
					className="w-56 rounded-full border border-line bg-surface px-3.5 py-1.5 text-xs text-fg outline-none transition-[border-color] duration-150 focus:border-accent"
				/>
				{FILTERS.map(([value, labelKey]) => (
					<button
						key={value}
						type="button"
						onClick={() => setFilter(value)}
						aria-pressed={filter === value}
						className={chipClass(filter === value)}
					>
						{t(labelKey)}
					</button>
				))}
				{categories.length > 1 &&
					categories.map((value) => (
						<button
							key={value}
							type="button"
							onClick={() => setCategory(category === value ? "all" : value)}
							aria-pressed={category === value}
							className={chipClass(category === value)}
						>
							{CATEGORY_KEYS[value] ? t(CATEGORY_KEYS[value]!) : value}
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

			<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
				{blank && (
					<button
						type="button"
						disabled={creatingId !== null}
						onClick={blank.onClick}
						className="group flex flex-col items-start rounded-2xl border border-line bg-surface p-5 text-left transition-[transform,border-color,box-shadow] duration-150 hover:border-accent hover:shadow-md active:scale-[0.99] disabled:opacity-60 motion-reduce:transition-none"
					>
						<div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-accent-tint text-accent">
							<Plus size={20} />
						</div>
						<p className="text-sm font-semibold text-fg">
							{creatingId === "blank" ? t("workspace.creating") : blank.label}
						</p>
						{blank.description && <p className="mt-1 text-xs text-fg-muted">{blank.description}</p>}
					</button>
				)}
				{loading && templates.length === 0 &&
					[0, 1, 2, 3, 4, 5].map((i) => (
						<div key={`skeleton-${i}`} aria-hidden="true" className="animate-pulse rounded-2xl border border-line bg-surface p-5 motion-reduce:animate-none">
							<div className="h-4 w-2/3 rounded bg-surface-muted" />
							<div className="mt-2 h-3 w-full rounded bg-surface-muted" />
							<div className="mt-1.5 h-3 w-4/5 rounded bg-surface-muted" />
							<div className="mt-4 space-y-1.5">
								<div className="h-2.5 w-3/4 rounded bg-surface-muted" />
								<div className="h-2.5 w-1/2 rounded bg-surface-muted" />
							</div>
						</div>
					))}
				{visible.map((tpl) => (
					<div key={tpl.id} className="group relative flex">
						<button
							type="button"
							disabled={creatingId !== null}
							onClick={() => onUse(tpl)}
							className="flex w-full flex-col items-start rounded-2xl border border-line bg-surface p-5 text-left transition-[transform,border-color,box-shadow] duration-150 hover:border-accent hover:shadow-md active:scale-[0.99] disabled:opacity-60 motion-reduce:transition-none"
						>
							<p className="text-sm font-semibold text-fg">
								{creatingId === tpl.id ? t("workspace.creating") : displayName(tpl)}
							</p>
							<p className="mt-1 line-clamp-2 text-xs text-fg-muted">
								{displayDescription(tpl) || t("workspace.hub.customTemplate")}
							</p>
							{tpl.preview && tpl.preview.length > 0 && (
								<div className="mt-3 min-h-0 space-y-0.5 overflow-hidden" aria-hidden="true">
									{tpl.preview.slice(0, 5).map((line, i) => (
										<p
											key={i}
											className={`truncate text-[11px] leading-tight ${i === 0 ? "font-semibold text-fg-body" : "text-fg-muted"}`}
										>
											{line}
										</p>
									))}
								</div>
							)}
							<span className="mt-3 text-[11px] text-fg-muted">
								{tpl.builtin ? t("workspace.hub.builtinTemplate") : t("workspace.hub.customTemplate")}
								{tpl.category && CATEGORY_KEYS[tpl.category]
									? ` · ${t(CATEGORY_KEYS[tpl.category]!)}`
									: ""}
								{tpl.isShared
									? ` · ${t("workspace.hub.templateSharedBadge")}`
									: tpl.isMine
										? ` · ${t("workspace.hub.templateMineBadge")}`
										: ""}
							</span>
						</button>
						{tpl.isMine && (
							<button
								type="button"
								onClick={() => openManage(tpl)}
								title={t("workspace.hub.editTemplate")}
								aria-label={t("workspace.hub.editTemplate")}
								className="absolute right-2 top-2 rounded-full bg-surface/90 p-1.5 text-fg-muted opacity-100 shadow-xs transition-opacity hover:text-accent focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
							>
								<Pencil size={13} />
							</button>
						)}
					</div>
				))}
			</div>
			{!loading && visible.length === 0 && (query.trim() || filter !== "all" || category !== "all") && (
				<p className="mt-4 text-sm text-fg-muted">{t("workspace.hub.noTemplatesFound")}</p>
			)}

			{managing && (
				<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
					<form
						onSubmit={(e) => void saveManage(e)}
						className="ep-palette-in w-full max-w-md space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-2xl"
					>
						<h3 className="text-base font-semibold text-fg">{t("workspace.hub.editTemplate")}</h3>
						<input
							required
							value={manageName}
							onChange={(e) => setManageName(e.target.value)}
							placeholder={t("workspace.hub.templateNamePlaceholder")}
							aria-label={t("workspace.hub.templateNamePlaceholder")}
							maxLength={120}
							className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
						/>
						<input
							value={manageDesc}
							onChange={(e) => setManageDesc(e.target.value)}
							placeholder={t("workspace.hub.templateDescPlaceholder")}
							aria-label={t("workspace.hub.templateDescPlaceholder")}
							maxLength={300}
							className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
						/>
						{managing.preview && managing.preview.length > 0 && (
							<div className="rounded-lg bg-surface-subtle p-3">
								{managing.preview.map((line, i) => (
									<p
										key={i}
										className={`truncate text-xs ${i === 0 ? "font-semibold text-fg-body" : "text-fg-muted"}`}
									>
										{line}
									</p>
								))}
							</div>
						)}
						<label className="flex cursor-pointer items-start gap-2 text-sm text-fg-body">
							<Checkbox
								checked={manageShared}
								onChange={(e) => setManageShared(e.target.checked)}
								className="mt-0.5"
							/>
							<span>
								{t("workspace.hub.shareWithWorkspace")}
								<span className="block text-xs text-fg-muted">{t("workspace.hub.shareWithWorkspaceHint")}</span>
							</span>
						</label>
						<div className="flex items-center justify-between gap-2 pt-2">
							<button
								type="button"
								onClick={() => void deleteTemplate(managing.id)}
								className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium text-danger transition-[transform,background-color] duration-150 hover:bg-danger-tint active:scale-[0.97]"
							>
								<Trash2 size={14} /> {t("workspace.hub.deleteTemplate")}
							</button>
							<div className="flex gap-2">
								<button
									type="button"
									onClick={() => setManaging(null)}
									className="whitespace-nowrap rounded-lg px-4 py-2 text-sm text-fg-body transition-[transform,background-color] duration-150 hover:bg-surface-muted active:scale-[0.97]"
								>
									{t("common.cancel")}
								</button>
								<button
									type="submit"
									disabled={manageBusy || !manageName.trim()}
									className="whitespace-nowrap rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-fill transition-[transform,background-color] duration-150 hover:bg-primary-hover active:scale-[0.97] disabled:opacity-50"
								>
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

/**
 * "Save as template" button + modal: snapshots the current form/plan (the
 * caller serializes it via getContent) into the shared templates table,
 * optionally shared with the whole workspace.
 */
export function SaveAsTemplateButton({
	kind,
	defaultName,
	defaultDescription = "",
	getContent,
	label,
	className,
	onSaved,
}: {
	kind: TemplateKind;
	defaultName: string;
	defaultDescription?: string;
	getContent: () => string;
	label: string;
	className?: string;
	onSaved?: () => void;
}) {
	const { t, locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const { hidden: templatesHidden, setHidden: setTemplatesHidden } = useHideTemplates();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [shared, setShared] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	function openModal() {
		setName(defaultName);
		setDescription(defaultDescription);
		setShared(false);
		setError(null);
		setOpen(true);
	}

	async function save(e: React.FormEvent) {
		e.preventDefault();
		if (busy || !name.trim()) return;
		setBusy(true);
		setError(null);
		try {
			const res = await authFetch("/api/workspace/templates", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					kind,
					name: name.trim(),
					description: description.trim(),
					content: getContent(),
					isShared: shared,
				}),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			setOpen(false);
			onSaved?.();
		} catch {
			setError(t("workspace.hub.saveTemplateFailed"));
		} finally {
			setBusy(false);
		}
	}

	return (
		<>
			<button type="button" onClick={openModal} className={className}>
				{label}
			</button>
			{open && (
				<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
					<form
						onSubmit={(e) => void save(e)}
						className="ep-palette-in w-full max-w-md space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-2xl"
					>
						<h3 className="text-base font-semibold text-fg">{label}</h3>
						<input
							required
							autoFocus
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder={t("workspace.hub.templateNamePlaceholder")}
							aria-label={t("workspace.hub.templateNamePlaceholder")}
							maxLength={120}
							className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
						/>
						<input
							value={description}
							onChange={(e) => setDescription(e.target.value)}
							placeholder={t("workspace.hub.templateDescPlaceholder")}
							aria-label={t("workspace.hub.templateDescPlaceholder")}
							maxLength={300}
							className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
						/>
						<label className="flex cursor-pointer items-start gap-2 text-sm text-fg-body">
							<Checkbox
								checked={shared}
								onChange={(e) => setShared(e.target.checked)}
								className="mt-0.5"
							/>
							<span>
								{t("workspace.hub.shareWithWorkspace")}
								<span className="block text-xs text-fg-muted">{t("workspace.hub.shareWithWorkspaceHint")}</span>
							</span>
						</label>
						{error && (
							<p role="alert" className="text-sm text-danger">
								{error}
							</p>
						)}
						<div className="flex justify-end gap-2 pt-2">
							<button
								type="button"
								onClick={() => setOpen(false)}
								className="whitespace-nowrap rounded-lg px-4 py-2 text-sm text-fg-body transition-[transform,background-color] duration-150 hover:bg-surface-muted active:scale-[0.97]"
							>
								{t("common.cancel")}
							</button>
							<button
								type="submit"
								disabled={busy || !name.trim()}
								className="whitespace-nowrap rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-fill transition-[transform,background-color] duration-150 hover:bg-primary-hover active:scale-[0.97] disabled:opacity-50"
							>
								{busy ? t("workspace.status.saving") : t("workspace.hub.saveTemplate")}
							</button>
						</div>
					</form>
				</div>
			)}
		</>
	);
}
