import type { WorkspaceModuleId } from "./modules";

export type CraftAppId =
	| "wordcraft"
	| "gridcraft"
	| "deckcraft"
	| "pdfcraft"
	| "figcraft"
	| "photocraft"
	| "vectorcraft"
	| "designcraft";

export type CraftAppDef = {
	id: CraftAppId;
	name: string;
	tagline: string;
	repo: string;
	webDir: string;
	category: "office" | "pdf" | "creative";
	/** Corresponding workspace module ID in Admin -> /plugins */
	moduleId: WorkspaceModuleId;
	accentColor: string;
	extensions: string[];
	defaultExt: string;
	defaultMime: string;
	nativeFallbackPath?: (fileId: string) => string;
};

export const CRAFT_APPS: Record<CraftAppId, CraftAppDef> = {
	wordcraft: {
		id: "wordcraft",
		name: "WordCraft",
		tagline: "Pure-Rust WebAssembly .docx word processor & PDF exporter (0 MB server RAM)",
		repo: "storytold/wordcraft",
		webDir: "apps/wordcraft-web",
		category: "office",
		moduleId: "docs",
		accentColor: "#2563eb",
		extensions: ["docx", "doc", "odt", "rtf"],
		defaultExt: "docx",
		defaultMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		nativeFallbackPath: (id) => `/docs/${id}`,
	},
	gridcraft: {
		id: "gridcraft",
		name: "GridCraft",
		tagline: "Pure-Rust WebAssembly .xlsx spreadsheet engine with charts & sparklines",
		repo: "storytold/gridcraft",
		webDir: "apps/gridcraft-web",
		category: "office",
		moduleId: "sheets",
		accentColor: "#059669",
		extensions: ["xlsx", "xls", "ods", "csv"],
		defaultExt: "xlsx",
		defaultMime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		nativeFallbackPath: (id) => `/sheets/${id}`,
	},
	deckcraft: {
		id: "deckcraft",
		name: "DeckCraft",
		tagline: "Pure-Rust WebAssembly .pptx presentation & slideshow designer",
		repo: "storytold/deckcraft",
		webDir: "apps/deckcraft-web",
		category: "office",
		moduleId: "slides",
		accentColor: "#d97706",
		extensions: ["pptx", "ppt", "odp"],
		defaultExt: "pptx",
		defaultMime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
		nativeFallbackPath: (id) => `/slides/${id}`,
	},
	pdfcraft: {
		id: "pdfcraft",
		name: "OpenPDF",
		tagline: "Pure-Rust WebAssembly PDF reader, annotator & editor directly in OpenDrive",
		repo: "storytold/pdfcraft",
		webDir: "apps/pdfcraft-web",
		category: "pdf",
		moduleId: "pdfcraft",
		accentColor: "#dc2626",
		extensions: ["pdf"],
		defaultExt: "pdf",
		defaultMime: "application/pdf",
	},
	figcraft: {
		id: "figcraft",
		name: "FigCraft",
		tagline: "Collaborative interface design, prototyping & whiteboard in WebAssembly",
		repo: "storytold/figcraft",
		webDir: "apps/figcraft-web",
		category: "creative",
		moduleId: "figcraft",
		accentColor: "#7c3aed",
		extensions: ["fig", "figcraft"],
		defaultExt: "figcraft",
		defaultMime: "application/octet-stream",
	},
	photocraft: {
		id: "photocraft",
		name: "PhotoCraft",
		tagline: "Non-destructive raster photo editor in pure Rust WebAssembly",
		repo: "storytold/photocraft",
		webDir: "apps/photocraft-web",
		category: "creative",
		moduleId: "photocraft",
		accentColor: "#0284c7",
		extensions: ["png", "jpg", "jpeg", "webp", "psd"],
		defaultExt: "png",
		defaultMime: "image/png",
	},
	vectorcraft: {
		id: "vectorcraft",
		name: "VectorCraft",
		tagline: "Precision SVG & vector illustration studio in pure Rust WebAssembly",
		repo: "storytold/vectorcraft",
		webDir: "apps/vectorcraft-web",
		category: "creative",
		moduleId: "vectorcraft",
		accentColor: "#ea580c",
		extensions: ["svg", "ai", "eps"],
		defaultExt: "svg",
		defaultMime: "image/svg+xml",
	},
	designcraft: {
		id: "designcraft",
		name: "DesignCraft",
		tagline: "Page layout, print & marketing design studio in pure Rust WebAssembly",
		repo: "storytold/designcraft",
		webDir: "apps/designcraft-web",
		category: "creative",
		moduleId: "designcraft",
		accentColor: "#db2777",
		extensions: ["designcraft", "indd", "idml"],
		defaultExt: "designcraft",
		defaultMime: "application/octet-stream",
	},
};

export const CRAFT_APP_LIST: CraftAppDef[] = Object.values(CRAFT_APPS);

export function isCraftAppId(value: string): value is CraftAppId {
	return value in CRAFT_APPS;
}

export function resolveCraftAppForFilename(filename: string): CraftAppDef | null {
	const dot = filename.lastIndexOf(".");
	if (dot === -1) return null;
	const ext = filename.slice(dot + 1).toLowerCase();
	return CRAFT_APP_LIST.find((app) => app.extensions.includes(ext)) ?? null;
}

export function craftBundleUrl(appId: CraftAppId): string {
	return `/craft-bundles/${appId}/index.html`;
}
