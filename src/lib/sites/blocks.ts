/**
 * OpenSites block model + renderer (pure, no imports so node:test can load
 * it directly).
 *
 * Security contract: a site is a list of typed blocks. Custom code is
 * allowed in exactly three places — an `html` block, a page's own HTML
 * source and CSS (site-wide + per page) — and only after
 * `sanitizeSiteHtml` / `sanitizeSiteCss` have rebuilt it from an allowlist:
 * no script/iframe/form/svg, no event handlers, no javascript:/data: URLs,
 * no @import, no foreign url() in CSS. `normalizeBlocks` is the only way
 * user input enters storage, and the renderer sanitizes custom code again
 * on the way out, so even a hand-edited database row cannot inject markup
 * into a published page. The public page ships no JavaScript at all; the
 * CSP built by `siteContentSecurityPolicy` says so (`script-src 'none'`).
 */

export type SiteBlock =
	| { id: string; type: "heading"; level: 1 | 2 | 3; text: string }
	| { id: string; type: "text"; text: string }
	| { id: string; type: "image"; driveItemId: string; alt: string; caption: string }
	| { id: string; type: "button"; label: string; url: string }
	| { id: string; type: "form"; formId: string; title: string }
	| { id: string; type: "document"; driveItemId: string; title: string }
	| { id: string; type: "calendar"; title: string; events?: SiteCalendarEvent[] }
	| { id: string; type: "html"; html: string }
	| { id: string; type: "divider" };

export type SiteCalendarEvent = { title: string; startsAt: number; endsAt: number; location: string };

export type SitePageSnapshot = {
	path: string;
	title: string;
	blocks: SiteBlock[];
	/** Sanitized custom HTML source; when non-empty it replaces the blocks. */
	html: string;
	/** Sanitized CSS for this page only (after the site-wide CSS). */
	css: string;
};

export type SiteSnapshot = {
	title: string;
	description: string;
	themeColor: string;
	visibility: "internal" | "public";
	/** Sanitized CSS applied to every page of the site. */
	customCss: string;
	pages: SitePageSnapshot[];
	publishedAt: number;
};

export const SITE_BLOCK_TYPES = ["heading", "text", "image", "button", "form", "document", "calendar", "html", "divider"] as const;
export const SITE_MAX_HTML_CHARS = 100_000;
export const SITE_MAX_CSS_CHARS = 50_000;
export const SITE_MAX_BLOCKS_PER_PAGE = 200;
export const SITE_MAX_PAGES = 50;
export const SITE_DEFAULT_THEME = "#2563eb";

/** Page paths that would collide with the public asset route or app routes. */
export const SITE_RESERVED_PAGE_PATHS = new Set(["asset", "api", "s", "sites", "login", "admin"]);

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const REF_PATTERN = /^[^\s/]{1,191}$/;
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PAGE_PATH_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** Slugs that must never be a site address on the app host. */
export const SITE_RESERVED_SLUGS = new Set([
	"admin", "api", "app", "auth", "book", "c", "calls", "chat", "craft", "d", "design", "docs", "drive",
	"editor", "f", "forms", "help", "inbox", "keep", "launch", "login", "mail", "meet", "overview",
	"register", "s", "settings", "sheets", "sites", "slides", "tasks", "welcome", "www",
]);

export function isValidSiteSlug(slug: unknown): slug is string {
	return typeof slug === "string" && slug.length >= 3 && slug.length <= 63 && SLUG_PATTERN.test(slug) && !SITE_RESERVED_SLUGS.has(slug);
}

/** "Můj Intranet!" -> "muj-intranet"; null when nothing usable remains. */
export function slugifySiteTitle(title: string): string | null {
	const slug = title
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 63)
		.replace(/-+$/, "");
	return isValidSiteSlug(slug) ? slug : null;
}

/**
 * Normalises a page path: "" is the home page, otherwise lower-case segments
 * of [a-z0-9-]. Returns null for anything else (traversal, dots, reserved
 * first segment, overlong) instead of trying to repair it.
 */
