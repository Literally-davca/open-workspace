"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useBranding } from "@/components/branding-provider";
import { useLanguage } from "@/components/language-provider";
import { brandingIconUrl } from "@/lib/branding/icons";
import { applyDocumentFavicon, getRouteFavicon } from "@/lib/ui/route-favicon";
import { getRouteTitleKey } from "./route-title-utils";

export function RouteTitle() {
	const pathname = usePathname();
	const { t } = useLanguage();
	const { appName, hasCustomIcon, iconVersion } = useBranding();
	const key = getRouteTitleKey(pathname);
	const title = key ? `${t(key)} – ${appName}` : null;

	useEffect(() => {
		if (title) document.title = title;
	}, [title]);

	useEffect(() => {
		const routeIcon = getRouteFavicon(pathname);
		const fallback = brandingIconUrl(hasCustomIcon, iconVersion);
		applyDocumentFavicon(routeIcon ?? fallback);
	}, [pathname, hasCustomIcon, iconVersion]);

	return null;
}
