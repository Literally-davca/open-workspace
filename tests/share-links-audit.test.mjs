import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-share-links-audit-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			export * from "./src/lib/drive/share-links.ts";
			export * from "./src/lib/audit/audit-log.ts";
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
			export { getDb } from "./src/db/index.ts";
		`,
		resolveDir: root,
		sourcefile: "share-links-audit-entry.ts",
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
	parseShareLinkInput, generateShareToken, hashShareToken, isShareTokenFormat,
	createShareLink, resolveShareLink, checkShareLinkPassword, consumeShareLinkUse,
	updateShareLink, listShareLinksForOwner, sanitizeAuditMetadata, auditCategory,
	recordAudit, listAuditEvents, parseAuditFilters, auditRowsToCsv, purgeAuditLogs,
	SqliteDatabase, applyMigrations, getDb,
} = lib;

let database;
let env;
let db;
const nowSeconds = Math.floor(Date.now() / 1000);

before(async () => {
	database = new SqliteDatabase(":memory:");
	await applyMigrations(database, join(root, "drizzle/migrations"));
	database.db.prepare("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES ('u1', 'owner@one.test', 'Owner', 'x', 'admin', 1)").run();
	database.db.prepare(
		"INSERT INTO drive_items (id, owner_id, kind, name, size, content_type, link_token, created_at, updated_at) VALUES ('f1', 'u1', 'file', 'report.pdf', 10, 'application/pdf', 'legacy-token-1234567890abcdefXYZ', ?, ?)",
	).run(nowSeconds, nowSeconds);
	env = { DB: database };
	db = getDb(env);
});
after(() => database.db.close());

const item = () => ({ id: "f1", ownerId: "u1", kind: "file", name: "report.pdf" });
const request = (headers = {}) => new Request("https://files.example/api/drive/public/x", { headers: { "cf-connecting-ip": "203.0.113.7", ...headers } });

test("migration creates the share link tables and the retention column", () => {
	const tables = database.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'ep_drive_share%' ORDER BY name").all().map((row) => row.name);
	assert.deepEqual(tables, ["ep_drive_share_link_attempts", "ep_drive_share_links"]);
	const columns = database.db.prepare("PRAGMA table_info(app_settings)").all().map((row) => row.name);
	assert.ok(columns.includes("audit_retention_days"));
});

test("share link input validation fails closed", () => {
	assert.equal(parseShareLinkInput({ permission: "admin" }).ok, false);
	assert.equal(parseShareLinkInput({ password: "abc" }).ok, false);
	assert.equal(parseShareLinkInput({ expiresAt: "2000-01-01" }).ok, false);
	assert.equal(parseShareLinkInput({ maxViews: 0 }).ok, false);
	assert.equal(parseShareLinkInput({ maxDownloads: 100001 }).ok, false);
	const ok = parseShareLinkInput({ permission: "view", expiresInDays: 7, maxViews: 3 });
	assert.equal(ok.ok, true);
	assert.equal(ok.value.permission, "view");
	assert.equal(ok.value.maxViews, 3);
	assert.ok(ok.value.expiresAt.getTime() > Date.now());
});

test("tokens are strong and only their hash is stored", async () => {
	const token = generateShareToken();
	assert.ok(isShareTokenFormat(token));
	assert.ok(token.length >= 43);
	assert.notEqual(generateShareToken(), token);
	const created = await createShareLink(env, "u1", item(), {
		label: "test", permission: "download", password: null, expiresAt: null, maxViews: null, maxDownloads: null,
	});
	const row = database.db.prepare("SELECT token_hash FROM ep_drive_share_links WHERE id = ?").get(created.link.id);
	assert.equal(row.token_hash, await hashShareToken(created.token));
	assert.notEqual(row.token_hash, created.token);
	const resolved = await resolveShareLink(db, created.token);
	assert.equal(resolved.status, "ok");
	assert.equal(resolved.permission, "download");
	assert.equal((await resolveShareLink(db, generateShareToken())).status, "not_found");
	assert.equal((await resolveShareLink(db, "short")).status, "not_found");
	// The legacy plaintext link still resolves as a download link.
	const legacy = await resolveShareLink(db, "legacy-token-1234567890abcdefXYZ");
	assert.equal(legacy.status, "ok");
	assert.equal(legacy.legacy, true);
	const mine = await listShareLinksForOwner(db, "u1");
	assert.ok(mine.some((link) => link.id === created.link.id && link.itemName === "report.pdf"));
});

test("view and download limits are claimed atomically and a view cookie recounts nothing", async () => {
	const created = await createShareLink(env, "u1", item(), {
		label: "", permission: "download", password: null, expiresAt: null, maxViews: 1, maxDownloads: 1,
	});
	const resolved = await resolveShareLink(db, created.token);
	assert.equal(resolved.status, "ok");
	const first = await consumeShareLinkUse(db, request(), resolved.link, "view");
	assert.equal(first.ok, true);
	assert.ok(first.setCookie.includes("HttpOnly"));
	// Same browser inside the view window: still the same view.
	const cookie = first.setCookie.split(";")[0];
	assert.equal((await consumeShareLinkUse(db, request({ cookie }), resolved.link, "view")).ok, true);
	// A fresh visitor is over the limit.
	assert.equal((await consumeShareLinkUse(db, request(), resolved.link, "view")).ok, false);
	assert.equal((await consumeShareLinkUse(db, request(), resolved.link, "download")).ok, true);
	assert.equal((await consumeShareLinkUse(db, request(), resolved.link, "download")).ok, false);
	const row = database.db.prepare("SELECT view_count, download_count FROM ep_drive_share_links WHERE id = ?").get(created.link.id);
	assert.deepEqual({ ...row }, { view_count: 1, download_count: 1 });
});

test("expired and revoked links stop resolving", async () => {
	const created = await createShareLink(env, "u1", item(), {
		label: "", permission: "view", password: null, expiresAt: new Date(Date.now() + 60_000), maxViews: null, maxDownloads: null,
	});
	assert.equal((await resolveShareLink(db, created.token)).status, "ok");
	database.db.prepare("UPDATE ep_drive_share_links SET expires_at = ? WHERE id = ?").run(nowSeconds - 10, created.link.id);
	assert.equal((await resolveShareLink(db, created.token)).status, "expired");
	database.db.prepare("UPDATE ep_drive_share_links SET expires_at = NULL WHERE id = ?").run(created.link.id);
	await updateShareLink(env, "u1", created.link.id, { passwordSet: false, revoked: true });
	assert.equal((await resolveShareLink(db, created.token)).status, "revoked");
});

test("password gate: required, wrong guesses rate-limited, grant cookie unlocks", async () => {
	// Insert directly with a cheap bcrypt hash so ten wrong guesses stay fast.
	const token = generateShareToken();
	database.db.prepare(
		`INSERT INTO ep_drive_share_links (id, item_id, owner_id, token_hash, label, permission, password_hash, view_count, download_count, created_at, updated_at)
		 VALUES ('shl_pw', 'f1', 'u1', ?, '', 'download', ?, 0, 0, ?, ?)`,
	).run(await hashShareToken(token), bcrypt.hashSync("open-sesame", 4), nowSeconds, nowSeconds);
	const resolved = await resolveShareLink(db, token);
	assert.equal(resolved.status, "ok");
	assert.equal((await checkShareLinkPassword(env, request(), resolved.link)).status, "password_required");
	const unlocked = await checkShareLinkPassword(env, request(), resolved.link, "open-sesame");
	assert.equal(unlocked.status, "ok");
	assert.ok(unlocked.setCookie.includes("HttpOnly"));
	const cookie = unlocked.setCookie.split(";")[0];
	assert.equal((await checkShareLinkPassword(env, request({ cookie }), resolved.link)).status, "ok");
	// Ten wrong guesses from one address lock the gate, even for the right password.
	for (let attempt = 0; attempt < 10; attempt += 1) {
		assert.equal((await checkShareLinkPassword(env, request(), resolved.link, "wrong")).status, "password_wrong");
	}
	assert.equal((await checkShareLinkPassword(env, request(), resolved.link, "open-sesame")).status, "rate_limited");
	// Another address is a different bucket.
	const other = new Request("https://files.example/", { headers: { "cf-connecting-ip": "198.51.100.9" } });
	assert.equal((await checkShareLinkPassword(env, other, resolved.link, "open-sesame")).status, "ok");
	const failures = database.db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'share.link_password_failed'").get();
	assert.equal(failures.n, 10);
});

test("audit metadata never carries secrets or content", () => {
	const clean = sanitizeAuditMetadata({
		password: "hunter2", token: "abc", apiKey: "k", content: "file body", subject: "hi",
		nested: { secret: 1 }, itemId: "f1", count: 3, changedKeys: ["davEnabled", "password"],
	});
	assert.deepEqual(clean, { itemId: "f1", count: 3, changedKeys: ["davEnabled"] });
	assert.equal(auditCategory("auth.login_failed"), "auth");
	assert.equal(auditCategory("share.link_created"), "share");
	assert.equal(auditCategory("drive.item_deleted"), "delete");
	assert.equal(auditCategory("settings.general_changed"), "settings");
	assert.equal(auditCategory("admin.account_deleted"), "admin");
	assert.equal(auditCategory("email.send"), "other");
});

test("audit list filters, paginates and exports safely", async () => {
	await recordAudit(env, { actorUserId: "u1", action: "settings.general_changed", metadata: { changedKeys: ["davEnabled"] } });
	await recordAudit(env, { targetUserId: "u1", action: "auth.login_failed", metadata: { reason: "=cmd" } });
	const byCategory = await listAuditEvents(env, parseAuditFilters(new URLSearchParams("category=settings")));
	assert.ok(byCategory.rows.some((row) => row.action === "settings.general_changed"));
	assert.ok(byCategory.rows.every((row) => row.category === "settings"));
	const byUser = await listAuditEvents(env, parseAuditFilters(new URLSearchParams("user=owner@one")));
	assert.ok(byUser.total >= 2);
	const nobody = await listAuditEvents(env, parseAuditFilters(new URLSearchParams("user=nobody@nowhere.test")));
	assert.equal(nobody.total, 0);
	const page = await listAuditEvents(env, { ...parseAuditFilters(new URLSearchParams("")), page: 1, pageSize: 2 });
	assert.equal(page.rows.length, 2);
	assert.ok(page.total > 2);
	const csv = auditRowsToCsv(byCategory.rows.concat(
		(await listAuditEvents(env, parseAuditFilters(new URLSearchParams("action=auth.login_failed")))).rows,
	));
	assert.ok(csv.startsWith("created_at,action,category"));
	const formulaCsv = auditRowsToCsv([{ createdAt: "2026-01-01", action: "x", category: "other", actorEmail: "=cmd", targetEmail: null, metadata: {} }]);
	assert.ok(formulaCsv.includes(`"'=cmd"`), "spreadsheet formula must be escaped");
	assert.ok(!csv.includes("open-sesame"));
});

test("audit retention deletes only rows older than the setting", async () => {
	database.db.prepare("INSERT INTO app_settings (id, audit_retention_days, updated_at) VALUES ('default', 30, ?) ON CONFLICT(id) DO UPDATE SET audit_retention_days = 30").run(nowSeconds);
	database.db.prepare("INSERT INTO audit_logs (id, action, created_at) VALUES ('aud_old', 'auth.login', ?), ('aud_new', 'auth.login', ?)")
		.run(nowSeconds - 40 * 86400, nowSeconds - 86400);
	const deleted = await purgeAuditLogs(env, new Date());
	assert.ok(deleted >= 1);
	assert.equal(database.db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE id = 'aud_old'").get().n, 0);
	assert.equal(database.db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE id = 'aud_new'").get().n, 1);
});

test("QA-C: malformed expiresInDays fails instead of clearing the expiry", () => {
	for (const bad of [0, -3, "7", Number.NaN]) {
		assert.equal(parseShareLinkInput({ expiresInDays: bad }, { partial: true }).ok, false, String(bad));
	}
	assert.equal(parseShareLinkInput({ expiresInDays: null }, { partial: true }).ok, true, "explicit null still clears");
});

test("QA-C: audit metadata keeps the hasPassword boolean but drops credentials", () => {
	const clean = sanitizeAuditMetadata({ hasPassword: true, password: "secret", tokenHash: "abc" });
	assert.equal(clean.hasPassword, true);
	assert.equal("password" in clean, false);
	assert.equal("tokenHash" in clean, false);
});