export function normalizePagePath(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const path = raw.trim().replace(/^\/+|\/+$/g, "").toLowerCase();
	if (path === "") return "";
	if (path.length > 191 || !PAGE_PATH_PATTERN.test(path)) return null;
	if (SITE_RESERVED_PAGE_PATHS.has(path.split("/")[0]!)) return null;
	return path;
}

export function isValidThemeColor(value: unknown): value is string {
	return typeof value === "string" && COLOR_PATTERN.test(value);
}

/**
 * A link target a block may point at: http(s), mailto, tel, an in-page
 * fragment, or a same-site relative path. Everything else — javascript:,
 * data:, vbscript:, protocol-relative //host, backslash tricks, control
 * characters — is refused. Returns the cleaned URL or null.
 */
export function safeBlockUrl(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const url = raw.trim();
	if (!url || url.length > 2048) return null;
	// Control characters and whitespace inside a URL are how "java\tscript:"
	// and friends sneak past naive scheme checks; a real link has none.
	// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
	if (/[\u0000-\u0020\u007f\\]/.test(url)) return null;
	if (url.startsWith("#")) return url.length > 1 ? url : null;
	if (url.startsWith("/")) return url.startsWith("//") ? null : url;
	const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url)?.[1]?.toLowerCase();
	if (!scheme) return null;
	if (scheme === "mailto" || scheme === "tel") return url;
	if (scheme !== "http" && scheme !== "https") return null;
	try {
		const parsed = new URL(url);
		if (parsed.username || parsed.password) return null;
		return parsed.toString();
	} catch {
		return null;
	}
}

/* ------------------------------------------------------------------ */
/* Custom HTML / CSS sanitizers                                        */
/* ------------------------------------------------------------------ */

const NAMED_ENTITIES: Record<string, string> = {
	amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
	copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—", ndash: "–",
	lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»",
};

/** Decodes entities once, so checks see what the browser would see. */
function decodeEntities(value: string): string {
	return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);?/g, (match, body: string) => {
		if (body.startsWith("#")) {
			const code = body[1] === "x" || body[1] === "X"
				? Number.parseInt(body.slice(2), 16)
				: Number.parseInt(body.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
		}
		return NAMED_ENTITIES[body.toLowerCase()] ?? match;
	});
}

const HTML_ALLOWED_TAGS = new Set([
	"a", "abbr", "article", "aside", "b", "blockquote", "br", "caption", "cite", "code",
	"dd", "details", "div", "dl", "dt", "em", "figcaption", "figure", "footer",
	"h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "i", "img", "li", "main",
	"mark", "nav", "ol", "p", "pre", "q", "s", "section", "small", "span", "strong",
	"sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "time",
	"tr", "u", "ul",
]);
/** Tags removed together with everything inside them. */
const HTML_DROP_TAGS = new Set([
	"script", "style", "iframe", "object", "embed", "form", "input", "button",
	"textarea", "select", "option", "optgroup", "link", "meta", "title", "head",
	"svg", "math", "template", "noscript", "frame", "frameset", "base", "audio",
	"video", "source", "track", "canvas", "map", "area", "datalist", "output",
	"dialog", "portal", "slot", "picture",
]);
const HTML_VOID_TAGS = new Set(["br", "hr", "img"]);
/** Dropped tags that never have content/closing tag in HTML. */
const HTML_VOID_DROP_TAGS = new Set(["meta", "link", "base", "input", "embed", "source", "track", "area", "frame"]);
const HTML_GLOBAL_ATTRS = new Set(["class", "id", "title", "lang", "dir", "role", "hidden"]);

/** Same-site resource for <img src>: absolute path or relative, never a scheme or //host. */
function safeImageSrc(raw: string): string | null {
	const url = decodeEntities(raw).trim();
	// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
	if (!url || url.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(url)) return null;
	if (url.startsWith("//") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) return null;
	return url;
}

