"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowLeft, ChevronRight, HelpCircle, Search } from "@/components/icons";
import { useBranding } from "@/components/branding-provider";
import { useLanguage } from "@/components/language-provider";
import {
	HELP_CATEGORIES,
	helpArticlesByCategory,
	searchHelpArticles,
	type HelpArticle,
	type HelpLocale,
} from "@/lib/help/articles";

function useHelpLocale(): HelpLocale {
	const { locale } = useLanguage();
	return locale.toLocaleLowerCase().startsWith("cs") ? "cs" : "en";
}

function ArticleRow({ article, lang }: { article: HelpArticle; lang: HelpLocale }) {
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
			</span>
			<ChevronRight aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-fg-muted rtl:rotate-180" />
		</Link>
	);
}

/** Help center home: search across titles/keywords, then articles by category. */
export function HelpCenter() {
	const { t } = useLanguage();
	const branding = useBranding();
	const lang = useHelpLocale();
	const [query, setQuery] = useState("");
	const searching = query.trim().length > 0;
	const results = useMemo(() => searchHelpArticles(query), [query]);

	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-6 sm:pt-10">
			<header className="mb-10 flex items-center gap-3">
				<Link href="/launch" aria-label={t("workspace.moduleDisabled.backToLauncher")} title={t("workspace.moduleDisabled.backToLauncher")} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-fg-secondary transition-colors hover:bg-surface-muted">
					<ArrowLeft aria-hidden="true" className="h-5 w-5 rtl:rotate-180" />
				</Link>
				<img src={branding.iconUrl} alt="" className="h-8 w-8 shrink-0" />
				<span className="truncate text-lg font-semibold tracking-tight text-fg">{branding.appName}</span>
				<span aria-hidden="true" className="h-5 w-px shrink-0 bg-line" />
				<span className="truncate text-lg text-fg-muted">{t("help.title")}</span>
			</header>
			<h1 className="text-center text-3xl font-medium text-fg sm:text-4xl">{t("help.heading")}</h1>

			<div className="relative mx-auto mt-7 max-w-xl">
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

			{searching ? (
				<section className="mt-10" aria-live="polite">
					<p className="text-sm text-fg-muted">{t("help.resultsCount", { count: results.length })}</p>
					{results.length === 0 ? (
						<p className="mt-4 rounded-2xl border border-line bg-surface px-4 py-6 text-center text-sm text-fg-muted">
							{t("help.noResults", { query: query.trim() })}
						</p>
					) : (
						<div className="mt-4 space-y-2">
							{results.map((article) => (
								<ArticleRow key={article.slug} article={article} lang={lang} />
							))}
						</div>
					)}
				</section>
			) : (
				<div className="mt-12 space-y-10">
					{HELP_CATEGORIES.map((category) => {
						const articles = helpArticlesByCategory(category.id);
						if (articles.length === 0) return null;
						return (
							<section key={category.id} aria-labelledby={`help-category-${category.id}`}>
								<h2 id={`help-category-${category.id}`} className="text-lg font-semibold text-fg">
									{category.label[lang]}
								</h2>
								<p className="mt-0.5 text-sm text-fg-muted">{category.description[lang]}</p>
								<div className="mt-3 space-y-2">
									{articles.map((article) => (
										<ArticleRow key={article.slug} article={article} lang={lang} />
									))}
								</div>
							</section>
						);
					})}
				</div>
			)}
		</div>
	);
}
