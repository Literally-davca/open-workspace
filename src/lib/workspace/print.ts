/**
 * Shared print model for the Docs/Sheets/Slides editors.
 *
 * The editors hand the print dialog a list of pre-rendered HTML pages;
 * this module owns the settings shape, page-range parsing and the
 * standalone HTML document that is both previewed in an iframe and sent
 * to the browser print pipeline, so preview and print always match.
 */

export type PrintOrientation = "portrait" | "landscape";
export type PrintPaper = "a4" | "a5" | "letter";
export type PrintMargins = "none" | "narrow" | "normal" | "wide" | "custom";
export type PrintRangeMode = "all" | "current" | "custom" | "selection";

export type PrintSettings = {
	orientation: PrintOrientation;
	paper: PrintPaper;
	margins: PrintMargins;
	/** Used only when margins === "custom". */
	marginMm: number;
	rangeMode: PrintRangeMode;
	/** e.g. "1, 3-5" — used only when rangeMode === "custom". */
	rangeText: string;
	headerEnabled: boolean;
	footerEnabled: boolean;
	/** Supports {title}, {page}, {pages} and {date} placeholders. */
	headerText: string;
	footerText: string;
};

export type PrintPage = {
	/** Short human label shown in the dialog (sheet name, slide number…). */
	label: string;
	/** Inner HTML for the page body (already escaped where needed). */
	html: string;
	/** Extra class for the content wrapper, e.g. "ep-print-slide-page". */
	className?: string;
	/** Marks the page the editor is currently showing (for "current page"). */
	current?: boolean;
};

export const PAPER_MM: Record<PrintPaper, { width: number; height: number; cssSize: string }> = {
	a4: { width: 210, height: 297, cssSize: "A4" },
	a5: { width: 148, height: 210, cssSize: "A5" },
	letter: { width: 216, height: 279, cssSize: "Letter" },
};

export const MARGIN_MM: Record<Exclude<PrintMargins, "custom">, number> = {
	none: 0,
	narrow: 10,
	normal: 20,
	wide: 30,
};

export function defaultPrintSettings(kind: "docs" | "sheets" | "slides"): PrintSettings {
	return {
		orientation: kind === "docs" ? "portrait" : "landscape",
		paper: "a4",
		margins: kind === "slides" ? "narrow" : "normal",
		marginMm: 15,
		rangeMode: "all",
		rangeText: "",
		headerEnabled: false,
		footerEnabled: true,
		headerText: "{title}",
		footerText: "{page} / {pages}",
	};
}

export function marginMmOf(settings: PrintSettings): number {
	if (settings.margins === "custom") {
		return Math.min(50, Math.max(0, Number.isFinite(settings.marginMm) ? settings.marginMm : 15));
	}
	return MARGIN_MM[settings.margins];
}

export function pageSizeMm(settings: PrintSettings): { width: number; height: number } {
	const paper = PAPER_MM[settings.paper];
	return settings.orientation === "landscape"
		? { width: paper.height, height: paper.width }
		: { width: paper.width, height: paper.height };
}

/**
 * Parses a 1-based page range like "1, 3-5, 8" into sorted unique
 * 0-based indexes. Returns null for anything unparseable or when no
 * page falls inside 1..total, so the dialog can flag the input instead
 * of silently printing everything.
 */
export function parsePageRange(text: string, total: number): number[] | null {
	if (total <= 0) return null;
	const trimmed = text.trim();
	if (!trimmed) return null;
	const pages = new Set<number>();
	for (const part of trimmed.split(",")) {
		const token = part.trim();
		if (!token) return null;
		const match = token.match(/^(\d+)\s*(?:[-–—]\s*(\d+))?$/);
		if (!match) return null;
		const from = Number(match[1]);
		const to = match[2] === undefined ? from : Number(match[2]);
		if (from < 1 || to < from) return null;
		for (let page = from; page <= Math.min(to, total); page += 1) pages.add(page - 1);
	}
	if (pages.size === 0) return null;
	return [...pages].sort((a, b) => a - b);
}

/** Resolves the settings' range mode to concrete 0-based page indexes. */
export function resolvePrintPages(
	settings: PrintSettings,
	total: number,
	currentIndex: number,
	hasSelection: boolean,
): number[] | null {
	if (total <= 0) return null;
	switch (settings.rangeMode) {
		case "all":
			return Array.from({ length: total }, (_, i) => i);
		case "current":
			return [Math.min(Math.max(currentIndex, 0), total - 1)];
		case "custom":
			return parsePageRange(settings.rangeText, total);
		case "selection":
			// The selection is appended as one extra page after the regular
			// pages by the Docs editor; without one there is nothing to print.
			return hasSelection ? [total - 1] : null;
	}
}

