import type { Metadata } from "next";
import { HELP_ARTICLES, getHelpArticle } from "@/lib/help/articles";
import { HelpArticleView } from "@/components/help/help-article";
import { getHomeBranding } from "../../home-server-utils";

export function generateStaticParams() {
	return HELP_ARTICLES.map((article) => ({ slug: article.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
	const { slug } = await params;
	const article = getHelpArticle(slug);
	const { appName } = await getHomeBranding();
	return {
		title: article ? `${article.title.en} – Help – ${appName}` : `Help – ${appName}`,
		description: article?.summary.en,
	};
}

/** One help article. Unknown slugs render the localized not-found view. */
export default async function HelpArticlePage({ params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params;
	return (
		<main className="min-h-dvh bg-background">
			<HelpArticleView slug={slug} />
		</main>
	);
}
