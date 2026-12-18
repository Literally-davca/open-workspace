import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

const outDir = mkdtempSync(join(tmpdir(), "open-workspace-editor-ribbon-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "bundle.mjs");
await build({
	stdin: {
		contents: `
			export * from "./src/components/workspace/sheets-ribbon.ts";
			export { univerLocaleCs } from "./src/lib/workspace/univer-locale-cs.ts";
		`,
		resolveDir: root,
		sourcefile: "editor-ribbon-test-entry.ts",
		loader: "ts",
	},
	outfile,
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});
const {
	SHEETS_RIBBON_ITEMS,
	SHEETS_RIBBON_MENU_CONFIG,
	registerSheetsRibbon,
	univerRibbonLocaleEn,
	univerLocaleCs,
} = await import(pathToFileURL(outfile).href);

const ribbon = read("src/components/workspace/editor-ribbon.tsx");
const docs = read("src/components/workspace/docs-editor.tsx");
const sheets = read("src/components/workspace/sheets-editor.tsx");
const slides = read("src/components/workspace/slides-editor.tsx");

test("toolbar mode is one shared, remembered preference", () => {
	assert.match(ribbon, /open-workspace:editor-toolbar-mode/);
	assert.match(ribbon, /localStorage\.setItem\(EDITOR_TOOLBAR_MODE_STORAGE_KEY, next\)/);
	assert.match(ribbon, /window\.addEventListener\("storage", onStorage\)/);
	for (const editor of [docs, sheets, slides]) {
		assert.match(editor, /useEditorToolbarMode\(\)/);
		assert.match(editor, /EditorToolbarModeToggle/);
		// Also reachable from the View menu when the toolbar itself is hidden
		// (suggesting mode, Collabora, read-only).
		assert.match(editor, /workspace\.toolbar\.compact/);
		assert.match(editor, /workspace\.toolbar\.ribbon/);
	}
});

test("docs ribbon has the Word tabs filled with existing editor actions", () => {
	for (const tab of ["home", "insert", "design", "layout", "references", "review", "view"]) {
		assert.match(docs, new RegExp(`id: "${tab}"`), tab);
		assert.match(docs, new RegExp(`workspace\\.ribbon\\.${tab}`), tab);
	}
	// Ribbon buttons call the same handlers as the menus/compact toolbar.
	for (const action of [
		"pasteClipboard",
		"insertTableOfContents",
		"insertFootnote",
		"commentOnSelection",
		"openTemplateModal",
		"toggleHeading",
		"insertTable",
	]) {
		assert.ok(docs.includes(action), action);
	}
	// Table structure buttons are disabled outside a table, not dead.
	assert.match(docs, /disabled=\{!editor\.can\(\)\.deleteTable\(\)\}/);
});

test("slides ribbon reuses slide actions and sheets maps to Univer ribbon types", () => {
	// PowerPoint tab order, every tab filled with existing editor actions.
	const tabs = ["home", "insert", "design", "transitions", "animations", "slideshow", "review", "view"];
	let lastIndex = -1;
	for (const tab of tabs) {
		const index = slides.indexOf(`id: "${tab}"`);
		assert.ok(index > lastIndex, `${tab} out of PowerPoint order`);
		lastIndex = index;
	}
	// Transitions/Animations/Slide Show/Review call real handlers, not
	// placeholders: apply-to-all, present-from, slide-pinned comment and
	// the header's comments/version-history dialogs.
	for (const action of [
		"applyTransitionToAll",
		"applyAnimationToAll",
		"presentFrom(0)",
		"presentFrom(activeIndex)",
		"commentOnSlide",
		'kind: "slide"',
		"pendingCommentAnchor={pendingAnchor}",
		"openHistoryRequest={historyRequest}",
		' tab: "comments"',
		' tab: "versions"',
	]) {
		assert.ok(slides.includes(action), action);
	}
	assert.match(slides, /toolbarMode !== "compact"/);
	// Sheets: compact = Univer classic, ribbon / tabs-only = Univer grouped grid,
	// applied both at preset creation and live without a remount.
	assert.match(sheets, /ribbonType: toolbarModeRef\.current === "ribbon" \? "grid" : "classic"/);
	assert.match(sheets, /setRibbonType\?\.\(toolbarMode === "ribbon" \|\| toolbarMode === "tabs-only" \? "grid" : "classic"\)/);
});

test("ribbon labels exist in English and Czech", () => {
	const en = JSON.parse(read("src/lib/i18n/en.json"));
	const cs = JSON.parse(read("public/locales/cs.json"));
	const keys = Object.keys(en).filter(
		(key) => key.startsWith("workspace.ribbon.") || key.startsWith("workspace.toolbar."),
	);
	assert.ok(keys.length >= 30, keys.join(","));
	for (const key of keys) {
		assert.ok(en[key].trim(), `en ${key}`);
		assert.ok(cs[key]?.trim(), `cs ${key}`);
	}
	assert.equal(cs["workspace.ribbon.home"], "Domů");
	assert.equal(cs["workspace.ribbon.insert"], "Vložení");
	assert.equal(cs["workspace.ribbon.design"], "Návrh");
	assert.equal(cs["workspace.ribbon.transitions"], "Přechody");
	assert.equal(cs["workspace.ribbon.animations"], "Animace");
	assert.equal(cs["workspace.ribbon.slideshow"], "Prezentace");
	assert.equal(cs["workspace.ribbon.review"], "Revize");
	assert.equal(cs["workspace.ribbon.pageLayout"], "Rozložení stránky");
	assert.equal(cs["workspace.ribbon.formulas"], "Vzorce");
});

// --- Sheets Excel ribbon on top of Univer ---------------------------------
// Univer's core preset only fills Domů/Vzorce/Zobrazení; Vložení and Data
// exist as empty schema tabs and Rozložení stránky/Revize are added by
// appending under ribbon.* (see sheets-ribbon.ts for the verified details).

function fakeFacade() {
	const appended = [];
	const make = (kind) => (item) => {
		const node = { kind, item, children: [] };
		node.addSubmenu = (child) => {
			node.children.push(child);
			return node;
		};
		node.appendTo = (path) => appended.push({ ...node, path });
		return node;
	};
	return { appended, api: { createMenu: make("menu"), createSubmenu: make("submenu") } };
}

function register({ canWrite = true, canComment = true } = {}) {
	const { appended, api } = fakeFacade();
	const calls = [];
	const actions = new Proxy(
		{},
		{
			get: (_target, key) => () => calls.push(key),
		},
	);
	registerSheetsRibbon(api, {
		canWrite,
		canComment,
		t: (key) => key,
		actionsRef: { current: actions },
	});
	return { appended, calls };
}

const flatItems = (appended) =>
	appended.flatMap((node) => [node, ...node.children.map((child) => ({ ...child, path: node.path }))]);

test("sheets ribbon covers the Excel tabs with live actions only", () => {
	const { appended, calls } = register();
	const tabs = new Set(appended.map((node) => node.path.find((part) => part.startsWith("ribbon.")) ?? node.path[0]));
	// Domů/Vložení/Rozložení stránky/Vzorce/Data/Revize/Zobrazení
	for (const tab of [
		"ribbon.start",
		"ribbon.insert",
		"ribbon.pageLayout",
		"ribbon.formulas",
		"ribbon.data",
		"ribbon.review",
		"ribbon.view",
	]) {
		assert.ok(tabs.has(tab), tab);
	}
	// Excel tab order via preset menu config (Univer: start 0, insert 1,
	// formulas 2, data 3, view 4).
	assert.ok(SHEETS_RIBBON_MENU_CONFIG["ribbon.pageLayout"].order > 1);
	assert.ok(SHEETS_RIBBON_MENU_CONFIG["ribbon.pageLayout"].order < 2);
	assert.ok(SHEETS_RIBBON_MENU_CONFIG["ribbon.review"].order > 3);
	assert.ok(SHEETS_RIBBON_MENU_CONFIG["ribbon.review"].order < 4);

	// No dead buttons: every leaf has an action and clicking reaches it.
	const leaves = flatItems(appended).filter((node) => node.kind === "menu");
	assert.ok(leaves.length >= 35, `leaves ${leaves.length}`);
	for (const leaf of leaves) {
		assert.equal(typeof leaf.item.action, "function", leaf.item.id);
		leaf.item.action();
	}
	assert.equal(calls.length, leaves.length);
	for (const action of ["chartBar", "pivot", "smartFill", "aiFunction", "print", "commentNew", "historyPanel"]) {
		assert.ok(calls.includes(action), action);
	}

	// Unique ids and grid placements inside Univer's two-row grid.
	const ids = flatItems(appended).map((node) => node.item.id);
	assert.equal(new Set(ids).size, ids.length);
	for (const item of SHEETS_RIBBON_ITEMS) {
		const { row, column, rowSpan = 1 } = item.gridLayout;
		assert.ok(row >= 1 && row + rowSpan - 1 <= 2 && column >= 1, item.id);
	}
});

test("sheets ribbon hides write actions from read-only shares", () => {
	const viewer = register({ canWrite: false, canComment: false });
	const viewerIds = flatItems(viewer.appended).map((node) => node.item.id);
	for (const writeId of ["ep.sheets.ribbon.chart", "ep.sheets.ribbon.pivot", "ep.sheets.ribbon.ai-function", "ep.sheets.ribbon.new-sheet", "ep.sheets.ribbon.comment-new"]) {
		assert.ok(!viewerIds.includes(writeId), writeId);
	}
	// Print/export/comments/history stay available to viewers.
	for (const readId of ["ep.sheets.ribbon.print", "ep.sheets.ribbon.export-xlsx", "ep.sheets.ribbon.comments", "ep.sheets.ribbon.history"]) {
		assert.ok(viewerIds.includes(readId), readId);
	}
	// A commenter cannot edit but can start a comment thread.
	const commenter = register({ canWrite: false, canComment: true });
	const commenterIds = flatItems(commenter.appended).map((node) => node.item.id);
	assert.ok(commenterIds.includes("ep.sheets.ribbon.comment-new"));
	assert.ok(!commenterIds.includes("ep.sheets.ribbon.pivot"));
});

test("sheets ribbon tab names come from the locale catalogs", () => {
	// English: Start → Home plus the added tabs (resolved as t(tabKey)).
	assert.equal(univerRibbonLocaleEn.ui.ribbon.start, "Home");
	assert.equal(univerRibbonLocaleEn.ribbon.pageLayout, "Page Layout");
	assert.equal(univerRibbonLocaleEn.ribbon.review, "Review");
	// Czech catalog: Domů/Vložení/Vzorce/Data/Zobrazení + added tabs.
	assert.equal(univerLocaleCs.ui.ribbon.start, "Domů");
	assert.equal(univerLocaleCs.ui.ribbon.insert, "Vložení");
	assert.equal(univerLocaleCs.ui.ribbon.formulas, "Vzorce");
	assert.equal(univerLocaleCs.ui.ribbon.data, "Data");
	assert.equal(univerLocaleCs.ui.ribbon.view, "Zobrazení");
	assert.equal(univerLocaleCs.ribbon.pageLayout, "Rozložení stránky");
	assert.equal(univerLocaleCs.ribbon.review, "Revize");

	// Every ribbon label key exists in both UI locales.
	const en = JSON.parse(read("src/lib/i18n/en.json"));
	const cs = JSON.parse(read("public/locales/cs.json"));
	const titleKeys = SHEETS_RIBBON_ITEMS.flatMap((item) => [
		item.titleKey,
		...(item.children ?? []).map((child) => child.titleKey),
	]).filter(Boolean);
	for (const key of titleKeys) {
		assert.ok(en[key]?.trim(), `en ${key}`);
		assert.ok(cs[key]?.trim(), `cs ${key}`);
	}

	// Wiring in the editor: registration, menu config, comment anchor,
	// history panel request and print presets.
	assert.match(sheets, /registerSheetsRibbon\(/);
	assert.match(sheets, /menu: SHEETS_RIBBON_MENU_CONFIG/);
	assert.match(sheets, /pendingCommentAnchor=\{pendingAnchor\}/);
	assert.match(sheets, /panelRequest=\{panelRequest\}/);
	assert.match(sheets, /initialSettings=\{printPreset\}/);
	assert.equal(cs["workspace.ribbon.view"], "Zobrazení");
});

test("Sheets ribbon card covers the Univer grid panel, not just the classic row", () => {
	const css = read("src/app/globals.css");
	// Ribbon/tabs-only mode renders ribbon-grid-toolbar; compact renders
	// ribbon-toolbar. Both must sit in the Docs/Slides card, with the
	// emerald Sheets accent instead of Univer's blue primary.
	assert.match(css, /\[data-u-comp="ribbon-grid-toolbar"\][\s\S]{0,400}height: 92px/);
	assert.match(css, /\[data-u-comp="ribbon-grid-menu"\] \[role="tab"\]\[aria-selected="true"\][\s\S]{0,300}--ep-app-sheets/);
	assert.match(css, /button\[aria-pressed="true"\][\s\S]{0,300}--ep-app-sheets/);
	// Tabs-only collapses until focus enters the ribbon; hidden removes it.
	assert.match(css, /data-toolbar-mode="tabs-only"[\s\S]{0,400}ribbon-grid-toolbar/);
	assert.match(css, /data-toolbar-mode="hidden"[\s\S]{0,200}display: none/);
});