export function escapePrintHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function fillPlaceholders(
	template: string,
	values: { title: string; page: number; pages: number; date: string },
): string {
	return escapePrintHtml(template)
		.replaceAll("{title}", escapePrintHtml(values.title))
		.replaceAll("{page}", String(values.page))
		.replaceAll("{pages}", String(values.pages))
		.replaceAll("{date}", escapePrintHtml(values.date));
}

const PRINT_CSS = `
	* { box-sizing: border-box; }
	html, body { margin: 0; padding: 0; background: #e8eaed; }
	body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #202124; }
	.ep-page {
		background: #fff; margin: 0 auto 16px; display: flex; flex-direction: column;
		box-shadow: 0 1px 4px rgba(60,64,67,.35); overflow: hidden;
		-webkit-print-color-adjust: exact; print-color-adjust: exact;
	}
	.ep-page-header, .ep-page-footer {
		flex: 0 0 auto; font-size: 9pt; color: #5f6368; white-space: nowrap;
		overflow: hidden; text-overflow: ellipsis;
	}
	.ep-page-header { text-align: center; padding-bottom: 4mm; }
	.ep-page-footer { text-align: center; padding-top: 4mm; }
	.ep-page-content { flex: 1 1 auto; min-height: 0; overflow: hidden; font-size: 11pt; line-height: 1.55; }
	.ep-page-content h1 { font-size: 22pt; line-height: 1.25; margin: 0 0 12pt; }
	.ep-page-content h2 { font-size: 17pt; line-height: 1.3; margin: 14pt 0 8pt; }
	.ep-page-content h3 { font-size: 14pt; line-height: 1.35; margin: 12pt 0 6pt; }
	.ep-page-content h4, .ep-page-content h5, .ep-page-content h6 { font-size: 11.5pt; margin: 10pt 0 4pt; }
	.ep-page-content p { margin: 0 0 7pt; }
	.ep-page-content ul, .ep-page-content ol { margin: 0 0 7pt; padding-left: 18pt; }
	.ep-page-content blockquote { margin: 0 0 7pt; padding-left: 12pt; border-left: 3px solid #dadce0; color: #3c4043; }
	.ep-page-content pre { background: #f1f3f4; padding: 8pt; border-radius: 4pt; white-space: pre-wrap; font-size: 9.5pt; }
	.ep-page-content code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: .92em; }
	.ep-page-content a { color: #1a73e8; text-decoration: none; }
	.ep-page-content img { max-width: 100%; height: auto; }
	.ep-page-content table { border-collapse: collapse; margin: 0 0 8pt; }
	.ep-page-content th, .ep-page-content td { border: 1px solid #dadce0; padding: 4pt 6pt; text-align: left; vertical-align: top; }
	.ep-page-content hr { border: 0; border-top: 1px solid #dadce0; margin: 12pt 0; }
	.ep-print-table { width: 100%; table-layout: fixed; font-size: 9.5pt; }
	.ep-print-table th, .ep-print-table td {
		border: 1px solid #dadce0; padding: 3pt 5pt; overflow: hidden;
		text-overflow: ellipsis; white-space: nowrap; text-align: left;
	}
	.ep-print-table th { background: #f8f9fa; font-weight: 600; color: #5f6368; text-align: center; }
	.ep-print-table td.ep-num { text-align: right; font-variant-numeric: tabular-nums; }
	.ep-print-sheet-name { font-size: 12pt; font-weight: 600; margin: 0 0 8pt; }
	.ep-print-slide { position: relative; width: 100%; aspect-ratio: 16 / 9; border-radius: 6pt; overflow: hidden; }
	.ep-print-slide-inner { position: absolute; inset: 0; padding: 7% 8%; display: flex; flex-direction: column; }
	.ep-print-slide h1 { font-size: 26pt; margin: 0 0 12pt; }
	.ep-print-slide .ep-slide-body { font-size: 14pt; line-height: 1.5; white-space: pre-wrap; }
	.ep-print-slide img.ep-slide-image { max-width: 45%; max-height: 55%; object-fit: contain; margin-top: 10pt; border-radius: 4pt; }
	.ep-print-shape { position: absolute; }
	.ep-print-linked-chart { margin: 8pt 0; }
	.ep-print-linked-chart svg { display: block; width: 100%; height: auto; border: 1px solid #dadce0; border-radius: 6pt; }
	.ep-print-linked-chart-loading {
		border: 1px dashed #dadce0; border-radius: 6pt; padding: 18pt 12pt;
		text-align: center; color: #5f6368; font-size: 10pt;
	}
	.ep-print-linked-chart-loading p { margin: 0 0 4pt; }
	.ep-print-slide-charts { display: grid; grid-template-columns: 1fr 1fr; gap: 10pt; margin-top: 10pt; min-height: 0; }
	.ep-print-slide-charts .ep-print-linked-chart { margin: 0; }
	.ep-print-slide-charts .ep-print-linked-chart:only-child { grid-column: 1 / -1; max-width: 72%; }
	@media print {
		html, body { background: #fff; }
		.ep-page { margin: 0; box-shadow: none; page-break-after: always; break-after: page; }
		.ep-page:last-child { page-break-after: auto; break-after: auto; }
	}
`;

