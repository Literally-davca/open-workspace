import type { SettingsNavSection } from "./settings-nav-types";

export const settingsNavSections: SettingsNavSection[] = [
	{
		id: "account-appearance",
		labelFallback: { cs: "Účet a vzhled", en: "Account & Appearance" },
		items: [
			{
				href: "/settings/account",
				searchPrefixes: ["accountSettings.", "settings.account.", "settings.profile.", "settings.timeZone.", "settings.signature.", "settings.forwarding", "avatar.", "language."],
				labelKey: "settings.nav.account",
			},
			{
				href: "/settings/appearance",
				searchPrefixes: ["settingsPage.appearance.", "settings.theme.", "settings.reading.", "settings.threading."],
				labelKey: "settings.nav.appearance",
			},
		],
	},
	{
		id: "security-access",
		labelFallback: { cs: "Zabezpečení a přístup", en: "Security & Access" },
		items: [
			{
				href: "/settings/security",
				searchPrefixes: ["settingsPage.security.", "settings.password.", "signIn.", "passkey.", "twoStep.", "mfa.", "devices."],
				labelKey: "settings.nav.security",
			},
			{
				href: "/settings/app-passwords",
				searchPrefixes: ["appPasswords.", "settingsPage.appPasswords.", "emailClients."],
				labelKey: "settings.nav.appPasswords",
			},
			{
				href: "/settings/api-keys",
				searchPrefixes: ["apiKeys."],
				labelKey: "settings.nav.apiKeys",
			},
		],
	},
	{
		id: "ai-docs",
		labelFallback: { cs: "AI a dokumenty", en: "AI & Documents" },
		items: [
			{
				href: "/settings/ai-memory",
				searchPrefixes: ["aiMemory."],
				labelKey: "settings.nav.aiMemory",
			},
			{
				href: "/settings/documents",
				searchPrefixes: ["rag."],
				labelKey: "settings.nav.documents",
			},
			{
				href: "/settings/mcp-credentials",
				searchPrefixes: ["mcp."],
				labelKey: "settings.nav.mcpCredentials",
			},
		],
	},
	{
		id: "mail",
		labelFallback: { cs: "Pošta", en: "Mail" },
		requiredAppId: "app-email",
		items: [
			{
				href: "/settings/inbox",
				requiredAppId: "app-email",
				searchPrefixes: ["settingsPage.inbox.", "settings.recipient.", "settings.compose.", "settings.shortcuts.", "settings.notifications.", "settings.push.", "settings.spam.", "settings.promotions.", "settings.remoteContent.", "settings.trash.", "settings.autoReply."],
				labelKey: "settings.nav.inbox",
			},
			{
				href: "/settings/rules",
				requiredAppId: "app-email",
				searchPrefixes: ["rules.", "routing."],
				labelKey: "settings.nav.rules",
			},
			{
				href: "/settings/mailboxes",
				requiresMailboxAccess: true,
				requiredAppId: "app-email",
				searchPrefixes: ["mailboxes.", "mailbox.", "aliases."],
				labelKey: "admin.nav.mailboxes",
			},
			{
				href: "/settings/import",
				requiredAppId: "app-email",
				searchPrefixes: ["import.", "takeout."],
				labelKey: "settings.nav.import",
			},
			{
				href: "/settings/export",
				requiredAppId: "app-email",
				searchPrefixes: ["export."],
				labelKey: "settings.nav.export",
			},
		],
	},
	{
		id: "apps-sync",
		labelFallback: { cs: "Aplikace a synchronizace", en: "Apps & Sync" },
		items: [
			{
				href: "/settings/desktop",
				searchPrefixes: ["settingsPage.desktop."],
				labelKey: "settings.nav.desktop",
			},
		],
	},
];

export function isActiveSettingsPath(pathname: string, href: string) {
	return pathname === href || pathname.startsWith(`${href}/`);
}
