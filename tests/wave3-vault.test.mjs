import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-vault-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		core: join(root, "src/lib/vault/core.ts"),
		i18n: join(root, "src/lib/vault/i18n.ts"),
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
const i18n = await import(pathToFileURL(join(dir, "i18n.mjs")).href);
const {
	DEFAULT_VAULT_POLICIES,
	VAULT_CONTENT_MAX_CHARS,
	anyHoldMatches,
	buildManifest,
	capContent,
	computeItemHash,
	expiryCutoff,
	holdMatches,
	isEmptyVaultSearch,
	isExpired,
	mergePolicies,
	normalizeSearchCriteria,
	retentionCandidates,
	validateHoldInput,
	validatePolicyInput,
	verifyManifest,
} = core;

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 20);

test("default policies: mail/drive/chat on forever, AI off until admin enables it", () => {
	const bySource = Object.fromEntries(DEFAULT_VAULT_POLICIES.map((p) => [p.source, p]));
	assert.equal(bySource.mail.enabled, true);
	assert.equal(bySource.drive.enabled, true);
	assert.equal(bySource.chat.enabled, true);
	assert.equal(bySource.ai.enabled, false);
	for (const policy of DEFAULT_VAULT_POLICIES) assert.equal(policy.retentionDays, null);
});

test("mergePolicies overlays stored rows and drops unknown sources", () => {
	const merged = mergePolicies([
		{ source: "ai", enabled: true, retentionDays: 90 },
		{ source: "bogus", enabled: true, retentionDays: 1 },
		{ source: "mail", enabled: false, retentionDays: -5 },
	]);
	assert.equal(merged.length, 4);
	assert.deepEqual(merged.find((p) => p.source === "ai"), { source: "ai", enabled: true, retentionDays: 90 });
	// Invalid retention falls back to keep-forever, never to a short window.
	assert.deepEqual(merged.find((p) => p.source === "mail"), { source: "mail", enabled: false, retentionDays: null });
	assert.equal(merged.find((p) => p.source === "drive").enabled, true);
});

test("validatePolicyInput fails closed", () => {
	assert.equal(validatePolicyInput({ source: "mail", enabled: true, retentionDays: 365 }).ok, true);
	assert.equal(validatePolicyInput({ source: "mail", enabled: true }).policy.retentionDays, null);
	assert.equal(validatePolicyInput({ source: "nope", enabled: true }).ok, false);
	assert.equal(validatePolicyInput({ source: "mail", enabled: "yes" }).ok, false);
	assert.equal(validatePolicyInput({ source: "mail", enabled: true, retentionDays: 0 }).ok, false);
	assert.equal(validatePolicyInput({ source: "mail", enabled: true, retentionDays: 1.5 }).ok, false);
	assert.equal(validatePolicyInput(null).ok, false);
});

const hold = (overrides = {}) => ({
	userId: null,
	source: "all",
	itemId: null,
	releasedAt: null,
	...overrides,
});

test("hold matching: custodian, source, item, release", () => {
	assert.equal(holdMatches(hold(), "mail", "u1", "m1"), true);
	assert.equal(holdMatches(hold({ userId: "u1" }), "drive", "u1", "d1"), true);
	assert.equal(holdMatches(hold({ userId: "u1" }), "drive", "u2", "d1"), false);
	assert.equal(holdMatches(hold({ source: "mail" }), "drive", "u1", "d1"), false);
	assert.equal(holdMatches(hold({ source: "mail", itemId: "m1" }), "mail", "u1", "m1"), true);
	assert.equal(holdMatches(hold({ source: "mail", itemId: "m1" }), "mail", "u1", "m2"), false);
	// Released holds never match, however wide they were.
	assert.equal(holdMatches(hold({ releasedAt: NOW }), "mail", "u1", "m1"), false);
	assert.equal(anyHoldMatches([hold({ userId: "u9" }), hold({ source: "chat" })], "chat", "u1", "c1"), true);
	assert.equal(anyHoldMatches([], "chat", "u1", "c1"), false);
});

