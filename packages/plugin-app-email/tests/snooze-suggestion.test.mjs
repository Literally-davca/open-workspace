import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-snooze-suggestion-"));
after(() => rmSync(dir, { recursive: true, force: true }));
// The save-all summary is pure; its module's fetch helper is stubbed out.
writeFileSync(join(dir, "auth-client-stub.mjs"), "export async function authFetch() { throw new Error('stub'); }\n");

await build({
	stdin: {
		contents: `
			export { suggestSnoozeFromContent } from "./packages/plugin-app-email/src/system/components/messages/snooze-suggestion-utils";
			export { summarizeSaveResults } from "./packages/plugin-app-email/src/system/components/message-attachment-save-utils";
		`,
		resolveDir: root,
		loader: "ts",
	},
	outfile: join(dir, "bundle.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	logLevel: "silent",
	alias: {
		"@mailflare/plugin-sdk/host/lib/time/utils": join(root, "src/lib/time/utils.ts"),
		"@mailflare/plugin-sdk/host/lib/auth/client": join(dir, "auth-client-stub.mjs"),
	},
});
const { suggestSnoozeFromContent, summarizeSaveResults } = await import(pathToFileURL(join(dir, "bundle.mjs")).href);

// Monday 2026-12-14, 10:00 in Prague.
const NOW = new Date("2026-12-14T09:00:00Z");
const TZ = "Europe/Prague";
const suggest = (subject, body) => suggestSnoozeFromContent(subject, body, NOW, TZ);
const iso = (suggestion) => suggestion?.until.toISOString();

test("Czech relative mentions suggest 08:00 Prague time that day", () => {
	// Tomorrow 08:00 CET = 07:00Z.
	assert.equal(iso(suggest(null, "Pošlu to zítra.")), "2026-12-15T07:00:00.000Z");
	assert.equal(iso(suggest(null, "Ozvu se pozítří.")), "2026-12-16T07:00:00.000Z");
	assert.equal(iso(suggest(null, "Dejte mi vědět za 3 dny.")), "2026-12-17T07:00:00.000Z");
	assert.equal(iso(suggest("Termín", "Platí příští týden.")), "2026-12-21T07:00:00.000Z");
});

test("weekday mentions land on the coming weekday, 'příští' a week later", () => {
	// Monday now: Friday is 2026-12-18, next Friday 2026-12-25.
	assert.equal(iso(suggest(null, "Potřebuji to do pátku.")), "2026-12-18T07:00:00.000Z");
	assert.equal(iso(suggest(null, "Sejdeme se příští pátek.")), "2026-12-25T07:00:00.000Z");
	assert.equal(iso(suggest(null, "Let's meet on Wednesday.")), "2026-12-16T07:00:00.000Z");
	assert.equal(iso(suggest(null, "See you next Friday.")), "2026-12-25T07:00:00.000Z");
	// Said on Monday, "v pondělí" is next Monday, not today.
	assert.equal(iso(suggest(null, "Platí to v pondělí.")), "2026-12-21T07:00:00.000Z");
});

test("a mentioned time suggests an hour before it", () => {
	assert.equal(iso(suggest(null, "Schůzka zítra v 10:00.")), "2026-12-15T08:00:00.000Z");
	assert.equal(iso(suggest(null, "Call tomorrow at 3pm.")), "2026-12-15T13:00:00.000Z");
	assert.equal(iso(suggest(null, "Dnes v 15:00 to uzavřeme.")), "2026-12-14T13:00:00.000Z");
});

test("explicit dates in Czech and English formats", () => {
	assert.equal(iso(suggest(null, "Splatnost 21. 12. prosím.")), "2026-12-21T07:00:00.000Z");
	assert.equal(iso(suggest(null, "Deadline January 15, 2027.")), "2027-01-15T07:00:00.000Z");
	assert.equal(iso(suggest(null, "Termín 15. ledna.")), "2027-01-15T07:00:00.000Z");
	assert.equal(iso(suggest(null, "Due 2026-12-20.")), "2026-12-20T07:00:00.000Z");
});

test("past, far-off and quoted mentions are ignored; earliest wins", () => {
	assert.equal(suggest(null, "Bylo to 1. 12. a nic."), null);
	assert.equal(suggest(null, "Někdy v červnu 2027."), null);
	assert.equal(suggest(null, "Díky!\n> Sejdeme se zítra."), null);
	assert.equal(suggest(null, "Žádný termín tu není."), null);
	assert.equal(iso(suggest(null, "Do pátku, nejpozději ale zítra.")), "2026-12-15T07:00:00.000Z");
});

test("summarizeSaveResults counts saved and failed attachments", () => {
	assert.deepEqual(summarizeSaveResults([true, true, false]), { saved: 2, failed: 1 });
	assert.deepEqual(summarizeSaveResults([]), { saved: 0, failed: 0 });
});
