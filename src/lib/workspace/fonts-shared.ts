/**
 * Client-safe font constants, types and CSS builders.
 * Keep this module free of server-only imports (database, request
 * headers, drive access): client components import values from here, while the server
 * implementation lives in ./fonts and re-exports these symbols.
 */

export const MAX_FONT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

export type FontCategory = "sans-serif" | "serif" | "monospace" | "display" | "handwriting";

export type FontVariantRecord = {
	key: string; // e.g. "400-normal", "700-normal"
	weight: number;
	style: "normal" | "italic";
	r2Key: string;
	mimeType: string;
	format: "woff2" | "woff" | "truetype" | "opentype";
};

export type WorkspaceFontRecord = {
	id: string;
	scope: "user" | "workspace";
	ownerId: string | null;
	family: string;
	category: FontCategory;
	source: "upload" | "bank";
	bankSlug: string | null;
	variants: FontVariantRecord[];
	createdAt: number;
};

export type TextStyleSpec = {
	fontFamily?: string;
	fontSizePx: number;
	fontWeight: number;
	italic?: boolean;
	underline?: boolean;
	uppercase?: boolean;
	color?: string;
	lineHeight: number;
	marginTopPx: number;
	marginBottomPx: number;
};

export type DocumentTypographyStyles = {
	normal: TextStyleSpec;
	h1: TextStyleSpec;
	h2: TextStyleSpec;
	h3: TextStyleSpec;
	h4: TextStyleSpec;
	h5: TextStyleSpec;
	h6: TextStyleSpec;
	blockquote?: TextStyleSpec;
};

export const DEFAULT_DOCUMENT_TYPOGRAPHY_STYLES: DocumentTypographyStyles = {
	normal: { fontSizePx: 15, fontWeight: 400, lineHeight: 1.65, marginTopPx: 0, marginBottomPx: 10 },
	h1: { fontSizePx: 30, fontWeight: 700, lineHeight: 1.25, marginTopPx: 24, marginBottomPx: 10 },
	h2: { fontSizePx: 23, fontWeight: 700, lineHeight: 1.3, marginTopPx: 20, marginBottomPx: 8 },
	h3: { fontSizePx: 18, fontWeight: 600, lineHeight: 1.35, marginTopPx: 16, marginBottomPx: 6 },
	h4: { fontSizePx: 16, fontWeight: 600, lineHeight: 1.4, marginTopPx: 14, marginBottomPx: 4 },
	h5: { fontSizePx: 15, fontWeight: 600, lineHeight: 1.4, marginTopPx: 12, marginBottomPx: 4 },
	h6: { fontSizePx: 14, fontWeight: 600, lineHeight: 1.4, marginTopPx: 10, marginBottomPx: 4, uppercase: true },
	blockquote: { fontSizePx: 15, fontWeight: 400, italic: true, lineHeight: 1.6, marginTopPx: 12, marginBottomPx: 12 },
};

export type FontBankEntry = {
	slug: string;
	family: string;
	category: FontCategory;
	latinExt: boolean;
	weights: number[];
	description: string;
};

