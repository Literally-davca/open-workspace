import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";

export const ICON_ASSET_VERSION = "ow3";

const ROUTE_FAVICON_MAP: Array<[prefix: string, icon: string]> = [
	["/docs", WORKSPACE_APP_ICONS.docs],
	["/sheets", WORKSPACE_APP_ICONS.sheets],
	["/slides", WORKSPACE_APP_ICONS.slides],
	["/drive", WORKSPACE_APP_ICONS.drive],
	["/shared-drives", WORKSPACE_APP_ICONS.drive],
	["/inbox", WORKSPACE_APP_ICONS.mail],
	["/compose", WORKSPACE_APP_ICONS.mail],
	["/calendar", WORKSPACE_APP_ICONS.calendar],
	["/chat", WORKSPACE_APP_ICONS.chat],
	["/meet", WORKSPACE_APP_ICONS.meet],
	["/keep", WORKSPACE_APP_ICONS.keep],
	["/tasks", WORKSPACE_APP_ICONS.tasks],
	["/forms", WORKSPACE_APP_ICONS.forms],
	["/f/", WORKSPACE_APP_ICONS.forms],
	["/contacts", WORKSPACE_APP_ICONS.contacts],
	["/booking", WORKSPACE_APP_ICONS.booking],
	["/book/", WORKSPACE_APP_ICONS.booking],
	["/automate", WORKSPACE_APP_ICONS.automate],
	["/sites", WORKSPACE_APP_ICONS.sites],
	["/mind", WORKSPACE_APP_ICONS.mind],
	["/sign", WORKSPACE_APP_ICONS.sign],
	["/sign-doc/", WORKSPACE_APP_ICONS.sign],
	["/guard", WORKSPACE_APP_ICONS.guard],
	["/vault", WORKSPACE_APP_ICONS.vault],
	["/market", WORKSPACE_APP_ICONS.market],
	["/pdf", WORKSPACE_APP_ICONS.pdfcraft],
	["/figcraft", WORKSPACE_APP_ICONS.figcraft],
	["/photocraft", WORKSPACE_APP_ICONS.photocraft],
	["/vectorcraft", WORKSPACE_APP_ICONS.vectorcraft],
	["/designcraft", WORKSPACE_APP_ICONS.designcraft],
];

export function versionedAppIcon(src: string): string {
	if (!src || src.includes("?")) return src;
	return `${src}?v=${ICON_ASSET_VERSION}`;
}

export function getRouteFavicon(pathname: string | null | undefined): string | null {
	if (!pathname) return null;
	for (const [prefix, icon] of ROUTE_FAVICON_MAP) {
		if (pathname === prefix || pathname.startsWith(`${prefix}/`) || (prefix.endsWith("/") && pathname.startsWith(prefix))) {
			return versionedAppIcon(icon);
		}
	}
	return null;
}

function faviconType(href: string): string | null {
	if (href.startsWith("data:image/png")) return "image/png";
	const path = href.split(/[?#]/)[0].toLowerCase();
	if (path.endsWith(".svg")) return "image/svg+xml";
	if (path.endsWith(".png")) return "image/png";
	if (path.endsWith(".ico")) return "image/x-icon";
	return null;
}

const FAVICON_SELECTOR = 'link[rel~="icon"], link[rel="shortcut icon"]';
let desiredFaviconHref: string | null = null;
let faviconObserver: MutationObserver | null = null;

function applyFaviconHref(href: string) {
	const links = document.querySelectorAll<HTMLLinkElement>(FAVICON_SELECTOR);
	if (!links.length) {
		const link = document.createElement("link");
		link.rel = "icon";
		link.href = href;
		document.head.appendChild(link);
		return;
	}
	const type = faviconType(href);
	links.forEach((link) => {
		if (link.getAttribute("href") !== href) link.setAttribute("href", href);
		if (type) link.setAttribute("type", type);
		else link.removeAttribute("type");
		// The metadata sizes describe the packaged icons, not the route icon.
		link.removeAttribute("sizes");
	});
}

function setFaviconHref(href: string) {
	if (typeof document === "undefined") return;
	// The icon links in <head> are rendered by Next's metadata outlet and owned
	// by React: removing those nodes makes the next navigation's commit throw
	// "Cannot read properties of null (reading 'removeChild')" when React tries
	// to reconcile them, which discards the transition — the URL changes but
	// the previous screen stays until a reload. Rewrite the href in place
	// instead. The metadata outlet also inserts fresh packaged-icon links
	// during a navigation, sometimes after the route effect ran, so watch
	// <head> and re-apply the desired icon to any link that appears with a
	// different href. Attribute writes do not retrigger the childList watch.
	desiredFaviconHref = href;
	applyFaviconHref(href);
	if (!faviconObserver && document.head) {
		faviconObserver = new MutationObserver(() => {
			if (!desiredFaviconHref) return;
			const stale = [...document.querySelectorAll<HTMLLinkElement>(FAVICON_SELECTOR)]
				.some((link) => link.getAttribute("href") !== desiredFaviconHref);
			if (stale) applyFaviconHref(desiredFaviconHref);
		});
		faviconObserver.observe(document.head, { childList: true });
	}
}

/**
 * Updates `<link rel="icon">` to the given app icon, optionally compositing
 * a live screen-sharing badge dot in the top-right corner for OpenMeet tabs.
 */
export function applyDocumentFavicon(href: string, options?: { screenSharingBadge?: boolean }) {
	if (typeof document === "undefined" || !href) return;
	if (!options?.screenSharingBadge) {
		setFaviconHref(href);
		return;
	}
	const img = new Image();
	img.crossOrigin = "anonymous";
	img.onload = () => {
		try {
			const canvas = document.createElement("canvas");
			canvas.width = 64;
			canvas.height = 64;
			const ctx = canvas.getContext("2d");
			if (!ctx) {
				setFaviconHref(href);
				return;
			}
			ctx.drawImage(img, 0, 0, 64, 64);
			// Prominent screen-sharing indicator badge in top-right corner
			ctx.beginPath();
			ctx.arc(49, 15, 13, 0, Math.PI * 2);
			ctx.fillStyle = "#ffffff";
			ctx.fill();
			ctx.beginPath();
			ctx.arc(49, 15, 10, 0, Math.PI * 2);
			ctx.fillStyle = "#ef4444";
			ctx.fill();
			setFaviconHref(canvas.toDataURL("image/png"));
		} catch {
			setFaviconHref(href);
		}
	};
	img.onerror = () => setFaviconHref(href);
	img.src = href;
}
