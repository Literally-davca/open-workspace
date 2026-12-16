"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { Branding } from "@/lib/branding/types";
import { brandingIconUrl, DEFAULT_ICON_URL } from "@/lib/branding/icons";
import type { BrandingContextValue } from "./branding-provider-types";
import { DEFAULT_BRANDING, fetchBranding } from "./branding-provider-utils";

// Re-exported so plugin apps can fall back to the packaged icon through the host surface.
export { DEFAULT_ICON_URL };

const BrandingContext = createContext<BrandingContextValue | null>(null);

export function BrandingProvider({ children, initialBranding }: { children: React.ReactNode; initialBranding?: Branding }) {
	const [branding, setBranding] = useState(initialBranding ?? DEFAULT_BRANDING);
	// Set when branding is (re)applied in this tab, e.g. right after the admin saves
	// a new custom icon; until then the server-supplied icon version is used.
	const [appliedIconVersion, setAppliedIconVersion] = useState<string | null>(null);

	function applyBranding(nextBranding: Branding) {
		const version = String(Date.now());
		setBranding(nextBranding);
		setAppliedIconVersion(version);
		if (document.title === "Open Workspace" || document.title === "Mailflare" || document.title === branding.appName) {
			document.title = nextBranding.appName;
		}
		// Point the tab icon at the new versioned URL as well: the server-rendered
		// <link rel="icon"> set still names the previous icon, and browsers cache
		// favicons per URL, so without this the tab keeps the old icon until a
		// full reload (and, at an unversioned URL, potentially far longer).
		document.querySelectorAll('link[rel~="icon"], link[rel="shortcut icon"]').forEach((link) => link.remove());
		const link = document.createElement("link");
		link.rel = "icon";
		link.href = brandingIconUrl(nextBranding.hasCustomIcon, version);
		document.head.appendChild(link);
	}

	async function refreshBranding() {
		applyBranding(await fetchBranding());
	}

	useEffect(() => {
		// The server layout already supplied the branding; refetching it on mount is
		// a second round trip that competes with the rest of the boot.
		if (!initialBranding) void fetchBranding().then(applyBranding);
	}, [initialBranding]);

	return (
		<BrandingContext.Provider value={{
			...branding,
			iconUrl: brandingIconUrl(branding.hasCustomIcon, appliedIconVersion ?? branding.iconVersion),
			refreshBranding,
		}}>
			{children}
		</BrandingContext.Provider>
	);
}

export function useBranding() {
	return useContext(BrandingContext) ?? {
		...DEFAULT_BRANDING,
		iconUrl: DEFAULT_ICON_URL,
		refreshBranding: async () => undefined,
	};
}
