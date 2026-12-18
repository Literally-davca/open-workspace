/**
 * Excel-style ribbon tabs for Sheets, built on Univer's own ribbon.
 *
 * What Univer 1.6.3 (preset-sheets-core) actually ships, verified against
 * the installed bundles:
 *
 * - Tabs are fixed schema nodes: ribbon.start / insert / formulas / data /
 *   view / others, each with predefined groups. The core preset only fills
 *   start (clipboard/font/layout/number/tools), formulas (function
 *   categories + calculation options) and view (freeze/zoom, gridlines/
 *   fullscreen). Insert, data and others stay empty and are pruned from
 *   the tab row, so without this module Sheets shows just three tabs.
 * - Tab/group titles come from the locale catalog (`ui.ribbon.*`), never
 *   from menu config: `_buildMenuSchema` takes `title` from the schema
 *   node and only lets menu config override `order` and `gridLayout`
 *   (plus item fields). Renaming therefore goes through the locale
 *   catalogs — Czech already says Domů/Vložení/Vzorce/Data/Zobrazení,
 *   English needs Start → Home (see `univerRibbonLocaleEn`).
 * - New tabs/groups can be added through the facade
 *   (`createMenu`/`createSubmenu` + `appendTo`): appendTo merges a nested
 *   schema into the menu tree, and mergeMenuSchemaNode clones unknown
 *   keys in, so appending under `ribbon.ribbon.pageLayout.<group>` creates
 *   the Rozložení stránky tab. Such a tab has no schema title, so the tab
 *   row falls back to `localeService.t(tabKey)` — the catalogs carry
 *   top-level `ribbon.pageLayout` / `ribbon.review` strings for that.
 *   Tab order comes from the preset `menu` config below.
 * - Facade menu items have no disabled state, so write-only actions are
 *   simply not registered for read-only shares (mirroring the header
 *   menus, which disable them).
 * - Icons must be names already registered by the preset plugins:
 *   `registerComponent` registers into the ComponentManager, not the
 *   IconManager the ribbon resolves icons through, so custom icon names
 *   would render as empty. Items without a fitting registered icon are
 *   text-only, which the grid ribbon renders as a labelled button.
 *
 * Both toolbar modes share these tabs: compact = Univer "classic" (tab
 * row + one toolbar row), ribbon = Univer "grid" (tab row + grouped
 * two-row panel), so the Excel tabs exist in both and only the size
 * changes, exactly like Excel's collapsed/expanded ribbon.
 */

export type SheetsRibbonActionId =
	| "saveNow"
	| "print"
	| "printPortrait"
	| "printLandscape"
	| "printPaperA4"
	| "printPaperA5"
	| "printPaperLetter"
	| "printMarginsNone"
	| "printMarginsNarrow"
	| "printMarginsNormal"
	| "printMarginsWide"
	| "exportXlsx"
	| "exportCsv"
	| "saveTemplate"
	| "chartBar"
	| "chartLine"
	| "chartPie"
	| "aiChart"
	| "aiTable"
	| "insertImage"
	| "newSheet"
	| "duplicateSheet"
	| "insertRowAbove"
	| "insertRowBelow"
	| "insertColumnLeft"
	| "insertColumnRight"
	| "aiFunction"
	| "aiRetry"
	| "pivot"
	| "smartFill"
	| "pasteValues"
	| "clearContent"
	| "clearFormat"
	| "deleteRow"
	| "deleteColumn"
	| "commentNew"
	| "commentsPanel"
	| "historyPanel"
	| "syncTheme"
	| "toolbarCompact"
	| "toolbarRibbon";

export type SheetsRibbonActions = Record<SheetsRibbonActionId, () => void>;

type GridLayout = {
	row: number;
	column: number;
	rowSpan?: number;
	columnSpan?: number;
	showLabel?: boolean;
};

type RibbonItem = {
	id: string;
	/** i18n key for the label; `title` wins for literal labels (A4, …). */
	titleKey?: string;
	title?: string;
	icon?: string;
	/** Menu-tree path the item is appended to (tab, then group). */
	path: string[];
	order: number;
	gridLayout: GridLayout;
	action?: SheetsRibbonActionId;
	/** Only registered when the user can edit the file. */
	write?: boolean;
	/** Only registered when the user may comment. */
	comment?: boolean;
	children?: RibbonItem[];
};