function sanitizeHtmlAttrs(tag: string, rawAttrs: string): string {
	const out: string[] = [];
	const seen = new Set<string>();
	const attrPattern = /([a-zA-Z][a-zA-Z0-9-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
	let match: RegExpExecArray | null;
	while ((match = attrPattern.exec(rawAttrs)) !== null) {
		const name = match[1]!.toLowerCase();
		const value = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
		if (seen.has(name)) continue;
		// Event handlers (onclick…), srcdoc, formaction, xlink:href etc. are
		// simply not on the allowlist below, so they never survive.
		let keep: string | null = null;
		if (HTML_GLOBAL_ATTRS.has(name) || /^aria-[a-z-]+$/.test(name)) {
			keep = name === "hidden" ? "" : value.slice(0, 500);
			if (name === "id" && !/^[A-Za-z][A-Za-z0-9_-]{0,127}$/.test(value)) keep = null;
			if (name === "dir" && !["ltr", "rtl", "auto"].includes(value)) keep = null;
		} else if (name === "style") {
			const css = sanitizeCssDeclarations(value);
			keep = css || null;
		} else if (tag === "a" && name === "href") {
			keep = safeBlockUrl(value);
		} else if (tag === "a" && name === "target") {
			keep = value === "_blank" || value === "_self" ? value : null;
		} else if (tag === "img" && name === "src") {
			keep = safeImageSrc(value);
		} else if (tag === "img" && ["alt", "width", "height", "loading"].includes(name)) {
			keep = name === "alt" ? value.slice(0, 500)
				: name === "loading" ? (value === "lazy" || value === "eager" ? value : null)
				: /^\d{1,5}$/.test(value) ? value : null;
		} else if ((tag === "td" || tag === "th") && ["colspan", "rowspan"].includes(name)) {
			keep = /^\d{1,3}$/.test(value) ? value : null;
		} else if (tag === "th" && name === "scope") {
			keep = ["row", "col", "rowgroup", "colgroup"].includes(value) ? value : null;
		} else if ((tag === "ol" && name === "start") || (tag === "li" && name === "value")) {
			keep = /^-?\d{1,6}$/.test(value) ? value : null;
		} else if (tag === "time" && name === "datetime") {
			keep = /^[0-9T:+\-. Zz]{1,40}$/.test(value) ? value : null;
		} else if ((tag === "blockquote" || tag === "q") && name === "cite") {
			keep = safeBlockUrl(value);
		} else if (tag === "details" && name === "open") {
			keep = "";
		}
		if (keep === null) continue;
		seen.add(name);
		out.push(keep === "" && (name === "hidden" || name === "open") ? ` ${name}` : ` ${name}="${escapeHtml(keep)}"`);
	}
	if (tag === "a" && seen.has("href") && !seen.has("rel")) {
		out.push(` rel="noopener noreferrer"`);
	}
	return out.join("");
}

/**
 * Rebuilds user HTML from an allowlist of tags/attributes. Scripts, frames,
 * forms, SVG/MathML and unknown wrappers never reach the output (unknown
 * tags are unwrapped, dangerous ones dropped with their content), event
 * handlers and javascript:/data: URLs are stripped, inline styles go
 * through the CSS declaration sanitizer, and text is re-escaped. The
 * result is safe to embed in a page that also carries `script-src 'none'`.
 */
export function sanitizeSiteHtml(raw: unknown): string {
	if (typeof raw !== "string") return "";
	// eslint-disable-next-line no-control-regex -- stripping NUL bytes is the point
	const input = raw.replace(/\u0000/g, "").slice(0, SITE_MAX_HTML_CHARS);
	const out: string[] = [];
	const stack: string[] = [];
	let dropDepth = 0;
	let pos = 0;
	const tagPattern = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
	let match: RegExpExecArray | null;
	const emitText = (text: string) => {
		if (dropDepth === 0 && text) out.push(escapeHtml(decodeEntities(text)));
	};
	while ((match = tagPattern.exec(input)) !== null) {
		emitText(input.slice(pos, match.index));
		pos = tagPattern.lastIndex;
		if (match[2] === undefined) continue; // comment / doctype / PI / CDATA
		const closing = match[1] === "/";
		const tag = match[2].toLowerCase();
		const selfClosing = match[4] === "/" || HTML_VOID_TAGS.has(tag);
		if (HTML_DROP_TAGS.has(tag)) {
			if (closing) dropDepth = Math.max(0, dropDepth - 1);
			else if (!selfClosing && !HTML_VOID_DROP_TAGS.has(tag)) dropDepth += 1;
			continue;
		}
		if (dropDepth > 0 || !HTML_ALLOWED_TAGS.has(tag)) continue;
		if (closing) {
			const at = stack.lastIndexOf(tag);
			if (at === -1) continue;
			while (stack.length > at) out.push(`</${stack.pop()}>`);
			continue;
		}
		const attrs = sanitizeHtmlAttrs(tag, match[3] ?? "");
		if (tag === "img" && !attrs.includes(" src=")) continue;
		out.push(`<${tag}${attrs}>`);
		if (selfClosing) {
			if (!HTML_VOID_TAGS.has(tag)) out.push(`</${tag}>`);
		} else {
			stack.push(tag);
		}
	}
	emitText(input.slice(pos));
	while (stack.length) out.push(`</${stack.pop()}>`);
	return out.join("").trim();
}

const CSS_DANGEROUS = /expression\s*\(|javascript\s*:|vbscript\s*:|-moz-binding|behavior\s*:|@import|@charset/i;

/** A url() may only point at this site (absolute path or relative). */
function cssUrlsSafe(value: string): boolean {
	const decoded = value.replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex: string) =>
		String.fromCodePoint(Number.parseInt(hex, 16))).replace(/\\/g, "");
	if (CSS_DANGEROUS.test(decoded)) return false;
	for (const urlMatch of decoded.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\)/gi)) {
		const url = (urlMatch[1] ?? urlMatch[2] ?? urlMatch[3] ?? "").trim();
		if (!url || url.startsWith("//") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) return false;
		// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
		if (/[\u0000-\u0020\u007f]/.test(url)) return false;
	}
	return true;
}

