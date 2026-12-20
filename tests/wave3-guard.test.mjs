import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-guard-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		core: join(root, "src/lib/guard/core.ts"),
		i18n: join(root, "src/lib/guard/i18n.ts"),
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
	czBirthNumberValid,
	decideUnscanned,
	evaluateGuard,
	ibanValid,
	luhnValid,
	maskValue,
	sha256Hex,
	summarizeGuardScan,
	validateCustomRegex,
	validateGuardRuleInput,
} = core;

const rule = (overrides = {}) => ({
	id: "grd_test",
	name: "Test rule",
	enabled: true,
	scope: "all",
	action: "monitor",
	detectors: [{ kind: "payment_card" }],
	minCount: 1,
	...overrides,
});

test("sha256Hex matches known vectors", () => {
	assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
	assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("payment card detector requires Luhn", () => {
	assert.equal(luhnValid("4242424242424242"), true);
	assert.equal(luhnValid("4242424242424241"), false);
	assert.equal(luhnValid("1234567890123"), false);
	const hit = evaluateGuard("card 4242 4242 4242 4242 thanks", [rule()], "mail");
	assert.equal(hit.matches.length, 1);
	assert.equal(hit.matches[0].findings[0].masked, "**** **** **** 4242");
	const miss = evaluateGuard("order 4242 4242 4242 4241 thanks", [rule()], "mail");
	assert.equal(miss.matches.length, 0);
	// A card carved out of a longer digit run must not fire.
	const longer = evaluateGuard("id 14242424242424242", [rule()], "mail");
	assert.equal(longer.matches.length, 0);
});

test("IBAN detector requires mod-97 and country length", () => {
	assert.equal(ibanValid("CZ6508000000192000145399"), true);
	assert.equal(ibanValid("DE89370400440532013000"), true);
	assert.equal(ibanValid("CZ6508000000192000145398"), false);
	assert.equal(ibanValid("CZ650800000019200014539"), false);
	const hit = evaluateGuard("pay to CZ65 0800 0000 1920 0014 5399 please", [rule({ detectors: [{ kind: "iban" }] })], "mail");
	assert.equal(hit.matches.length, 1);
	assert.equal(hit.matches[0].findings[0].masked, "CZ65 **** **** 5399");
});

test("Czech birth number: date, sex month offset and divisibility by 11", () => {
	assert.equal(czBirthNumberValid("850101/1233"), true);
	assert.equal(czBirthNumberValid("850101/1234"), false);
	assert.equal(czBirthNumberValid("855101/1233"), false); // month 51 -> Jan, but checksum breaks
	assert.equal(czBirthNumberValid("850230/1233"), false); // 30 Feb
	assert.equal(czBirthNumberValid("531231/123"), true); // 9-digit pre-1954
	assert.equal(czBirthNumberValid("641231/123"), false); // 9-digit after 1953
	const hit = evaluateGuard("rc 850101/1233", [rule({ detectors: [{ kind: "cz_birth_number" }] })], "chat");
	assert.equal(hit.matches.length, 1);
	assert.ok(!hit.matches[0].findings[0].excerpt.includes("850101"));
});

test("email, api key and password detectors", () => {
	const email = evaluateGuard("write to jan.novak@example.cz", [rule({ detectors: [{ kind: "email" }] })], "chat");
	assert.equal(email.matches[0].findings[0].masked, "j***@example.cz");

	const keys = evaluateGuard(
		"key sk-live-1234567890abcdefghij and ghp_1234567890abcdefghij1234",
		[rule({ detectors: [{ kind: "api_key" }] })],
		"mail",
	);
	assert.equal(keys.matches[0].count, 2);
	for (const finding of keys.matches[0].findings) {
		assert.ok(!finding.excerpt.includes("1234567890abcdefghij"), "excerpt must not leak the key");
	}

	const password = evaluateGuard("moje heslo je TajneHeslo123", [rule({ detectors: [{ kind: "password" }] })], "chat");
	assert.equal(password.matches.length, 1);
	assert.ok(!password.matches[0].findings[0].excerpt.includes("TajneHeslo123"));
	const placeholder = evaluateGuard("password: ********", [rule({ detectors: [{ kind: "password" }] })], "chat");
	assert.equal(placeholder.matches.length, 0);
});

test("keyword and custom regex detectors, ReDoS gate", () => {
	const keyword = evaluateGuard("Projekt Fénix startuje", [rule({ detectors: [{ kind: "keyword", keyword: "fénix" }] })], "drive");
	assert.equal(keyword.matches.length, 1);

	assert.equal(validateCustomRegex("INV-\\d{4}").ok, true);
	assert.equal(validateCustomRegex("(a+)+$").ok, false);
	assert.equal(validateCustomRegex("(a|aa)*$").ok, false);
	assert.equal(validateCustomRegex("(\\w)\\1").ok, false);
	assert.equal(validateCustomRegex("(?<=x)y").ok, false);
	assert.equal(validateCustomRegex("a{5000}").ok, false);
	assert.equal(validateCustomRegex("x".repeat(201)).ok, false);
	assert.equal(validateCustomRegex("[unclosed").ok, false);
	assert.equal(validateCustomRegex("abc", "g").ok, false);

	const regex = evaluateGuard("invoice INV-2026 due", [rule({ detectors: [{ kind: "regex", pattern: "INV-\\d{4}" }] })], "forms");
	assert.equal(regex.matches.length, 1);
});

test("actions: monitor records only, warn/block/quarantine escalate, scope filters", () => {
	const text = "4242 4242 4242 4242";
	assert.equal(evaluateGuard(text, [rule({ action: "monitor" })], "mail").decision, "allow");
	assert.equal(evaluateGuard(text, [rule({ action: "monitor" })], "mail").matches.length, 1);
	assert.equal(evaluateGuard(text, [rule({ action: "warn" })], "mail").decision, "warn");
	assert.equal(evaluateGuard(text, [rule({ action: "block" })], "mail").decision, "block");
	assert.equal(evaluateGuard(text, [rule({ action: "quarantine" })], "mail").decision, "quarantine");
	// Block wins over warn; a mail-only rule does not fire in chat; disabled never fires.
	assert.equal(
		evaluateGuard(text, [rule({ action: "warn" }), rule({ id: "b", action: "block" })], "mail").decision,
		"block",
	);
	assert.equal(evaluateGuard(text, [rule({ scope: "mail", action: "block" })], "chat").decision, "allow");
	assert.equal(evaluateGuard(text, [rule({ enabled: false, action: "block" })], "mail").matches.length, 0);
	// minCount threshold.
	assert.equal(evaluateGuard(text, [rule({ action: "block", minCount: 2 })], "mail").decision, "allow");
});

test("findings are masked with a hash, never the raw value", () => {
	const result = evaluateGuard("a 4242424242424242 b 4242424242424242", [rule()], "mail");
	const [first, second] = result.matches[0].findings;
	assert.equal(first.hash, sha256Hex("4242424242424242"));
	assert.equal(first.hash, second.hash, "same value correlates by hash");
	assert.ok(!JSON.stringify(result).includes("4242424242424242"));
	assert.equal(maskValue("email", "jan@example.cz"), "j***@example.cz");
});

test("unscanned content: fail-closed only for block/quarantine", () => {
	assert.equal(decideUnscanned(["block"]), "block");
	assert.equal(decideUnscanned(["monitor", "quarantine"]), "block");
	assert.equal(decideUnscanned(["monitor", "warn"]), "warn");
	assert.equal(decideUnscanned(["monitor"]), "record-skip");
	assert.equal(decideUnscanned([]), "allow");
});

test("rule validation defaults to monitor and rejects bad detectors", () => {
	const ok = validateGuardRuleInput({ name: "Cards", detectors: [{ kind: "payment_card" }] });
	assert.equal(ok.ok, true);
	assert.equal(ok.value.action, "monitor");
	assert.equal(ok.value.scope, "all");
	assert.equal(validateGuardRuleInput({ name: "", detectors: [{ kind: "iban" }] }).ok, false);
	assert.equal(validateGuardRuleInput({ name: "x", detectors: [] }).ok, false);
	assert.equal(validateGuardRuleInput({ name: "x", detectors: [{ kind: "nope" }] }).ok, false);
	assert.equal(validateGuardRuleInput({ name: "x", detectors: [{ kind: "keyword", keyword: "a" }] }).ok, false);
	assert.equal(validateGuardRuleInput({ name: "x", detectors: [{ kind: "regex", pattern: "(a+)+" }] }).ok, false);
	// Unknown action falls back to monitor, never to block.
	assert.equal(validateGuardRuleInput({ name: "x", action: "nuke", detectors: [{ kind: "iban" }] }).value.action, "monitor");
});

test("i18n has EN and CS for every key", () => {
	const en = Object.keys(i18n.GUARD_STRINGS.en).sort();
	const cs = Object.keys(i18n.GUARD_STRINGS.cs).sort();
	assert.deepEqual(cs, en);
	assert.equal(i18n.guardText("cs", "guard.title"), "OpenGuard");
	assert.ok(i18n.guardText("cs", "guard.findings", { count: 3 }).includes("3"));
});

test("gating and hook wiring (string checks)", () => {
	const read = (path) => readFileSync(join(root, path), "utf8");
	assert.ok(read("src/app/(admin)/guard/layout.tsx").includes('moduleId="guard"'));
	assert.ok(read("src/lib/guard/http.ts").includes('isWorkspaceModuleEnabled(env.DB, "guard")'));
	assert.ok(read("src/lib/guard/http.ts").includes("isAdmin"), "rules/incidents are admin-only");
	assert.ok(read("src/lib/guard/enforce.ts").includes('isWorkspaceModuleEnabled(env.DB, "guard")'));
	assert.ok(read("src/lib/email/send.ts").includes("enforceGuardText"), "mail send hook");
	assert.ok(read("src/lib/email/send.ts").includes("enforceGuardFile"), "mail attachment hook");
	assert.ok(read("src/app/api/workspace/chat/messages/route.ts").includes("enforceGuardText"), "chat hook");
	assert.ok(read("src/lib/drive/share-links.ts").includes("enforceGuardFile"), "drive share hook");
	// OCR goes through the existing forms-ai abstraction, not a new engine.
	assert.ok(read("src/lib/guard/ocr.ts").includes('from "@/lib/workspace/forms-ai"'));
	assert.ok(read("src/lib/guard/ocr.ts").includes("skipped-no-ocr"));
	// Lazy DDL tables with BIGINT times.
	const store = read("src/lib/guard/store.ts");
	assert.ok(store.includes("CREATE TABLE IF NOT EXISTS ep_guard_rules"));
	assert.ok(store.includes("CREATE TABLE IF NOT EXISTS ep_guard_incidents"));
	assert.ok(store.includes("BIGINT"));
});

test("scan summary headline agrees with matches and findings", () => {
	// Monitor: decision stays allow but a rule matched — the headline must
	// not claim "no rule fired" above a findings list.
	const monitor = evaluateGuard("4242 4242 4242 4242", [rule({ action: "monitor" })], "mail");
	assert.deepEqual(summarizeGuardScan({ ...monitor, extractionStatus: "scanned" }), {
		kind: "monitor",
		matchedRules: 1,
		totalFindings: 1,
		shownFindings: 1,
		unscanned: false,
	});
	const clean = evaluateGuard("hello", [rule()], "mail");
	assert.equal(summarizeGuardScan({ ...clean, extractionStatus: "scanned" }).kind, "clean");
	const blocked = evaluateGuard("4242 4242 4242 4242", [rule({ action: "block" })], "mail");
	assert.equal(summarizeGuardScan({ ...blocked, extractionStatus: "scanned" }).kind, "block");
	// Unscannable content: zero findings means "not checked", per decision.
	assert.equal(
		summarizeGuardScan({ decision: "allow", matches: [], extractionStatus: "skipped-no-ocr" }).kind,
		"unscanned-allow",
	);
	assert.equal(
		summarizeGuardScan({ decision: "warn", matches: [], extractionStatus: "skipped-unsupported" }).kind,
		"unscanned-warn",
	);
	const unscannedBlock = summarizeGuardScan({
		decision: "block",
		matches: [],
		extractionStatus: "skipped-no-ocr",
	});
	assert.equal(unscannedBlock.kind, "unscanned-block");
	assert.equal(unscannedBlock.totalFindings, 0);
	assert.equal(unscannedBlock.unscanned, true);
	// Count vs shown: findings are capped per rule, totals are not.
	const capped = summarizeGuardScan({
		decision: "warn",
		matches: [{ count: 80, findings: Array.from({ length: 50 }) }],
		extractionStatus: "scanned",
	});
	assert.equal(capped.totalFindings, 80);
	assert.equal(capped.shownFindings, 50);
	const read = (path) => readFileSync(join(root, path), "utf8");
	assert.ok(read("src/app/(admin)/guard/page.tsx").includes("summarizeGuardScan"));
	assert.ok(read("src/app/(admin)/guard/page.tsx").includes("toast.error"), "errors toast, not only a top banner");
	assert.ok(read("src/app/(admin)/layout.tsx").includes("AppToaster"), "toast outlet mounted by admin layout");
});
