"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ChevronRight, HelpCircle, Search, Sparkles } from "@/components/icons";
import { useBranding } from "@/components/branding-provider";
import { useLanguage } from "@/components/language-provider";
import {
	HELP_CATEGORIES,
	filterHelpArticles,
	helpArticleModuleUnavailable,
	searchHelpArticles,
	type HelpArticle,
	type HelpAudience,
	type HelpLocale,
} from "@/lib/help/articles";
import { useVisibleApps } from "@/plugins/use-visible-apps";

function useHelpLocale(): HelpLocale {
	const { locale } = useLanguage();
	return locale.toLocaleLowerCase().startsWith("cs") ? "cs" : "en";
}

function ArticleRow({
	article,
	lang,
	moduleUnavailable,
}: {
	article: HelpArticle;
	lang: HelpLocale;
	moduleUnavailable?: boolean;
}) {
	const isCs = lang === "cs";
	return (
		<Link
			href={`/help/${article.slug}`}
			className="group flex items-start gap-3 rounded-2xl border border-line bg-surface px-4 py-3.5 transition-colors hover:bg-surface-muted"
		>
			<HelpCircle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-fg-muted" />
			<span className="min-w-0 flex-1">
				<span className="block text-[15px] font-medium text-fg group-hover:underline">
					{article.title[lang]}
				</span>
				<span className="mt-0.5 block text-sm text-fg-muted">{article.summary[lang]}</span>
				<span className="mt-1.5 flex flex-wrap gap-1.5">
					<span className="rounded-full bg-surface-muted px-2 py-0.5 text-[11px] font-medium text-fg-muted">
						{article.audience === "admin" ? (isCs ? "Administrátor" : "Administrator") : isCs ? "Uživatel" : "User"}
					</span>
					{moduleUnavailable ? (
						<span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200">
							{isCs ? "Modul není zapnutý" : "Module not enabled"}
						</span>
					) : null}
				</span>
			</span>
			<ChevronRight aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-fg-muted rtl:rotate-180" />
		</Link>
	);
}

