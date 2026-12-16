import type { MetadataRoute } from "next";
import { versionedIconUrl } from "@/lib/branding/icons";

export default function manifest(): MetadataRoute.Manifest {
	return {
		name: "OpenWorkspace",
		short_name: "OpenWorkspace",
		description: "Lightweight self-hosted collaborative workspace.",
		id: "/",
		scope: "/",
		start_url: "/",
		display: "standalone",
		background_color: "#ffffff",
		theme_color: "#f6f8fc",
		icons: [
			{ src: versionedIconUrl("/icon-192.png"), sizes: "192x192", type: "image/png" },
			{ src: versionedIconUrl("/icon-512.png"), sizes: "512x512", type: "image/png" },
			{ src: versionedIconUrl("/icon-maskable-512.png"), sizes: "512x512", type: "image/png", purpose: "maskable" },
		],
	};
}
