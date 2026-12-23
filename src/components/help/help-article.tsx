"use client";

import Link from "next/link";
import { ArrowLeft, ChevronRight, Sparkles } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import {
	HELP_CATEGORIES,
	getHelpArticle,
	type HelpBlock,
	type HelpLocale,
} from "@/lib/help/articles";

function Block({ block }: { block: HelpBlock }) {
	const { t } = useLanguage();
	switch (block.kind) {
		case "heading":
			return <h2 className="mt-8 text-lg font-semibold text-fg first:mt-0">{block.text}</h2>;
		case "paragraph":
			return <p className="mt-3 text-[15px] leading-relaxed text-fg-body">{block.text}</p>;
		case "steps":
			return (
				<ol className="mt-3 list-decimal space-y-2 pl-6 text-[15px] leading-relaxed text-fg-body marker:text-fg-muted">
					{block.items.map((item) => (
						<li key={item}>{item}</li>
					))}
				</ol>
			);
		case "list":
			return (
				<ul className="mt-3 list-disc space-y-2 pl-6 text-[15px] leading-relaxed text-fg-body marker:text-fg-muted">
					{block.items.map((item) => (
						<li key={item}>{item}</li>
					))}
				</ul>
			);
		case "code":
			return (
				<pre className="mt-3 overflow-x-auto rounded-xl bg-surface-muted px-4 py-3 font-mono text-[13px] leading-relaxed text-fg">
					{block.text}
				</pre>
			);
		case "note":
			return (
				<p className="mt-4 rounded-xl border border-line bg-surface-muted px-4 py-3 text-sm leading-relaxed text-fg-body">
					{block.text}
				</p>
			);
		case "warning":
			return (
				<p className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
					{block.text}
				</p>
			);
		case "links":
			return (
				<nav aria-label={t("help.appLinks")} className="mt-6 border-t border-line pt-4">
					<p className="text-sm font-semibold text-fg">{t("help.appLinks")}</p>
					<ul className="mt-2 flex flex-wrap gap-2">
						{block.items.map((item) => (
							<li key={item.href}>
								<Link
									href={item.href}
									className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-muted px-3.5 py-1.5 text-sm font-medium text-blue-700 transition-colors hover:bg-surface hover:underline dark:text-blue-300"
								>
									{item.label}
									<ChevronRight aria-hidden="true" className="h-3.5 w-3.5 rtl:rotate-180" />
								</Link>
							</li>
						))}
					</ul>
				</nav>
			);
	}
}

/** Single help article with breadcrumb, structured body and related articles. */
export function HelpArticleView({ slug }: { slug: string }) {
	const { t, locale } = useLanguage();
	const lang: HelpLocale = locale.toLocaleLowerCase().startsWith("cs") ? "cs" : "en";
	const article = getHelpArticle(slug);

	if (!article) {
		return (
			<div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-14 text-center">
				<h1 className="text-2xl font-medium text-fg">{t("help.notFound")}</h1>
				<p className="mt-2 text-sm text-fg-muted">{t("help.notFoundHint")}</p>
				<Link
					href="/help"
					className="mt-6 inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-medium text-white hover:opacity-90"
				>
					{t("help.browseAll")}
				</Link>
			</div>
		);
	}

	const category = HELP_CATEGORIES.find((item) => item.id === article.category);
	const related = (article.related ?? [])
		.map((relatedSlug) => getHelpArticle(relatedSlug))
		.filter((item) => item !== undefined);

	return (
		<article className="mx-auto w-full max-w-3xl px-4 pb-16 pt-8 sm:pt-12">
			<nav aria-label={t("help.title")} className="flex flex-wrap items-center gap-1.5 text-sm text-fg-muted">
				<Link href="/help" className="inline-flex items-center gap-1.5 font-medium text-blue-700 hover:underline dark:text-blue-300">
					<ArrowLeft aria-hidden="true" className="h-4 w-4 rtl:rotate-180" />
					{t("help.backToHelp")}
				</Link>
				{category && (
					<>
						<ChevronRight aria-hidden="true" className="h-3.5 w-3.5 rtl:rotate-180" />
						<span>{category.label[lang]}</span>
					</>
				)}
			</nav>

			<h1 className="mt-5 text-3xl font-medium leading-tight text-fg">{article.title[lang]}</h1>
			<p className="mt-3 text-[15px] leading-relaxed text-fg-muted">{article.summary[lang]}</p>
			<div className="mt-4 flex flex-wrap items-center gap-2">
				<span className="rounded-full bg-surface-muted px-2.5 py-1 text-xs font-medium text-fg-muted">
					{article.audience === "admin"
						? lang === "cs"
							? "Administrátor"
							: "Administrator"
						: lang === "cs"
							? "Uživatel"
							: "User"}
				</span>
				<button
					type="button"
					onClick={() => window.dispatchEvent(new CustomEvent("ep:assistant-open"))}
					className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-1.5 text-xs font-medium text-fg-secondary transition-colors hover:bg-surface-muted hover:text-fg"
				>
					<Sparkles size={14} className="text-teal-600" />
					<span>{lang === "cs" ? "Zeptat se asistenta" : "Ask the assistant"}</span>
				</button>
			</div>

			<div className="mt-6 rounded-3xl border border-line bg-surface px-5 py-6 sm:px-8">
				{article.body[lang].map((block, index) => (
					<Block key={index} block={block} />
				))}
			</div>

			{related.length > 0 && (
				<section className="mt-10">
					<h2 className="text-base font-semibold text-fg">{t("help.related")}</h2>
					<ul className="mt-3 space-y-2">
						{related.map((item) => (
							<li key={item.slug}>
								<Link
									href={`/help/${item.slug}`}
									className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-[15px] font-medium text-fg transition-colors hover:bg-surface-muted"
								>
									{item.title[lang]}
									<ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-fg-muted rtl:rotate-180" />
								</Link>
							</li>
						))}
					</ul>
				</section>
			)}
		</article>
	);
}
