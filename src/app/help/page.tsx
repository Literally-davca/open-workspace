import type { Metadata } from "next";
import { HelpCenter } from "@/components/help/help-center";

export const metadata: Metadata = {
	title: "Help",
	description: "Help articles for Open Workspace: mail, Drive, editors, desktop app, administration and troubleshooting.",
};

/** Integrated help center (Google-style). Public, so it also works before sign-in. */
export default function HelpPage() {
	return (
		<main className="min-h-dvh bg-background">
			<HelpCenter />
		</main>
	);
}