test("validateHoldInput requires a reason and a source for item holds", () => {
	assert.equal(validateHoldInput({ reason: "Litigation 2026" }).ok, true);
	assert.deepEqual(validateHoldInput({ reason: "Litigation 2026" }).hold, {
		userId: null,
		source: "all",
		itemId: null,
		reason: "Litigation 2026",
	});
	assert.equal(validateHoldInput({ userId: "u1", source: "mail", reason: "Case" }).ok, true);
	assert.equal(validateHoldInput({ source: "mail" }).ok, false);
	assert.equal(validateHoldInput({ source: "mail", reason: "x" }).ok, false);
	assert.equal(validateHoldInput({ itemId: "m1", reason: "Case" }).ok, false);
	assert.equal(validateHoldInput({ source: "bogus", reason: "Case" }).ok, false);
	assert.equal(validateHoldInput({ userId: 42, reason: "Case" }).ok, false);
});

test("retention expiry: cutoff, disabled source, keep-forever", () => {
	const policy = { source: "mail", enabled: true, retentionDays: 30 };
	assert.equal(expiryCutoff(policy, NOW), NOW - 30 * DAY);
	assert.equal(expiryCutoff({ ...policy, retentionDays: null }, NOW), null);
	assert.equal(expiryCutoff({ ...policy, enabled: false }, NOW), null);
	const item = { source: "mail", ownerId: "u1", sourceItemId: "m1", itemCreatedAt: NOW - 31 * DAY };
	assert.equal(isExpired(item, policy, NOW), true);
	assert.equal(isExpired({ ...item, itemCreatedAt: NOW - 29 * DAY }, policy, NOW), false);
	assert.equal(isExpired({ ...item, itemCreatedAt: NOW - 30 * DAY }, policy, NOW), false);
});

test("retention candidates never include held items", () => {
	const policies = [
		{ source: "mail", enabled: true, retentionDays: 30 },
		{ source: "drive", enabled: true, retentionDays: null },
		{ source: "chat", enabled: false, retentionDays: 1 },
		{ source: "ai", enabled: false, retentionDays: null },
	];
	const old = NOW - 90 * DAY;
	const items = [
		{ source: "mail", ownerId: "u1", sourceItemId: "m-held", itemCreatedAt: old },
		{ source: "mail", ownerId: "u1", sourceItemId: "m-free", itemCreatedAt: old },
		{ source: "mail", ownerId: "u2", sourceItemId: "m-other", itemCreatedAt: old },
		{ source: "drive", ownerId: "u1", sourceItemId: "d-old", itemCreatedAt: old },
		{ source: "chat", ownerId: "u1", sourceItemId: "c-old", itemCreatedAt: old },
		{ source: "mail", ownerId: "u1", sourceItemId: "m-new", itemCreatedAt: NOW - DAY },
	];
	const holds = [hold({ source: "mail", itemId: "m-held" })];
	const candidates = retentionCandidates(items, policies, holds, NOW);
	assert.deepEqual(
		candidates.map((item) => item.sourceItemId).sort(),
		["m-free", "m-other"],
	);
	// A custodian-wide hold removes everything of that user.
	const allHeld = retentionCandidates(items, policies, [hold({ userId: "u1" }), hold({ userId: "u2" })], NOW);
	assert.equal(allHeld.length, 0);
});

test("content snapshots are capped", () => {
	assert.deepEqual(capContent("short"), { text: "short", truncated: false });
	const capped = capContent("x".repeat(VAULT_CONTENT_MAX_CHARS + 10));
	assert.equal(capped.text.length, VAULT_CONTENT_MAX_CHARS);
	assert.equal(capped.truncated, true);
});

async function manifestItem(overrides = {}) {
	const base = {
		source: "mail",
		sourceItemId: "m1",
		ownerId: "u1",
		title: "Hello",
		participants: "a@example.com b@example.com",
		itemCreatedAt: NOW - DAY,
		content: "body text",
		metadata: {},
		...overrides,
	};
	return { ...base, contentHash: await computeItemHash(base) };
}

