import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { resolveShareEditorSession } from "@/lib/drive/share-links";
import { newId } from "@/lib/ids";
import { publicFetch } from "@/lib/security/public-fetch";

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

let ensuredFontTables = false;

export async function ensureFontTables(db: D1Database): Promise<void> {
	if (ensuredFontTables) return;
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_fonts (
				id TEXT PRIMARY KEY,
				scope TEXT NOT NULL,
				owner_id TEXT,
				family TEXT NOT NULL,
				category TEXT NOT NULL,
				source TEXT NOT NULL,
				bank_slug TEXT,
				variants_json TEXT NOT NULL,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_user_heading_presets (
				id TEXT PRIMARY KEY,
				owner_id TEXT NOT NULL,
				name TEXT NOT NULL,
				is_default INTEGER NOT NULL DEFAULT 0,
				styles_json TEXT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
	ensuredFontTables = true;
}

/** Validates font file magic bytes for woff2, woff, ttf, otf. */
export function detectFontFormat(
	bytes: Uint8Array,
	filename = "",
): { format: "woff2" | "woff" | "truetype" | "opentype"; mimeType: string } | null {
	if (bytes.length < 4) return null;
	const b0 = bytes[0], b1 = bytes[1], b2 = bytes[2], b3 = bytes[3];
	// wOF2
	if (b0 === 0x77 && b1 === 0x4f && b2 === 0x46 && b3 === 0x32) {
		return { format: "woff2", mimeType: "font/woff2" };
	}
	// wOFF
	if (b0 === 0x77 && b1 === 0x4f && b2 === 0x46 && b3 === 0x46) {
		return { format: "woff", mimeType: "font/woff" };
	}
	// OTTO (OpenType CFF)
	if (b0 === 0x4f && b1 === 0x54 && b2 === 0x54 && b3 === 0x4f) {
		return { format: "opentype", mimeType: "font/otf" };
	}
	// TrueType: 00 01 00 00 or 'true'
	if (
		(b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) ||
		(b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65)
	) {
		return { format: "truetype", mimeType: "font/ttf" };
	}
	const lower = filename.toLowerCase();
	if (lower.endsWith(".woff2")) return { format: "woff2", mimeType: "font/woff2" };
	if (lower.endsWith(".woff")) return { format: "woff", mimeType: "font/woff" };
	if (lower.endsWith(".ttf")) return { format: "truetype", mimeType: "font/ttf" };
	if (lower.endsWith(".otf")) return { format: "opentype", mimeType: "font/otf" };
	return null;
}

export function sanitizeFontFamilyName(raw: string): string {
	return raw
		.replace(/['"\\;{}<>]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 80);
}

function rowToFont(row: Record<string, unknown>): WorkspaceFontRecord {
	let variants: FontVariantRecord[] = [];
	try {
		variants = JSON.parse(String(row.variants_json ?? "[]")) as FontVariantRecord[];
	} catch {
		variants = [];
	}
	return {
		id: String(row.id),
		scope: row.scope === "workspace" ? "workspace" : "user",
		ownerId: row.owner_id == null ? null : String(row.owner_id),
		family: String(row.family),
		category: (String(row.category || "sans-serif") as FontCategory),
		source: row.source === "bank" ? "bank" : "upload",
		bankSlug: row.bank_slug == null ? null : String(row.bank_slug),
		variants,
		createdAt: Number(row.created_at ?? 0),
	};
}

export async function listAvailableFonts(db: D1Database, userId: string): Promise<WorkspaceFontRecord[]> {
	await ensureFontTables(db);
	const res = await db
		.prepare(
			`SELECT id, scope, owner_id, family, category, source, bank_slug, variants_json, created_at
			 FROM ep_fonts
			 WHERE scope = 'workspace' OR owner_id = ?
			 ORDER BY scope DESC, family ASC`,
		)
		.bind(userId)
		.all<Record<string, unknown>>();
	return (res.results ?? []).map(rowToFont);
}

export async function getFontById(db: D1Database, id: string): Promise<WorkspaceFontRecord | null> {
	await ensureFontTables(db);
	const row = await db
		.prepare(
			`SELECT id, scope, owner_id, family, category, source, bank_slug, variants_json, created_at
			 FROM ep_fonts WHERE id = ?`,
		)
		.bind(id)
		.first<Record<string, unknown>>();
	return row ? rowToFont(row) : null;
}

export async function canReadFont(
	env: CloudflareEnv,
	request: Request,
	font: WorkspaceFontRecord,
): Promise<boolean> {
	if (font.scope === "workspace") return true;
	const user = await getCurrentUser(env, request).catch(() => null);
	if (user && user.id === font.ownerId) return true;

	// Allow readers of a shared document that references this font (?docId=...)
	const docId = new URL(request.url).searchParams.get("docId")?.trim();
	if (docId) {
		const db = getDb(env);
		if (user) {
			const item = await getDriveItem(db, docId).catch(() => null);
			if (item && (await getDriveRole(db, user.id, item).catch(() => null))) return true;
		}
		const shareSession = await resolveShareEditorSession(db, request, docId).catch(() => null);
		if (shareSession) return true;
	}
	return false;
}

export async function uploadCustomFont(
	env: CloudflareEnv,
	input: {
		userId: string;
		scope: "user" | "workspace";
		family: string;
		category?: FontCategory;
		weight?: number;
		style?: "normal" | "italic";
		bytes: Uint8Array;
		filename: string;
	},
): Promise<WorkspaceFontRecord> {
	await ensureFontTables(env.DB);
	if (input.bytes.byteLength === 0 || input.bytes.byteLength > MAX_FONT_FILE_BYTES) {
		throw new Error("Font file must be between 1 byte and 10 MB");
	}
	const detected = detectFontFormat(input.bytes, input.filename);
	if (!detected) {
		throw new Error("Unsupported font format (expected .woff2, .woff, .ttf, or .otf)");
	}
	const family = sanitizeFontFamilyName(input.family || input.filename.replace(/\.[^.]+$/, ""));
	if (!family) throw new Error("Font family name is required");

	const id = newId("fnt");
	const weight = Math.min(900, Math.max(100, Math.round((input.weight ?? 400) / 100) * 100));
	const style = input.style === "italic" ? "italic" : "normal";
	const variantKey = `${weight}-${style}`;
	const r2Key = `workspace-fonts/${input.scope}/${id}/${variantKey}.${detected.format === "truetype" ? "ttf" : detected.format === "opentype" ? "otf" : detected.format}`;

	await env.BUCKET.put(r2Key, input.bytes, {
		httpMetadata: { contentType: detected.mimeType },
	});

	const variants: FontVariantRecord[] = [
		{ key: variantKey, weight, style, r2Key, mimeType: detected.mimeType, format: detected.format },
	];
	const now = Date.now();
	await env.DB.prepare(
		`INSERT INTO ep_fonts (id, scope, owner_id, family, category, source, bank_slug, variants_json, created_at)
		 VALUES (?, ?, ?, ?, ?, 'upload', NULL, ?, ?)`,
	)
		.bind(
			id,
			input.scope,
			input.scope === "workspace" ? null : input.userId,
			family,
			input.category ?? "sans-serif",
			JSON.stringify(variants),
			now,
		)
		.run();

	return {
		id,
		scope: input.scope,
		ownerId: input.scope === "workspace" ? null : input.userId,
		family,
		category: input.category ?? "sans-serif",
		source: "upload",
		bankSlug: null,
		variants,
		createdAt: now,
	};
}

/**
 * Downloads self-hosted .woff2 files for a catalog font from Fontsource CDN (jsDelivr)
 * into OW's own storage so browsers never make third-party font requests.
 */
export async function installFontFromBank(
	env: CloudflareEnv,
	input: { userId: string; scope: "user" | "workspace"; slug: string },
): Promise<WorkspaceFontRecord> {
	await ensureFontTables(env.DB);
	const entry = FONT_BANK_CATALOG.find((e) => e.slug === input.slug);
	if (!entry) {
		throw new Error("Font not found in font bank");
	}

	// Prevent duplicate install in the same scope
	const existing = await env.DB.prepare(
		input.scope === "workspace"
			? `SELECT id, scope, owner_id, family, category, source, bank_slug, variants_json, created_at FROM ep_fonts WHERE scope = 'workspace' AND bank_slug = ? LIMIT 1`
			: `SELECT id, scope, owner_id, family, category, source, bank_slug, variants_json, created_at FROM ep_fonts WHERE scope = 'user' AND owner_id = ? AND bank_slug = ? LIMIT 1`,
	)
		.bind(...(input.scope === "workspace" ? [entry.slug] : [input.userId, entry.slug]))
		.first<Record<string, unknown>>();
	if (existing) {
		return rowToFont(existing);
	}

	const id = newId("fnt");
	const variants: FontVariantRecord[] = [];
	const targetWeights = entry.weights.slice(0, 4);

	for (const weight of targetWeights) {
		for (const subset of ["latin-ext", "latin"]) {
			const url = `https://cdn.jsdelivr.net/fontsource/fonts/${entry.slug}@latest/${subset}-${weight}-normal.woff2`;
			const res = await publicFetch(url, { signal: AbortSignal.timeout(12_000) }).catch(() => null);
			if (!res || !res.ok) continue;
			const bytes = new Uint8Array(await res.arrayBuffer());
			const detected = detectFontFormat(bytes, `${weight}.woff2`);
			if (!detected || detected.format !== "woff2") continue;
			const variantKey = `${weight}-normal-${subset}`;
			const r2Key = `workspace-fonts/${input.scope}/${id}/${variantKey}.woff2`;
			await env.BUCKET.put(r2Key, bytes, { httpMetadata: { contentType: "font/woff2" } });
			variants.push({
				key: variantKey,
				weight,
				style: "normal",
				r2Key,
				mimeType: "font/woff2",
				format: "woff2",
			});
		}
	}

	if (variants.length === 0) {
		throw new Error(`Could not download font files for ${entry.family}`);
	}

	const now = Date.now();
	await env.DB.prepare(
		`INSERT INTO ep_fonts (id, scope, owner_id, family, category, source, bank_slug, variants_json, created_at)
		 VALUES (?, ?, ?, ?, ?, 'bank', ?, ?, ?)`,
	)
		.bind(
			id,
			input.scope,
			input.scope === "workspace" ? null : input.userId,
			entry.family,
			entry.category,
			entry.slug,
			JSON.stringify(variants),
			now,
		)
		.run();

	return {
		id,
		scope: input.scope,
		ownerId: input.scope === "workspace" ? null : input.userId,
		family: entry.family,
		category: entry.category,
		source: "bank",
		bankSlug: entry.slug,
		variants,
		createdAt: now,
	};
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