/**
 * Builds the full standalone document for the chosen pages. The dialog
 * previews exactly this string in an iframe and prints that iframe, so
 * orientation, margins and header/footer behave identically in both.
 */
export function buildPrintDocument({
	title,
	pages,
	settings,
	dateLabel,
}: {
	title: string;
	pages: PrintPage[];
	settings: PrintSettings;
	dateLabel: string;
}): string {
	const { width, height } = pageSizeMm(settings);
	const margin = marginMmOf(settings);
	const total = pages.length;
	const body = pages
		.map((page, index) => {
			const values = { title, page: index + 1, pages: total, date: dateLabel };
			const header =
				settings.headerEnabled && settings.headerText.trim()
					? `<div class="ep-page-header">${fillPlaceholders(settings.headerText, values)}</div>`
					: "";
			const footer =
				settings.footerEnabled && settings.footerText.trim()
					? `<div class="ep-page-footer">${fillPlaceholders(settings.footerText, values)}</div>`
					: "";
			return `<section class="ep-page" style="width:${width}mm;height:${height}mm;padding:${margin}mm">${header}<div class="ep-page-content ${page.className ?? ""}">${page.html}</div>${footer}</section>`;
		})
		.join("\n");
	return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escapePrintHtml(title)}</title>
<style>@page { size: ${PAPER_MM[settings.paper].cssSize} ${settings.orientation}; margin: 0; }${PRINT_CSS}</style>
</head><body>${body}</body></html>`;
}

/**
 * Rough character budget for one printed Docs page, scaled by the
 * printable area. Used to chunk flowing document HTML into pages so a
 * page range can be honoured; deliberately conservative so a chunk
 * rarely overflows its page.
 */
export function docCharsPerPage(settings: PrintSettings): number {
	const { width, height } = pageSizeMm(settings);
	const margin = marginMmOf(settings);
	const area = Math.max(40, width - margin * 2) * Math.max(40, height - margin * 2);
	// A4 portrait, 20mm margins ≈ 43 000 mm² ≈ 2 600 chars of body text.
	return Math.max(600, Math.round(area / 16.5));
}

const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link", "col", "wbr"]);

/** Splits editor HTML into its top-level block elements (no DOM needed). */
export function splitTopLevelBlocks(html: string): string[] {
	const blocks: string[] = [];
	const tagPattern = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
	let depth = 0;
	let start = 0;
	let match: RegExpExecArray | null;
	while ((match = tagPattern.exec(html)) !== null) {
		const [full, rawName, , selfClose] = match;
		const name = rawName!.toLowerCase();
		const isClose = full.startsWith("</");
		if (isClose) {
			depth = Math.max(0, depth - 1);
			if (depth === 0) {
				blocks.push(html.slice(start, match.index + full.length));
				start = match.index + full.length;
			}
		} else if (VOID_TAGS.has(name) || selfClose === "/") {
			if (depth === 0) {
				blocks.push(html.slice(start, match.index + full.length));
				start = match.index + full.length;
			}
		} else {
			if (depth === 0 && match.index > start && html.slice(start, match.index).trim()) {
				blocks.push(html.slice(start, match.index));
				start = match.index;
			}
			depth += 1;
		}
	}
	const rest = html.slice(start).trim();
	if (rest) blocks.push(html.slice(start));
	return blocks.map((block) => block.trim()).filter(Boolean);
}

function blockWeight(block: string): number {
	const text = block.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
	let weight = text.length;
	if (/^<h[12][\s>]/i.test(block)) weight += 220;
	else if (/^<h[3-6][\s>]/i.test(block)) weight += 140;
	if (/^<table[\s>]/i.test(block)) weight += (block.match(/<tr[\s>]/gi)?.length ?? 0) * 90;
	if (/<img[\s>]/i.test(block)) weight += 700;
	// A linked chart prints as a full-width SVG, not its placeholder text.
	if (/data-ep-linked-chart/i.test(block)) weight += 900;
	if (/^<pre[\s>]/i.test(block)) weight += text.length * 0.6;
	return Math.max(weight, 40);
}

/** Groups document blocks into pages of roughly `charsPerPage` each. */
export function chunkDocHtml(html: string, charsPerPage: number): string[] {
	const blocks = splitTopLevelBlocks(html);
	if (blocks.length === 0) return ["<p></p>"];
	const pages: string[] = [];
	let current: string[] = [];
	let weight = 0;
	for (const block of blocks) {
		const blockW = blockWeight(block);
		if (current.length > 0 && weight + blockW > charsPerPage) {
			pages.push(current.join("\n"));
			current = [];
			weight = 0;
		}
		current.push(block);
		weight += blockW;
	}
	if (current.length > 0) pages.push(current.join("\n"));
	return pages;
}
