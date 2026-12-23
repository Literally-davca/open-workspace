import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-market-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		core: join(root, "src/lib/market/core.ts"),
		catalog: join(root, "src/lib/market/catalog.ts"),
		i18n: join(root, "src/lib/market/i18n.ts"),
	},
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	alias: { "@": join(root, "src") },
	logLevel: "silent",
});
const core = await import(pathToFileURL(join(dir, "core.mjs")).href);
const catalog = await import(pathToFileURL(join(dir, "catalog.mjs")).href);
const i18n = await import(pathToFileURL(join(dir, "i18n.mjs")).href);
const {
	MARKET_SCOPES,
	defaultGrantedScopes,
	grantedNeedsMailboxes,
	isWriteScope,
	marketGrantBlockers,
	mergeStableOrder,
	marketScopesForToken,
	tokenNeedsStepUp,
	tokenScopesFor,
	tokenStatus,
	tokenUsable,
	validateAddonUrl,
	validateGrantedScopes,
	validateManifest,
} = core;

const validManifest = {
	id: "my-addon",
	name: { en: "My add-on", cs: "Můj add-on" },
	description: { en: "Does a thing.", cs: "Dělá věc." },
	version: "1.2.3",
	vendor: "Example s.r.o.",
	homepage: "https://example.com/addon",
	ui: { mode: "iframe", url: "https://addon.example.com/app" },
	scopes: ["drive:read", "drive:write"],
};

test("a well-formed manifest validates and is normalised", () => {
	const result = validateManifest(validManifest);
	assert.equal(result.ok, true);
	assert.equal(result.value.id, "my-addon");
	assert.deepEqual(result.value.scopes, ["drive:read", "drive:write"]);
	assert.equal(result.value.ui.mode, "iframe");
	// Plain-string name is used for both languages; scopes may be omitted.
	const minimal = validateManifest({
		id: "link-only",
		name: "Link only",
		description: { en: "Just a link.", cs: "Jen odkaz." },
		version: "0.1.0",
		ui: { mode: "link", url: "https://example.com" },
	});
	assert.equal(minimal.ok, true);
	assert.deepEqual(minimal.value.name, { en: "Link only", cs: "Link only" });
	assert.deepEqual(minimal.value.scopes, []);
});

test("manifest validation fails closed on shape, id and version", () => {
	for (const bad of [null, [], "x", 42]) assert.equal(validateManifest(bad).ok, false);
	assert.equal(validateManifest({ ...validManifest, id: "My Addon!" }).ok, false);
	assert.equal(validateManifest({ ...validManifest, id: "a" }).ok, false);
	assert.equal(validateManifest({ ...validManifest, version: "latest" }).ok, false);
	assert.equal(validateManifest({ ...validManifest, script: "https://example.com/x.js" }).ok, false);
	assert.equal(validateManifest({ ...validManifest, ui: { mode: "iframe", url: "https://a.example.com", sandbox: "allow-same-origin" } }).ok, false);
	assert.equal(validateManifest({ ...validManifest, description: { en: "Only English." } }).ok, false);
	assert.equal(validateManifest({ ...validManifest, description: { en: "x", cs: "y", de: "z" } }).ok, false);
});

test("add-on URLs must be https with a public host and no credentials", () => {
	assert.equal(validateAddonUrl("https://addon.example.com/app").ok, true);
	for (const bad of [
		"http://addon.example.com/app",
		"javascript:alert(1)",
		"data:text/html,<script>1</script>",
		"https://user:pass@addon.example.com/",
		"https://localhost:3000/",
		"/relative/path",
		"",
		42,
	]) {
		assert.equal(validateAddonUrl(bad).ok, false, String(bad));
	}
	assert.equal(validateManifest({ ...validManifest, ui: { mode: "link", url: "http://example.com" } }).ok, false);
	assert.equal(validateManifest({ ...validManifest, homepage: "http://example.com" }).ok, false);
});

test("scopes come from the allow-list only — no raw mail, admin or wildcard scopes", () => {
	for (const scope of ["send", "read", "jmap", "domains", "accounts", "plugins", "*", "drive:delete", "admin"]) {
		const result = validateManifest({ ...validManifest, scopes: [scope] });
		assert.equal(result.ok, false, scope);
	}
	const allowed = new Set(MARKET_SCOPES.map((def) => def.scope));
	for (const def of MARKET_SCOPES) {
		assert.ok(allowed.has(def.scope));
		// Every manifest scope maps onto an existing MCP token scope.
		assert.match(def.tokenScope, /^mcp:/);
	}
});