/** Help center home: contextual ?module= filter, sidebar chapters, full-text search, and "Ask the assistant". */
export function HelpCenter() {
	const { t } = useLanguage();
	const branding = useBranding();
	const lang = useHelpLocale();
	const isCs = lang === "cs";
	const searchParams = useSearchParams();
	const initialModule = searchParams?.get("module") ?? "";
	const [query, setQuery] = useState(initialModule);
	const [activeCategory, setActiveCategory] = useState<string>("all");
	const [audience, setAudience] = useState<HelpAudience | "all">("all");
	const [onlyEnabledModules, setOnlyEnabledModules] = useState(true);
	const visibleApps = useVisibleApps();
	const enabledModuleIds = useMemo(
		() =>
			visibleApps
				? new Set(visibleApps.map((app) => app.id.replace(/^app-/, "")))
				: null,
		[visibleApps],
	);

	useEffect(() => {
		if (initialModule) setQuery(initialModule);
	}, [initialModule]);

	const searching = query.trim().length > 0;
	// Search covers everything (with badges); browsing honours the filters.
	const results = useMemo(
		() => filterHelpArticles(searchHelpArticles(query), { audience }),
		[query, audience],
	);

	const categories = useMemo(
		() =>
			HELP_CATEGORIES.map((cat) => ({
				...cat,
				articles: filterHelpArticles(searchHelpArticles(""), {
					audience,
					enabledModuleIds,
					onlyEnabledModules,
				}).filter((article) => article.category === cat.id),
			})).filter((c) => c.articles.length > 0),
		[audience, enabledModuleIds, onlyEnabledModules],
	);

	const visibleCategories = useMemo(
		() => (activeCategory === "all" ? categories : categories.filter((c) => c.id === activeCategory)),
		[categories, activeCategory],
	);

	return (
		<div className="mx-auto w-full max-w-6xl px-4 pb-16 pt-6 sm:pt-10">
			<header className="mb-8 flex flex-wrap items-center gap-3">
				<Link
					href="/launch"
					aria-label={t("workspace.moduleDisabled.backToLauncher")}
					title={t("workspace.moduleDisabled.backToLauncher")}
					className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-fg-secondary transition-colors hover:bg-surface-muted"
				>
					<ArrowLeft aria-hidden="true" className="h-5 w-5 rtl:rotate-180" />
				</Link>
				<img src={branding.iconUrl} alt="" className="h-8 w-8 shrink-0" />
				<span className="truncate text-lg font-semibold tracking-tight text-fg">{branding.appName}</span>
				<span aria-hidden="true" className="h-5 w-px shrink-0 bg-line" />
				<span className="truncate text-lg text-fg-muted">{t("help.title")}</span>
				<button
					type="button"
					onClick={() => window.dispatchEvent(new CustomEvent("ep:assistant-open"))}
					className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-1.5 text-xs font-medium text-fg-secondary transition-colors hover:bg-surface-muted hover:text-fg"
				>
					<Sparkles size={14} className="text-teal-600" />
					<span>{isCs ? "Zeptat se asistenta" : "Ask the assistant"}</span>
				</button>
			</header>

			<div className="mx-auto max-w-2xl text-center">
				<h1 className="text-3xl font-medium text-fg sm:text-4xl">{t("help.heading")}</h1>
				<div className="relative mt-6">
					<Search
						aria-hidden="true"
						className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-fg-muted"
					/>
					<input
						type="search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						aria-label={t("help.searchLabel")}
						placeholder={t("help.searchPlaceholder")}
						className="h-12 w-full rounded-full border border-line bg-surface pl-12 pr-4 text-[15px] text-fg shadow-sm outline-none placeholder:text-fg-muted focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30 dark:focus:border-blue-400"
					/>
				</div>
			</div>

			<div className="mt-8 flex flex-wrap items-center gap-2">
				{(
					[
						{ id: "all", label: isCs ? "Vše" : "All" },
						{ id: "user", label: isCs ? "Uživatel" : "User" },
						{ id: "admin", label: isCs ? "Administrátor" : "Administrator" },
					] as const
				).map((chip) => (
					<button
						key={chip.id}
						type="button"
						aria-pressed={audience === chip.id}
						onClick={() => setAudience(chip.id)}
						className={`rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${
							audience === chip.id
								? "border-teal-600 bg-teal-600/12 text-teal-700 dark:text-teal-300"
								: "border-line bg-surface text-fg-secondary hover:bg-surface-muted"
						}`}
					>
						{chip.label}
					</button>
				))}
				<label className="ml-2 inline-flex cursor-pointer items-center gap-2 text-sm text-fg-secondary">
					<input
						type="checkbox"
						checked={onlyEnabledModules}
						onChange={(event) => setOnlyEnabledModules(event.target.checked)}
						className="h-4 w-4 accent-teal-600"
					/>
					{isCs ? "Jen zapnuté moduly" : "Only enabled modules"}
				</label>
			</div>

			<div className="mt-10 flex flex-col gap-6 lg:flex-row">
				{!searching ? (
					<aside className="w-full shrink-0 lg:w-56">
						<nav aria-label={isCs ? "Kapitoly nápovědy" : "Help chapters"} className="sticky top-6 space-y-1">
							<button
								type="button"
								onClick={() => setActiveCategory("all")}
								className={`block w-full rounded-xl px-3 py-2 text-left text-sm font-medium transition-colors ${
									activeCategory === "all" ? "bg-teal-600/12 text-teal-700 dark:text-teal-300" : "text-fg-secondary hover:bg-surface-muted"
								}`}
							>
								{isCs ? "Všechny kategorie" : "All categories"}
							</button>
							{categories.map((cat) => (
								<button
									key={cat.id}
									type="button"
									onClick={() => setActiveCategory(cat.id)}
									className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm font-medium transition-colors ${
										activeCategory === cat.id ? "bg-teal-600/12 text-teal-700 dark:text-teal-300" : "text-fg-secondary hover:bg-surface-muted"
									}`}
								>
									<span className="truncate">{cat.label[lang]}</span>
									<span className="text-xs text-fg-muted">{cat.articles.length}</span>
								</button>
							))}
						</nav>
					</aside>
				) : null}

				<div className="min-w-0 flex-1">
					{searching ? (
						<section aria-live="polite">
							<p className="text-sm text-fg-muted">{t("help.resultsCount", { count: results.length })}</p>
							{results.length === 0 ? (
								<p className="mt-4 rounded-2xl border border-line bg-surface px-4 py-6 text-center text-sm text-fg-muted">
									{t("help.noResults", { query: query.trim() })}
								</p>
							) : (
								<div className="mt-4 space-y-2">
									{results.map((article) => (
										<ArticleRow key={article.slug} article={article} lang={lang} moduleUnavailable={helpArticleModuleUnavailable(article, enabledModuleIds)} />
									))}
								</div>
							)}
						</section>
					) : (
						<div className="space-y-8">
							{visibleCategories.map((cat) => (
								<section key={cat.id}>
									<h2 className="mb-3 text-xs font-semibold tracking-wide text-fg-muted uppercase">
										{cat.label[lang]}
									</h2>
									<div className="space-y-2">
										{cat.articles.map((article) => (
											<ArticleRow key={article.slug} article={article} lang={lang} moduleUnavailable={helpArticleModuleUnavailable(article, enabledModuleIds)} />
										))}
									</div>
								</section>
							))}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
