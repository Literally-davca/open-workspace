import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { ENABLE_ALL_MODULES_SQL } from "./helpers/enable-modules.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-dav-proppatch-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			export { handleDavRequest } from "./src/lib/dav/handler.ts";
			export { clearDavEnabledCache } from "./src/lib/dav/settings.ts";
			export { generateAppPassword } from "./src/lib/api-keys.ts";
			export { clearApiKeyVerificationCache } from "./src/lib/api/find-api-key.ts";
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
		`,
		resolveDir: root,
		sourcefile: "dav-proppatch-entry.ts",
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

const { handleDavRequest, clearDavEnabledCache, generateAppPassword, clearApiKeyVerificationCache, SqliteDatabase, applyMigrations } = await import(pathToFileURL(join(outDir, "entry.mjs")).href);

const ORIGIN = "https://mail.example.test";
const CAL = "/dav/calendars/u1/default/";
const BOOK = "/dav/addressbooks/u1/default/";
const sec = (iso) => Math.floor(Date.parse(iso) / 1000);

async function fixture(t) {
	clearApiKeyVerificationCache();
	clearDavEnabledCache();
	const database = new SqliteDatabase(":memory:");
	t.after(() => {
		database.db.close();
		clearApiKeyVerificationCache();
		clearDavEnabledCache();
	});
	await applyMigrations(database, join(root, "drizzle/migrations"));
	database.db.exec(ENABLE_ALL_MODULES_SQL);
	const sql = database.db;
	sql.prepare("INSERT INTO users (id, email, name, password_hash, role, calendar_enabled, time_zone, created_at) VALUES ('u1', 'u1@one.test', 'User One', 'x', 'user', 1, 'Europe/Prague', 1)").run();
	sql.prepare("UPDATE app_settings SET dav_enabled = 1, dav_contacts_enabled = 1 WHERE id = 'default'").run();
	const key = await generateAppPassword();
	sql.prepare("INSERT INTO api_keys (id, user_id, name, prefix, key_hash, key_sha256, kind, scopes, created_at) VALUES ('k1', 'u1', 'phone', ?, ?, ?, 'app', '[\"dav\"]', 1)").run(key.prefix, key.hash, key.sha256);
	return { sql, key, env: { DB: database } };
}

const basic = (password) => `Basic ${Buffer.from(`me@example.test:${password}`).toString("base64")}`;
const call = (env, method, path, { key, body, headers = {} } = {}) => handleDavRequest(new Request(`${ORIGIN}${path}`, { method, body, headers: { ...(key ? { Authorization: basic(key.fullKey) } : {}), ...headers } }), env);
const xml = { "Content-Type": "application/xml" };
const NS = `xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:R="urn:ietf:params:xml:ns:carddav" xmlns:I="http://apple.com/ns/ical/" xmlns:X="urn:example:client"`;
const proppatch = (env, path, key, inner) => call(env, "PROPPATCH", path, { key, body: `<?xml version="1.0"?><D:propertyupdate ${NS}>${inner}</D:propertyupdate>`, headers: xml });
const propfind = (env, path, key, props) => call(env, "PROPFIND", path, { key, body: `<?xml version="1.0"?><D:propfind ${NS}><D:prop>${props}</D:prop></D:propfind>`, headers: { Depth: "0", ...xml } });

test("PROPPATCH renames and recolours the calendar and address book; PROPFIND reads it back", async (t) => {
	const { env, key, sql } = await fixture(t);
	const response = await proppatch(env, CAL, key, `<D:set><D:prop><D:displayname>Práce &amp; rodina</D:displayname><C:calendar-description>Popis</C:calendar-description><I:calendar-color>#FF8800FF</I:calendar-color><I:calendar-order>3</I:calendar-order></D:prop></D:set>`);
	assert.equal(response.status, 207);
	assert.match(await response.text(), /HTTP\/1\.1 200 OK/);
	const text = await (await propfind(env, CAL, key, "<D:displayname/><C:calendar-description/><I:calendar-color/><I:calendar-order/>")).text();
	assert.match(text, /<D:displayname>Práce &amp; rodina<\/D:displayname>/);
	assert.match(text, /<C:calendar-description>Popis<\/C:calendar-description>/);
	assert.match(text, /<ICAL:calendar-color>#FF8800FF<\/ICAL:calendar-color>/);
	assert.match(text, /<ICAL:calendar-order>3<\/ICAL:calendar-order>/);
	assert.equal(sql.prepare("SELECT display_name FROM dav_collections WHERE id = 'cal:u1'").get().display_name, "Práce & rodina");

	const book = await proppatch(env, BOOK, key, `<D:set><D:prop><D:displayname>Lidé</D:displayname><R:addressbook-description>Adresář</R:addressbook-description></D:prop></D:set>`);
	assert.equal(book.status, 207);
	const bookText = await (await propfind(env, BOOK, key, "<D:displayname/><R:addressbook-description/>")).text();
	assert.match(bookText, /<D:displayname>Lidé<\/D:displayname>/);
	assert.match(bookText, /<CR:addressbook-description>Adresář<\/CR:addressbook-description>/);

	// Removing clears back to the default name.
	await proppatch(env, CAL, key, `<D:remove><D:prop><D:displayname/></D:prop></D:remove>`);
	assert.match(await (await propfind(env, CAL, key, "<D:displayname/>")).text(), /<D:displayname>Mailflare<\/D:displayname>/);
});

