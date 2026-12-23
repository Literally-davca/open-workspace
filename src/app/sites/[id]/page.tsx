"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { TOAST_UNDO_DURATION_MS } from "@/components/app-toaster";
import { Check, Copy, ExternalLink, Eye, Plus, Trash2 } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Select, confirmDestructive } from "@/design-system";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { isValidSiteSlug, type SiteBlock } from "@/lib/sites/blocks";
import { siteText, type SiteStringKey } from "@/lib/sites/i18n";
import type { SiteRole } from "@/lib/sites/permissions";
import type { SiteMemberRow, SitePageRow, SiteRow, SiteVersionRow } from "@/lib/sites/store";
import { BlockEditor, type SitePickers } from "./block-editor";
import { SitePreview } from "@/components/sites/site-preview";

type DomainView = {
	id: string;
	domain: string;
	verifiedAt: number | null;
	createdAt: number;
	txtName?: string;
	txtValue?: string;
};

type SiteDetail = {
	site: SiteRow;
	role: SiteRole;
	pages: SitePageRow[];
	members: SiteMemberRow[];
	domains: DomainView[];
	versions: SiteVersionRow[];
};

const inputClass =
	"w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-blue-500";
const labelClass = "block text-xs font-medium text-fg-muted";
const primaryButton =
	"inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60";
const ghostButton =
	"inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-line bg-surface px-4 py-2 text-sm font-medium text-fg-body hover:bg-surface-muted disabled:opacity-60";

