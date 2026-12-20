import assert from "node:assert/strict";
import { createCipheriv, createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "open-workspace-wave1-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "bundle.mjs");

await build({
	stdin: {
		contents: `
			export * from "./src/lib/workspace/sheets-wave1.ts";
			export * from "./src/lib/workspace/slides-wave1.ts";
			export * from "./src/lib/workspace/pptx-crypto.ts";
			export * from "./src/lib/workspace/wave1-i18n.ts";
			export { sanitizeSheetCharts } from "./src/lib/workspace/sheets-charts.ts";
		`,
		resolveDir: root,
		sourcefile: "wave1-test-entry.ts",
		loader: "ts",
	},
	outfile,
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});

const lib = await import(pathToFileURL(outfile).href);

/* ------------------------------------------------------------------ box */

test("boxStats: quartiles, whiskers and outliers", () => {
	const stats = lib.boxStats([1, 2, 3, 4, 5, 6, 7, 8, 9, 100, null]);
	assert.equal(stats.count, 10);
	assert.equal(stats.median, 5.5);
	assert.equal(stats.q1, 3.25);
	assert.equal(stats.q3, 7.75);
	assert.deepEqual(stats.outliers, [100]);
	assert.equal(stats.whiskerHigh, 9);
	assert.equal(lib.boxStats([null, undefined]), null);
	assert.equal(lib.sanitizeSheetCharts([{ id: "c1", type: "box", title: "B", sheetId: "s1", range: { startRow: 0, startCol: 0, endRow: 9, endCol: 1 } }])[0].type, "box");
});

/* --------------------------------------------------------------- slicers */

test("slicers: sanitize, distinct values, hidden rows", () => {
	const slicers = lib.sanitizeSlicers([
		{ id: "s1", sheetId: "sheet-1", range: { startRow: 0, startCol: 0, endRow: 4, endCol: 1 }, column: 1, selected: ["Praha", "Praha"] },
		{ bogus: true },
	]);
	assert.equal(slicers.length, 1);
	assert.deepEqual(slicers[0].selected, ["Praha"]);
	const grid = [
		["Name", "City"],
		["A", "Praha"],
		["B", "Brno"],
		["C", "Praha"],
		["D", ""],
	];
	assert.deepEqual(lib.slicerDistinctValues(grid, 1), ["Brno", "Praha"]);
	assert.deepEqual(lib.slicerHiddenRows(slicers[0], grid), [2, 4]);
	assert.deepEqual(lib.slicerHiddenRows({ ...slicers[0], selected: [] }, grid), []);
});

/* ------------------------------------------------- IMPORTRANGE / FINANCE */

test("IMPORTRANGE and FINANCE formula parsing + scanning", () => {
	assert.deepEqual(lib.parseImportRangeFormula('=IMPORTRANGE("file-123", "List 1!A1:B5")'), {
		fileId: "file-123",
		rangeText: "List 1!A1:B5",
		range: { startRow: 0, startCol: 0, endRow: 4, endCol: 1 },
		sheetName: "List 1",
	});
	assert.equal(lib.parseImportRangeFormula('=IMPORTRANGE("https://evil.example/x", "A1")'), null);
	assert.equal(lib.parseImportRangeFormula('=IMPORTRANGE("file-123", "A1:ZZ9999")'), null);
	assert.deepEqual(lib.parseFinanceFormula('=FINANCE("aapl")'), { symbol: "AAPL", attribute: "price" });
	assert.deepEqual(lib.parseFinanceFormula('=GOOGLEFINANCE("EURUSD", "close")'), { symbol: "EURUSD", attribute: "price" });
	assert.equal(lib.parseFinanceFormula('=FINANCE("AAPL", "dividend")'), null);

	const anchors = lib.scanImportRangeFormulas({
		sheets: {
			s1: { cellData: { 0: { 0: { f: '=IMPORTRANGE("file-123", "A1:B2")' }, 1: { f: "=SUM(A1:A2)" } } } },
		},
	});
	assert.equal(anchors.length, 1);
	assert.equal(anchors[0].call.fileId, "file-123");
});

test("finance settings: sanitize, custom URL validation, cache freshness", () => {
	const settings = lib.sanitizeFinanceSettings({ provider: "custom", customUrl: "https://x.example/{symbol}", cacheMinutes: 99999, hasApiKey: true });
	assert.equal(settings.cacheMinutes, 1440);
	assert.equal(settings.hasApiKey, true);
	assert.equal(lib.validateFinanceCustomUrl("https://x.example/{symbol}?a={attribute}"), true);
	assert.equal(lib.validateFinanceCustomUrl("http://x.example/{symbol}"), false);
	assert.equal(lib.validateFinanceCustomUrl("https://x.example/quote"), false);
	assert.equal(lib.financeCacheFresh(1_000, 15, 1_000 + 14 * 60_000), true);
	assert.equal(lib.financeCacheFresh(1_000, 15, 1_000 + 16 * 60_000), false);
	assert.equal(lib.financeCacheFresh(1_000, 0, 1_000), false);
});

/* ------------------------------------------------------- connected sheets */

test("connected sources never persist secrets or database URLs", () => {
	const [sql] = lib.sanitizeConnectedSources([
		{
			id: "conn-1",
			name: "DB",
			kind: "sql",
			url: "postgres://user:secret@host/db",
			query: "SELECT 1",
			secret: "postgres://user:secret@host/db",
			hasSecret: true,
			sheetName: "DB",
			refreshMinutes: 60,
			lastRefreshedAt: null,
			lastRowCount: null,
		},
	]);
	assert.equal(sql.url, "");
	assert.equal("secret" in sql, false);
	assert.equal(lib.connectedRefreshDue(sql, Date.now()), true);
	assert.equal(lib.connectedRefreshDue({ ...sql, lastRefreshedAt: Date.now() }, Date.now()), false);
});

test("read-only SQL gate", () => {
	assert.equal(lib.validateReadOnlySql("SELECT id, name FROM users WHERE id > 1").ok, true);
	assert.equal(lib.validateReadOnlySql("WITH t AS (SELECT 1 AS x) SELECT * FROM t").ok, true);
	assert.equal(lib.validateReadOnlySql("SELECT * FROM users; DROP TABLE users").ok, false);
	assert.equal(lib.validateReadOnlySql("DELETE FROM users").ok, false);
	assert.equal(lib.validateReadOnlySql("SELECT * INTO outfile FROM users").ok, false);
	assert.equal(lib.validateReadOnlySql("SELECT * FROM users FOR UPDATE").ok, false);
	assert.equal(lib.validateReadOnlySql("SELECT 'delete' AS label").ok, true);
	assert.equal(lib.capSqlRows("SELECT 1", 10), "SELECT * FROM (SELECT 1) AS ep_connected LIMIT 10");
});

test("CSV and JSON connected grids with caps and coercion", () => {
	assert.deepEqual(lib.parseCsvGrid('name;score\n"A;B";12\nC;3.5'), [
		["name", "score"],
		["A;B", 12],
		["C", 3.5],
	]);
	assert.deepEqual(lib.jsonToGrid({ data: [{ a: 1, b: "x" }, { a: 2, c: true }] }), [
		["a", "b", "c"],
		[1, "x", null],
		[2, null, true],
	]);
	assert.deepEqual(lib.jsonToGrid({ payload: { rows: [[1, 2]] } }, "payload.rows"), [[1, 2]]);
	assert.equal(lib.jsonToGrid({ nope: 1 }), null);
	assert.equal(lib.coerceConnectedCell("0123"), "0123");
	assert.equal(lib.coerceConnectedCell("42"), 42);
});

/* ----------------------------------------------------- AI formula repair */

test("formula repair proposal parsing and safety", () => {
	const proposal = lib.parseFormulaRepairProposal(
		'{"explanation":"Semicolon separator","formula":"=SUM(A1:A5)","changes":["; -> ,"]}',
	);
	assert.equal(proposal.formula, "=SUM(A1:A5)");
	assert.equal(lib.parseFormulaRepairProposal('{"explanation":"x","formula":"=AI(\\"hi\\")"}'), null);
	assert.equal(lib.parseFormulaRepairProposal('{"explanation":"x","formula":"=IMPORTRANGE(\\"f\\",\\"A1\\")"}'), null);
	assert.equal(lib.isSafeRepairedFormula('=IF(A1=";",1,2)'), true);
	assert.equal(lib.isSafeRepairedFormula("=SUM(A1:A5"), false);
});

/* ----------------------------------------------------------------- slides */

const deck = [
	{ id: "s1", title: "Intro", body: "Hello", notes: "n1", bg: "dark" },
	{ id: "s2", title: "Data", body: "Numbers", notes: "", bg: "dark" },
];

test("slides AI: sources, proposal parsing, diff", () => {
	assert.deepEqual(lib.sanitizeSlidesAiSources({ deck: true, notes: true, fileIds: ["file-1", "file-1", "../etc"] }), {
		deck: true,
		notes: true,
		fileIds: ["file-1"],
	});
	assert.match(lib.deckSourceText(deck, false), /Intro/);
	assert.doesNotMatch(lib.deckSourceText(deck, false), /n1/);
	assert.match(lib.deckSourceText(deck, true), /n1/);

	const proposal = lib.parseSlidesAiProposal(
		JSON.stringify({
			summary: "Shortened",
			slides: [
				{ id: "s1", title: "Intro", body: "Hi", notes: "n1", bg: "dark" },
				{ id: "s3", title: "End", body: "", notes: "", bg: "blue" },
			],
		}),
	);
	assert.equal(proposal.slides.length, 2);
	const changes = lib.diffDecks(deck, proposal.slides);
	assert.deepEqual(
		changes.map((c) => c.kind),
		["edited", "added", "removed"],
	);
	assert.deepEqual(changes[0].fields, ["body"]);
	assert.equal(lib.parseSlidesAiProposal('{"slides":[]}'), null);
});

/* ------------------------------------------------------------------- i18n */

test("wave1 i18n: EN/CS parity and English fallback", () => {
	assert.deepEqual(Object.keys(lib.WAVE1_STRINGS.cs).sort(), Object.keys(lib.WAVE1_STRINGS.en).sort());
	assert.equal(lib.wave1Text("cs", "sheets.wave1.slicers"), "Průřezy (slicery)");
	assert.equal(lib.wave1Text("de", "sheets.wave1.slicers"), "Slicers");
	assert.equal(lib.wave1Text("en", "slides.wave1.changeAdded", { number: 3, title: "End" }), "Slide 3 added: End");
});

/* --------------------------------------------------------- encrypted PPTX */

function sha512(...parts) {
	const hash = createHash("sha512");
	for (const part of parts) hash.update(part);
	return hash.digest();
}

function deriveKey(password, salt, spinCount, blockKey) {
	let current = sha512(salt, Buffer.from(password, "utf16le"));
	for (let i = 0; i < spinCount; i += 1) {
		const counter = Buffer.alloc(4);
		counter.writeUInt32LE(i);
		current = sha512(counter, current);
	}
	return sha512(current, Buffer.from(blockKey)).subarray(0, 32);
}

function aesCbcEncryptNoPadding(key, iv, data) {
	const cipher = createCipheriv("aes-256-cbc", key, iv);
	cipher.setAutoPadding(false);
	return Buffer.concat([cipher.update(data), cipher.final()]);
}

/** Builds a minimal agile-encrypted OOXML OLE container for the fixture. */
function buildEncryptedPptx(plain, password) {
	const spinCount = 100;
	const keyDataSalt = Buffer.alloc(16, 7);
	const passwordSalt = Buffer.alloc(16, 9);
	const secretKey = Buffer.alloc(32, 3);
	const verifier = Buffer.alloc(16, 5);
	const blockKeys = {
		verifierInput: [0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79],
		verifierValue: [0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e],
		keyValue: [0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6],
	};
	const encVerifier = aesCbcEncryptNoPadding(deriveKey(password, passwordSalt, spinCount, blockKeys.verifierInput), passwordSalt, verifier);
	const encVerifierHash = aesCbcEncryptNoPadding(
		deriveKey(password, passwordSalt, spinCount, blockKeys.verifierValue),
		passwordSalt,
		sha512(verifier),
	);
	const encKey = aesCbcEncryptNoPadding(deriveKey(password, passwordSalt, spinCount, blockKeys.keyValue), passwordSalt, secretKey);
	const params = (salt) =>
		`saltSize="16" blockSize="16" keyBits="256" hashSize="64" cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512" saltValue="${salt.toString("base64")}"`;
	const xml =
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
		`<encryption xmlns="http://schemas.microsoft.com/office/2006/encryption" xmlns:p="http://schemas.microsoft.com/office/2006/keyEncryptor/password">` +
		`<keyData ${params(keyDataSalt)}/>` +
		`<keyEncryptors><keyEncryptor uri="http://schemas.microsoft.com/office/2006/keyEncryptor/password">` +
		`<p:encryptedKey spinCount="${spinCount}" ${params(passwordSalt)} encryptedVerifierHashInput="${encVerifier.toString("base64")}" encryptedVerifierHashValue="${encVerifierHash.toString("base64")}" encryptedKeyValue="${encKey.toString("base64")}"/>` +
		`</keyEncryptor></keyEncryptors></encryption>`;
	// Pad EncryptionInfo past the 4096 mini-stream cutoff (regular FAT chain).
	const infoBody = Buffer.from(xml + " ".repeat(4200), "utf8");
	const info = Buffer.concat([Buffer.from([4, 0, 4, 0, 0x40, 0, 0, 0]), infoBody]);

	const segmentSize = 4096;
	const padded = Buffer.alloc(Math.ceil(plain.length / segmentSize) * segmentSize);
	plain.copy(padded);
	const cipherSegments = [];
	for (let segment = 0, offset = 0; offset < padded.length; segment += 1, offset += segmentSize) {
		const counter = Buffer.alloc(4);
		counter.writeUInt32LE(segment);
		const iv = sha512(keyDataSalt, counter).subarray(0, 16);
		cipherSegments.push(aesCbcEncryptNoPadding(secretKey, iv, padded.subarray(offset, offset + segmentSize)));
	}
	const sizePrefix = Buffer.alloc(8);
	sizePrefix.writeBigUInt64LE(BigInt(plain.length));
	const encryptedPackage = Buffer.concat([sizePrefix, ...cipherSegments]);

	// OLE container: header + FAT sector + directory sector + stream sectors.
	const sectorSize = 512;
	const infoSectors = Math.ceil(info.length / sectorSize);
	const packageSectors = Math.ceil(encryptedPackage.length / sectorSize);
	const fatSector = 0;
	const dirSector = 1;
	const infoStart = 2;
	const packageStart = infoStart + infoSectors;
	const totalSectors = packageStart + packageSectors;
	const out = Buffer.alloc(512 + totalSectors * sectorSize);
	Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(out, 0);
	out.writeUInt16LE(9, 30); // sector shift 512
	out.writeUInt16LE(6, 32); // mini sector shift 64
	out.writeUInt32LE(1, 44); // FAT sectors
	out.writeUInt32LE(dirSector, 48);
	out.writeUInt32LE(4096, 56); // mini cutoff
	out.writeUInt32LE(0xfffffffe, 60); // first miniFAT
	out.writeUInt32LE(0, 64);
	out.writeUInt32LE(0xfffffffe, 68); // first DIFAT
	for (let i = 0; i < 109; i += 1) out.writeUInt32LE(i === 0 ? fatSector : 0xffffffff, 76 + i * 4);
	const fatOffset = 512 + fatSector * sectorSize;
	for (let i = 0; i < sectorSize / 4; i += 1) out.writeUInt32LE(0xffffffff, fatOffset + i * 4);
	out.writeUInt32LE(0xfffffffd, fatOffset + fatSector * 4);
	out.writeUInt32LE(0xfffffffe, fatOffset + dirSector * 4);
	for (let i = 0; i < infoSectors; i += 1) {
		out.writeUInt32LE(i === infoSectors - 1 ? 0xfffffffe : infoStart + i + 1, fatOffset + (infoStart + i) * 4);
	}
	for (let i = 0; i < packageSectors; i += 1) {
		out.writeUInt32LE(i === packageSectors - 1 ? 0xfffffffe : packageStart + i + 1, fatOffset + (packageStart + i) * 4);
	}
	const dirOffset = 512 + dirSector * sectorSize;
	const writeEntry = (index, name, type, startSector, size) => {
		const base = dirOffset + index * 128;
		Buffer.from(name, "utf16le").copy(out, base);
		out.writeUInt16LE((name.length + 1) * 2, base + 64);
		out.writeUInt8(type, base + 66);
		out.writeUInt32LE(startSector, base + 116);
		out.writeBigUInt64LE(BigInt(size), base + 120);
	};
	writeEntry(0, "Root Entry", 5, 0xfffffffe, 0);
	writeEntry(1, "EncryptionInfo", 2, infoStart, info.length);
	writeEntry(2, "EncryptedPackage", 2, packageStart, encryptedPackage.length);
	info.copy(out, 512 + infoStart * sectorSize);
	encryptedPackage.copy(out, 512 + packageStart * sectorSize);
	return new Uint8Array(out);
}

test("encrypted PPTX: agile decryption roundtrip and wrong password", async () => {
	const plain = Buffer.alloc(5000, 0x41);
	plain.write("PK\x03\x04 fake pptx payload", 0, "latin1");
	const encrypted = buildEncryptedPptx(plain, "heslo123");
	assert.equal(lib.isEncryptedOoxml(encrypted), true);
	assert.equal(lib.isEncryptedOoxml(new Uint8Array(plain)), false);
	const decrypted = await lib.decryptAgileOoxml(encrypted, "heslo123");
	assert.deepEqual(Buffer.from(decrypted), plain);
	await assert.rejects(
		() => lib.decryptAgileOoxml(encrypted, "wrong"),
		(error) => error.code === "wrong_password",
	);
});
