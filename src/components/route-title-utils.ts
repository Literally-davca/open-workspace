import { settingsNavSections } from "@/components/settings/settings-nav-utils";
import type { TranslationKey } from "@/lib/i18n/types";

const staticRouteTitles: Array<[string, TranslationKey]> = [
	["/settings", "settings.nav.settings"],
	["/admin", "admin.title"],
	["/mailboxes", "admin.nav.mailboxes"],
	["/domains", "admin.nav.domains"],
	["/routing", "admin.nav.routing"],
	["/webhooks", "admin.nav.webhooks"],
	["/plugins", "admin.nav.plugins"],
	["/spam-filter", "admin.nav.spamFilter"],
	["/api-keys", "admin.nav.apiKeys"],
	["/general", "admin.nav.general"],
	["/agent", "admin.nav.agent"],
	["/accounts", "admin.nav.accounts"],
	["/activity", "admin.nav.activity"],
	["/backups", "admin.nav.backups"],
	["/branding", "admin.nav.branding"],
	["/licenses", "admin.nav.licenses"],
	["/ai-usage", "aiUsage.title"],
	["/calendar", "module.calendar"],
	["/booking", "module.booking"],
	["/drive", "drive.title"],
	["/shared-drives", "apps.sharedDrives"],
	["/docs", "module.docs"],
	["/sheets", "module.sheets"],
	["/slides", "module.slides"],
	["/contacts", "module.contacts"],
	["/chat", "module.chat"],
	["/meet", "module.meet"],
	["/forms", "module.forms"],
	["/keep", "module.keep"],
	["/tasks", "module.tasks"],
	["/automate", "module.automate"],
	["/sites", "apps.sites"],
	["/mind", "apps.mind"],
	["/sign", "apps.sign"],
	["/guard", "apps.guard"],
	["/vault", "apps.vault"],
	["/market", "apps.market"],
	["/tables", "apps.tables"],
	["/dashboards", "apps.dashboards"],
	["/crm", "apps.crm"],
	["/accounting", "apps.accounting"],
	["/overview", "overview.title"],
	["/editor", "apps.editor"],
	["/craft/pdfcraft", "apps.pdfcraft"],
	["/craft/figcraft", "apps.figcraft"],
	["/craft/photocraft", "apps.photocraft"],
	["/craft/vectorcraft", "apps.vectorcraft"],
	["/craft/designcraft", "apps.designcraft"],
	["/craft/wordcraft", "module.docs"],
	["/craft/gridcraft", "module.sheets"],
	["/craft/deckcraft", "module.slides"],
	["/launch", "launcher.title"],
	["/help", "help.title"],
	["/subscriptions", "navigation.subscriptions"],
	["/compose", "compose.pageTitle"],
];

const routeTitles: Array<[string, TranslationKey]> = [
	...staticRouteTitles,
	...settingsNavSections.flatMap((section) => section.items.map((item): [string, TranslationKey] => [item.href, item.labelKey])),
];

export function getRouteTitleKey(pathname: string): TranslationKey | null {
	// A help article titles itself ("<article> – Help – <app>") in its metadata.
	if (pathname.startsWith("/help/")) return null;
	let best: [string, TranslationKey] | null = null;
	for (const entry of routeTitles) {
		const [path] = entry;
		if (pathname !== path && !pathname.startsWith(`${path}/`)) continue;
		if (!best || path.length > best[0].length) best = entry;
	}
	return best ? best[1] : null;
}
