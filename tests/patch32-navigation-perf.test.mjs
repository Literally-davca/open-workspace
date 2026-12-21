import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

// Navigation felt stuck ("URL changed, old screen stayed", lists arriving
// late) because every navigation paid lazy-DDL round trips on nearly every
// request, the rail badge downloaded the whole tasks payload, hub lists
// waited for templates, and the editor chunk only started downloading after
// the create POST returned. These tests pin the fixes and measure the query
// counts of the memoised ensures.
const built = await build({
	stdin: {
		contents: `
			export { ensureOnce } from "./src/lib/ensure-once.ts";
			export { ensureWorkspaceModulesTable, getEnabledModulesMap, setWorkspaceModuleEnabled } from "./src/lib/workspace/modules.ts";
			export { ensureTaskTables } from "./src/lib/workspace/planner-server.ts";
		`,
		resolveDir: root,
		sourcefile: "patch32-entry.ts",
	},
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	write: false,
	logLevel: "silent",
	alias: { "@": join(root, "src") },
});
const { ensureOnce, ensureWorkspaceModulesTable, getEnabledModulesMap, setWorkspaceModuleEnabled, ensureTaskTables } =
	await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`);

/** Fake D1 binding counting every statement, with a tiny modules table. */
function countingDb() {
	const state = { statements: 0, modules: new Map() };
	const db = {
		prepare(sql) {
			let bound = [];
			const stmt = {
				bind(...args) {
					bound = args;
					return stmt;
				},
				async run() {
					state.statements += 1;
					if (sql.startsWith("INSERT INTO ep_workspace_modules")) state.modules.set(bound[0], bound[1]);
					if (sql.startsWith("UPDATE ep_workspace_modules")) state.modules.set(bound[2], bound[0]);
					return {};
				},
				async first() {
					state.statements += 1;
					if (sql.includes("FROM ep_workspace_modules")) {
						return state.modules.has(bound[0]) ? { module_id: bound[0] } : null;
					}
					return null;
				},
				async all() {
					state.statements += 1;
					return { results: [...state.modules].map(([module_id, enabled]) => ({ module_id, enabled })) };
				},
			};
			return stmt;
		},
	};
	return { db, state };
}

test("ensureOnce runs DDL once per DB, shares in-flight work, retries after failure", async () => {
	const db = {};
	let runs = 0;
	await Promise.all([
		ensureOnce(db, "k", async () => { runs += 1; }),
		ensureOnce(db, "k", async () => { runs += 1; }),
	]);
	await ensureOnce(db, "k", async () => { runs += 1; });
	assert.equal(runs, 1);
	// A different DB binding (tests, another database) ensures again.
	await ensureOnce({}, "k", async () => { runs += 1; });
	assert.equal(runs, 2);
	// Failures are evicted, not cached.
	let attempts = 0;
	await assert.rejects(ensureOnce(db, "bad", async () => { attempts += 1; throw new Error("nope"); }));
	await ensureOnce(db, "bad", async () => { attempts += 1; });
	assert.equal(attempts, 2);
});

test("module gate: DDL once, map cached, toggle invalidates", async () => {
	const { db, state } = countingDb();
	// Ten gate reads (a navigation fires several): before the fix each cost
	// CREATE + SELECT = 20 statements; now the first costs 2, the rest 0.
	for (let i = 0; i < 10; i += 1) await getEnabledModulesMap(db);
	assert.equal(state.statements, 2);
	await ensureWorkspaceModulesTable(db);
	assert.equal(state.statements, 2);
	const map = await setWorkspaceModuleEnabled(db, "docs", true);
	assert.equal(map.docs, true);
	const afterToggle = state.statements;
	const again = await getEnabledModulesMap(db);
	assert.equal(again.docs, true);
	assert.equal(state.statements, afterToggle, "toggle re-read once and repopulated the cache");
});

test("task tables: 17 DDL statements once, then free", async () => {
	const { db, state } = countingDb();
	await ensureTaskTables(db);
	const first = state.statements;
	assert.ok(first >= 15, `expected the full DDL set once, got ${first}`);
	await ensureTaskTables(db);
	await ensureTaskTables(db);
	assert.equal(state.statements, first);
});

test("rail badge uses the count endpoint, not the full tasks payload", () => {
	const panel = read("src/components/workspace/workspace-side-panel.tsx");
	assert.match(panel, /\/api\/workspace\/tasks\/count/);
	const count = read("src/app/api/workspace/tasks/count/route.ts");
	assert.match(count, /SELECT COUNT\(\*\)/);
	assert.doesNotMatch(count, /LIMIT 1000/);
});

test("hub lists render independently and the editor chunk warms early", () => {
	const hub = read("src/components/workspace/workspace-hub.tsx");
	assert.doesNotMatch(hub, /Promise\.all\(\[\s*authFetch\(`\/api\/workspace\/files/);
	assert.match(hub, /hubFileCache/);
	assert.match(hub, /warmEditorChunk\(kind\)/);
	assert.match(hub, /onPointerEnter=\{\(\) => warmEditorChunk\(kind\)\}/);
	assert.match(hub, /import\("@univerjs\/presets"\)/);
});

test("sheets editor downloads Univer in parallel with the file fetch", () => {
	const sheets = read("src/components/workspace/sheets-editor.tsx");
	const importAt = sheets.indexOf("const univerModules = Promise.all");
	const fetchAt = sheets.indexOf("const res = await authFetch(`/api/workspace/files/");
	assert.ok(importAt > 0 && fetchAt > importAt, "Univer import starts before the file fetch resolves");
});

test("listings do not ship heavy columns", () => {
	assert.match(read("src/app/api/workspace/templates/route.ts"), /substr\(content, 1, 32768\)/);
	const forms = read("src/app/api/workspace/forms/route.ts");
	assert.match(forms, /fieldCount/);
	assert.match(forms, /LIMIT 500/);
});

test("chat poll is indexed and returns the latest messages", () => {
	const messages = read("src/app/api/workspace/chat/messages/route.ts");
	const chatLib = read("src/lib/workspace/chat.ts");
	assert.match(chatLib, /CREATE INDEX ep_chat_messages_room_created_idx/);
	// The poll query lives in listChatMessages (patch45) so the room filter
	// cannot be dropped; the route must go through it.
	assert.match(messages, /listChatMessages/);
	assert.match(chatLib, /ORDER BY created_at DESC/);
	assert.match(chatLib, /\.reverse\(\)/);
});

test("route fallback replaces content with a skeleton, not just a bar", () => {
	const bar = read("src/components/route-loading-bar.tsx");
	assert.match(bar, /animate-pulse/);
	assert.match(bar, /min-h-dvh/);
});