test("read-only scopes are the grant default; write needs explicit approval", () => {
	assert.deepEqual(defaultGrantedScopes(["drive:read", "drive:write", "mail:read"]), ["drive:read", "mail:read"]);
	assert.deepEqual(validateGrantedScopes(["drive:read", "drive:write"], undefined, undefined).value, ["drive:read"]);
	// Write ticked but not approved -> refused.
	assert.equal(validateGrantedScopes(["drive:write"], ["drive:write"], false).ok, false);
	assert.equal(validateGrantedScopes(["drive:write"], ["drive:write"], undefined).ok, false);
	assert.deepEqual(validateGrantedScopes(["drive:write"], ["drive:write"], true).value, ["drive:write"]);
	// mail:request-send is a write scope (it can never send by itself).
	assert.equal(isWriteScope("mail:request-send"), true);
	assert.equal(isWriteScope("mail:read"), false);
});

test("a grant can never exceed what the manifest declared", () => {
	assert.equal(validateGrantedScopes(["drive:read"], ["drive:write"], true).ok, false);
	assert.equal(validateGrantedScopes(["drive:read"], ["mail:read"], true).ok, false);
	assert.equal(validateGrantedScopes(["drive:read"], ["bogus"], true).ok, false);
	assert.equal(validateGrantedScopes(["drive:read"], "drive:read", true).ok, false);
	// Duplicates collapse.
	assert.deepEqual(validateGrantedScopes(["drive:read"], ["drive:read", "drive:read"], false).value, ["drive:read"]);
});

test("granted scopes translate to existing token scopes and back", () => {
	assert.deepEqual(tokenScopesFor(["drive:read", "calendar:write", "mail:request-send"]), [
		"mcp:drive-read",
		"mcp:calendar-write",
		"mcp:request-send",
	]);
	assert.deepEqual(tokenScopesFor(["bogus", "send", "*"]), []);
	assert.deepEqual(marketScopesForToken(["mcp:drive-read", "mcp:read"]), ["drive:read", "mail:read"]);
});

test("mail scopes need mailboxes; non-calendar grants need step-up", () => {
	assert.equal(grantedNeedsMailboxes(["mail:read"]), true);
	assert.equal(grantedNeedsMailboxes(["drive:read", "calendar:write"]), false);
	assert.equal(tokenNeedsStepUp(["calendar:read"]), false);
	assert.equal(tokenNeedsStepUp(["calendar:read", "calendar:write"]), false);
	assert.equal(tokenNeedsStepUp([]), false);
	assert.equal(tokenNeedsStepUp(["drive:read"]), true);
	assert.equal(tokenNeedsStepUp(["mail:read"]), true);
});

test("token state: disabled, revoked or deleted keys are never usable", () => {
	const active = { enabled: true, apiKeyId: "key_1", tokenRevokedAt: null };
	assert.equal(tokenUsable(active, true), true);
	assert.equal(tokenStatus(active, true), "active");
	// Disabled install: token must not work even if the row still existed.
	assert.equal(tokenUsable({ ...active, enabled: false }, true), false);
	// Revoked: api_key_id cleared, revoked_at set.
	const revoked = { enabled: true, apiKeyId: null, tokenRevokedAt: 123 };
	assert.equal(tokenUsable(revoked, false), false);
	assert.equal(tokenStatus(revoked, false), "revoked");
	// Never issued.
	assert.equal(tokenStatus({ enabled: true, apiKeyId: null, tokenRevokedAt: null }, false), "none");
	// Deleted from the API-key settings behind OpenMarket's back.
	assert.equal(tokenUsable(active, false), false);
	assert.equal(tokenStatus(active, false), "missing");
});