const large = (column: number): GridLayout => ({ row: 1, column, rowSpan: 2, showLabel: true });
const small = (row: number, column: number): GridLayout => ({ row, column, showLabel: true });

/**
 * Our items per Excel tab. Univer's own items stay where they are:
 * Domů keeps clipboard/font/layout/number/protection, Vzorce the function
 * categories, Zobrazení freeze/zoom/gridlines/fullscreen.
 */
export const SHEETS_RIBBON_ITEMS: RibbonItem[] = [
	// Domů — quick save/print next to Univer's protection button
	// (ribbon.start.others, large at column 1).
	{
		id: "ep.sheets.ribbon.save",
		titleKey: "workspace.saveNow",
		icon: "WriteIcon",
		path: ["ribbon.start", "ribbon.start.others"],
		order: 1,
		gridLayout: small(1, 2),
		action: "saveNow",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.print-home",
		titleKey: "workspace.print",
		icon: "HeaderFooterIcon",
		path: ["ribbon.start", "ribbon.start.others"],
		order: 2,
		gridLayout: small(2, 2),
		action: "print",
	},

	// Vložení — charts/AI in the (otherwise empty) media group, sheet and
	// row/column insertion in the cells group.
	{
		id: "ep.sheets.ribbon.chart",
		titleKey: "sheets.insertChart",
		icon: "GridIcon",
		path: ["ribbon.insert", "ribbon.insert.media"],
		order: 0,
		gridLayout: large(1),
		write: true,
		children: [
			{ id: "ep.sheets.ribbon.chart-bar", titleKey: "sheets.chartBar", path: [], order: 0, gridLayout: large(1), action: "chartBar", write: true },
			{ id: "ep.sheets.ribbon.chart-line", titleKey: "sheets.chartLine", path: [], order: 1, gridLayout: large(1), action: "chartLine", write: true },
			{ id: "ep.sheets.ribbon.chart-pie", titleKey: "sheets.chartPie", path: [], order: 2, gridLayout: large(1), action: "chartPie", write: true },
		],
	},
	{
		id: "ep.sheets.ribbon.ai-chart",
		titleKey: "sheets.aiGenerateChart",
		icon: "SmileIcon",
		path: ["ribbon.insert", "ribbon.insert.media"],
		order: 1,
		gridLayout: large(2),
		action: "aiChart",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.ai-table",
		titleKey: "sheets.aiGenerateTable",
		icon: "TodoListDoubleIcon",
		path: ["ribbon.insert", "ribbon.insert.media"],
		order: 2,
		gridLayout: large(3),
		action: "aiTable",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.new-sheet",
		titleKey: "workspace.editor.newSheet",
		icon: "InsertDoubleIcon",
		path: ["ribbon.insert", "ribbon.insert.cell"],
		order: 0,
		gridLayout: large(1),
		action: "newSheet",
		write: true,
	},
	{
		// Column 4, after chart/AI chart/AI table: sharing column 1 with
		// the chart button stacked the two large buttons on top of each
		// other, so both read as cut off.
		id: "ep.sheets.ribbon.insert-image",
		titleKey: "slides.addImage",
		path: ["ribbon.insert", "ribbon.insert.media"],
		order: 3,
		gridLayout: large(4),
		action: "insertImage",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.duplicate-sheet",
		titleKey: "sheets.duplicateSheet",
		icon: "CopyDoubleIcon",
		path: ["ribbon.insert", "ribbon.insert.cell"],
		order: 1,
		gridLayout: small(1, 2),
		action: "duplicateSheet",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.insert-row-above",
		titleKey: "workspace.editor.insertRowAbove",
		icon: "InsertRowAboveDoubleIcon",
		path: ["ribbon.insert", "ribbon.insert.cell"],
		order: 2,
		gridLayout: small(1, 3),
		action: "insertRowAbove",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.insert-row-below",
		titleKey: "sheets.insertRowBelow",
		icon: "InsertRowBelowDoubleIcon",
		path: ["ribbon.insert", "ribbon.insert.cell"],
		order: 3,
		gridLayout: small(2, 3),
		action: "insertRowBelow",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.insert-column-left",
		titleKey: "workspace.editor.insertColumnLeft",
		icon: "LeftInsertColumnDoubleIcon",
		path: ["ribbon.insert", "ribbon.insert.cell"],
		order: 4,
		gridLayout: small(1, 4),
		action: "insertColumnLeft",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.insert-column-right",
		titleKey: "sheets.insertColumnRight",
		icon: "RightInsertColumnDoubleIcon",
		path: ["ribbon.insert", "ribbon.insert.cell"],
		order: 5,
		gridLayout: small(2, 4),
		action: "insertColumnRight",
		write: true,
	},

	// Rozložení stránky (new tab) — print dialog presets + export. Every
	// preset opens the real print dialog with that setting applied.
	{
		id: "ep.sheets.ribbon.print",
		titleKey: "workspace.print",
		icon: "HeaderFooterIcon",
		path: ["ribbon", "ribbon.pageLayout", "ribbon.pageLayout.print"],
		order: 0,
		gridLayout: large(1),
		action: "print",
	},
	{
		id: "ep.sheets.ribbon.orientation",
		titleKey: "workspace.print.orientation",
		icon: "SectionSettingIcon",
		path: ["ribbon", "ribbon.pageLayout", "ribbon.pageLayout.print"],
		order: 1,
		gridLayout: large(2),
		children: [
			{ id: "ep.sheets.ribbon.orientation-portrait", titleKey: "workspace.print.portrait", path: [], order: 0, gridLayout: large(1), action: "printPortrait" },
			{ id: "ep.sheets.ribbon.orientation-landscape", titleKey: "workspace.print.landscape", path: [], order: 1, gridLayout: large(1), action: "printLandscape" },
		],
	},
	{
		id: "ep.sheets.ribbon.paper",
		titleKey: "workspace.print.paper",
		icon: "DocSettingIcon",
		path: ["ribbon", "ribbon.pageLayout", "ribbon.pageLayout.print"],
		order: 2,
		gridLayout: large(3),
		children: [
			{ id: "ep.sheets.ribbon.paper-a4", title: "A4", path: [], order: 0, gridLayout: large(1), action: "printPaperA4" },
			{ id: "ep.sheets.ribbon.paper-a5", title: "A5", path: [], order: 1, gridLayout: large(1), action: "printPaperA5" },
			{ id: "ep.sheets.ribbon.paper-letter", title: "Letter", path: [], order: 2, gridLayout: large(1), action: "printPaperLetter" },
		],
	},
	{
		id: "ep.sheets.ribbon.margins",
		titleKey: "workspace.print.margins",
		icon: "ExpandIcon",
		path: ["ribbon", "ribbon.pageLayout", "ribbon.pageLayout.print"],
		order: 3,
		gridLayout: large(4),
		children: [
			{ id: "ep.sheets.ribbon.margins-none", titleKey: "workspace.print.marginsNone", path: [], order: 0, gridLayout: large(1), action: "printMarginsNone" },
			{ id: "ep.sheets.ribbon.margins-narrow", titleKey: "workspace.print.marginsNarrow", path: [], order: 1, gridLayout: large(1), action: "printMarginsNarrow" },
			{ id: "ep.sheets.ribbon.margins-normal", titleKey: "workspace.print.marginsNormal", path: [], order: 2, gridLayout: large(1), action: "printMarginsNormal" },
			{ id: "ep.sheets.ribbon.margins-wide", titleKey: "workspace.print.marginsWide", path: [], order: 3, gridLayout: large(1), action: "printMarginsWide" },
		],
	},
	{
		id: "ep.sheets.ribbon.export-xlsx",
		titleKey: "sheets.exportXlsx",
		path: ["ribbon", "ribbon.pageLayout", "ribbon.pageLayout.export"],
		order: 0,
		gridLayout: large(1),
		action: "exportXlsx",
	},
	{
		id: "ep.sheets.ribbon.export-csv",
		titleKey: "forms.exportCsv",
		path: ["ribbon", "ribbon.pageLayout", "ribbon.pageLayout.export"],
		order: 1,
		gridLayout: large(2),
		action: "exportCsv",
	},
	{
		id: "ep.sheets.ribbon.save-template",
		titleKey: "workspace.saveAsTemplate",
		path: ["ribbon", "ribbon.pageLayout", "ribbon.pageLayout.export"],
		order: 2,
		gridLayout: large(3),
		action: "saveTemplate",
	},

	// Vzorce — =AI() next to Univer's calculation options (large, col 1).
	{
		id: "ep.sheets.ribbon.ai-function",
		titleKey: "sheets.aiFunction",
		icon: "FunctionIcon",
		path: ["ribbon.formulas", "ribbon.formulas.others"],
		order: 1,
		gridLayout: large(2),
		action: "aiFunction",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.ai-retry",
		titleKey: "sheets.aiRetry",
		icon: "CalculationOptionsIcon",
		path: ["ribbon.formulas", "ribbon.formulas.others"],
		order: 2,
		gridLayout: small(1, 3),
		action: "aiRetry",
		write: true,
	},

	// Data — pivot/Smart Fill analysis, then cell cleanup.
	{
		id: "ep.sheets.ribbon.pivot",
		titleKey: "sheets.pivot",
		icon: "DatabaseFunctionIcon",
		path: ["ribbon.data", "ribbon.data.analysis"],
		order: 0,
		gridLayout: large(1),
		action: "pivot",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.smart-fill",
		titleKey: "sheets.smartFill",
		icon: "SmileIcon",
		path: ["ribbon.data", "ribbon.data.analysis"],
		order: 1,
		gridLayout: large(2),
		action: "smartFill",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.paste-values",
		titleKey: "sheets.pasteValues",
		icon: "PasteSpecialDoubleIcon",
		path: ["ribbon.data", "ribbon.data.organization"],
		order: 0,
		gridLayout: small(1, 1),
		action: "pasteValues",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.clear-content",
		titleKey: "workspace.editor.clearContent",
		icon: "DeleteIcon",
		path: ["ribbon.data", "ribbon.data.organization"],
		order: 1,
		gridLayout: small(2, 1),
		action: "clearContent",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.clear-format",
		titleKey: "workspace.editor.clearFormat",
		icon: "ClearFormatDoubleIcon",
		path: ["ribbon.data", "ribbon.data.organization"],
		order: 2,
		gridLayout: small(1, 2),
		action: "clearFormat",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.delete-row",
		titleKey: "sheets.deleteRow",
		icon: "DeleteRowDoubleIcon",
		path: ["ribbon.data", "ribbon.data.organization"],
		order: 3,
		gridLayout: small(2, 2),
		action: "deleteRow",
		write: true,
	},
	{
		id: "ep.sheets.ribbon.delete-column",
		titleKey: "sheets.deleteColumn",
		icon: "DeleteColumnDoubleIcon",
		path: ["ribbon.data", "ribbon.data.organization"],
		order: 4,
		gridLayout: small(1, 3),
		action: "deleteColumn",
		write: true,
	},

	// Revize (new tab) — comments anchored to the active cell/range and
	// version history, both from the shared editor header.
	{
		id: "ep.sheets.ribbon.comment-new",
		titleKey: "sheets.commentOnCell",
		icon: "WriteIcon",
		path: ["ribbon", "ribbon.review", "ribbon.review.comments"],
		order: 0,
		gridLayout: large(1),
		action: "commentNew",
		comment: true,
	},
	{
		id: "ep.sheets.ribbon.comments",
		titleKey: "workspace.editor.comments",
		icon: "EyeIcon",
		path: ["ribbon", "ribbon.review", "ribbon.review.comments"],
		order: 1,
		gridLayout: large(2),
		action: "commentsPanel",
	},
	{
		id: "ep.sheets.ribbon.history",
		titleKey: "workspace.editor.history",
		icon: "OrderIcon",
		path: ["ribbon", "ribbon.review", "ribbon.review.history"],
		order: 0,
		gridLayout: large(1),
		action: "historyPanel",
	},

	// Zobrazení — theme sync + the compact/ribbon switch itself, next to
	// Univer's freeze/zoom/gridlines/fullscreen.
	{
		id: "ep.sheets.ribbon.sync-theme",
		titleKey: "sheets.syncTheme",
		icon: "EyeIcon",
		path: ["ribbon.view", "ribbon.view.others"],
		order: 0,
		gridLayout: large(1),
		action: "syncTheme",
	},
	{
		id: "ep.sheets.ribbon.toolbar-compact",
		titleKey: "workspace.toolbar.compact",
		path: ["ribbon.view", "ribbon.view.others"],
		order: 1,
		gridLayout: small(1, 2),
		action: "toolbarCompact",
	},
	{
		id: "ep.sheets.ribbon.toolbar-ribbon",
		titleKey: "workspace.toolbar.ribbon",
		path: ["ribbon.view", "ribbon.view.others"],
		order: 2,
		gridLayout: small(2, 2),
		action: "toolbarRibbon",
	},
];

