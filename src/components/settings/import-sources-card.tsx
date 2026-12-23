"use client";

/**
 * Settings -> Import: Nextcloud / Microsoft 365 (patch46 segment C).
 * This is where the old OpenMarket "import-nextcloud-m365" entry lives now.
 * There is no one-click tenant migration; the card routes each data type to
 * the import path that actually exists today and says so plainly.
 */

import Link from "next/link";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";

const STRINGS = {
	en: {
		title: "Nextcloud / Microsoft 365",
		description:
			"No one-click tenant migration exists yet. Use the path that matches your data — each one below works today:",
		nextcloudFiles: "Nextcloud files",
		nextcloudFilesText:
			"Connect your Nextcloud as WebDAV external storage in Drive (server URL + app password), then copy files in. Calendar/contacts can move as .ics/.vcf exports through the file import above.",
		m365Mail: "Microsoft 365 mail",
		m365MailText:
			"Import mail over IMAP (outlook.office365.com, port 993, app password if your tenant allows it). OneDrive/SharePoint files have no direct importer yet — download them and upload to Drive.",
		useImap: "Use IMAP import",
		openDrive: "Open Drive external storage",
	},
	cs: {
		title: "Nextcloud / Microsoft 365",
		description:
			"Jednokliková migrace tenantu zatím neexistuje. Použijte cestu podle typu dat — každá níže dnes funguje:",
		nextcloudFiles: "Soubory z Nextcloudu",
		nextcloudFilesText:
			"Připojte Nextcloud jako WebDAV externí úložiště v Drive (URL serveru + heslo aplikace) a soubory zkopírujte. Kalendář/kontakty přesunete jako exporty .ics/.vcf přes import souboru výše.",
		m365Mail: "Pošta z Microsoft 365",
		m365MailText:
			"Poštu importujte přes IMAP (outlook.office365.com, port 993, heslo aplikace, pokud ho tenant dovolí). Soubory z OneDrive/SharePointu přímý importér zatím nemají — stáhněte je a nahrajte do Drive.",
		useImap: "Použít IMAP import",
		openDrive: "Otevřít externí úložiště v Drive",
	},
} as const;

export function ImportSourcesCard({ onUseImap }: { onUseImap: () => void }) {
	const { locale } = useLanguage();
	const t = STRINGS[locale.toLocaleLowerCase().startsWith("cs") ? "cs" : "en"];
	return (
		<section className="space-y-4">
			<div>
				<h2 className="text-base font-semibold">{t.title}</h2>
				<p className="mt-1 max-w-3xl text-sm text-neutral-500">{t.description}</p>
			</div>
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="rounded-2xl border border-neutral-200 bg-white p-5">
					<h3 className="text-sm font-semibold">{t.nextcloudFiles}</h3>
					<p className="mt-2 text-sm text-neutral-500">{t.nextcloudFilesText}</p>
					<Link
						href="/drive"
						className="mt-3 inline-flex rounded-full border border-neutral-200 px-3.5 py-1.5 text-sm font-medium hover:bg-neutral-50"
					>
						{t.openDrive}
					</Link>
				</div>
				<div className="rounded-2xl border border-neutral-200 bg-white p-5">
					<h3 className="text-sm font-semibold">{t.m365Mail}</h3>
					<p className="mt-2 text-sm text-neutral-500">{t.m365MailText}</p>
					<Button type="button" variant="outline" className="mt-3 rounded-full" onClick={onUseImap}>
						{t.useImap}
					</Button>
				</div>
			</div>
		</section>
	);
}