export default function SiteEditorPage() {
	const params = useParams<{ id: string }>();
	const siteId = params?.id ?? "";
	const router = useRouter();
	const { locale } = useLanguage();
	const t = useCallback(
		(key: SiteStringKey, vars?: Record<string, string | number>) => siteText(locale, key, vars),
		[locale],
	);
	const [detail, setDetail] = useState<SiteDetail | null>(null);
	const [pickers, setPickers] = useState<SitePickers>({ images: [], documents: [], forms: [] });
	const [activePageId, setActivePageId] = useState<string | null>(null);
	const [draftBlocks, setDraftBlocks] = useState<SiteBlock[]>([]);
	const [draftTitle, setDraftTitle] = useState("");
	const [draftPath, setDraftPath] = useState("");
	const [draftHtml, setDraftHtml] = useState("");
	const [draftCss, setDraftCss] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [showPreview, setShowPreview] = useState(false);
	const [showAdvanced, setShowAdvanced] = useState(false);
	const [previewKey, setPreviewKey] = useState(0);
	const [newPageTitle, setNewPageTitle] = useState("");
	const [newPagePath, setNewPagePath] = useState("");
	const [memberEmail, setMemberEmail] = useState("");
	const [memberRole, setMemberRole] = useState<"editor" | "viewer">("editor");
	const [newDomain, setNewDomain] = useState("");
	const [copied, setCopied] = useState<string | null>(null);
	const [settingsError, setSettingsError] = useState<{ title?: string; slug?: string }>({});
	const [pageTitleError, setPageTitleError] = useState<string | null>(null);
	const settingsTitleRef = useRef<HTMLInputElement>(null);
	const slugRef = useRef<HTMLInputElement>(null);
	const pageTitleRef = useRef<HTMLInputElement>(null);

	const load = useCallback(async () => {
		try {
			const res = await authFetch(`/api/sites/${encodeURIComponent(siteId)}`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = (await res.json()) as SiteDetail;
			setDetail(data);
			setActivePageId((current) =>
				current && data.pages.some((page) => page.id === current) ? current : data.pages[0]?.id ?? null,
			);
		} catch {
			setError(t("sites.errorLoad"));
		}
	}, [siteId, t]);

	useEffect(() => {
		void load();
	}, [load]);

	useEffect(() => {
		if (!detail || detail.role === "viewer") return;
		void authFetch(`/api/sites/${encodeURIComponent(siteId)}/pickers`)
			.then(async (res) => (res.ok ? ((await res.json()) as SitePickers) : null))
			.then((data) => {
				if (data) setPickers(data);
			})
			.catch(() => undefined);
	}, [detail, siteId]);

	const activePage = detail?.pages.find((page) => page.id === activePageId) ?? null;
	useEffect(() => {
		if (activePage) {
			setDraftBlocks(activePage.blocks);
			setDraftTitle(activePage.title);
			setDraftPath(activePage.path);
			setDraftHtml(activePage.html ?? "");
			setDraftCss(activePage.css ?? "");
			setShowAdvanced(Boolean(activePage.html || activePage.css));
		}
		// Only re-seed the draft when switching pages, not on every reload.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [activePageId]);

	async function call(path: string, init: RequestInit): Promise<Record<string, unknown> | null> {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			const res = await authFetch(path, {
				...init,
				headers: { "Content-Type": "application/json", ...init.headers },
			});
			const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
			if (!res.ok) {
				const message = typeof data.error === "string" ? data.error : t("sites.errorSave");
				setError(message);
				// The inline banner sits at the top of a long page; a slug error
				// from the settings form at the bottom was off-screen.
				toast.error(message);
				return null;
			}
			return data;
		} catch {
			setError(t("sites.errorSave"));
			toast.error(t("sites.errorSave"));
			return null;
		} finally {
			setBusy(false);
		}
	}

	if (!detail) {
		return (
			<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
				<AppHeader sticky icon={WORKSPACE_APP_ICONS.sites} title={t("sites.title")} href="/sites" search={<HeaderPaletteSearch />} />
				<main className="mx-auto max-w-5xl px-4 py-8">
					{error ? <p className="text-sm text-red-600">{error}</p> : <p className="text-sm text-fg-muted">{t("sites.loading")}</p>}
				</main>
			</div>
		);
	}

	const { site, role } = detail;
	const readOnly = role === "viewer";
	const isOwner = role === "owner";
	const publishedVersion = detail.versions.find((version) => version.id === site.publishedVersionId) ?? null;
	const draftDirty = activePage
		? draftTitle !== activePage.title ||
			draftPath !== activePage.path ||
			draftHtml !== (activePage.html ?? "") ||
			draftCss !== (activePage.css ?? "") ||
			JSON.stringify(draftBlocks) !== JSON.stringify(activePage.blocks)
		: false;
	const latestDraftChange = Math.max(site.updatedAt, ...detail.pages.map((page) => page.updatedAt));
	const draftStatus = !publishedVersion
		? t("sites.draftNeverPublished")
		: draftDirty
			? t("sites.draftUnsaved")
			: latestDraftChange > publishedVersion.createdAt
				? t("sites.draftUnpublished")
				: t("sites.draftLive");

	async function savePage() {
		if (!activePage) return;
		if (!draftTitle.trim()) {
			setPageTitleError(t("sites.pageTitleRequired"));
			pageTitleRef.current?.focus();
			pageTitleRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
			return;
		}
		setPageTitleError(null);
		const data = await call(`/api/sites/${site.id}/pages/${activePage.id}`, {
			method: "PUT",
			body: JSON.stringify({ title: draftTitle, path: draftPath, blocks: draftBlocks, html: draftHtml, css: draftCss }),
		});
		if (data) {
			setNotice(t("sites.saved"));
			setPreviewKey((key) => key + 1);
			await load();
		}
	}

	async function addPage() {
		const data = await call(`/api/sites/${site.id}/pages`, {
			method: "POST",
			body: JSON.stringify({ title: newPageTitle.trim(), path: newPagePath.trim(), blocks: [] }),
		});
		if (data) {
			setNewPageTitle("");
			setNewPagePath("");
			const page = data.page as SitePageRow | undefined;
			await load();
			if (page) setActivePageId(page.id);
		}
	}

	async function deletePage() {
		if (!activePage || !(await confirmDestructive(t("sites.deletePageConfirm")))) return;
		// Snapshot for Undo: pages have no trash, but a page is fully
		// described by title/path/blocks, so it can be recreated as-is.
		const snapshot = { title: activePage.title, path: activePage.path, blocks: activePage.blocks, html: activePage.html, css: activePage.css };
		const data = await call(`/api/sites/${site.id}/pages/${activePage.id}`, { method: "DELETE" });
		if (data) {
			setActivePageId(null);
			await load();
			toast(
				(toastState) => (
					<span className="flex items-center gap-3">
						{t("sites.pageDeleted")}
						<button
							type="button"
							className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
							onClick={async () => {
								toast.dismiss(toastState.id);
								const restored = await call(`/api/sites/${site.id}/pages`, {
									method: "POST",
									body: JSON.stringify(snapshot),
								});
								if (restored) {
									await load();
									const page = restored.page as SitePageRow | undefined;
									if (page) setActivePageId(page.id);
								}
							}}
						>
							{t("sites.undo")}
						</button>
					</span>
				),
				{ duration: TOAST_UNDO_DURATION_MS },
			);
		}
	}

	async function saveSettings(form: FormData) {
		// Validate here so the error lands next to the field (and focus moves
		// to it) instead of as a generic banner at the top of the page.
		const title = String(form.get("title") ?? "").trim();
		const slug = String(form.get("slug") ?? "").trim().toLowerCase();
		const errors: { title?: string; slug?: string } = {};
		if (!title) errors.title = t("sites.titleRequired");
		if (isOwner && !isValidSiteSlug(slug)) errors.slug = t("sites.slugInvalid");
		setSettingsError(errors);
		if (errors.title || errors.slug) {
			const field = errors.title ? settingsTitleRef.current : slugRef.current;
			field?.focus();
			field?.scrollIntoView({ block: "center", behavior: "smooth" });
			return;
		}
		const data = await call(`/api/sites/${site.id}`, {
			method: "PATCH",
			body: JSON.stringify({
				title: String(form.get("title") ?? ""),
				description: String(form.get("description") ?? ""),
				themeColor: String(form.get("themeColor") ?? ""),
				customCss: String(form.get("customCss") ?? ""),
				...(isOwner
					? { slug: String(form.get("slug") ?? ""), visibility: String(form.get("visibility") ?? "internal") }
					: {}),
			}),
		});
		if (data) {
			setNotice(t("sites.saved"));
			await load();
		}
	}

	async function publish() {
		const data = await call(`/api/sites/${site.id}/publish`, { method: "POST", body: JSON.stringify({}) });
		if (data) {
			setNotice(t("sites.published"));
			await load();
		}
	}

	async function unpublish() {
		const data = await call(`/api/sites/${site.id}/publish`, { method: "DELETE" });
		if (data) await load();
	}

	async function restoreVersion(versionId: string, mode: "publish" | "draft") {
		const data = await call(`/api/sites/${site.id}/versions/${versionId}`, {
			method: "POST",
			body: JSON.stringify({ mode }),
		});
		if (data) {
			setActivePageId(null);
			await load();
		}
	}

	async function addMember() {
		const data = await call(`/api/sites/${site.id}/members`, {
			method: "POST",
			body: JSON.stringify({ email: memberEmail.trim(), role: memberRole }),
		});
		if (data) {
			setMemberEmail("");
			await load();
		}
	}

	async function addDomain() {
		const data = await call(`/api/sites/${site.id}/domains`, {
			method: "POST",
			body: JSON.stringify({ domain: newDomain.trim() }),
		});
		if (data) {
			setNewDomain("");
			await load();
		}
	}

	async function verifyDomain(domainId: string) {
		const data = await call(`/api/sites/${site.id}/domains/${domainId}/verify`, { method: "POST", body: "{}" });
		if (data) {
			if (data.ok) await load();
			else setError(t("sites.domainNotVerifiedYet"));
		}
	}

	function copyText(value: string) {
		void navigator.clipboard?.writeText(value).then(() => {
			setCopied(value);
			setTimeout(() => setCopied((current) => (current === value ? null : current)), 1800);
		}).catch(() => undefined);
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader sticky icon={WORKSPACE_APP_ICONS.sites} title={site.title} href="/sites" search={<HeaderPaletteSearch />} />
			<main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
				<div className="flex flex-wrap items-center gap-3">
					<Link href="/sites" className="text-sm font-medium text-blue-600 hover:underline dark:text-blue-400">
						← {t("sites.back")}
					</Link>
					<span className="rounded-full border border-line px-2.5 py-1 text-xs text-fg-body">
						{site.visibility === "public" ? t("sites.visibility.public") : t("sites.visibility.internal")}
					</span>
					<span className="rounded-full border border-line px-2.5 py-1 text-xs text-fg-body">
						{site.publishedVersionId ? t("sites.published") : t("sites.unpublished")}
					</span>
					<span className="ml-auto flex flex-wrap gap-2">
						<button type="button" className={ghostButton} onClick={() => { setShowPreview((value) => !value); setPreviewKey((key) => key + 1); }}>
							<Eye size={15} /> {t("sites.preview")}
						</button>
						{site.publishedVersionId && (
							<a href={`/s/${site.slug}`} target="_blank" rel="noreferrer" className={ghostButton}>
								{t("sites.viewSite")} <ExternalLink size={14} />
							</a>
						)}
						{!readOnly && (
							<button type="button" className={primaryButton} disabled={busy} onClick={() => void publish()}>
								{t("sites.publish")}
							</button>
						)}
						{isOwner && site.publishedVersionId && (
							<button type="button" className={ghostButton} disabled={busy} onClick={() => void unpublish()}>
								{t("sites.unpublish")}
							</button>
						)}
					</span>
				</div>
				<p className="mt-2 text-xs text-fg-muted">{t("sites.publishHint")}</p>
				<p role="status" className="mt-2 inline-flex rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-fg-body">
					{draftStatus}
				</p>
				{readOnly && <p className="mt-2 text-sm text-fg-muted">{t("sites.readOnly")}</p>}
				{error && <p className="mt-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">{error}</p>}
				{notice && <p className="mt-4 inline-flex items-center gap-2 rounded-xl border border-line bg-surface px-4 py-2 text-sm text-fg-body"><Check size={15} /> {notice}</p>}

				{showPreview && activePage && (
					<SitePreview siteId={site.id} pagePath={activePage.path} previewKey={previewKey} locale={locale} />
				)}

				<div className="mt-8 grid gap-8 lg:grid-cols-[16rem_1fr]">
					<aside>
						<h2 className="text-sm font-semibold text-fg">{t("sites.pages")}</h2>
						<ul className="mt-3 space-y-1">
							{detail.pages.map((page) => (
								<li key={page.id}>
									<button
										type="button"
										onClick={() => setActivePageId(page.id)}
										className={`w-full rounded-xl px-3 py-2 text-left text-sm ${page.id === activePageId ? "bg-surface font-semibold text-fg shadow-sm" : "text-fg-body hover:bg-surface-muted"}`}
									>
										{page.title || site.title}
										<span className="block text-xs font-normal text-fg-muted">/{page.path}</span>
									</button>
								</li>
							))}
						</ul>
						{!readOnly && (
							<div className="mt-5 space-y-2 rounded-2xl border border-line bg-surface p-4">
								<input value={newPageTitle} onChange={(e) => setNewPageTitle(e.target.value)} placeholder={t("sites.pageTitle")} className={inputClass} />
								<input value={newPagePath} onChange={(e) => setNewPagePath(e.target.value)} placeholder={t("sites.pagePath")} className={inputClass} />
								<p className="text-xs text-fg-muted">{t("sites.pagePathHint")}</p>
								<button type="button" className={ghostButton} disabled={busy || !newPageTitle.trim() || !newPagePath.trim()} onClick={() => void addPage()}>
									<Plus size={15} /> {t("sites.addPage")}
								</button>
								{(!newPageTitle.trim() || !newPagePath.trim()) && (
									<p className="text-xs text-fg-muted">{t("sites.addPageHint")}</p>
								)}
							</div>
						)}
					</aside>

					<section>
						{activePage && (
							<>
								<div className="grid gap-3 sm:grid-cols-2">
									<label className={labelClass}>
										{t("sites.pageTitle")}
										<input
											ref={pageTitleRef}
											value={draftTitle}
											disabled={readOnly}
											aria-invalid={pageTitleError ? true : undefined}
											onChange={(e) => {
												setDraftTitle(e.target.value);
												if (e.target.value.trim()) setPageTitleError(null);
											}}
											className={`${inputClass} mt-1 ${pageTitleError ? "border-red-500" : ""}`}
										/>
										{pageTitleError && <span role="alert" className="mt-1 block font-normal text-red-600 dark:text-red-400">{pageTitleError}</span>}
									</label>
									<label className={labelClass}>
										{t("sites.pagePath")}
										<input value={draftPath} disabled={readOnly || activePage.path === ""} onChange={(e) => setDraftPath(e.target.value)} className={`${inputClass} mt-1`} />
									</label>
								</div>
								<div className="mt-5">
									<BlockEditor blocks={draftBlocks} pickers={pickers} locale={locale} readOnly={readOnly} onChange={setDraftBlocks} />
								</div>
								<div className="mt-5">
									<button
										type="button"
										aria-expanded={showAdvanced}
										onClick={() => setShowAdvanced((value) => !value)}
										className={ghostButton}
									>
										{showAdvanced ? "▾" : "▸"} {t("sites.advancedCode")}
									</button>
									<p className="mt-1 text-xs text-fg-muted">{t("sites.advancedCodeHint")}</p>
								</div>
								{showAdvanced ? (
								<div className="mt-5 space-y-4">
									<label className={labelClass}>
										{t("sites.pageHtml")}
										<textarea
											value={draftHtml}
											disabled={readOnly}
											rows={8}
											spellCheck={false}
											onChange={(e) => setDraftHtml(e.target.value)}
											placeholder={t("sites.block.htmlPlaceholder")}
											className={`${inputClass} mt-1 font-mono text-xs`}
										/>
										<span className="mt-1 block font-normal">{t("sites.pageHtmlHint")}</span>
									</label>
									<label className={labelClass}>
										{t("sites.pageCss")}
										<textarea
											value={draftCss}
											disabled={readOnly}
											rows={6}
											spellCheck={false}
											onChange={(e) => setDraftCss(e.target.value)}
											placeholder=".hero { padding: 2rem; }"
											className={`${inputClass} mt-1 font-mono text-xs`}
										/>
										<span className="mt-1 block font-normal">{t("sites.pageCssHint")}</span>
									</label>
								</div>
								) : null}
								{!readOnly && (
									<div className="mt-5 flex flex-wrap gap-2">
										<button type="button" className={primaryButton} disabled={busy} onClick={() => void savePage()}>
											{t("sites.savePage")}
										</button>
										{activePage.path !== "" && (
											<button type="button" className={ghostButton} disabled={busy} onClick={() => void deletePage()}>
												<Trash2 size={15} /> {t("sites.deletePage")}
											</button>
										)}
									</div>
								)}
							</>
						)}
					</section>
				</div>

				<div className="mt-12 grid gap-8 lg:grid-cols-2">
					<section className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
						<h2 className="text-base font-semibold text-fg">{t("sites.settings")}</h2>
						<form
							className="mt-4 space-y-3"
							onSubmit={(event) => {
								event.preventDefault();
								void saveSettings(new FormData(event.currentTarget));
							}}
						>
							<label className={labelClass}>
								{t("sites.siteTitle")}
								<input
									ref={settingsTitleRef}
									name="title"
									defaultValue={site.title}
									disabled={readOnly}
									aria-invalid={settingsError.title ? true : undefined}
									onChange={() => setSettingsError((current) => ({ ...current, title: undefined }))}
									className={`${inputClass} mt-1 ${settingsError.title ? "border-red-500" : ""}`}
								/>
								{settingsError.title && <span role="alert" className="mt-1 block font-normal text-red-600 dark:text-red-400">{settingsError.title}</span>}
							</label>
							<label className={labelClass}>
								{t("sites.description")}
								<input name="description" defaultValue={site.description} disabled={readOnly} className={`${inputClass} mt-1`} />
							</label>
							<label className={labelClass}>
								{t("sites.themeColor")}
								<input name="themeColor" type="color" defaultValue={site.themeColor} disabled={readOnly} className="mt-1 h-10 w-20 rounded-xl border border-line bg-surface px-1" />
							</label>
							{showAdvanced ? (
							<label className={labelClass}>
								{t("sites.customCss")}
								<textarea
									name="customCss"
									defaultValue={site.customCss ?? ""}
									disabled={readOnly}
									rows={8}
									spellCheck={false}
									placeholder="body { background: #fff; }"
									className={`${inputClass} mt-1 font-mono text-xs`}
								/>
								<span className="mt-1 block font-normal">{t("sites.customCssHint")}</span>
							</label>
							) : (
								<input type="hidden" name="customCss" defaultValue={site.customCss ?? ""} />
							)}
							{isOwner && (
								<>
									<label className={labelClass}>
										{t("sites.slug")}
										<input
											ref={slugRef}
											name="slug"
											defaultValue={site.slug}
											aria-invalid={settingsError.slug ? true : undefined}
											onChange={() => setSettingsError((current) => ({ ...current, slug: undefined }))}
											className={`${inputClass} mt-1 ${settingsError.slug ? "border-red-500" : ""}`}
										/>
										{settingsError.slug ? (
											<span role="alert" className="mt-1 block font-normal text-red-600 dark:text-red-400">{settingsError.slug}</span>
										) : (
											<span className="mt-1 block font-normal">{t("sites.slugHint")}</span>
										)}
									</label>
									<label className={labelClass}>
										{t("sites.visibility")}
										<Select name="visibility" defaultValue={site.visibility} className="mt-1 h-10 w-full px-2 text-sm">
											<option value="internal">{t("sites.visibility.internal")}</option>
											<option value="public">{t("sites.visibility.public")}</option>
										</Select>
									</label>
								</>
							)}
							{!readOnly && (
								<button type="submit" className={primaryButton} disabled={busy}>{t("sites.saveSettings")}</button>
							)}
						</form>
						{isOwner && (
							<button
								type="button"
								className="mt-6 inline-flex items-center gap-2 text-sm font-medium text-red-600 hover:underline"
								onClick={async () => {
									if (!(await confirmDestructive(t("sites.deleteSiteConfirm")))) return;
									const data = await call(`/api/sites/${site.id}`, { method: "DELETE" });
									if (data) router.push("/sites");
								}}
							>
								<Trash2 size={15} /> {t("sites.deleteSite")}
							</button>
						)}
					</section>

					<section className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
						<h2 className="text-base font-semibold text-fg">{t("sites.versions")}</h2>
						{detail.versions.length === 0 ? (
							<p className="mt-3 text-sm text-fg-muted">{t("sites.unpublished")}</p>
						) : (
							<ul className="mt-3 space-y-2 text-sm">
								{detail.versions.map((version) => (
									<li key={version.id} className="flex flex-wrap items-center gap-2">
										<span className="font-medium text-fg">{t("sites.version", { no: version.versionNo })}</span>
										<span className="text-xs text-fg-muted">{new Date(version.createdAt).toLocaleString(locale === "cs" ? "cs-CZ" : "en-GB")}</span>
										{site.publishedVersionId === version.id && (
											<span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700 dark:bg-blue-950 dark:text-blue-300">{t("sites.versionCurrent")}</span>
										)}
										{!readOnly && site.publishedVersionId !== version.id && (
											<button type="button" className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400" disabled={busy} onClick={() => void restoreVersion(version.id, "publish")}>
												{t("sites.versionRollback")}
											</button>
										)}
										{!readOnly && (
											<button type="button" className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400" disabled={busy} onClick={() => void restoreVersion(version.id, "draft")}>
												{t("sites.versionToDraft")}
											</button>
										)}
									</li>
								))}
							</ul>
						)}
					</section>

					<section className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
						<h2 className="text-base font-semibold text-fg">{t("sites.members")}</h2>
						<ul className="mt-3 space-y-2 text-sm">
							{detail.members.map((member) => (
								<li key={member.userId} className="flex items-center gap-2">
									<span className="min-w-0 flex-1 truncate text-fg-body">{member.name} · {member.email}</span>
									<span className="text-xs text-fg-muted">{t(`sites.role.${member.role}` as SiteStringKey)}</span>
									{isOwner && (
										<button
											type="button"
											className="text-xs font-medium text-red-600 hover:underline"
											disabled={busy}
											onClick={async () => {
												const data = await call(`/api/sites/${site.id}/members?userId=${encodeURIComponent(member.userId)}`, { method: "DELETE" });
												if (data) await load();
											}}
										>
											{t("sites.removeMember")}
										</button>
									)}
								</li>
							))}
						</ul>
						{isOwner && (
							<div className="mt-4 flex flex-wrap gap-2">
								<input value={memberEmail} onChange={(e) => setMemberEmail(e.target.value)} placeholder={t("sites.memberEmail")} className={`${inputClass} min-w-52 flex-1`} />
								<Select value={memberRole} onChange={(e) => setMemberRole(e.target.value as "editor" | "viewer")} className="h-10 px-2 text-sm">
									<option value="editor">{t("sites.role.editor")}</option>
									<option value="viewer">{t("sites.role.viewer")}</option>
								</Select>
								<button type="button" className={ghostButton} disabled={busy || !memberEmail.trim()} onClick={() => void addMember()}>
									{t("sites.addMember")}
								</button>
							</div>
						)}
					</section>

					<section className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
						<h2 className="text-base font-semibold text-fg">{t("sites.domains")}</h2>
						<p className="mt-2 text-xs text-fg-muted">{t("sites.domainHint")}</p>
						<ul className="mt-4 space-y-4 text-sm">
							{detail.domains.map((domain) => (
								<li key={domain.id} className="rounded-xl border border-line p-3">
									<div className="flex flex-wrap items-center gap-2">
										<span className="font-medium text-fg">{domain.domain}</span>
										<span className={`rounded-full px-2 py-0.5 text-xs font-medium ${domain.verifiedAt ? "bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300" : "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300"}`}>
											{domain.verifiedAt ? t("sites.domainVerified") : t("sites.domainPending")}
										</span>
										{isOwner && !domain.verifiedAt && (
											<button type="button" className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400" disabled={busy} onClick={() => void verifyDomain(domain.id)}>
												{t("sites.domainVerify")}
											</button>
										)}
										{isOwner && (
											<button
												type="button"
												className="ml-auto text-xs font-medium text-red-600 hover:underline"
												disabled={busy}
												onClick={async () => {
													if (!(await confirmDestructive(t("sites.domainRemoveConfirm")))) return;
													const data = await call(`/api/sites/${site.id}/domains/${domain.id}`, { method: "DELETE" });
													if (data) await load();
												}}
											>
												{t("sites.domainRemove")}
											</button>
										)}
									</div>
									{isOwner && !domain.verifiedAt && domain.txtName && domain.txtValue && (
										<div className="mt-3 space-y-2 text-xs">
											<div>
												<span className="font-medium text-fg-muted">{t("sites.domainTxtName")}: </span>
												<code className="break-all text-fg-body">{domain.txtName}</code>
												<button type="button" aria-label="Copy" className="ml-2 align-middle text-fg-muted hover:text-fg" onClick={() => copyText(domain.txtName!)}>
													{copied === domain.txtName ? <Check size={13} /> : <Copy size={13} />}
												</button>
											</div>
											<div>
												<span className="font-medium text-fg-muted">{t("sites.domainTxtValue")}: </span>
												<code className="break-all text-fg-body">{domain.txtValue}</code>
												<button type="button" aria-label="Copy" className="ml-2 align-middle text-fg-muted hover:text-fg" onClick={() => copyText(domain.txtValue!)}>
													{copied === domain.txtValue ? <Check size={13} /> : <Copy size={13} />}
												</button>
											</div>
										</div>
									)}
								</li>
							))}
						</ul>
						{isOwner && (
							<div className="mt-4 flex flex-wrap gap-2">
								<input value={newDomain} onChange={(e) => setNewDomain(e.target.value)} placeholder={t("sites.domainPlaceholder")} className={`${inputClass} min-w-52 flex-1`} />
								<button type="button" className={ghostButton} disabled={busy || !newDomain.trim()} onClick={() => void addDomain()}>
									<Plus size={15} /> {t("sites.domainAdd")}
								</button>
							</div>
						)}
					</section>
				</div>
			</main>
		</div>
	);
}
