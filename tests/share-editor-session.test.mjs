import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-share-editor-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			export * from "./src/lib/drive/share-links.ts";
			export { setWorkspaceModuleEnabled } from "./src/lib/workspace/modules.ts";
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
			export { getDb } from "./src/db/index.ts";
		`,
		resolveDir: root,
		sourcefile: "share-editor-entry.ts",
	},
	outfile: join(outDir, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	packages: "external",
	alias: { "cloudflare:workers": "./server/runtime/cloudflare-workers.ts" },
	logLevel: "silent",
});

const lib = await import(pathToFileURL(join(outDir, "entry.mjs")).href);
const {
	createShareLink, resolveShareLink, updateShareLink, consumeShareLinkUse,
	issueShareEditorCookie, resolveShareEditorSession, shareEditorKind,
	setWorkspaceModuleEnabled, SqliteDatabase, applyMigrations, getDb,
} = lib;

let database;
let env;
let db;
const nowSeconds = Math.floor(Date.now() / 1000);

before(async () => {
	database = new SqliteDatabase(":memory:");
	await applyMigrations(database, join(root, "drizzle/migrations"));
	database.db.prepare("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES ('u1', 'owner@one.test', 'Owner', 'x', 'admin', 1)").run();
	const insert = database.db.prepare(
		"INSERT INTO drive_items (id, owner_id, parent_id, kind, name, size, content_type, link_token, created_at, updated_at) VALUES (?, 'u1', ?, ?, ?, 10, ?, ?, ?, ?)",
	);
	insert.run("folder1", null, "folder", "Shared", "application/x-directory", null, nowSeconds, nowSeconds);
	insert.run("fdoc", "folder1", "file", "Notes.opendocs", "application/vnd.open-workspace.docs+html", null, nowSeconds, nowSeconds);
	insert.run("fsheet", "folder1", "file", "Budget.opensheets", "application/vnd.open-workspace.sheets+json", null, nowSeconds, nowSeconds);
	insert.run("fpdf", "folder1", "file", "report.pdf", "application/pdf", null, nowSeconds, nowSeconds);
	insert.run("foutside", null, "file", "Private.opendocs", "application/vnd.open-workspace.docs+html", null, nowSeconds, nowSeconds);
	insert.run("flegacy", null, "file", "Old.epdoc", "application/vnd.mailflare.doc+html", "legacy-token-1234567890abcdefXYZ", nowSeconds, nowSeconds);
	env = { DB: database };
	db = getDb(env);
	await setWorkspaceModuleEnabled(database, "docs", true);
	await setWorkspaceModuleEnabled(database, "slides", true);
	// Sheets deliberately stays off: its editor is a dead end while disabled.
});
after(() => database.db.close());

const item = (id) => ({ id, ownerId: "u1", kind: id === "folder1" ? "folder" : "file", name: id });
const linkInput = (overrides = {}) => ({
	label: "", permission: "view", password: null, expiresAt: null, maxViews: null, maxDownloads: null, ...overrides,
});
const publicRequest = () => new Request("https://files.example/api/drive/public/x");
const editorRequest = (itemId, cookie) =>
	new Request(`https://files.example/api/workspace/files/${itemId}`, { headers: cookie ? { cookie } : {} });

async function issueFor(token, itemId) {
	const resolved = await resolveShareLink(db, token, itemId);
	assert.equal(resolved.status, "ok");
	const setCookie = await issueShareEditorCookie(publicRequest(), resolved);
	assert.ok(setCookie, "editor cookie issued");
	return { resolved, setCookie, cookie: setCookie.split(";")[0] };
}

test("editor kind: native formats only, and only with the module on", async () => {
	assert.equal(await shareEditorKind(env, { kind: "file", name: "Notes.opendocs", contentType: "" }), "doc");
	assert.equal(await shareEditorKind(env, { kind: "file", name: "Old.epdoc", contentType: "" }), "doc");
	assert.equal(await shareEditorKind(env, { kind: "file", name: "Deck.epslides", contentType: "" }), "slide");
	assert.equal(await shareEditorKind(env, { kind: "file", name: "Budget.opensheets", contentType: "" }), null, "sheets module off");
	assert.equal(await shareEditorKind(env, { kind: "file", name: "report.pdf", contentType: "application/pdf" }), null);
	assert.equal(await shareEditorKind(env, { kind: "folder", name: "Notes.opendocs", contentType: "" }), null);
});

