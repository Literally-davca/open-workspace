/**
 * Turns Sheets workbooks and Slides decks into print pages (HTML) for
 * the shared print dialog. Pure functions over the stored JSON shapes,
 * so they are unit-testable without Univer or the DOM.
 */

import { escapePrintHtml, type PrintPage, type PrintSettings } from "@/lib/workspace/print";
import { normalizeHexColor } from "@/lib/workspace/color-palette";
import { linkedChartPlaceholderHtml, type LinkedChartRef } from "@/lib/workspace/linked-chart";

/* ------------------------------------------------------------------ */
/* Sheets                                                              */
/* ------------------------------------------------------------------ */

type PrintCell = { v?: unknown; f?: string; s?: string | Record<string, unknown> };
type PrintSheet = {
	name?: string;
	cellData?: Record<string, Record<string, PrintCell>>;
	columnData?: Record<string, { w?: number }>;
	mergeData?: { startRow: number; startColumn: number; endRow: number; endColumn: number }[];
};
type WorkbookSnapshot = {
	sheets?: Record<string, PrintSheet>;
	sheetOrder?: string[];
	styles?: Record<string, Record<string, unknown>>;
};

/** Safety caps so a stray far-away cell cannot explode the page count. */
const MAX_PRINT_ROWS = 2000;
const MAX_PRINT_COLS = 100;
const MAX_PRINT_PAGES = 500;

export function columnLabel(index: number): string {
	let label = "";
	let n = index;
	do {
		label = String.fromCharCode(65 + (n % 26)) + label;
		n = Math.floor(n / 26) - 1;
	} while (n >= 0);
	return label;
}

function styleOf(
	cell: PrintCell | undefined,
	styles: Record<string, Record<string, unknown>> | undefined,
): Record<string, unknown> {
	if (!cell?.s) return {};
	if (typeof cell.s === "string") return styles?.[cell.s] ?? {};
	return cell.s;
}

function rgbOf(value: unknown): string | null {
	if (!value || typeof value !== "object") return null;
	const rgb = (value as { rgb?: unknown }).rgb;
	return typeof rgb === "string" ? normalizeHexColor(rgb) : null;
}

function cellStyleAttr(style: Record<string, unknown>): string {
	const parts: string[] = [];
	if (style.bl) parts.push("font-weight:700");
	if (style.it) parts.push("font-style:italic");
	if (style.ul && typeof style.ul === "object" && (style.ul as { s?: unknown }).s) {
		parts.push("text-decoration:underline");
	}
	const color = rgbOf(style.cl);
	if (color) parts.push(`color:${color}`);
	const background = rgbOf(style.bg);
	if (background) parts.push(`background:${background}`);
	if (typeof style.fs === "number" && style.fs >= 6 && style.fs <= 36) {
		parts.push(`font-size:${style.fs}pt`);
	}
	// Univer horizontal alignment: 1 left, 2 center, 3 right.
	if (style.ht === 2) parts.push("text-align:center");
	else if (style.ht === 3) parts.push("text-align:right");
	else if (style.ht === 1) parts.push("text-align:left");
	return parts.length > 0 ? ` style="${parts.join(";")}"` : "";
}

function cellText(cell: PrintCell | undefined): string {
	if (!cell) return "";
	if (cell.v !== undefined && cell.v !== null) {
		if (typeof cell.v === "boolean") return cell.v ? "TRUE" : "FALSE";
		return String(cell.v);
	}
	return cell.f ?? "";
}

function usedRange(sheet: PrintSheet): { maxRow: number; maxCol: number } {
	let maxRow = 0;
	let maxCol = 0;
	for (const [rowKey, cols] of Object.entries(sheet.cellData ?? {})) {
		const row = Number(rowKey);
		if (!Number.isFinite(row) || !cols || typeof cols !== "object") continue;
		for (const [colKey, cell] of Object.entries(cols)) {
			const col = Number(colKey);
			if (!Number.isFinite(col)) continue;
			if (cellText(cell) === "" && !cell?.s) continue;
			if (row > maxRow) maxRow = row;
			if (col > maxCol) maxCol = col;
		}
	}
	return {
		maxRow: Math.min(maxRow, MAX_PRINT_ROWS - 1),
		maxCol: Math.min(maxCol, MAX_PRINT_COLS - 1),
	};
}