/** Sanitizes a declaration list (also used for inline style="…"). */
export function sanitizeCssDeclarations(raw: string): string {
	const declarations: string[] = [];
	for (const part of raw.split(";")) {
		const colon = part.indexOf(":");
		if (colon === -1) continue;
		const property = part.slice(0, colon).trim().toLowerCase();
		const value = part.slice(colon + 1).trim();
		if (!/^(--)?[a-z][a-z0-9-]*$/.test(property) || !value) continue;
		if (property === "behavior" || property === "-moz-binding") continue;
		if (/[<>]/.test(value) || !cssUrlsSafe(value)) continue;
		declarations.push(`${property}: ${value}`);
	}
	return declarations.join("; ");
}

function sanitizeCssRules(css: string, depth: number): string {
	const out: string[] = [];
	let pos = 0;
	while (pos < css.length) {
		const open = css.indexOf("{", pos);
		if (open === -1) break;
		// An at-statement without a block (@import …;) shares the prelude
		// with the next rule; only the part after the last ";" is the rule.
		const prelude = css.slice(pos, open).split(";").pop()!.trim();
		// Find the matching close brace (quotes cannot hide braces here
		// because any "<" is already stripped and strings stay balanced in
		// practice; an unbalanced block simply ends the sheet).
		let level = 1;
		let end = open + 1;
		while (end < css.length && level > 0) {
			if (css[end] === "{") level += 1;
			else if (css[end] === "}") level -= 1;
			end += 1;
		}
		if (level !== 0) break;
		const body = css.slice(open + 1, end - 1);
		pos = end;
		if (!prelude || /[<>]/.test(prelude) || CSS_DANGEROUS.test(prelude)) continue;
		if (prelude.startsWith("@")) {
			const atRule = /^@(media|supports|keyframes|-webkit-keyframes|page)\b/i.exec(prelude)?.[1]?.toLowerCase();
			// @import/@font-face/@namespace/@charset and anything unknown is
			// dropped whole: no foreign stylesheets or fonts, ever.
			if (!atRule || depth >= 3 || !cssUrlsSafe(prelude)) continue;
			const inner = atRule === "page"
				? sanitizeCssDeclarations(body)
				: sanitizeCssRules(body, depth + 1);
			if (inner) out.push(`${prelude} { ${inner} }`);
			continue;
		}
		const declarations = sanitizeCssDeclarations(body);
		if (declarations) out.push(`${prelude} { ${declarations}; }`);
	}
	return out.join("\n");
}

