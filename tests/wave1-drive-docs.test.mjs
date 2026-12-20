import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-wave1-drive-docs-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `
			export * from "./packages/plugin-app-drive/src/pages/(drive)/drive-html-preview.ts";
			export * from "./src/lib/drive/ai-organize.ts";
			export * from "./src/lib/workspace/doc-tabs.ts";
			export * from "./src/lib/workspace/help-me-create.ts";
		`,
		resolveDir: root,
		sourcefile: "wave1-drive-docs-test-entry.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	alias: { "@": join(root, "src") },
	external: ["node:*"],
});
const lib = await import(pathToFileURL(join(directory, "entry.mjs")).href);
const read = (path) => readFileSync(join(root, path), "utf8");

// --- HTML preview sandbox -------------------------------------------------

test("html preview detection covers mime and extension", () => {
	assert.equal(lib.isHtmlPreviewFile("page.html", "application/octet-stream"), true);
	assert.equal(lib.isHtmlPreviewFile("page", "text/html; charset=utf-8"), true);
	assert.equal(lib.isHtmlPreviewFile("notes.txt", "text/plain"), false);
});

test("sandboxed document gets a deny-by-default CSP first in head", () => {
	const out = lib.buildSandboxedHtmlDocument(
		"<!doctype html><html><head><title>x</title><script>alert(1)</script></head><body>hi</body></html>",
	);
	assert.match(out, /<head><meta http-equiv="Content-Security-Policy" content="default-src 'none';/);
	assert.match(out, /base-uri 'none'; form-action 'none'/);
	assert.ok(!out.includes("script-src"));
});

test("sandboxed document strips base and meta refresh, wraps fragments", () => {
	const out = lib.buildSandboxedHtmlDocument(
		'<base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example"><p>hi</p>',
	);
	assert.ok(!out.includes("<base"));
	assert.ok(!/http-equiv="refresh"/.test(out));
	assert.match(out, /^<!doctype html><html><head><meta http-equiv="Content-Security-Policy"/);
});

test("preview iframe uses sandbox=\"\" and srcDoc, never a same-origin src", () => {
	const preview = read("packages/plugin-app-drive/src/pages/(drive)/drive-preview.tsx");
	assert.match(preview, /sandbox=""/);
	assert.match(preview, /srcDoc=\{documentHtml\}/);
	assert.match(preview, /HTML_PREVIEW_MAX_BYTES/);
});

// --- AI organize / labels ---------------------------------------------------

const items = [
	{ id: "a", name: "faktura-2026.pdf", kind: "file", contentType: "application/pdf", size: 10, parentName: null, text: "" },
	{ id: "b", name: "poznamky.txt", kind: "file", contentType: "text/plain", size: 10, parentName: null, text: "" },
];
const folders = [{ id: "f1", name: "Finance" }];

test("organize proposals only reference selected items and known folders", () => {
	const proposals = lib.parseOrganizeProposals(JSON.stringify([
		{ itemId: "a", targetFolderId: "f1", newFolderName: null, newName: "Faktura leden.exe", reason: "r" },
		{ itemId: "not-selected", targetFolderId: "f1", newFolderName: null, newName: null, reason: "x" },
		{ itemId: "b", targetFolderId: "unknown-folder", newFolderName: "Poznámky/2026", newName: null, reason: "y" },
		{ itemId: "a", targetFolderId: null, newFolderName: "Duplikát", newName: null, reason: "dup" },
	]), items, folders);
	assert.equal(proposals.length, 2);
	// Extension is preserved even when the model tries to change it.
	assert.equal(proposals[0].newName, "Faktura leden.pdf");
	assert.equal(proposals[0].targetFolderId, "f1");
	// Unknown folder falls back to a sanitized new-folder name (no path separators).
	assert.equal(proposals[1].targetFolderId, null);
	assert.equal(proposals[1].newFolderName, "Poznámky 2026");
});

test("organize proposals tolerate prose around JSON and reject garbage", () => {
	assert.deepEqual(lib.parseOrganizeProposals("no json here", items, folders), []);
	const wrapped = lib.parseOrganizeProposals(
		'Here you go: [{"itemId":"a","targetFolderId":"f1","newFolderName":null,"newName":null,"reason":""}] done',
		items, folders,
	);
	assert.equal(wrapped.length, 1);
});

test("sensitive labels are computed locally, not trusted from the model", () => {
	assert.equal(lib.isSensitiveLabelName("Zdraví"), true);
	assert.equal(lib.isSensitiveLabelName("Finance"), true);
	assert.equal(lib.isSensitiveLabelName("hesla"), true);
	assert.equal(lib.isSensitiveLabelName("Cestování"), false);
	const proposals = lib.parseLabelProposals(JSON.stringify([
		{ itemId: "a", labels: [
			{ name: "Zdravotní záznamy", color: "red", sensitive: false, reason: "" },
			{ name: "Faktury", color: "not-a-color", reason: "" },
			{ name: "Faktury", color: "blue", reason: "dup" },
		] },
		{ itemId: "ghost", labels: [{ name: "X", color: "blue", reason: "" }] },
	]), items);
	assert.equal(proposals.length, 1);
	assert.equal(proposals[0].labels.length, 2);
	assert.equal(proposals[0].labels[0].sensitive, true);
	assert.equal(proposals[0].labels[1].color, "blue");
});

test("ai-organize route never mutates and reads only the selection", () => {
	const route = read("src/app/api/drive/ai-organize/route.ts");
	assert.match(route, /loadSelectedAiItems\(env, db, user\.id, itemIds/);
	assert.ok(!/INSERT INTO|UPDATE .* SET|DELETE FROM|\.insert\(|\.update\(|\.delete\(/.test(route));
	const ui = read("packages/plugin-app-drive/src/pages/(drive)/drive-ai-organize.tsx");
	// Sensitive labels start unticked and need their own confirmation.
	assert.match(ui, /filter\(\(label\) => !label\.sensitive\)/);
	assert.match(ui, /sensitiveConfirmed/);
});

// --- Document tabs ----------------------------------------------------------

test("legacy document without tabs parses as no tabs and exports unchanged", () => {
	const html = "<h1>Nadpis</h1><p>Text</p>";
	assert.deepEqual(lib.parseDocTabs(html), []);
	assert.equal(lib.exportDocTabsHtml(html), html);
});

test("adding a tab wraps legacy content, export joins or picks one tab", () => {
	let counter = 0;
	const makeId = () => `tab_${++counter}`;
	const added = lib.addDocTab("<p>První</p>", "Dokument", "Druhá", makeId);
	const tabs = lib.parseDocTabs(added.html);
	assert.equal(tabs.length, 2);
	assert.equal(tabs[0].title, "Dokument");
	assert.equal(tabs[0].html, "<p>První</p>");
	assert.equal(added.activeTabId, "tab_2");
	assert.equal(lib.exportDocTabsHtml(added.html), "<p>První</p>\n<p></p>");
	assert.equal(lib.exportDocTabsHtml(added.html, "tab_1"), "<p>První</p>");
	// Unknown selected tab falls back to the joined export.
	assert.equal(lib.exportDocTabsHtml(added.html, "tab_missing"), "<p>První</p>\n<p></p>");
});

test("rename and remove round-trip; removing down to one tab unwraps", () => {
	const html = lib.serializeDocTabs([
		{ id: "tab_1", title: "A", html: "<p>a</p>" },
		{ id: "tab_2", title: "B", html: "<p>b</p>" },
		{ id: "tab_3", title: "C", html: "<p>c</p>" },
	]);
	const renamed = lib.renameDocTab(html, "tab_2", "  Beta  ");
	assert.equal(lib.parseDocTabs(renamed)[1].title, "Beta");
	const removed = lib.removeDocTab(renamed, "tab_2");
	assert.deepEqual(lib.parseDocTabs(removed.html).map((tab) => tab.id), ["tab_1", "tab_3"]);
	const unwrapped = lib.removeDocTab(removed.html, "tab_3");
	assert.equal(unwrapped.html, "<p>a</p>");
	assert.equal(unwrapped.activeTabId, null);
});

test("content outside tabs stays visible as an implicit first tab", () => {
	const html = `<p>Úvod</p>${lib.serializeDocTabs([{ id: "tab_1", title: "A", html: "<p>a</p>" }])}`;
	const tabs = lib.parseDocTabs(html);
	assert.equal(tabs[0].id, "");
	assert.equal(tabs[0].html, "<p>Úvod</p>");
	assert.equal(lib.exportDocTabsHtml(html), "<p>Úvod</p>\n<p>a</p>");
});

test("nested sections inside a tab do not end it early", () => {
	const html = lib.serializeDocTabs([
		{ id: "tab_1", title: "A", html: "<section><p>vnitřní</p></section><p>konec</p>" },
		{ id: "tab_2", title: "B", html: "<p>b</p>" },
	]);
	const tabs = lib.parseDocTabs(html);
	assert.equal(tabs.length, 2);
	assert.match(tabs[0].html, /konec/);
});

// --- Help me create ---------------------------------------------------------

const sources = [
	{ id: "s1", name: "Zápis", text: "Rozpočet je 100 Kč." },
	{ id: "s2", name: "Plán", text: "Termín je v pátek." },
];

test("citations to unselected sources are stripped", () => {
	const { text, citations } = lib.sanitizeHelpMeCreateCitations(
		"Rozpočet je 100 Kč [S1]. Vymyšlené [S7] i [S0]. Termín [S2].",
		sources,
	);
	assert.ok(!text.includes("[S7]"));
	assert.ok(!text.includes("[S0]"));
	assert.deepEqual(citations.map((citation) => citation.sourceId), ["s1", "s2"]);
});

test("help-me-create markdown conversion escapes model markup", () => {
	const html = lib.helpMeCreateMarkdownToHtml("# Nadpis\n\n- bod **tučně**\n- <script>alert(1)</script>\n\nOdstavec [S1].");
	assert.match(html, /<h1>Nadpis<\/h1>/);
	assert.match(html, /<strong>tučně<\/strong>/);
	assert.ok(!html.includes("<script>"));
	assert.match(html, /&lt;script&gt;/);
});

test("help-me-create route requires edit on the doc and selected sources", () => {
	const route = read("src/app/api/workspace/files/[id]/help-me-create/route.ts");
	assert.match(route, /canEditDrive\(role\)/);
	assert.match(route, /loadSelectedAiItems\(/);
	assert.match(route, /sanitizeHelpMeCreateCitations/);
	assert.match(route, /sourceIds: z\.array/);
});

// --- Comments API + voice typing wiring -------------------------------------

test("comments API enforces document permissions per operation", () => {
	const route = read("src/app/api/drive/items/[id]/comments/route.ts");
	assert.match(route, /export async function GET/);
	assert.match(route, /export async function POST/);
	assert.match(route, /export async function PATCH/);
	assert.match(route, /export async function DELETE/);
	// Read needs any role; create/reply/resolve need comment+; resolve is
	// thread author or editor; no access answers 404.
	assert.match(route, /if \(!role\) return \{ error: NextResponse\.json\(\{ error: "Item not found" \}/);
	assert.ok((route.match(/canCommentDrive\(role\)/g) ?? []).length >= 3);
	assert.match(route, /rootAuthorId !== user\.id && !canEditDrive\(role\)/);
	assert.match(route, /parentId/);
});

test("voice typing warns about browser-vendor recognition before starting", () => {
	const ui = read("src/components/workspace/docs-wave1.tsx");
	assert.match(ui, /SpeechRecognition/);
	assert.match(ui, /cs-CZ/);
	assert.match(ui, /docs\.voice\.warning/);
	assert.match(ui, /sent to Google/);
});