/**
 * Preset `menu` config: Excel tab order (Domů 0, Vložení 1, Rozložení
 * stránky 1.5, Vzorce 2, Data 3, Revize 3.5, Zobrazení 4) and group
 * order inside the new tabs / Data. Menu config cannot rename tabs —
 * see the module comment.
 */
export const SHEETS_RIBBON_MENU_CONFIG: Record<string, { order: number }> = {
	"ribbon.pageLayout": { order: 1.5 },
	"ribbon.review": { order: 3.5 },
	"ribbon.pageLayout.print": { order: 0 },
	"ribbon.pageLayout.export": { order: 1 },
	"ribbon.review.comments": { order: 0 },
	"ribbon.review.history": { order: 1 },
	"ribbon.data.analysis": { order: 0 },
	"ribbon.data.organization": { order: 1 },
};

/**
 * English locale overrides merged over Univer's en-US catalog: Excel tab
 * names (Start → Home) plus the new-tab titles the tab row resolves as
 * `t("ribbon.pageLayout")` / `t("ribbon.review")`. The Czech catalog
 * (univer-locale-cs.ts) carries the same top-level `ribbon` strings.
 */
export const univerRibbonLocaleEn: Record<string, unknown> = {
	ui: { ribbon: { start: "Home" } },
	ribbon: { pageLayout: "Page Layout", review: "Review" },
};