/**
 * Sanitizes a stylesheet for a published site: comments and any "<" are
 * stripped (so `</style>` can never break out), @import/@font-face and
 * other at-rules except @media/@supports/@keyframes/@page are dropped,
 * url() may only reference this site, and expression()/javascript:/
 * behavior declarations are removed.
 */
export function sanitizeSiteCss(raw: unknown): string {
	if (typeof raw !== "string") return "";
	const css = raw
		// eslint-disable-next-line no-control-regex -- stripping NUL bytes is the point
		.replace(/\u0000/g, "")
		.slice(0, SITE_MAX_CSS_CHARS)
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/[<>]/g, "");
	return sanitizeCssRules(css, 0);
}

function cleanText(value: unknown, max: number): string {
	// eslint-disable-next-line no-control-regex -- stripping NUL bytes is the point
	return typeof value === "string" ? value.replace(/\u0000/g, "").slice(0, max) : "";
}

function cleanId(value: unknown, fallback: string): string {
	return typeof value === "string" && ID_PATTERN.test(value) ? value : fallback;
}

/**
 * Rebuilds an untrusted block list from known fields only. Unknown block
 * types and blocks whose required reference is missing/invalid are dropped,
 * never passed through. Calendar events are publish-time data, so they are
 * stripped here and only added by the publisher.
 */
export function normalizeBlocks(raw: unknown): SiteBlock[] {
	if (!Array.isArray(raw)) return [];
	const blocks: SiteBlock[] = [];
	const seenIds = new Set<string>();
	for (const entry of raw.slice(0, SITE_MAX_BLOCKS_PER_PAGE)) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const input = entry as Record<string, unknown>;
		let id = cleanId(input.id, `b${blocks.length + 1}`);
		if (seenIds.has(id)) id = `b${blocks.length + 1}-${id}`.slice(0, 64);
		seenIds.add(id);
		switch (input.type) {
			case "heading": {
				const level = input.level === 1 || input.level === 3 ? input.level : 2;
				blocks.push({ id, type: "heading", level, text: cleanText(input.text, 300) });
				break;
			}
			case "text":
				blocks.push({ id, type: "text", text: cleanText(input.text, 10_000) });
				break;
			case "image": {
				const driveItemId = cleanText(input.driveItemId, 191).trim();
				if (!REF_PATTERN.test(driveItemId)) break;
				blocks.push({ id, type: "image", driveItemId, alt: cleanText(input.alt, 300), caption: cleanText(input.caption, 300) });
				break;
			}
			case "button": {
				const url = safeBlockUrl(input.url);
				if (!url) break;
				blocks.push({ id, type: "button", label: cleanText(input.label, 120) || url, url });
				break;
			}
			case "form": {
				const formId = cleanText(input.formId, 191).trim();
				if (!REF_PATTERN.test(formId)) break;
				blocks.push({ id, type: "form", formId, title: cleanText(input.title, 200) });
				break;
			}
			case "document": {
				const driveItemId = cleanText(input.driveItemId, 191).trim();
				if (!REF_PATTERN.test(driveItemId)) break;
				blocks.push({ id, type: "document", driveItemId, title: cleanText(input.title, 300) });
				break;
			}
			case "calendar":
				blocks.push({ id, type: "calendar", title: cleanText(input.title, 200) });
				break;
			case "html": {
				// Stored already sanitized; an all-script block sanitizes to
				// nothing and is dropped like any other invalid block.
				const html = sanitizeSiteHtml(typeof input.html === "string" ? input.html : "");
				if (html) blocks.push({ id, type: "html", html });
				break;
			}
			case "divider":
				blocks.push({ id, type: "divider" });
				break;
			default:
				break;
		}
	}
	return blocks;
}

