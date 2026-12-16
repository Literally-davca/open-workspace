import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(root, "tests", ".tmp-security-webdav-forms-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		webdav: join(root, "src/lib/drive/webdav.ts"),
		forms: join(root, "src/lib/workspace/forms.ts"),
	},
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	logLevel: "silent",
	alias: { "@": join(root, "src") },
});
const { parseWebDavSegments, webDavFileHeaders, webDavQuotaProps, WEBDAV_UNLIMITED_AVAILABLE_BYTES } = await import(
	pathToFileURL(join(dir, "webdav.mjs")).href
);
const { csvCell, hasDuplicateFieldIds, isValidRespondentEmail, isValidThemeColor, responsesToCsv, validateFormSubmission } =
	await import(pathToFileURL(join(dir, "forms.mjs")).href);

test("WebDAV serves uploaded HTML/SVG as a download, never inline on this origin", () => {
	for (const contentType of ["text/html", "text/html; charset=utf-8", "image/svg+xml", "application/xhtml+xml", "text/javascript", null, "garbage"]) {
		const headers = webDavFileHeaders("evil.html", contentType, 5, new Date(0));
		assert.equal(headers["Content-Type"], "application/octet-stream", String(contentType));
		assert.match(headers["Content-Disposition"], /^attachment;/);
		assert.equal(headers["X-Content-Type-Options"], "nosniff");
		assert.equal(headers["Content-Security-Policy"], "default-src 'none'; sandbox");
		assert.equal(headers["Cache-Control"], "private, no-store");
	}
});

test("WebDAV keeps whitelisted types inline but strips attacker parameters", () => {
	const png = webDavFileHeaders("a.png", "image/png; x=1, text/html", 5, new Date(0));
	assert.equal(png["Content-Type"], "application/octet-stream");
	const pdf = webDavFileHeaders("a.pdf", "application/pdf", 5, new Date(0));
	assert.equal(pdf["Content-Type"], "application/pdf");
	assert.match(pdf["Content-Disposition"], /^inline;/);
	const txt = webDavFileHeaders("a.txt", "text/plain; charset=utf-8", 5, new Date(0));
	assert.equal(txt["Content-Type"], "text/plain; charset=utf-8");
});

test("WebDAV path segments are normalized and traversal is refused", () => {
	assert.deepEqual(parseWebDavSegments("/webdav"), []);
	assert.deepEqual(parseWebDavSegments("/webdav/folder/file.txt"), ["folder", "file.txt"]);
	assert.deepEqual(parseWebDavSegments("/webdav/a%2Fb.txt"), ["a b.txt"]);
	assert.equal(parseWebDavSegments("/webdav/.."), null);
	assert.equal(parseWebDavSegments("/webdav/%2e%2e/etc"), null);
	assert.equal(parseWebDavSegments("/webdav/%"), null);
	assert.equal(parseWebDavSegments(`/webdav/${"a/".repeat(70)}b`), null);
});

test("WebDAV root quota props reflect the configured Drive cap", () => {
	assert.deepEqual(webDavQuotaProps(10_000, 2_500), { quotaAvailableBytes: 7_500, quotaUsedBytes: 2_500 });
	// At or over the cap, available clamps to 0 instead of going negative.
	assert.deepEqual(webDavQuotaProps(10_000, 10_000), { quotaAvailableBytes: 0, quotaUsedBytes: 10_000 });
	assert.deepEqual(webDavQuotaProps(10_000, 12_000), { quotaAvailableBytes: 0, quotaUsedBytes: 12_000 });
});

test("WebDAV root quota props never report a full disk for unlimited accounts", () => {
	// Windows Explorer shows a red/full capacity bar when available is 0 or
	// missing, so unlimited accounts report a nominal 1 TiB free.
	assert.deepEqual(webDavQuotaProps(null, 0), { quotaAvailableBytes: WEBDAV_UNLIMITED_AVAILABLE_BYTES, quotaUsedBytes: 0 });
	assert.deepEqual(webDavQuotaProps(null, 5_000), { quotaAvailableBytes: WEBDAV_UNLIMITED_AVAILABLE_BYTES, quotaUsedBytes: 5_000 });
	// Used beyond the nominal value: available grows with it, bar stays <= 50%.
	const big = WEBDAV_UNLIMITED_AVAILABLE_BYTES * 3;
	assert.deepEqual(webDavQuotaProps(null, big), { quotaAvailableBytes: big, quotaUsedBytes: big });
	// Garbage inputs degrade to the unlimited shape, never to negative/NaN.
	assert.deepEqual(webDavQuotaProps(0, -1), { quotaAvailableBytes: WEBDAV_UNLIMITED_AVAILABLE_BYTES, quotaUsedBytes: 0 });
	assert.deepEqual(webDavQuotaProps(Number.NaN, Number.NaN), { quotaAvailableBytes: WEBDAV_UNLIMITED_AVAILABLE_BYTES, quotaUsedBytes: 0 });
});

