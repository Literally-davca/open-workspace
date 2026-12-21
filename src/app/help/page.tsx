import type { Metadata } from "next";
import { Suspense } from "react";
import { HelpCenter } from "@/components/help/help-center";
import { getHomeBranding } from "../home-server-utils";

export async function generateMetadata(): Promise<Metadata> {
	const { appName } = await getHomeBranding();
	return {
		title: `Help – ${appName}`,
		description: "Help articles for Open Workspace: mail, Drive, editors, desktop app, administration and troubleshooting.",
	};
}

/** Integrated help center (Google-style). Public, so it also works before sign-in. */
export default function HelpPage() {
	return (
		<main className="min-h-dvh bg-background">
			<Suspense fallback={null}>
				<HelpCenter />
			</Suspense>
		</main>
	);
}