test("view link issues a read-only editor session scoped to the one file", async () => {
	const created = await createShareLink(env, "u1", item("fdoc"), linkInput({ permission: "view", maxViews: 1 }));
	const resolved = await resolveShareLink(db, created.token);
	assert.equal(resolved.status, "ok");
	// The public page claims the single view before issuing the session.
	assert.equal((await consumeShareLinkUse(db, publicRequest(), resolved.link, "view")).ok, true);
	const setCookie = await issueShareEditorCookie(publicRequest(), resolved);
	// Path=/api so the session also reaches the suggestions and media/font
	// APIs; the per-item cookie name + signature still bind it to one file.
	assert.ok(setCookie.includes("Path=/api;"));
	assert.ok(setCookie.includes("HttpOnly"));
	assert.ok(setCookie.includes("SameSite=Lax"));
	assert.ok(setCookie.includes("Secure"));
	assert.ok(!setCookie.includes(created.token), "share token never reaches the editor cookie");

	const session = await resolveShareEditorSession(db, editorRequest("fdoc", setCookie.split(";")[0]), "fdoc");
	assert.equal(session.permission, "view");
	assert.equal(session.item.id, "fdoc");
	// Editor loads inside the session are the same view, not new ones.
	await resolveShareEditorSession(db, editorRequest("fdoc", setCookie.split(";")[0]), "fdoc");
	const row = database.db.prepare("SELECT view_count FROM ep_drive_share_links WHERE id = ?").get(created.link.id);
	assert.equal(row.view_count, 1);
	// No cookie, a forged signature and another item all fail closed.
	assert.equal(await resolveShareEditorSession(db, editorRequest("fdoc"), "fdoc"), null);
	const forged = setCookie.split(";")[0].replace(/.$/, (c) => (c === "a" ? "b" : "a"));
	assert.equal(await resolveShareEditorSession(db, editorRequest("fdoc", forged), "fdoc"), null);
	assert.equal(await resolveShareEditorSession(db, editorRequest("foutside", setCookie.split(";")[0]), "foutside"), null);
});

test("edit link on a folder edits a native child; downgrade and revoke apply at once", async () => {
	const created = await createShareLink(env, "u1", item("folder1"), linkInput({ permission: "edit" }));
	const { cookie } = await issueFor(created.token, "fdoc");
	assert.equal((await resolveShareEditorSession(db, editorRequest("fdoc", cookie), "fdoc")).permission, "edit");

	await updateShareLink(env, "u1", created.link.id, { passwordSet: false, permission: "view" });
	assert.equal((await resolveShareEditorSession(db, editorRequest("fdoc", cookie), "fdoc")).permission, "view");

	await updateShareLink(env, "u1", created.link.id, { passwordSet: false, revoked: true });
	assert.equal(await resolveShareEditorSession(db, editorRequest("fdoc", cookie), "fdoc"), null);
});

test("password change and link expiry invalidate outstanding sessions", async () => {
	const created = await createShareLink(env, "u1", item("fdoc"), linkInput({ permission: "edit", password: "open-sesame" }));
	const { cookie } = await issueFor(created.token, "fdoc");
	assert.ok(await resolveShareEditorSession(db, editorRequest("fdoc", cookie), "fdoc"));

	await updateShareLink(env, "u1", created.link.id, { passwordSet: true, password: "new-password" });
	assert.equal(await resolveShareEditorSession(db, editorRequest("fdoc", cookie), "fdoc"), null);

	const second = await issueFor(created.token, "fdoc");
	database.db.prepare("UPDATE ep_drive_share_links SET expires_at = ? WHERE id = ?").run(nowSeconds - 10, created.link.id);
	assert.equal(await resolveShareEditorSession(db, editorRequest("fdoc", second.cookie), "fdoc"), null);
});

test("session lifetime is capped by the link expiry", async () => {
	const created = await createShareLink(env, "u1", item("fdoc"), linkInput({ expiresAt: new Date(Date.now() + 60_000) }));
	const { setCookie } = await issueFor(created.token, "fdoc");
	const maxAge = Number(/Max-Age=(\d+)/.exec(setCookie)[1]);
	assert.ok(maxAge > 0 && maxAge <= 60, `Max-Age ${maxAge}`);
});

test("moving the item out of the shared subtree ends the session", async () => {
	const created = await createShareLink(env, "u1", item("folder1"), linkInput({ permission: "edit" }));
	const { cookie } = await issueFor(created.token, "fdoc");
	database.db.prepare("UPDATE drive_items SET parent_id = NULL WHERE id = 'fdoc'").run();
	assert.equal(await resolveShareEditorSession(db, editorRequest("fdoc", cookie), "fdoc"), null);
	database.db.prepare("UPDATE drive_items SET parent_id = 'folder1' WHERE id = 'fdoc'").run();
	assert.ok(await resolveShareEditorSession(db, editorRequest("fdoc", cookie), "fdoc"));
});

test("legacy link token opens read-only and dies when turned off", async () => {
	const { cookie, setCookie } = await issueFor("legacy-token-1234567890abcdefXYZ", "flegacy");
	assert.ok(!setCookie.includes("legacy-token"), "legacy token not in cookie");
	const session = await resolveShareEditorSession(db, editorRequest("flegacy", cookie), "flegacy");
	assert.equal(session.permission, "download");
	assert.equal(session.legacy, true);
	database.db.prepare("UPDATE drive_items SET link_token = NULL WHERE id = 'flegacy'").run();
	assert.equal(await resolveShareEditorSession(db, editorRequest("flegacy", cookie), "flegacy"), null);
});