/**
 * One print page per row/column block of each sheet (rows and columns
 * are chunked by orientation so wide sheets stay readable instead of
 * shrinking to nothing). Returns the pages plus the index of the first
 * page of the active sheet, for the "current page" range.
 */
export function buildSheetPrintPages(
	snapshot: unknown,
	settings: PrintSettings,
	activeSheetId?: string | null,
): { pages: PrintPage[]; activePageIndex: number } {
	const workbook = (snapshot ?? {}) as WorkbookSnapshot;
	const sheets = workbook.sheets ?? {};
	const order = (workbook.sheetOrder ?? []).filter((id) => sheets[id]);
	for (const id of Object.keys(sheets)) if (!order.includes(id)) order.push(id);

	const rowsPerPage = settings.orientation === "landscape" ? 26 : 38;
	const colsPerPage = settings.orientation === "landscape" ? 12 : 8;
	const pages: PrintPage[] = [];
	let activePageIndex = 0;

	for (const sheetId of order) {
		const sheet = sheets[sheetId]!;
		const name = sheet.name?.trim() || sheetId;
		if (sheetId === activeSheetId) activePageIndex = pages.length;
		const { maxRow, maxCol } = usedRange(sheet);
		const merges = sheet.mergeData ?? [];
		const mergeStart = new Map<string, { rowSpan: number; colSpan: number }>();
		const covered = new Set<string>();
		for (const merge of merges) {
			mergeStart.set(`${merge.startRow}:${merge.startColumn}`, {
				rowSpan: merge.endRow - merge.startRow + 1,
				colSpan: merge.endColumn - merge.startColumn + 1,
			});
			for (let r = merge.startRow; r <= merge.endRow; r += 1) {
				for (let c = merge.startColumn; c <= merge.endColumn; c += 1) {
					if (r !== merge.startRow || c !== merge.startColumn) covered.add(`${r}:${c}`);
				}
			}
		}

		for (let rowStart = 0; rowStart <= maxRow && pages.length < MAX_PRINT_PAGES; rowStart += rowsPerPage) {
			const rowEnd = Math.min(rowStart + rowsPerPage - 1, maxRow);
			for (let colStart = 0; colStart <= maxCol && pages.length < MAX_PRINT_PAGES; colStart += colsPerPage) {
				const colEnd = Math.min(colStart + colsPerPage - 1, maxCol);
				const widths: number[] = [];
				for (let c = colStart; c <= colEnd; c += 1) {
					const width = sheet.columnData?.[String(c)]?.w;
					widths.push(typeof width === "number" && width > 0 ? width : 88);
				}
				const totalWidth = widths.reduce((sum, width) => sum + width, 0) || 1;
				const colgroup = `<colgroup>${widths
					.map((width) => `<col style="width:${((width / totalWidth) * 100).toFixed(2)}%">`)
					.join("")}</colgroup>`;

				const rows: string[] = [];
				for (let r = rowStart; r <= rowEnd; r += 1) {
					const cells: string[] = [];
					for (let c = colStart; c <= colEnd; c += 1) {
						if (covered.has(`${r}:${c}`)) continue;
						const cell = sheet.cellData?.[String(r)]?.[String(c)];
						const merge = mergeStart.get(`${r}:${c}`);
						const span = merge
							? `${merge.rowSpan > 1 ? ` rowspan="${merge.rowSpan}"` : ""}${merge.colSpan > 1 ? ` colspan="${merge.colSpan}"` : ""}`
							: "";
						const numeric = typeof cell?.v === "number" ? ' class="ep-num"' : "";
						cells.push(
							`<td${span}${numeric}${cellStyleAttr(styleOf(cell, workbook.styles))}>${escapePrintHtml(cellText(cell))}</td>`,
						);
					}
					rows.push(`<tr>${cells.join("")}</tr>`);
				}

				const rangeLabel = `${columnLabel(colStart)}${rowStart + 1}:${columnLabel(colEnd)}${rowEnd + 1}`;
				pages.push({
					label: `${name} · ${rangeLabel}`,
					current: sheetId === activeSheetId && rowStart === 0 && colStart === 0,
					html: `<p class="ep-print-sheet-name">${escapePrintHtml(name)}</p><table class="ep-print-table">${colgroup}${rows.join("")}</table>`,
				});
			}
		}
	}

	if (pages.length === 0) {
		pages.push({ label: "1", html: `<table class="ep-print-table"><tr><td></td></tr></table>` });
	}
	return { pages, activePageIndex };
}