/** Curated open-source font bank (all support Czech latin-ext diacritics). */
export const FONT_BANK_CATALOG: FontBankEntry[] = [
	{ slug: "inter", family: "Inter", category: "sans-serif", latinExt: true, weights: [400, 500, 600, 700], description: "Moderní bezpatkové písmo pro UI i dokumenty" },
	{ slug: "plus-jakarta-sans", family: "Plus Jakarta Sans", category: "sans-serif", latinExt: true, weights: [400, 500, 600, 700], description: "Čisté geometrické bezpatkové písmo" },
	{ slug: "roboto", family: "Roboto", category: "sans-serif", latinExt: true, weights: [400, 500, 700], description: "Univerzální neutrální sans-serif" },
	{ slug: "open-sans", family: "Open Sans", category: "sans-serif", latinExt: true, weights: [400, 600, 700], description: "Skvěle čitelné písmo pro delší texty" },
	{ slug: "dm-sans", family: "DM Sans", category: "sans-serif", latinExt: true, weights: [400, 500, 700], description: "Moderní low-contrast geometrické písmo" },
	{ slug: "source-sans-3", family: "Source Sans 3", category: "sans-serif", latinExt: true, weights: [400, 600, 700], description: "Adobe open-source písmo pro dokumenty" },
	{ slug: "nunito", family: "Nunito", category: "sans-serif", latinExt: true, weights: [400, 600, 700], description: "Přátelské zaoblené bezpatkové písmo" },
	{ slug: "montserrat", family: "Montserrat", category: "sans-serif", latinExt: true, weights: [400, 600, 700], description: "Výrazné písmo pro nadpisy a prezentace" },
	{ slug: "poppins", family: "Poppins", category: "sans-serif", latinExt: true, weights: [400, 500, 600, 700], description: "Geometrické písmo pro moderní prezentace" },
	{ slug: "lato", family: "Lato", category: "sans-serif", latinExt: true, weights: [400, 700], description: "Vyvážené firemní písmo pro reporty" },
	{ slug: "work-sans", family: "Work Sans", category: "sans-serif", latinExt: true, weights: [400, 500, 600, 700], description: "Optimalizované pro obrazovky a tisk" },
	{ slug: "manrope", family: "Manrope", category: "sans-serif", latinExt: true, weights: [400, 500, 600, 700], description: "Moderní bezpatkové písmo pro nadpisy i tělo" },
	{ slug: "ibm-plex-sans", family: "IBM Plex Sans", category: "sans-serif", latinExt: true, weights: [400, 500, 600, 700], description: "Technické a korporátní písmo od IBM" },
	{ slug: "fira-sans", family: "Fira Sans", category: "sans-serif", latinExt: true, weights: [400, 500, 700], description: "Čitelné humanistické písmo od Mozilly" },
	{ slug: "noto-sans", family: "Noto Sans", category: "sans-serif", latinExt: true, weights: [400, 600, 700], description: "Široká jazyková podpora a čistý styl" },
	{ slug: "lora", family: "Lora", category: "serif", latinExt: true, weights: [400, 600, 700], description: "Elegantní patkové písmo pro články a knihy" },
	{ slug: "merriweather", family: "Merriweather", category: "serif", latinExt: true, weights: [400, 700], description: "Výborně čitelné patkové písmo na obrazovce" },
	{ slug: "playfair-display", family: "Playfair Display", category: "serif", latinExt: true, weights: [400, 600, 700], description: "Redakční patkové písmo pro tituly" },
	{ slug: "source-serif-4", family: "Source Serif 4", category: "serif", latinExt: true, weights: [400, 600, 700], description: "Klasické dokumentové patkové písmo" },
	{ slug: "pt-serif", family: "PT Serif", category: "serif", latinExt: true, weights: [400, 700], description: "Tradiční knižní patkové písmo" },
	{ slug: "eb-garamond", family: "EB Garamond", category: "serif", latinExt: true, weights: [400, 600, 700], description: "Historická klasika pro formální dokumenty" },
	{ slug: "crimson-pro", family: "Crimson Pro", category: "serif", latinExt: true, weights: [400, 600, 700], description: "Akademické a knižní patkové písmo" },
	{ slug: "jetbrains-mono", family: "JetBrains Mono", category: "monospace", latinExt: true, weights: [400, 500, 700], description: "Neproporcionální písmo pro kód a tabulky" },
	{ slug: "fira-code", family: "Fira Code", category: "monospace", latinExt: true, weights: [400, 500, 700], description: "Monospace písmo pro vývojáře" },
	{ slug: "ibm-plex-mono", family: "IBM Plex Mono", category: "monospace", latinExt: true, weights: [400, 500, 700], description: "Technické neproporcionální písmo" },
	{ slug: "space-grotesk", family: "Space Grotesk", category: "display", latinExt: true, weights: [400, 500, 700], description: "Charakteristické písmo pro nadpisy a pitch decky" },
	{ slug: "oswald", family: "Oswald", category: "display", latinExt: true, weights: [400, 500, 700], description: "Zúžené výrazné písmo pro titulky" },
	{ slug: "caveat", family: "Caveat", category: "handwriting", latinExt: true, weights: [400, 600, 700], description: "Ručně psaný styl pro poznámky a prezentace" },
];


export function sanitizeFontFamilyName(raw: string): string {
	return raw
		.replace(/['"\\;{}<>]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 80);
}

export function buildFontFaceCss(fonts: WorkspaceFontRecord[], docId?: string | null): string {
	const suffix = docId ? `?docId=${encodeURIComponent(docId)}` : "";
	const blocks: string[] = [];
	for (const font of fonts) {
		const family = sanitizeFontFamilyName(font.family);
		for (const v of font.variants) {
			const src = `/api/workspace/fonts/file/${encodeURIComponent(font.id)}/${encodeURIComponent(v.key)}${suffix}`;
			blocks.push(
				`@font-face { font-family: "${family}"; font-weight: ${v.weight}; font-style: ${v.style}; font-display: swap; src: url("${src}") format("${v.format}"); }`,
			);
		}
	}
	return blocks.join("\n");
}

export function buildDocumentTypographyCss(styles: DocumentTypographyStyles, scopeSelector = ".ep-doc-paper .ProseMirror"): string {
	const rules: string[] = [];
	const emit = (selector: string, spec?: TextStyleSpec) => {
		if (!spec) return;
		const decls: string[] = [
			`font-size: ${Math.max(9, Math.min(96, spec.fontSizePx))}px;`,
			`font-weight: ${Math.max(100, Math.min(900, spec.fontWeight))};`,
			`line-height: ${Math.max(1, Math.min(3, spec.lineHeight))};`,
			`margin-top: ${Math.max(0, Math.min(120, spec.marginTopPx))}px;`,
			`margin-bottom: ${Math.max(0, Math.min(120, spec.marginBottomPx))}px;`,
		];
		if (spec.fontFamily) decls.push(`font-family: ${spec.fontFamily};`);
		if (spec.italic) decls.push("font-style: italic;");
		if (spec.underline) decls.push("text-decoration: underline;");
		if (spec.uppercase) decls.push("text-transform: uppercase; letter-spacing: 0.04em;");
		if (spec.color && /^#[0-9a-fA-F]{3,6}$/.test(spec.color)) decls.push(`color: ${spec.color};`);
		rules.push(`${scopeSelector} ${selector} { ${decls.join(" ")} }`);
	};
	emit("p", styles.normal);
	emit("h1", styles.h1);
	emit("h2", styles.h2);
	emit("h3", styles.h3);
	emit("h4", styles.h4);
	emit("h5", styles.h5);
	emit("h6", styles.h6);
	if (styles.blockquote) emit("blockquote", styles.blockquote);
	return rules.join("\n");
}
