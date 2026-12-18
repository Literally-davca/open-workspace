export type HighlightTargetDef = {
	id: string;
	route: string;
	labelCs: string;
	labelEn: string;
	adminOnly?: boolean;
	description: string;
};

/**
 * Central registry of spotlight-highlightable UI anchors (`data-ow-highlight="<id>"`).
 * Shared by the UI and AI assistant so the assistant only links to real routes and IDs.
 */
export const HIGHLIGHT_TARGETS: HighlightTargetDef[] = [
	{ id: "quick-connect", route: "/settings/desktop", labelCs: "Rychlé připojení aplikace", labelEn: "Quick app connect", description: "1-click desktop connect, mobile QR code, and Apple/Thunderbird profiles" },
	{ id: "side-panel-customize", route: "/drive", labelCs: "Přizpůsobení bočního panelu", labelEn: "Side panel customization", description: "Customize right companion panel apps and custom links" },
	{ id: "editor-ribbon", route: "/docs", labelCs: "Pás karet (Ribbon)", labelEn: "Editor ribbon", description: "Word/Office-style ribbon and display mode chevron" },
	{ id: "editor-font-picker", route: "/docs", labelCs: "Výběr a banka fontů", labelEn: "Font picker & bank", description: "Font selector, custom font upload, and self-hosted font bank" },
	{ id: "editor-ribbon-styles", route: "/docs", labelCs: "Styly a nadpisy", labelEn: "Styles & headings", description: "Heading styles and headings configurator" },
	{ id: "editor-ribbon-insert", route: "/docs", labelCs: "Vkládání obsahu (obrázky, odkazy, grafy)", labelEn: "Insert tools", description: "Insert images, links, tables, and charts" },
	{ id: "ai-provider", route: "/agent", labelCs: "Nastavení AI providera a modelů", labelEn: "AI provider & models", adminOnly: true, description: "Configure AI provider, chat models, and image generation model" },
	{ id: "ai-image-model", route: "/agent", labelCs: "Model pro generování obrázků", labelEn: "AI image generation model", adminOnly: true, description: "Configure optional dedicated AI image generation model" },
	{ id: "drive-encryption", route: "/plugins", labelCs: "Šifrování OW Drive", labelEn: "Drive encryption", adminOnly: true, description: "At-rest encryption policy for OW Drive" },
	{ id: "appearance", route: "/settings/appearance", labelCs: "Vzhled a motivy", labelEn: "Appearance & themes", description: "Global and per-module theme preferences" },
	{ id: "security-2fa", route: "/inbox?settings=security", labelCs: "Zabezpečení, Passkeys a 2FA", labelEn: "Security, Passkeys & 2FA", description: "Add passkey, two-step verification, password, and security settings" },
	{ id: "ai-memory", route: "/inbox?settings=ai-memory", labelCs: "AI paměť", labelEn: "AI Memory", description: "Configure AI memory consents, view and edit saved memories" },
	{ id: "meet-diagnostics", route: "/meet", labelCs: "Diagnostika OpenMeet / LiveKit", labelEn: "OpenMeet / LiveKit diagnostics", description: "Test LiveKit WebRTC connectivity, TURN and media ports" },
	{ id: "devices", route: "/settings/devices", labelCs: "Připojená zařízení", labelEn: "Connected devices", description: "View and revoke connected desktop and mobile devices" },
	{ id: "dav-sync", route: "/settings/app-passwords", labelCs: "CalDAV / CardDAV / WebDAV synchronizace", labelEn: "DAV sync & app passwords", description: "App passwords and external mail/calendar client setup" },
];

export function buildHighlightUrl(route: string, highlightId: string): string {
	const sep = route.includes("?") ? "&" : "?";
	return `${route}${sep}highlight=${encodeURIComponent(highlightId)}`;
}

export function buildPluginHighlightUrl(pluginOrModuleId: string, scope: "admin" | "user"): string {
	const base = scope === "admin" ? "/plugins" : "/settings/plugins";
	return buildHighlightUrl(base, `plugin-${pluginOrModuleId}`);
}
