import type { Metadata } from "next";

/**
 * Cache-busting version for the packaged Open Workspace icon artwork in `public/`.
 *
 * Browsers cache favicons by URL (in a store separate from the HTTP cache, which a
 * hard refresh does not reliably clear), so replacing the icon files at the same
 * URL leaves existing visitors with the old icon indefinitely. That is exactly what
 * happened when the Mailflare artwork was replaced with the OW four-squares icon:
 * the files changed, the URLs did not, and tabs kept showing the old icon.
 * Bump this whenever the packaged artwork changes.
 */
export const ICON_VERSION = "ow2";

export function versionedIconUrl(path: string, version: string = ICON_VERSION): string {
	return `${path}?v=${version}`;
}

/** The default (packaged) app icon, for `<img>` logos and notification badges. */
export const DEFAULT_ICON_URL = versionedIconUrl("/icon-96.png");
export const DEFAULT_ICON_192_URL = versionedIconUrl("/icon-192.png");

/**
 * The icon to show for this installation: the administrator's custom upload when
 * there is one, otherwise the packaged OW icon. `iconVersion` is the custom
 * icon's version (its upload time, see `getBranding`); without it the packaged
 * version is used so the URL still differs from the pre-OW unversioned one.
 */
export function brandingIconUrl(hasCustomIcon: boolean, iconVersion?: string): string {
	return hasCustomIcon ? versionedIconUrl("/api/branding/icon", iconVersion ?? ICON_VERSION) : DEFAULT_ICON_URL;
}

/**
 * `<link rel="icon">` set for the root layout (inherited by every module, auth,
 * setup and help page that does not override `icons`).
 *
 * Without a custom icon the tab icon is served straight from `public/` — it must
 * not go through `/api/branding/icon`, whose unversioned URL was the stale-cache
 * culprit and which also needs the database and license check to answer.
 * With a custom icon only that icon is offered: listing the packaged sizes next
 * to it would let the browser pick a packaged size over the custom upload.
 * The apple-touch icon stays the packaged one either way, as before, because a
 * custom upload may be a JPEG/GIF, which iOS does not accept there.
 */
export function metadataIcons(hasCustomIcon: boolean, iconVersion?: string): Metadata["icons"] {
	const apple = [{ url: versionedIconUrl("/apple-touch-icon.png"), sizes: "180x180", type: "image/png" }];
	if (hasCustomIcon) {
		return { icon: [{ url: brandingIconUrl(true, iconVersion) }], apple };
	}
	const favicon = versionedIconUrl("/favicon.ico");
	return {
		icon: [
			{ url: favicon, sizes: "16x16 32x32 48x48", type: "image/x-icon" },
			{ url: versionedIconUrl("/icon.svg"), sizes: "any", type: "image/svg+xml" },
			{ url: DEFAULT_ICON_URL, sizes: "96x96", type: "image/png" },
			{ url: DEFAULT_ICON_192_URL, sizes: "192x192", type: "image/png" },
		],
		shortcut: favicon,
		apple,
	};
}