/** Drive item ids a snapshot references (the public asset route's allowlist). */
export function snapshotDriveItemIds(snapshot: Pick<SiteSnapshot, "pages">): Set<string> {
	const ids = new Set<string>();
	for (const page of snapshot.pages) {
		for (const block of page.blocks) {
			if (block.type === "image" || block.type === "document") ids.add(block.driveItemId);
		}
	}
	return ids;
}

/** Form ids a snapshot embeds; the renderer frames only these. */
export function snapshotFormIds(snapshot: Pick<SiteSnapshot, "pages">): Set<string> {
	const ids = new Set<string>();
	for (const page of snapshot.pages) {
		for (const block of page.blocks) if (block.type === "form") ids.add(block.formId);
	}
	return ids;
}

export function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/**
 * CSP for a published site page. No scripts at all (`script-src 'none'`),
 * inline styles only from our own <style> block, images from this origin
 * (the asset route), and frames only for the embedded OpenForms responder
 * on the app origin. `appOrigin` is the workspace origin; on the app host
 * itself it equals 'self' and is omitted.
 */
export function siteContentSecurityPolicy(appOrigin: string | null): string {
	const frameSrc = appOrigin ? `'self' ${appOrigin}` : "'self'";
	return [
		"default-src 'none'",
		"script-src 'none'",
		"style-src 'unsafe-inline'",
		"img-src 'self'",
		`frame-src ${frameSrc}`,
		"base-uri 'none'",
		"form-action 'none'",
		"frame-ancestors 'self'",
	].join("; ");
}

export type SiteRenderContext = {
	/** "" on a custom domain, "/s/<slug>" on the app host. */
	basePath: string;
	/** Workspace origin for the form iframe; "" when already on the app host. */
	appOrigin: string;
	/** Locale for dates/labels, e.g. "cs" or "en". */
	locale: string;
	/** Form ids that may be framed (module on + form exists); others render a placeholder. */
	embeddableFormIds: ReadonlySet<string>;
	labels: { formUnavailable: string; documentDownload: string; calendarEmpty: string; poweredBy: string };
};

function pageHref(basePath: string, path: string): string {
	return path === "" ? `${basePath}/` : `${basePath}/${path}`;
}

function renderBlock(block: SiteBlock, ctx: SiteRenderContext): string {
	switch (block.type) {
		case "heading":
			return `<h${block.level}>${escapeHtml(block.text)}</h${block.level}>`;
		case "text": {
			const paragraphs = block.text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
			if (!paragraphs.length) return "";
			return paragraphs.map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("\n");
		}
		case "image": {
			const src = `${ctx.basePath}/asset/${encodeURIComponent(block.driveItemId)}`;
			const caption = block.caption ? `<figcaption>${escapeHtml(block.caption)}</figcaption>` : "";
			return `<figure><img src="${escapeHtml(src)}" alt="${escapeHtml(block.alt)}" loading="lazy">${caption}</figure>`;
		}
		case "button": {
			const url = safeBlockUrl(block.url);
			if (!url) return "";
			const external = /^https?:\/\//i.test(url);
			const rel = external ? ` rel="noopener noreferrer"` : "";
			return `<p class="btn-row"><a class="btn" href="${escapeHtml(url)}"${rel}>${escapeHtml(block.label)}</a></p>`;
		}
		case "form": {
			if (!ctx.embeddableFormIds.has(block.formId)) {
				return `<div class="embed-missing">${escapeHtml(ctx.labels.formUnavailable)}</div>`;
			}
			const src = `${ctx.appOrigin}/f/${encodeURIComponent(block.formId)}`;
			const title = block.title || "Form";
			return `<div class="embed"><iframe src="${escapeHtml(src)}" title="${escapeHtml(title)}" loading="lazy" sandbox="allow-scripts allow-forms allow-same-origin allow-popups"></iframe></div>`;
		}
		case "document": {
			const href = `${ctx.basePath}/asset/${encodeURIComponent(block.driveItemId)}`;
			const title = block.title || ctx.labels.documentDownload;
			return `<p class="doc"><a href="${escapeHtml(href)}">${escapeHtml(title)}</a></p>`;
		}
		case "calendar": {
			const events = block.events ?? [];
			const heading = block.title ? `<h2>${escapeHtml(block.title)}</h2>` : "";
			if (!events.length) return `${heading}<p class="muted">${escapeHtml(ctx.labels.calendarEmpty)}</p>`;
			const fmt = new Intl.DateTimeFormat(ctx.locale === "cs" ? "cs-CZ" : "en-GB", {
				weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
			});
			const items = events.map((event) => {
				const when = fmt.format(new Date(event.startsAt));
				const where = event.location ? ` · ${escapeHtml(event.location)}` : "";
				return `<li><strong>${escapeHtml(event.title)}</strong><span>${escapeHtml(when)}${where}</span></li>`;
			}).join("\n");
			return `${heading}<ul class="events">${items}</ul>`;
		}
		case "html":
			// Re-sanitized on the way out: a tampered row gets the same
			// allowlist as the editor save path.
			return sanitizeSiteHtml(block.html);
		case "divider":
			return "<hr>";
	}
}