/* ------------------------------------------------------------------ */
/* Slides                                                              */
/* ------------------------------------------------------------------ */

export type PrintSlideShape = {
	kind: "rect" | "ellipse" | "arrow" | "line";
	x: number;
	y: number;
	w: number;
	h: number;
	color: string;
};

export type PrintSlide = {
	title: string;
	body: string;
	imageUrl?: string;
	align?: "left" | "center";
	layout?: "standard" | "centered" | "title-only";
	shapes?: PrintSlideShape[];
	/** Linked charts on the slide; the print dialog resolves them to SVG. */
	charts?: LinkedChartRef[];
	/** CSS background for the slide canvas (colour or gradient). */
	backgroundCss: string;
	titleColor: string;
	bodyColor: string;
};

function shapeHtml(shape: PrintSlideShape): string {
	const color = normalizeHexColor(shape.color) ?? "#f9ab00";
	const base = `left:${shape.x}%;top:${shape.y}%;width:${shape.w}%;height:${shape.h}%`;
	switch (shape.kind) {
		case "ellipse":
			return `<div class="ep-print-shape" style="${base};background:${color};border-radius:50%"></div>`;
		case "arrow":
			return `<div class="ep-print-shape" style="${base};background:${color};clip-path:polygon(0 32%,62% 32%,62% 6%,100% 50%,62% 94%,62% 68%,0 68%)"></div>`;
		case "line":
			return `<div class="ep-print-shape" style="left:${shape.x}%;top:${shape.y + shape.h / 2}%;width:${shape.w}%;height:3px;background:${color};border-radius:999px"></div>`;
		default:
			return `<div class="ep-print-shape" style="${base};background:${color};border-radius:4%"></div>`;
	}
}

/** One print page per slide, rendered on its theme background. */
export function buildSlidePrintPages(slides: PrintSlide[]): PrintPage[] {
	if (slides.length === 0) {
		return [{ label: "1", html: `<div class="ep-print-slide" style="background:#fff"></div>` }];
	}
	return slides.map((slide, index) => {
		const centered = slide.align === "center" || slide.layout === "centered" || slide.layout === "title-only";
		const justify = slide.layout === "centered" || slide.layout === "title-only" ? "justify-content:center;" : "";
		const image =
			slide.imageUrl && /^(https?:|data:image\/)/i.test(slide.imageUrl)
				? `<img class="ep-slide-image" src="${escapePrintHtml(slide.imageUrl)}" alt="">`
				: "";
		const body =
			slide.layout === "title-only"
				? ""
				: `<div class="ep-slide-body" style="color:${slide.bodyColor}">${escapePrintHtml(slide.body)}</div>${image}`;
		const charts = slide.charts?.length
			? `<div class="ep-print-slide-charts">${slide.charts.map(linkedChartPlaceholderHtml).join("")}</div>`
			: "";
		return {
			label: `${index + 1} · ${slide.title.trim() || "—"}`,
			html:
				`<div class="ep-print-slide" style="background:${slide.backgroundCss}">` +
				(slide.shapes ?? []).map(shapeHtml).join("") +
				`<div class="ep-print-slide-inner" style="${justify}text-align:${centered ? "center" : "left"}">` +
				`<h1 style="color:${slide.titleColor}">${escapePrintHtml(slide.title)}</h1>${body}${charts}</div></div>`,
		};
	});
}
