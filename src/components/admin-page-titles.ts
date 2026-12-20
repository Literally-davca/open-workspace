import type { TranslationKey } from "@/lib/i18n/types";

// Titles shown in the phone top bar, keyed by exact path. Detail pages are absent on purpose:
// they keep their own in-page heading.
export const adminPageTitles: Record<string, TranslationKey> = {
	"/admin": "admin.title",
	"/mailboxes": "admin.nav.mailboxes",
	"/groups": "mail.groups.title",
	"/domains": "admin.nav.domains",
	"/deliverability": "admin.nav.deliverability",
	"/routing": "admin.nav.routing",
	"/webhooks": "admin.nav.webhooks",
	"/plugins": "admin.nav.plugins",
	"/system": "admin.nav.system",
	"/spam-filter": "admin.nav.spamFilter",
	"/scanning": "admin.nav.scanning",
	"/api-keys": "admin.section.apiKeysTitle",
	"/general": "admin.nav.general",
	"/agent": "admin.nav.agent",
	"/accounts": "admin.nav.accounts",
	"/activity": "admin.nav.activity",
	"/backups": "admin.nav.backups",
	"/branding": "admin.nav.branding",
	"/licenses": "admin.nav.licenses",
	"/ai-usage": "admin.page.aiUsage",
	"/guard": "apps.guard",
	"/vault": "apps.vault",
};