test("manifest hash chain verifies and detects tampering", async () => {
	const items = [
		await manifestItem(),
		await manifestItem({ source: "drive", sourceItemId: "d1", title: "file.pdf", content: "" }),
		await manifestItem({ sourceItemId: "m2", itemCreatedAt: NOW - 2 * DAY }),
	];
	const manifest = await buildManifest({
		exportId: "vexport_test",
		createdAt: NOW,
		createdBy: "admin1",
		criteria: { query: "hello" },
		items,
	});
	assert.equal(manifest.itemCount, 3);
	assert.match(manifest.manifestHash, /^[0-9a-f]{64}$/);
	assert.equal(await verifyManifest(manifest), true);
	// Deterministic: same input, same hash, regardless of input order.
	const again = await buildManifest({
		exportId: "vexport_test",
		createdAt: NOW,
		createdBy: "admin1",
		criteria: { query: "hello" },
		items: [...items].reverse(),
	});
	assert.equal(again.manifestHash, manifest.manifestHash);
	// Tampered content, removed item and reordered items all break it.
	const tampered = structuredClone(manifest);
	tampered.items[0].content = "edited";
	assert.equal(await verifyManifest(tampered), false);
	const removed = structuredClone(manifest);
	removed.items.pop();
	removed.itemCount = removed.items.length;
	assert.equal(await verifyManifest(removed), false);
	const reordered = structuredClone(manifest);
	[reordered.items[0], reordered.items[1]] = [reordered.items[1], reordered.items[0]];
	assert.equal(await verifyManifest(reordered), false);
});

test("search criteria normalization clamps and validates", () => {
	const criteria = normalizeSearchCriteria({
		query: "  invoice ",
		source: "mail",
		ownerId: " u1 ",
		from: "2026-01-01",
		to: String(NOW),
		limit: "99999",
	});
	assert.equal(criteria.query, "invoice");
	assert.equal(criteria.source, "mail");
	assert.equal(criteria.ownerId, "u1");
	assert.equal(criteria.from, Date.parse("2026-01-01"));
	assert.equal(criteria.to, NOW);
	assert.equal(criteria.limit, 1000);
	const fallback = normalizeSearchCriteria({ source: "bogus", limit: "abc", from: "not-a-date" });
	assert.equal(fallback.source, null);
	assert.equal(fallback.limit, 100);
	assert.equal(fallback.from, null);
});

test("i18n catalogs have identical EN/CS keys", () => {
	const en = Object.keys(i18n.VAULT_STRINGS.en).sort();
	const cs = Object.keys(i18n.VAULT_STRINGS.cs).sort();
	assert.deepEqual(cs, en);
	assert.equal(i18n.vaultText("cs", "vault.title"), "OpenVault");
	assert.match(i18n.vaultText("cs-CZ", "vault.exportItems", { count: 3 }), /3/);
	assert.match(i18n.vaultText("de", "vault.exportItems", { count: 3 }), /3 items/);
});

test("empty search is recognised so it cannot list the whole index", () => {
	assert.equal(isEmptyVaultSearch(normalizeSearchCriteria({})), true);
	assert.equal(isEmptyVaultSearch(normalizeSearchCriteria({ query: "   " })), true);
	assert.equal(isEmptyVaultSearch(normalizeSearchCriteria({ query: "invoice" })), false);
	assert.equal(isEmptyVaultSearch(normalizeSearchCriteria({ source: "mail" })), false);
	assert.equal(isEmptyVaultSearch(normalizeSearchCriteria({ ownerId: "u1" })), false);
	assert.equal(isEmptyVaultSearch(normalizeSearchCriteria({ from: "2026-01-01" })), false);
	const read = (path) => readFileSync(join(root, path), "utf8");
	assert.ok(read("src/app/api/vault/search/route.ts").includes("isEmptyVaultSearch"));
	assert.ok(read("src/app/api/vault/search/route.ts").includes("empty_search"));
	// Indexing reports per-source errors instead of failing the whole run,
	// and the page shows the state (incl. skipped/disabled sources).
	assert.ok(read("src/lib/vault/service.ts").includes("errors.push"));
	assert.ok(read("src/app/(admin)/vault/page.tsx").includes("indexResult.errors"));
	assert.ok(read("src/app/(admin)/vault/page.tsx").includes("vault.indexNever"));
	assert.ok(read("src/app/(admin)/layout.tsx").includes("AppToaster"));
	// Tabs are unique by id and the title is not duplicated under the header.
	const page = read("src/app/(admin)/vault/page.tsx");
	assert.ok(page.includes("new Map(tabs.map"));
	assert.ok(!page.includes('<h1 className="text-xl font-semibold">{v("vault.title")}</h1>'));
});
