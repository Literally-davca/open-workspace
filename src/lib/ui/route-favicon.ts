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

function setFaviconHref(href: string) {
	if (typeof document === "undefined") return;
	document.querySelectorAll('link[rel~="icon"], link[rel="shortcut icon"]').forEach((el) => el.remove());
	const link = document.createElement("link");
	link.rel = "icon";
	link.href = href;
	document.head.appendChild(link);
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