const fields = [
	{ id: "name", type: "short_text", label: "Name", required: true },
	{ id: "bio", type: "paragraph", label: "Bio", required: false },
	{ id: "color", type: "multiple_choice", label: "Color", required: true, options: ["Red", "Blue"] },
	{ id: "size", type: "dropdown", label: "Size", required: false, options: ["S", "M", "L"] },
	{ id: "tags", type: "checkboxes", label: "Tags", required: false, options: ["A", "B"] },
	{ id: "mail", type: "email", label: "Email", required: false },
];

test("form submission accepts values that match the definition", () => {
	const result = validateFormSubmission(fields, {
		name: "Ada",
		bio: "hi",
		color: "Red",
		size: "M",
		tags: ["A", "B"],
		mail: "ada@example.com",
		unknown: "ignored",
	});
	assert.equal(result.ok, true);
	assert.deepEqual(result.cleaned.tags, ["A", "B"]);
	assert.equal("unknown" in result.cleaned, false);
});

test("form submission rejects choice values outside the options", () => {
	for (const answers of [
		{ name: "Ada", color: "Green" },
		{ name: "Ada", color: "Red", size: "XXL" },
		{ name: "Ada", color: "Red", tags: ["A", "C"] },
		{ name: "Ada", color: "Red", tags: ["A", "B", "A", "B", "A"] },
	]) {
		assert.equal(validateFormSubmission(fields, answers).ok, false, JSON.stringify(answers));
	}
});

test("form submission enforces per-type length caps", () => {
	assert.equal(validateFormSubmission(fields, { name: "x".repeat(1001), color: "Red" }).ok, false);
	assert.equal(validateFormSubmission(fields, { name: "Ada", color: "Red", bio: "x".repeat(10_001) }).ok, false);
	assert.equal(validateFormSubmission(fields, { name: "Ada", color: "Red", bio: "x".repeat(10_000) }).ok, true);
	assert.equal(validateFormSubmission(fields, { name: "Ada", color: "Red", mail: `${"a".repeat(250)}@example.com` }).ok, false);
	assert.equal(validateFormSubmission(fields, "not an object").ok, false);
});

test("respondent email, theme color and duplicate field ids are validated", () => {
	assert.equal(isValidRespondentEmail("ada@example.com"), true);
	assert.equal(isValidRespondentEmail("not-an-email"), false);
	assert.equal(isValidRespondentEmail("a@b"), false);
	assert.equal(isValidThemeColor("#7c3aed"), true);
	assert.equal(isValidThemeColor("#fff"), true);
	assert.equal(isValidThemeColor("red; background:url(x)"), false);
	assert.equal(isValidThemeColor("expression(alert(1))"), false);
	assert.equal(hasDuplicateFieldIds([{ id: "q1" }, { id: "q2" }]), false);
	assert.equal(hasDuplicateFieldIds([{ id: "q1" }, { id: "q1" }]), true);
});

test("CSV cells cannot smuggle spreadsheet formulas", () => {
	assert.equal(csvCell("plain"), "plain");
	assert.equal(csvCell("=2+5"), "'=2+5");
	assert.equal(csvCell("+2+5"), "'+2+5");
	assert.equal(csvCell("-2+5"), "'-2+5");
	assert.equal(csvCell("@SUM(A1:A9)"), "'@SUM(A1:A9)");
	assert.equal(csvCell("\t=2+5"), "'\t=2+5");
	assert.equal(csvCell("  =2+5"), "'  =2+5");
	assert.equal(csvCell('a,"b"'), '"a,""b"""');
	const csv = responsesToCsv(
		[{ id: "q1", type: "short_text", label: "=label", required: false }],
		[{ id: "r1", formId: "f1", respondentEmail: "=evil@example.com", answers: { q1: "=HYPERLINK(\"http://evil\")" }, submittedAt: 0 }],
	);
	assert.ok(csv.includes("'=label"));
	assert.ok(csv.includes("'=evil@example.com"));
	assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"")"`));
});
