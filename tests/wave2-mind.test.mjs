import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "open-workspace-wave2-mind-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "bundle.mjs");

await build({
	stdin: {
		contents: `
			export * from "./src/lib/mind/model.ts";
			export * from "./src/lib/mind/i18n.ts";
			export { WORKSPACE_MODULES, defaultEnabledModulesMap } from "./src/lib/workspace/modules.ts";
			export { OPEN_FORMATS, openFormatFor, stripWorkspaceExtension, workspaceDisplayName } from "./src/lib/workspace/files.ts";
		`,
		resolveDir: root,
		sourcefile: "wave2-mind-test-entry.ts",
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

const lib = await import(pathToFileURL(outfile).href);

function sampleDoc() {
	const doc = lib.blankMindDoc("Plan", "Plan");
	const a = lib.createMindNode("Alpha", [lib.createMindNode("A1"), lib.createMindNode("A2")]);
	const b = lib.createMindNode("Beta");
	doc.root.children = [a, b];
	return { doc, a, b };
}

/* ---------------------------------------------------------------- model */

test("sanitize: bad shapes rejected, fields clamped, duplicate ids re-minted", () => {
	assert.equal(lib.sanitizeMindDoc(null), null);
	assert.equal(lib.sanitizeMindDoc({ root: "nope" }), null);
	const doc = lib.sanitizeMindDoc({
		title: "  Mapa  ",
		root: {
			id: "root",
			text: "Kořen",
			color: "chartreuse",
			children: [
				{ id: "root", text: "dup" },
				{ id: "ok-1", text: "x".repeat(900), note: "pozn", color: "blue", collapsed: true, children: [] },
			],
		},
	});
	assert.equal(doc.title, "Mapa");
	assert.equal(doc.root.color, undefined);
	assert.notEqual(doc.root.children[0].id, "root");
	assert.equal(doc.root.children[1].text.length, lib.MIND_MAX_TEXT);
	assert.equal(doc.root.children[1].color, "blue");
	assert.equal(doc.root.children[1].collapsed, true);
	assert.equal(lib.parseMindDoc("{not json"), null);
	assert.equal(lib.parseMindDoc(lib.serializeMindDoc(doc)).title, "Mapa");
});

test("file naming: .openmind extension and MIME recognition", () => {
	assert.equal(lib.mindFileName("Roadmapa"), "Roadmapa.openmind");
	assert.equal(lib.mindFileName("Roadmapa.openmind"), "Roadmapa.openmind");
	assert.equal(lib.mindDisplayName("Roadmapa.openmind"), "Roadmapa");
	assert.equal(lib.isMindFile("a.openmind", "application/octet-stream"), true);
	assert.equal(lib.isMindFile("a.bin", lib.MIND_MIME), true);
	assert.equal(lib.isMindFile("a.opendocs", "application/vnd.open-workspace.docs+html"), false);
});

/* ------------------------------------------------------------------ ops */

test("ops: add/update/remove/move/setTitle apply and stay pure", () => {
	const { doc, a, b } = sampleDoc();
	const child = lib.createMindNode("Nový");
	let result = lib.applyMindOp(doc, { type: "add", parentId: b.id, node: child });
	assert.equal(result.applied, true);
	assert.equal(lib.findMindNode(result.doc.root, child.id).text, "Nový");
	assert.equal(lib.findMindNode(doc.root, child.id), null, "input doc untouched");

	result = lib.applyMindOp(result.doc, {
		type: "update",
		nodeId: child.id,
		patch: { text: "Přejmenovaný", color: "teal", note: "poznámka" },
	});
	const updated = lib.findMindNode(result.doc.root, child.id);
	assert.equal(updated.text, "Přejmenovaný");
	assert.equal(updated.color, "teal");
	assert.equal(updated.note, "poznámka");

	result = lib.applyMindOp(result.doc, { type: "move", nodeId: child.id, parentId: a.id, index: 0 });
	assert.equal(lib.findMindParent(result.doc.root, child.id).id, a.id);
	assert.equal(lib.findMindNode(result.doc.root, a.id).children[0].id, child.id);

	result = lib.applyMindOp(result.doc, { type: "remove", nodeId: child.id });
	assert.equal(lib.findMindNode(result.doc.root, child.id), null);

	result = lib.applyMindOp(result.doc, { type: "setTitle", title: "Nový název" });
	assert.equal(result.doc.title, "Nový název");
});

test("ops: stale/conflicting structural ops are dropped, never corrupt the tree", () => {
	const { doc, a } = sampleDoc();
	// Parent deleted by a peer first.
	const withoutA = lib.applyMindOp(doc, { type: "remove", nodeId: a.id }).doc;
	const orphan = lib.applyMindOp(withoutA, {
		type: "add",
		parentId: a.id,
		node: lib.createMindNode("sirotek"),
	});
	assert.equal(orphan.applied, false);
	assert.equal(orphan.reason, "parent_gone");
	// Update of a deleted node.
	assert.equal(
		lib.applyMindOp(withoutA, { type: "update", nodeId: a.id, patch: { text: "x" } }).applied,
		false,
	);
	// Root cannot be removed or moved; a branch cannot move into itself.
	assert.equal(lib.applyMindOp(doc, { type: "remove", nodeId: doc.root.id }).applied, false);
	assert.equal(
		lib.applyMindOp(doc, { type: "move", nodeId: a.id, parentId: a.children[0].id }).reason,
		"cycle",
	);
	// Duplicate add (resent op) does not duplicate the branch.
	const node = lib.createMindNode("jednou");
	const once = lib.applyMindOp(doc, { type: "add", parentId: doc.root.id, node }).doc;
	const twice = lib.applyMindOp(once, { type: "add", parentId: doc.root.id, node });
	assert.equal(twice.applied, false);
	assert.equal(lib.countMindNodes(twice.doc.root), lib.countMindNodes(once.root));
});

test("ops: concurrent edits converge — different nodes merge, same field is last-write-wins", () => {
	const { doc, a, b } = sampleDoc();
	// Two peers edit from the same base; server sequences peer1 then peer2.
	const peer1 = { type: "update", nodeId: a.id, patch: { text: "Alpha 1" } };
	const peer2 = { type: "update", nodeId: b.id, patch: { text: "Beta 2", color: "red" } };
	let merged = lib.applyMindOp(doc, peer1).doc;
	merged = lib.applyMindOp(merged, peer2).doc;
	assert.equal(lib.findMindNode(merged.root, a.id).text, "Alpha 1");
	assert.equal(lib.findMindNode(merged.root, b.id).text, "Beta 2");

	// Same node, same field: the later-sequenced op wins, deterministically.
	const clash1 = { type: "update", nodeId: a.id, patch: { text: "první" } };
	const clash2 = { type: "update", nodeId: a.id, patch: { text: "druhý" } };
	const resolved = lib.applyMindOp(lib.applyMindOp(doc, clash1).doc, clash2).doc;
	assert.equal(lib.findMindNode(resolved.root, a.id).text, "druhý");
	assert.equal(lib.mindOpsConflict(clash1, clash2), true);
	// Same node, different fields: no conflict, both survive.
	const note = { type: "update", nodeId: a.id, patch: { note: "n" } };
	assert.equal(lib.mindOpsConflict(clash1, note), false);
	const both = lib.applyMindOp(lib.applyMindOp(doc, clash1).doc, note).doc;
	assert.equal(lib.findMindNode(both.root, a.id).text, "první");
	assert.equal(lib.findMindNode(both.root, a.id).note, "n");
	// Structural op on the same node conflicts with any field edit.
	assert.equal(lib.mindOpsConflict(clash1, { type: "remove", nodeId: a.id }), true);
	assert.equal(lib.mindOpsConflict(clash1, peer2), false);
});

test("validateMindOp: wire validation, snapshot is server-only", () => {
	assert.equal(lib.validateMindOp({ type: "snapshot", doc: {} }), null);
	assert.equal(lib.validateMindOp({ type: "update", nodeId: "x", patch: {} }), null);
	assert.equal(lib.validateMindOp({ type: "remove", nodeId: "bad id!" }), null);
	assert.deepEqual(lib.validateMindOp({ type: "remove", nodeId: "n_1" }), {
		type: "remove",
		nodeId: "n_1",
	});
	const add = lib.validateMindOp({
		type: "add",
		parentId: "root",
		node: { id: "n1", text: "hi", children: [{ id: "n2", text: "kid" }] },
	});
	assert.equal(add.node.children[0].text, "kid");
});

/* ------------------------------------------------------------- templates */

test("templates: SWOT/roadmap/brainstorm in EN and CS, blank keeps title", () => {
	const swotCs = lib.mindTemplateDoc("swot", "cs");
	assert.equal(swotCs.title, "SWOT analýza");
	assert.deepEqual(
		swotCs.root.children.map((n) => n.text),
		["Silné stránky", "Slabé stránky", "Příležitosti", "Hrozby"],
	);
	assert.ok(swotCs.root.children.every((n) => n.color && n.children.length > 0));
	const roadmapEn = lib.mindTemplateDoc("roadmap", "en", "Q1 plan");
	assert.equal(roadmapEn.title, "Q1 plan");
	assert.equal(roadmapEn.root.children[0].text, "Now");
	const brainstorm = lib.mindTemplateDoc("brainstorm", "cs");
	assert.equal(brainstorm.root.children[0].text, "Nápady");
	const blank = lib.mindTemplateDoc("blank", "cs", "Moje mapa");
	assert.equal(blank.root.text, "Moje mapa");
	assert.equal(blank.root.children.length, 0);
	// Template node ids are unique.
	const ids = lib.visibleMindNodes(swotCs.root).map((n) => n.id);
	assert.equal(new Set(ids).size, ids.length);
});

/* --------------------------------------------------------------- convert */

test("convert: branch to tasks (children = tasks, deeper = subtasks) and leaf", () => {
	const { doc, a, b } = sampleDoc();
	a.children[0].children = [lib.createMindNode("hluboký")];
	a.note = "poznámka větve";
	const drafts = lib.mindBranchToTasks(doc, a.id);
	assert.deepEqual(drafts.map((d) => d.title), ["A1", "A2"]);
	assert.deepEqual(drafts[0].subtasks.map((s) => s.title), ["hluboký"]);
	assert.equal(lib.mindBranchToTasks(doc, b.id)[0].title, "Beta");
	assert.equal(lib.mindBranchToTasks(doc, "missing"), null);
	const rootDrafts = lib.mindBranchToTasks(doc, doc.root.id);
	assert.deepEqual(rootDrafts.map((d) => d.title), ["Alpha", "Beta"]);
	assert.equal(rootDrafts[0].notes, "poznámka větve");
	assert.deepEqual(
		rootDrafts[0].subtasks.map((s) => s.title),
		["A1", "A1 › hluboký", "A2"],
	);
});

test("convert: branch to document HTML escapes markup and nests lists", () => {
	const { doc, a } = sampleDoc();
	a.text = "Alpha <script>alert(1)</script>";
	a.note = "řádek 1\nřádek 2";
	a.children[0].children = [lib.createMindNode("hluboký & další")];
	const converted = lib.mindBranchToDocHtml(doc, a.id);
	assert.ok(converted.html.startsWith("<h1>Alpha &lt;script&gt;"));
	assert.ok(converted.html.includes("řádek 1<br>řádek 2"));
	assert.ok(converted.html.includes("<h2>A1</h2>"));
	assert.ok(converted.html.includes("<h3>hluboký &amp; další</h3>"));
	assert.equal(lib.mindBranchToDocHtml(doc, "missing"), null);
});

/* ---------------------------------------------------------------- layout */

test("layout: tidy tree, collapsed branches hide subtrees", () => {
	const { doc, a, b } = sampleDoc();
	const layout = lib.layoutMind(doc.root);
	assert.equal(layout.size, 5);
	assert.ok(layout.get(a.id).x < layout.get(a.children[0].id).x);
	assert.ok(layout.get(a.children[0].id).y < layout.get(a.children[1].id).y);
	// Parent centres over its children.
	const mid = (layout.get(a.children[0].id).y + layout.get(a.children[1].id).y) / 2;
	assert.equal(layout.get(a.id).y, mid);
	assert.ok(layout.get(b.id).y > layout.get(a.id).y);

	const collapsed = lib.applyMindOp(doc, {
		type: "update",
		nodeId: a.id,
		patch: { collapsed: true },
	}).doc;
	assert.deepEqual(
		lib.visibleMindNodes(collapsed.root).map((n) => n.text),
		["Plan", "Alpha", "Beta"],
	);
	assert.equal(lib.layoutMind(collapsed.root).size, 3);
	// Adding under a collapsed branch expands it so the node is visible.
	const added = lib.applyMindOp(collapsed, {
		type: "add",
		parentId: a.id,
		node: lib.createMindNode("viditelný"),
	}).doc;
	assert.equal(lib.findMindNode(added.root, a.id).collapsed, undefined);
});

/* ------------------------------------------------------- module & format */

test("module registration: OpenMind exists, default off, only Drive default on", () => {
	const mind = lib.WORKSPACE_MODULES.find((m) => m.id === "mind");
	assert.ok(mind, "mind module registered");
	assert.equal(mind.defaultEnabled, false);
	assert.equal(mind.appId, "app-mind");
	const defaults = lib.defaultEnabledModulesMap();
	assert.equal(defaults.mind, false);
	assert.deepEqual(
		Object.entries(defaults).filter(([, on]) => on).map(([id]) => id),
		["drive"],
	);
});

test("format registration: .openmind is a file-backed .open* format", () => {
	assert.equal(lib.OPEN_FORMATS.mind.extension, ".openmind");
	assert.equal(lib.OPEN_FORMATS.mind.mime, lib.MIND_MIME);
	assert.equal(lib.OPEN_FORMATS.mind.fileBacked, true);
	assert.equal(lib.openFormatFor("Mapa.openmind", "")?.kind, "mind");
	assert.equal(lib.stripWorkspaceExtension("Mapa.openmind"), "Mapa");
});

test("i18n: EN and CS dictionaries have identical keys", () => {
	assert.deepEqual(Object.keys(lib.MIND_STRINGS.cs).sort(), Object.keys(lib.MIND_STRINGS.en).sort());
	assert.equal(lib.mindText("cs", "mind.new"), "Nová myšlenková mapa");
	assert.equal(lib.mindText("en", "mind.new"), "New mind map");
	assert.equal(lib.mindText("de", "mind.new"), "New mind map");
	assert.equal(
		lib.mindText("cs", "mind.convertedTasks", { count: 3, list: "Plán" }),
		"Vytvořeno 3 úkolů v seznamu OpenTasks „Plán“.",
	);
});

test("API routes are module-gated and permission-checked (source audit)", () => {
	const routes = [
		"src/app/api/mind/maps/route.ts",
		"src/app/api/mind/maps/[id]/route.ts",
		"src/app/api/mind/maps/[id]/ops/route.ts",
		"src/app/api/mind/maps/[id]/events/route.ts",
		"src/app/api/mind/maps/[id]/presence/route.ts",
		"src/app/api/mind/maps/[id]/convert/route.ts",
	];
	for (const route of routes) {
		const source = readFileSync(join(root, route), "utf8");
		assert.match(source, /requireMindUser\(env, request\)/, `${route} gates module+session+org`);
	}
	const server = readFileSync(join(root, "src/lib/mind/server.ts"), "utf8");
	assert.match(server, /isWorkspaceModuleEnabled\(env\.DB, "mind"\)/);
	assert.match(server, /orgAllowsModule\(env\.DB, user\.id, "mind"\)/);
	assert.match(server, /getDriveRole\(db, user\.id, item\)/, "Drive role decides access");
	assert.match(server, /ep_mind_maps/, "ep_mind_ table prefix");
	assert.match(server, /ep_mind_ops/);
	assert.match(server, /ep_mind_presence/);
	// Writes require edit role; convert re-checks the target module.
	const ops = readFileSync(join(root, "src/app/api/mind/maps/[id]/ops/route.ts"), "utf8");
	assert.match(ops, /state\.canWrite/);
	assert.match(server, /isWorkspaceModuleEnabled\(env\.DB, "tasks"\)/);
	assert.match(server, /isWorkspaceModuleEnabled\(env\.DB, "docs"\)/);
});

test("display name hides .openmind like the other native extensions", () => {
	assert.equal(lib.workspaceDisplayName("Plan.openmind", lib.OPEN_FORMATS.mind.mime), "Plan");
	assert.equal(lib.workspaceDisplayName("Plan.openmind", "application/octet-stream"), "Plan");
	assert.equal(lib.workspaceDisplayName("Doc.opendocs", "application/octet-stream"), "Doc");
	// Foreign and non-file-backed extensions stay visible.
	assert.equal(lib.workspaceDisplayName("notes.pdf", "application/pdf"), "notes.pdf");
	assert.equal(lib.workspaceDisplayName("form.openforms", "application/octet-stream"), "form.openforms");
	assert.equal(lib.workspaceDisplayName(".openmind", "application/octet-stream"), ".openmind");
});

test("editor: Map/Outline toggle and floating toolbar", () => {
	const read = (path) => readFileSync(join(root, path), "utf8");
	const page = read("src/app/mind/[id]/page.tsx");
	assert.ok(page.includes("MindOutline") && page.includes("MindFloatingToolbar"));
	assert.ok(page.includes('mode === "outline"'));
	const parts = read("src/components/mind/mind-editor-parts.tsx");
	assert.ok(parts.includes("absolute bottom-4 left-1/2"), "toolbar floats over the canvas");
	assert.ok(parts.includes("OutlineRow"), "recursive outline rows");
});
