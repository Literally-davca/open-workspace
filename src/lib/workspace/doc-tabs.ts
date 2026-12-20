/**
 * Document tabs ("karty dokumentu") stored inside the document HTML.
 *
 * Backwards-compatible model: a tab is a plain
 * `<section data-ow-tab="tab_…" data-ow-tab-title="…">…blocks…</section>`
 * in the same HTML string the editor has always saved. Documents without
 * any section are legacy single-tab documents and open unchanged; older
 * clients that do not know the node keep the inner blocks (unknown wrapper
 * elements are unwrapped by TipTap), so content is never lost, only the
 * tab grouping. Export joins the tabs back into one document, or exports a
 * single selected tab.
 */

export type DocTab = { id: string; title: string; html: string };

export const MAX_DOC_TABS = 20;
export const MAX_DOC_TAB_TITLE = 80;

const TAB_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function newDocTabId(random: () => string = () => Math.random().toString(36).slice(2, 10)): string {
	return `tab_${random().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "1"}`;
}

export function sanitizeDocTabTitle(raw: unknown, fallback = "Tab"): string {
	if (typeof raw !== "string") return fallback;
	// eslint-disable-next-line no-control-regex -- stripping control characters is the point
	const title = raw.replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_DOC_TAB_TITLE);
	return title || fallback;
}

function escapeAttr(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function unescapeAttr(value: string): string {
	return value
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}

const TAB_OPEN = /<section\b[^>]*\bdata-ow-tab="([^"]*)"[^>]*>/gi;
const TAB_TITLE = /\bdata-ow-tab-title="([^"]*)"/i;

/**
 * Splits document HTML into tabs. Content outside any tab section (legacy
 * documents, or text an older client saved around the sections) becomes a
 * leading implicit tab with id "" so nothing is hidden. Returns [] only
 * for a document with no tab sections at all.
 */
export function parseDocTabs(html: string): DocTab[] {
	const tabs: DocTab[] = [];
	let cursor = 0;
	let outside = "";
	TAB_OPEN.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = TAB_OPEN.exec(html)) !== null) {
		outside += html.slice(cursor, match.index);
		// Find the matching </section>, counting nested sections.
		let depth = 1;
		let scan = TAB_OPEN.lastIndex;
		let innerEnd = -1;
		let after = html.length;
		const tagPattern = /<\/?section\b[^>]*>/gi;
		tagPattern.lastIndex = scan;
		let tag: RegExpExecArray | null;
		while ((tag = tagPattern.exec(html)) !== null) {
			if (tag[0].startsWith("</")) {
				depth -= 1;
				if (depth === 0) {
					innerEnd = tag.index;
					after = tagPattern.lastIndex;
					break;
				}
			} else if (!tag[0].endsWith("/>")) {
				depth += 1;
			}
		}
		if (innerEnd < 0) {
			// Unclosed section: treat the rest as this tab's content.
			innerEnd = html.length;
			after = html.length;
		}
		const id = TAB_ID_PATTERN.test(match[1]) ? match[1] : newDocTabId(() => `r${tabs.length}`);
		const titleMatch = TAB_TITLE.exec(match[0]);
		tabs.push({
			id,
			title: sanitizeDocTabTitle(titleMatch ? unescapeAttr(titleMatch[1]) : "", `Tab ${tabs.length + 1}`),
			html: html.slice(TAB_OPEN.lastIndex, innerEnd) || "<p></p>",
		});
		cursor = after;
		TAB_OPEN.lastIndex = after;
		if (tabs.length >= MAX_DOC_TABS) break;
	}
	if (!tabs.length) return [];
	outside += html.slice(cursor);
	if (outside.replace(/<[^>]*>/g, "").trim() || /<(img|table|hr)\b/i.test(outside)) {
		tabs.unshift({ id: "", title: "", html: outside });
	}
	return tabs;
}

export function serializeDocTabs(tabs: DocTab[]): string {
	return tabs
		.map((tab) =>
			tab.id
				? `<section data-ow-tab="${escapeAttr(tab.id)}" data-ow-tab-title="${escapeAttr(sanitizeDocTabTitle(tab.title))}">${tab.html || "<p></p>"}</section>`
				: tab.html,
		)
		.join("");
}

/** Export HTML: all tabs joined in order, or only the selected tab. */
export function exportDocTabsHtml(html: string, selectedTabId?: string | null): string {
	const tabs = parseDocTabs(html);
	if (!tabs.length) return html;
	if (selectedTabId) {
		const selected = tabs.find((tab) => tab.id === selectedTabId);
		if (selected) return selected.html;
	}
	return tabs.map((tab) => tab.html).join("\n");
}

/** Wraps a legacy document as the first tab and appends a new empty tab. */
export function addDocTab(html: string, firstTitle: string, newTitle: string, makeId = newDocTabId): { html: string; activeTabId: string } {
	const tabs = parseDocTabs(html);
	if (!tabs.length) {
		const first: DocTab = { id: makeId(), title: sanitizeDocTabTitle(firstTitle), html: html || "<p></p>" };
		const newTab: DocTab = { id: makeId(), title: sanitizeDocTabTitle(newTitle), html: "<p></p>" };
		return { html: serializeDocTabs([first, newTab]), activeTabId: newTab.id };
	}
	const newTab: DocTab = { id: makeId(), title: sanitizeDocTabTitle(newTitle), html: "<p></p>" };
	if (tabs.filter((tab) => tab.id).length >= MAX_DOC_TABS) return { html, activeTabId: tabs[tabs.length - 1].id };
	return { html: serializeDocTabs([...tabs, newTab]), activeTabId: newTab.id };
}

export function renameDocTab(html: string, tabId: string, title: string): string {
	const tabs = parseDocTabs(html);
	if (!tabs.some((tab) => tab.id === tabId)) return html;
	return serializeDocTabs(tabs.map((tab) => (tab.id === tabId ? { ...tab, title: sanitizeDocTabTitle(title, tab.title) } : tab)));
}

/**
 * Removes a tab. Deleting the last remaining tab unwraps the document back
 * to plain legacy HTML. Returns the new HTML and the tab to activate.
 */
export function removeDocTab(html: string, tabId: string): { html: string; activeTabId: string | null } {
	const tabs = parseDocTabs(html);
	const index = tabs.findIndex((tab) => tab.id === tabId);
	if (index < 0) return { html, activeTabId: tabs[0]?.id ?? null };
	const rest = tabs.filter((tab) => tab.id !== tabId);
	const real = rest.filter((tab) => tab.id);
	if (real.length <= 1) {
		// One (or zero) tabs left: store plain content again.
		return { html: rest.map((tab) => tab.html).join("") || "<p></p>", activeTabId: null };
	}
	const next = rest[Math.min(index, rest.length - 1)];
	return { html: serializeDocTabs(rest), activeTabId: next?.id ?? null };
}
