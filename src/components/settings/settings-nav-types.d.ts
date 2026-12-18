import type { TranslationKey } from "@/lib/i18n/types";

export type SettingsNavItem = {
	href: string;
	labelKey: TranslationKey;
	requiresMailboxAccess?: boolean;
	/** Hide item when this OW app/module is disabled (e.g. "app-email"). */
	requiredAppId?: string;
	/** Text keys the page uses, so a search can find a setting by its wording. */
	searchPrefixes: string[];
};

export type SettingsNavSection = {
	id: string;
	labelKey?: TranslationKey;
	labelFallback?: { cs: string; en: string };
	requiredAppId?: string;
	items: SettingsNavItem[];
};
