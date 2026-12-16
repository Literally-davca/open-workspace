import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-newsletters-classify-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `
			export { decideCategory, isNewsletterMail } from "./src/lib/promotions/classify-utils.ts";
			export { detectBulkMail } from "./src/lib/email/bulk-mail.ts";
		`,
		resolveDir: root,
		sourcefile: "newsletters-classify-entry.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});
const m = await import(pathToFileURL(join(directory, "entry.mjs")).href);

const decide = (input) => m.decideCategory({
	verdict: m.detectBulkMail(input.headers),
	from: input.from ?? "News <news@acme.com>",
	subject: input.subject ?? null,
	headers: input.headers,
	override: input.override ?? null,
	correspondent: input.correspondent ?? false,
});

const UNSUB = { "list-unsubscribe": "<https://x.test/u>" };

test("discussion lists and named lists are newsletters, not promotions", () => {
	assert.equal(decide({ headers: { "list-id": "<dev.acme.com>", "list-post": "<mailto:dev@acme.com>" } }), "newsletters");
	assert.equal(decide({ headers: { "list-id": "<dev.acme.com>", precedence: "list" } }), "newsletters");
	// List-Id without campaign tags: a named periodical (Substack-style).
	assert.equal(decide({ headers: { ...UNSUB, "list-id": "<weekly.acme.com>" }, subject: "This week in tech" }), "newsletters");
});

test("editorial subject or publisher sender makes bulk mail a newsletter", () => {
	assert.equal(decide({ headers: UNSUB, subject: "Weekly digest: the best reads" }), "newsletters");
	assert.equal(decide({ headers: UNSUB, subject: "Týdenní přehled novinek" }), "newsletters");
	assert.equal(decide({ headers: UNSUB, from: "Acme <newsletter@acme.com>", subject: "Hello again" }), "newsletters");
});

test("offers stay promotions: promo words and campaign tags win", () => {
	assert.equal(decide({ headers: UNSUB, subject: "Newsletter: 50 % sleva jen dnes" }), "promotions");
	assert.equal(decide({ headers: UNSUB, subject: "Weekly sale ends soon" }), "promotions");
	assert.equal(decide({ headers: { ...UNSUB, "x-campaign-id": "spring" }, subject: "Weekly digest" }), "promotions");
	assert.equal(decide({ headers: { ...UNSUB, "list-id": "<x.acme.com>", "x-campaign": "spring" }, subject: "Big sale" }), "promotions");
	// Bare List-Unsubscribe with no editorial cue: unchanged legacy behaviour.
	assert.equal(decide({ headers: UNSUB, subject: "Check out our new shoes" }), "promotions");
});

test("non-bulk, correspondent and override mail is never a newsletter", () => {
	assert.equal(decide({ headers: {}, subject: "Weekly digest" }), null);
	assert.equal(decide({ headers: { "list-id": "<dev.acme.com>", "list-post": "<mailto:dev@acme.com>" }, correspondent: true }), null);
	assert.equal(decide({ headers: { ...UNSUB, "list-id": "<weekly.acme.com>" }, override: "inbox" }), null);
});

test("isNewsletterMail requires bulk mail", () => {
	assert.equal(m.isNewsletterMail({ verdict: m.detectBulkMail({}), subject: "Newsletter" }), false);
	assert.equal(m.isNewsletterMail({ verdict: m.detectBulkMail(UNSUB), subject: "Newsletter #42", headers: UNSUB }), true);
});