test("the official catalog is truthful and installable only when available", () => {
	const ids = new Set();
	for (const entry of catalog.MARKET_CATALOG) {
		assert.ok(!ids.has(entry.id), `duplicate catalog id ${entry.id}`);
		ids.add(entry.id);
		assert.ok(entry.name.en && entry.name.cs, entry.id);
		assert.ok(entry.description.en && entry.description.cs, entry.id);
		assert.ok(entry.note.en && entry.note.cs, entry.id);
		for (const scope of entry.scopes) {
			assert.ok(MARKET_SCOPES.some((def) => def.scope === scope), `${entry.id}: ${scope}`);
		}
		if (entry.status === "available") {
			assert.match(entry.launchPath, /^\//, entry.id);
		} else {
			assert.equal(entry.status, "coming-soon", entry.id);
			assert.equal(entry.launchPath, null, entry.id);
		}
	}
	// The proposal list is covered. CRM/accounting/dashboards are NOT here:
	// they moved to Admin -> Plugins as unavailable modules (2026-12-20).
	for (const id of ["crm-helpdesk", "accounting", "dashboards"]) {
		assert.equal(ids.has(id), false, `${id} must not be a market add-on`);
	}
	for (const id of [
		"github-gitlab",
		"rss-reader",
		"ocr-translate",
		"booking-meet",
		"media-convert",
		"ai-providers",
	]) {
		assert.ok(ids.has(id), id);
	}
	assert.equal(catalog.catalogEntry("github-gitlab").status, "coming-soon");
	assert.equal(catalog.catalogEntry("nope"), null);
});

test("EN and CS strings cover the same keys, including every scope", () => {
	assert.deepEqual(Object.keys(i18n.MARKET_STRINGS.cs).sort(), Object.keys(i18n.MARKET_STRINGS.en).sort());
	for (const def of MARKET_SCOPES) {
		assert.ok(i18n.MARKET_STRINGS.en[`market.scope.${def.scope}`], def.scope);
		assert.ok(i18n.MARKET_STRINGS.cs[`market.scope.${def.scope}`], def.scope);
	}
	assert.equal(i18n.marketText("cs-CZ", "market.title"), "OpenMarket");
	assert.match(i18n.marketText("en", "market.tokenActive", { prefix: "ep_abc" }), /ep_abc/);
});

test("grant blockers explain a disabled install/token button", () => {
	const base = { granted: ["drive:read"], approveWrite: false, mailboxCount: 0, tokenWillBeIssued: true, requireScopes: true };
	assert.deepEqual(marketGrantBlockers(base), []);
	assert.deepEqual(marketGrantBlockers({ ...base, granted: [] }), ["no-scopes"]);
	assert.deepEqual(marketGrantBlockers({ ...base, granted: ["drive:write"] }), ["write-approval"]);
	assert.deepEqual(marketGrantBlockers({ ...base, granted: ["drive:write"], approveWrite: true }), []);
	assert.deepEqual(marketGrantBlockers({ ...base, granted: ["mail:read"] }), ["mailboxes"]);
	assert.deepEqual(marketGrantBlockers({ ...base, granted: ["mail:read"], mailboxCount: 1 }), []);
	// Installing without a token: no scopes and no mailbox needed.
	assert.deepEqual(
		marketGrantBlockers({ granted: [], approveWrite: false, mailboxCount: 0, tokenWillBeIssued: false, requireScopes: false }),
		[],
	);
	assert.deepEqual(
		marketGrantBlockers({ granted: ["mail:read"], approveWrite: false, mailboxCount: 0, tokenWillBeIssued: false, requireScopes: false }),
		[],
	);
});

test("catalog order is stable across reloads", () => {
	const previous = [{ id: "a" }, { id: "b" }, { id: "c" }];
	// Server returns a different order plus a new item and drops "b":
	// on-screen items keep their places, the new one appends.
	assert.deepEqual(
		mergeStableOrder(previous, [{ id: "c" }, { id: "d" }, { id: "a" }]).map((item) => item.id),
		["a", "c", "d"],
	);
	assert.deepEqual(mergeStableOrder([], previous).map((item) => item.id), ["a", "b", "c"]);
	const read = (path) => readFileSync(join(root, path), "utf8");
	const page = read("src/app/market/page.tsx");
	assert.ok(page.includes("mergeStableOrder"));
	assert.ok(page.includes("<Dialog open={selected !== null}"), "detail is a dialog over the catalog, not below it");
	assert.ok(page.includes("tokenRef"), "one-time token scrolls into view");
	assert.ok(page.includes("manifestError"), "manifest error renders at the form");
	assert.ok(read("src/app/market/layout.tsx").includes("AppToaster"));
	assert.ok(read("src/lib/market/store.ts").includes("ORDER BY created_at ASC, id ASC"));
});

test("catalog separates built-in features from external add-ons; rss-reader is external", () => {
	for (const entry of catalog.MARKET_CATALOG) {
		assert.ok(["built-in", "external"].includes(entry.kind), entry.id);
		if (entry.kind === "built-in") assert.equal(entry.status, "available", entry.id);
		if (entry.status === "coming-soon") assert.equal(entry.kind, "external", entry.id);
	}
	assert.equal(catalog.catalogEntry("rss-reader").kind, "external");
	assert.equal(catalog.catalogEntry("github-gitlab").kind, "external");
	// Moved out of the market entirely (Admin -> Backups / Settings -> Import / OpenSign).
	for (const id of ["backups-s3-webdav", "import-nextcloud-m365", "qualified-signatures"]) {
		assert.equal(catalog.catalogEntry(id), null, id);
	}
	const read = (path) => readFileSync(join(root, path), "utf8");
	const page = read("src/app/market/page.tsx");
	assert.ok(page.includes("market.sectionBuiltIn") && page.includes("market.sectionExternal"), "two catalog sections");
	assert.ok(read("src/app/api/backups/[id]/external-copy/route.ts").includes("uploadMountFile"), "S3/WebDAV backup copy endpoint");
	assert.ok(read("src/app/(admin)/backups/page.tsx").includes("ExternalCopyCard"), "Admin -> Backups hosts the copy card");
	assert.ok(read("src/app/(settings)/settings/import/page.tsx").includes("ImportSourcesCard"), "Settings -> Import hosts Nextcloud/M365");
});