/**
 * Renders one published page as a complete standalone HTML document: no app
 * shell, no scripts, one inline stylesheet in the site's theme colour.
 * Navigation lists every page of the snapshot.
 */
export function renderSitePageHtml(snapshot: SiteSnapshot, page: SitePageSnapshot, ctx: SiteRenderContext): string {
	const theme = isValidThemeColor(snapshot.themeColor) ? snapshot.themeColor : SITE_DEFAULT_THEME;
	const nav = snapshot.pages
		.map((p) => {
			const current = p.path === page.path ? ` aria-current="page" class="current"` : "";
			return `<a href="${escapeHtml(pageHref(ctx.basePath, p.path))}"${current}>${escapeHtml(p.title || snapshot.title)}</a>`;
		})
		.join("\n");
	const sourceHtml = sanitizeSiteHtml(page.html ?? "");
	const body = sourceHtml || page.blocks.map((block) => renderBlock(block, ctx)).filter(Boolean).join("\n");
	const customCss = [sanitizeSiteCss(snapshot.customCss ?? ""), sanitizeSiteCss(page.css ?? "")]
		.filter(Boolean)
		.join("\n");
	const description = snapshot.description
		? `<meta name="description" content="${escapeHtml(snapshot.description.slice(0, 300))}">`
		: "";
	const robots = snapshot.visibility === "public" ? "" : `<meta name="robots" content="noindex, nofollow">`;
	return `<!DOCTYPE html>
<html lang="${ctx.locale === "cs" ? "cs" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title || snapshot.title)} · ${escapeHtml(snapshot.title)}</title>
${description}${robots}
<style>
:root{--theme:${theme}}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1f2430;background:#f7f8fa;line-height:1.6}
header{background:var(--theme);color:#fff;padding:1.25rem 1rem}
header .wrap,main .wrap,footer .wrap{max-width:52rem;margin:0 auto}
header h1{margin:0;font-size:1.5rem;line-height:1.25;overflow-wrap:anywhere}
header p{margin:.35rem 0 0;opacity:.92;overflow-wrap:anywhere}
nav{display:flex;flex-wrap:wrap;gap:.25rem 1rem;margin-top:1rem}
nav a{color:#fff;text-decoration:none;opacity:.85;padding:.15rem 0;overflow-wrap:anywhere;min-width:0}
nav a:hover{opacity:1;text-decoration:underline}
nav a.current{opacity:1;font-weight:600;text-decoration:underline}
main{padding:2rem 1rem 3rem}
main .wrap{background:#fff;border:1px solid #e3e6ec;border-radius:1rem;padding:2rem}
h1,h2,h3{line-height:1.3;overflow-wrap:anywhere}
figure{margin:1.5rem 0}
figure img{max-width:100%;height:auto;border-radius:.75rem;display:block}
figcaption{color:#5b6472;font-size:.9rem;margin-top:.5rem}
.btn-row{margin:1.25rem 0}
.btn{display:inline-block;background:var(--theme);color:#fff;text-decoration:none;padding:.65rem 1.4rem;border-radius:999px;font-weight:600}
.btn:hover{filter:brightness(1.08)}
.embed iframe{width:100%;min-height:34rem;border:1px solid #e3e6ec;border-radius:.75rem;background:#fff}
.embed-missing,.muted{color:#5b6472}
.doc a{color:var(--theme);font-weight:600}
.events{list-style:none;padding:0}
.events li{display:flex;flex-direction:column;padding:.6rem 0;border-bottom:1px solid #eceef2}
.events span{color:#5b6472;font-size:.92rem}
hr{border:none;border-top:1px solid #e3e6ec;margin:2rem 0}
footer{padding:0 1rem 2rem;color:#5b6472;font-size:.85rem}
@media (max-width:40rem){main .wrap{padding:1.25rem}header{padding:1rem}}
${customCss}
</style>
</head>
<body>
<header><div class="wrap"><h1>${escapeHtml(snapshot.title)}</h1>${snapshot.description ? `<p>${escapeHtml(snapshot.description)}</p>` : ""}
<nav>${nav}</nav></div></header>
<main><div class="wrap">
${body}
</div></main>
<footer><div class="wrap">${escapeHtml(ctx.labels.poweredBy)}</div></footer>
</body>
</html>`;
}

