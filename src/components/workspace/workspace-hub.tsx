"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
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
	builtin: boolean;
	canDelete: boolean;
};

const CONFIG: Record<
	WorkspaceFileKind,
	{
		title: string;
		icon: string;
		blankLabelKey: "workspace.hub.blankDoc" | "workspace.hub.blankSheet" | "workspace.hub.blankSlide";
		recentHeadingKey: "workspace.hub.recentDocs" | "workspace.hub.recentSheets" | "workspace.hub.recentSlides";
		emptyRecentKey: "workspace.hub.emptyDocs" | "workspace.hub.emptySheets" | "workspace.hub.emptySlides";
		startKey: "workspace.hub.startDoc" | "workspace.hub.startSheet" | "workspace.hub.startSlide";
		accent: string;
	}
> = {
	doc: {
		title: "OpenDocs",
		icon: WORKSPACE_APP_ICONS.docs,
		blankLabelKey: "workspace.hub.blankDoc",
		recentHeadingKey: "workspace.hub.recentDocs",
		emptyRecentKey: "workspace.hub.emptyDocs",
		startKey: "workspace.hub.startDoc",
		accent: "text-blue-600",
	},
	sheet: {
		title: "OpenSheets",
		icon: WORKSPACE_APP_ICONS.sheets,
		blankLabelKey: "workspace.hub.blankSheet",
		recentHeadingKey: "workspace.hub.recentSheets",
		emptyRecentKey: "workspace.hub.emptySheets",
		startKey: "workspace.hub.startSheet",
		accent: "text-emerald-600",
	},
	slide: {
		title: "OpenSlides",
		icon: WORKSPACE_APP_ICONS.slides,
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
};

export function WorkspaceHub({ kind }: { kind: WorkspaceFileKind }) {
	const { t, locale } = useLanguage();
	const cfg = CONFIG[kind];
	const router = useRouter();
	const [files, setFiles] = useState<HubFile[]>([]);
	const [templates, setTemplates] = useState<HubTemplate[]>([]);
	const [loading, setLoading] = useState(true);
	const [creating, setCreating] = useState<string | null>(null);
	const [showTemplateModal, setShowTemplateModal] = useState(false);
	const [tplName, setTplName] = useState("");
	const [tplDesc, setTplDesc] = useState("");
	const [tplContent, setTplContent] = useState("");
	const [savingTpl, setSavingTpl] = useState(false);
	const [flash, setFlash] = useState<EditorFlash | null>(null);

	const reload = useCallback(async () => {
		setLoading(true);
		try {
			const [filesRes, tplRes] = await Promise.all([
				authFetch(`/api/workspace/files?kind=${kind}`),
				authFetch(`/api/workspace/templates?kind=${kind}`),
			]);
			if (filesRes.ok) {
				const d = (await filesRes.json()) as { files?: HubFile[] };
				setFiles(d.files ?? []);
			}
			if (tplRes.ok) {
				const d = (await tplRes.json()) as { templates?: HubTemplate[] };
				setTemplates(d.templates ?? []);
			}
		} finally {
			setLoading(false);
		}
	}, [kind]);

	useEffect(() => {
		void reload();
	}, [reload]);

	// Toast carried over from an editor's "Move to trash" (with Undo).
	useEffect(() => {
		const next = consumeEditorFlash();
		if (!next) return;
		setFlash(next);
		const timer = setTimeout(() => setFlash(null), 8000);
		return () => clearTimeout(timer);
	}, []);

	async function createFrom(templateId?: string) {
		if (creating) return;
		setCreating(templateId ?? "blank");
		try {
			const res = await authFetch("/api/workspace/files", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ kind, templateId }),
			});
			const data = (await res.json().catch(() => ({}))) as { file?: { url: string } };
			if (res.ok && data.file?.url) {
				router.push(data.file.url);
			}
		} finally {
			setCreating(null);
		}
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
					isShared: true,
				}),
			});
			if (res.ok) {
				setShowTemplateModal(false);
				setTplName("");
				setTplDesc("");
				setTplContent("");
				await reload();
			}
		} finally {
			setSavingTpl(false);
		}
	}

	async function deleteTemplate(id: string) {
		await authFetch(`/api/workspace/templates/${encodeURIComponent(id)}`, { method: "DELETE" });
		await reload();
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<AppHeader
				sticky
				className="lg:pr-[calc(var(--ep-right-rail-width)+0.5rem)] transition-[padding-right] duration-200 motion-reduce:transition-none"
				icon={cfg.icon}
				title={cfg.title}
				href="/launch"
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
						<button
							type="button"
							onClick={() => setShowTemplateModal(true)}
							className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-neutral-50 active:scale-[0.97]"
						>
							<Plus size={14} />
							{t("workspace.hub.createTemplate")}
						</button>
					</div>

					<div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5">
						<button
							type="button"
							disabled={!!creating}
							onClick={() => void createFrom(undefined)}
							className="group flex flex-col text-left active:scale-[0.98] transition-transform duration-150 ease-[var(--ep-ease-out)]"
						>
							<div className="flex h-36 w-full items-center justify-center rounded-xl border border-neutral-200 bg-white transition-[transform,border-color,box-shadow] duration-150 ease-[var(--ep-ease-out)] [@media(hover:hover)]:group-hover:-translate-y-0.5 [@media(hover:hover)]:group-hover:border-blue-500 [@media(hover:hover)]:group-hover:shadow-md">
								<Plus size={36} className={cfg.accent} />
							</div>
							<span className="mt-2 text-sm font-medium text-neutral-800">{creating === "blank" ? t("workspace.creating") : t(cfg.blankLabelKey)}</span>
						</button>

						{templates.map((tpl) => (
							<div key={tpl.id} className="group relative flex flex-col">
								<button
									type="button"
									disabled={!!creating}
									onClick={() => void createFrom(tpl.id)}
									className="flex flex-col text-left active:scale-[0.98] transition-transform duration-150 ease-[var(--ep-ease-out)]"
								>
									<div className="flex h-36 w-full flex-col justify-between overflow-hidden rounded-xl border border-neutral-200 bg-white p-3 transition-[transform,border-color,box-shadow] duration-150 ease-[var(--ep-ease-out)] [@media(hover:hover)]:group-hover:-translate-y-0.5 [@media(hover:hover)]:group-hover:border-blue-500 [@media(hover:hover)]:group-hover:shadow-md">
										<div className="flex items-center justify-between gap-2">
											<img src={cfg.icon} alt="" className="h-6 w-6 opacity-90" />
											<span className="h-1.5 w-10 rounded-full bg-neutral-200" />
										</div>
										{kind === "sheet" ? (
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
									<span className="text-[11px] text-neutral-500">{tpl.builtin ? t("workspace.hub.builtinTemplate") : t("workspace.hub.customTemplate")}</span>
								</button>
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
				</div>
			</section>

			<main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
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
									<img src={cfg.icon} alt="" className="h-6 w-6 shrink-0" />
									<span className="truncate font-medium text-neutral-800">{file.name.replace(/\.(epdoc|epsheet)$/i, "")}</span>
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
					className="fixed bottom-6 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-4 whitespace-nowrap rounded-full bg-neutral-900 px-4 py-2.5 text-sm text-white shadow-xl dark:bg-neutral-100 dark:text-neutral-900"
				>
					<span className="min-w-0 truncate">{flash.text}</span>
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
		</div>
	);
}