/** Structural subset of the Univer facade used here. */
export type SheetsRibbonFacade = {
	createMenu: (item: {
		id: string;
		title: string;
		tooltip?: string;
		icon?: string;
		order?: number;
		gridLayout?: GridLayout;
		action: () => void;
	}) => { appendTo: (path: string[]) => void };
	createSubmenu: (item: {
		id: string;
		title: string;
		tooltip?: string;
		icon?: string;
		order?: number;
		gridLayout?: GridLayout;
	}) => {
		addSubmenu: (menu: unknown) => unknown;
		appendTo: (path: string[]) => void;
	};
};

/**
 * Register the Excel ribbon items on a live Univer instance. Actions are
 * read through `actionsRef` at click time, so the editor can keep the
 * handlers current without re-registering (registration is per mount;
 * language/role changes remount Univer anyway).
 */
export function registerSheetsRibbon(
	api: SheetsRibbonFacade,
	options: {
		canWrite: boolean;
		canComment: boolean;
		t: (key: string) => string;
		actionsRef: { current: SheetsRibbonActions };
	},
): void {
	const { canWrite, canComment, t, actionsRef } = options;
	const visible = (item: RibbonItem) => (!item.write || canWrite) && (!item.comment || canComment);
	// Ribbon labels drop the menu-style ellipsis ("Smart Fill…" → "Smart Fill").
	const label = (item: RibbonItem) => (item.title ?? t(item.titleKey ?? item.id)).replace(/…$/, "");
	const leaf = (item: RibbonItem) =>
		api.createMenu({
			id: item.id,
			title: label(item),
			tooltip: label(item),
			icon: item.icon,
			order: item.order,
			gridLayout: item.gridLayout,
			action: () => {
				if (item.action) actionsRef.current?.[item.action]?.();
			},
		});
	for (const item of SHEETS_RIBBON_ITEMS) {
		if (!visible(item)) continue;
		if (item.children) {
			const children = item.children.filter(visible);
			if (!children.length) continue;
			const submenu = api.createSubmenu({
				id: item.id,
				title: label(item),
				tooltip: label(item),
				icon: item.icon,
				order: item.order,
				gridLayout: item.gridLayout,
			});
			for (const child of children) submenu.addSubmenu(leaf(child));
			submenu.appendTo(item.path);
		} else {
			leaf(item).appendTo(item.path);
		}
	}
}