/** Parses a stored snapshot; null when the row is not a usable snapshot. */
export function parseSiteSnapshot(raw: string | null | undefined): SiteSnapshot | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.pages)) return null;
		const pages: SitePageSnapshot[] = [];
		for (const entry of parsed.pages.slice(0, SITE_MAX_PAGES)) {
			if (!entry || typeof entry !== "object") continue;
			const page = entry as Record<string, unknown>;
			const path = normalizePagePath(typeof page.path === "string" ? page.path : "");
			if (path === null) continue;
			// Blocks were normalised at save time; re-normalise on read so a
			// tampered row still cannot smuggle fields into the renderer.
			// Calendar events are publish-time data and survive via the merge.
			const rawBlocks = Array.isArray(page.blocks) ? page.blocks : [];
			const blocks = normalizeBlocks(rawBlocks);
			blocks.forEach((block) => {
				if (block.type !== "calendar") return;
				const source = rawBlocks.find(
					(entry): entry is Record<string, unknown> =>
						!!entry && typeof entry === "object" && (entry as Record<string, unknown>).id === block.id,
				);
				if (Array.isArray(source?.events)) {
					block.events = source.events
						.filter((e): e is Record<string, unknown> => !!e && typeof e === "object")
						.slice(0, 20)
						.map((e) => ({
							title: cleanText(e.title, 300),
							startsAt: Number(e.startsAt) || 0,
							endsAt: Number(e.endsAt) || 0,
							location: cleanText(e.location, 300),
						}))
						.filter((e) => e.title && e.startsAt > 0);
				}
			});
			pages.push({
				path,
				title: cleanText(page.title, 200),
				blocks,
				html: sanitizeSiteHtml(typeof page.html === "string" ? page.html : ""),
				css: sanitizeSiteCss(typeof page.css === "string" ? page.css : ""),
			});
		}
		if (!pages.length) return null;
		return {
			title: cleanText(parsed.title, 200) || "Site",
			description: cleanText(parsed.description, 500),
			themeColor: isValidThemeColor(parsed.themeColor) ? parsed.themeColor : SITE_DEFAULT_THEME,
			visibility: parsed.visibility === "public" ? "public" : "internal",
			customCss: sanitizeSiteCss(typeof parsed.customCss === "string" ? parsed.customCss : ""),
			pages,
			publishedAt: Number(parsed.publishedAt) || 0,
		};
	} catch {
		return null;
	}
}
