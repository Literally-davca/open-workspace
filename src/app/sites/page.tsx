"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { ExternalLink, Globe2, Plus } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { siteText } from "@/lib/sites/i18n";
import type { SiteRole } from "@/lib/sites/permissions";
import type { SiteRow } from "@/lib/sites/store";

type SiteListItem = SiteRow & { role: SiteRole };

export default function SitesHubPage() {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: Parameters<typeof siteText>[1], vars?: Record<string, string | number>) => siteText(locale, key, vars),
		[locale],
	);
	const router = useRouter();
	const [sites, setSites] = useState<SiteListItem[]>([]);
	const [loading, setLoading] = useState(true);
	const [creating, setCreating] = useState(false);
	const [newTitle, setNewTitle] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [titleError, setTitleError] = useState<string | null>(null);
	const titleRef = useRef<HTMLInputElement>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const res = await authFetch("/api/sites");
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = (await res.json()) as { sites?: SiteListItem[] };
			setSites(data.sites ?? []);
		} catch {
			setError(t("sites.errorLoad"));
		} finally {
			setLoading(false);
		}
	}, [t]);

	useEffect(() => {
		void load();
	}, [load]);

	async function createSite() {
		const title = newTitle.trim();
		if (!title) {
			// An empty title used to silently become "Untitled site"; say so
			// next to the field and put the cursor there instead.
			setTitleError(t("sites.titleRequired"));
			titleRef.current?.focus();
			return;
		}
		setTitleError(null);
		setCreating(true);
		setError(null);
		try {
			const res = await authFetch("/api/sites", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title }),
			});
			const data = (await res.json().catch(() => ({}))) as { site?: SiteListItem; error?: string };
			if (!res.ok || !data.site) {
				setError(data.error || t("sites.errorCreate"));
				toast.error(data.error || t("sites.errorCreate"));
				setCreating(false);
				return;
			}
			router.push(`/sites/${data.site.id}`);
		} catch {
			setError(t("sites.errorCreate"));
			toast.error(t("sites.errorCreate"));
			setCreating(false);
		}
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader sticky icon={WORKSPACE_APP_ICONS.sites} title={t("sites.title")} href="/sites" search={<HeaderPaletteSearch />} />
			<main className="mx-auto w-full max-w-5xl px-4 py-8 max-md:pb-24 sm:px-6">
				<p className="text-sm text-fg-muted">{t("sites.subtitle")}</p>
				<div className="mt-6 flex flex-wrap items-center gap-3">
					<input
						ref={titleRef}
						value={newTitle}
						aria-invalid={titleError ? true : undefined}
						aria-describedby={titleError ? "sites-new-title-error" : undefined}
						onChange={(event) => {
							setNewTitle(event.target.value);
							if (event.target.value.trim()) setTitleError(null);
						}}
						onKeyDown={(event) => {
							if (event.key === "Enter") void createSite();
						}}
						placeholder={t("sites.siteTitle")}
						className={`min-w-56 flex-1 rounded-full border bg-surface px-4 py-2 text-sm text-fg outline-none focus:border-blue-500 ${titleError ? "border-red-500" : "border-line"}`}
					/>
					<button
						type="button"
						onClick={() => void createSite()}
						disabled={creating}
						className="inline-flex items-center gap-2 rounded-full bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
					>
						<Plus size={16} /> {t("sites.new")}
					</button>
				</div>
				{titleError && (
					<p id="sites-new-title-error" role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{titleError}</p>
				)}
				{error && <p className="mt-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">{error}</p>}
				{loading ? (
					<p className="mt-10 text-sm text-fg-muted">{t("sites.loading")}</p>
				) : sites.length === 0 ? (
					<p className="mt-10 text-sm text-fg-muted">{t("sites.empty")}</p>
				) : (
					<ul className="mt-8 grid gap-4 sm:grid-cols-2">
						{sites.map((site) => (
							<li key={site.id} className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
								<div className="flex items-start justify-between gap-3">
									<Link href={`/sites/${site.id}`} className="min-w-0">
										<span className="block truncate text-base font-semibold text-fg hover:underline">{site.title}</span>
										<span className="mt-0.5 block truncate text-xs text-fg-muted">/s/{site.slug}</span>
									</Link>
									<span
										className="h-8 w-8 shrink-0 rounded-lg"
										style={{ backgroundColor: site.themeColor }}
										aria-hidden
									/>
								</div>
								<div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
									<span className="rounded-full border border-line px-2.5 py-1 text-fg-body">
										{site.visibility === "public" ? t("sites.visibility.public") : t("sites.visibility.internal")}
									</span>
									<span className="rounded-full border border-line px-2.5 py-1 text-fg-body">
										{site.publishedVersionId ? t("sites.published") : t("sites.unpublished")}
									</span>
									<span className="rounded-full border border-line px-2.5 py-1 text-fg-body">
										{t(`sites.role.${site.role}` as Parameters<typeof siteText>[1])}
									</span>
									{site.publishedVersionId && (
										<a
											href={`/s/${site.slug}`}
											target="_blank"
											rel="noreferrer"
											className="ml-auto inline-flex items-center gap-1 font-medium text-blue-600 hover:underline dark:text-blue-400"
										>
											<Globe2 size={14} /> {t("sites.viewSite")} <ExternalLink size={12} />
										</a>
									)}
								</div>
							</li>
						))}
					</ul>
				)}
			</main>
		</div>
	);
}