test("dead properties round-trip through PROPFIND and can be removed", async (t) => {
	const { env, key } = await fixture(t);
	await proppatch(env, CAL, key, `<D:set><D:prop><X:badge>gold</X:badge></D:prop></D:set>`);
	assert.match(await (await propfind(env, CAL, key, "<X:badge/>")).text(), /<badge xmlns="urn:example:client">gold<\/badge>/);
	const all = await (await call(env, "PROPFIND", CAL, { key, headers: { Depth: "0" } })).text();
	assert.match(all, /<badge xmlns="urn:example:client">gold<\/badge>/);
	await proppatch(env, CAL, key, `<D:remove><D:prop><X:badge/></D:prop></D:remove>`);
	assert.match(await (await propfind(env, CAL, key, "<X:badge/>")).text(), /HTTP\/1\.1 404 Not Found/);
});

test("a protected or invalid property fails the whole patch atomically (403/409 + 424)", async (t) => {
	const { env, key, sql } = await fixture(t);
	const response = await proppatch(env, CAL, key, `<D:set><D:prop><D:displayname>Nový</D:displayname><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:set>`);
	assert.equal(response.status, 207);
	const text = await response.text();
	assert.match(text, /HTTP\/1\.1 403 Forbidden/);
	assert.match(text, /HTTP\/1\.1 424 Failed Dependency/);
	assert.equal(sql.prepare("SELECT count(*) AS n FROM dav_collections WHERE id = 'cal:u1'").get().n, 0);

	const badColor = await (await proppatch(env, CAL, key, `<D:set><D:prop><I:calendar-color>red</I:calendar-color></D:prop></D:set>`)).text();
	assert.match(badColor, /HTTP\/1\.1 409 Conflict/);
	assert.equal((await proppatch(env, "/dav/principals/u1/", key, `<D:set><D:prop><D:displayname>X</D:displayname></D:prop></D:set>`)).status, 405);
	assert.equal((await call(env, "PROPPATCH", CAL, { key, body: "<D:nope xmlns:D=\"DAV:\"/>", headers: xml })).status, 400);
	assert.match((await call(env, "OPTIONS", CAL)).headers.get("Allow"), /PROPPATCH/);
});

test("free-busy-query returns merged busy periods and nothing else", async (t) => {
	const { env, key, sql } = await fixture(t);
	const add = (id, start, end, extra = {}) => {
		const row = { id, user_id: "u1", title: "Secret title", description: "", location: "Secret place", starts_at: sec(start), ends_at: sec(end), repeat: "none", repeat_days: "[]", excluded_occurrences: "[]", time_zone: null, response_status: null, rrule: null, created_at: 1, updated_at: 1, ...extra };
		const names = Object.keys(row);
		sql.prepare(`INSERT INTO calendar_events (${names.join(", ")}) VALUES (${names.map((n) => `@${n}`).join(", ")})`).run(row);
	};
	add("e1", "2026-11-02T09:00:00Z", "2026-11-02T10:00:00Z");
	add("e2", "2026-11-02T09:30:00Z", "2026-11-02T11:00:00Z");
	add("e3", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z", { repeat: "daily" });
	add("e4", "2026-11-02T12:00:00Z", "2026-11-02T13:00:00Z", { response_status: "declined" });

	const response = await call(env, "REPORT", CAL, {
		key,
		body: `<?xml version="1.0"?><C:free-busy-query ${NS}><C:time-range start="20261102T000000Z" end="20261105T000000Z"/></C:free-busy-query>`,
		headers: { Depth: "0", ...xml },
	});
	assert.equal(response.status, 200);
	assert.match(response.headers.get("Content-Type"), /text\/calendar/);
	const body = await response.text();
	assert.match(body, /BEGIN:VFREEBUSY/);
	assert.match(body, /FREEBUSY;FBTYPE=BUSY:20261102T090000Z\/20261102T110000Z/);
	assert.match(body, /FREEBUSY;FBTYPE=BUSY:20261103T090000Z\/20261103T100000Z/);
	assert.match(body, /FREEBUSY;FBTYPE=BUSY:20261104T090000Z\/20261104T100000Z/);
	assert.doesNotMatch(body, /Secret/);
	assert.doesNotMatch(body, /20261102T120000Z/);

	// The address book has no free-busy; a bad range is a 400.
	assert.equal((await call(env, "REPORT", BOOK, { key, body: `<?xml version="1.0"?><C:free-busy-query ${NS}><C:time-range start="20261102T000000Z" end="20261103T000000Z"/></C:free-busy-query>`, headers: { Depth: "0", ...xml } })).status, 403);
	assert.equal((await call(env, "REPORT", CAL, { key, body: `<?xml version="1.0"?><C:free-busy-query ${NS}><C:time-range start="20261103T000000Z" end="20261102T000000Z"/></C:free-busy-query>`, headers: { Depth: "0", ...xml } })).status, 400);
	const props = await (await propfind(env, CAL, key, "<D:supported-report-set/><D:current-user-privilege-set/>")).text();
	assert.match(props, /<D:report><C:free-busy-query\/><\/D:report>/);
	assert.match(props, /<D:privilege><D:write-properties\/><\/D:privilege>/);
});
