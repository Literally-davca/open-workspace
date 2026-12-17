import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-scanning-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `
			export { heuristicScan, sniffType, zipEntryNames, EICAR_STRING, EICAR_SHA256 } from "./src/lib/scanning/heuristics.ts";
			export { parseClamAvReply, instreamChunks, parseClamAvVersion, clamAvHints, clamAvPing, clamAvDiagnostics } from "./src/lib/scanning/clamav.ts";
			export { unpackArchive } from "./src/lib/scanning/archive.ts";
			export { parseHashBlocklist } from "./src/lib/scanning/store.ts";
			export { actionForFinding } from "./src/lib/scanning/service.ts";
		`,
		resolveDir: root,
		sourcefile: "scanning-test-entry.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	alias: { "@": join(root, "src") },
	external: ["node:*"],
});
const scanning = await import(pathToFileURL(join(directory, "entry.mjs")).href);
const enc = (text) => new TextEncoder().encode(text);

/** Minimal stored (uncompressed) ZIP with one entry. */
function makeZip(name, content) {
	const nameBytes = enc(name);
	const data = enc(content);
	const local = new DataView(new ArrayBuffer(30));
	local.setUint32(0, 0x04034b50, true);
	local.setUint16(26, nameBytes.length, true);
	const central = new DataView(new ArrayBuffer(46));
	central.setUint32(0, 0x02014b50, true);
	central.setUint32(20, data.length, true);
	central.setUint32(24, data.length, true);
	central.setUint16(28, nameBytes.length, true);
	const centralOffset = 30 + nameBytes.length + data.length;
	const eocd = new DataView(new ArrayBuffer(22));
	eocd.setUint32(0, 0x06054b50, true);
	eocd.setUint16(8, 1, true);
	eocd.setUint16(10, 1, true);
	eocd.setUint32(12, 46 + nameBytes.length, true);
	eocd.setUint32(16, centralOffset, true);
	const parts = [new Uint8Array(local.buffer), nameBytes, data, new Uint8Array(central.buffer), nameBytes, new Uint8Array(eocd.buffer)];
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) { out.set(part, offset); offset += part.length; }
	return out;
}

test("EICAR test file is malicious by content and by hash", () => {
	assert.equal(scanning.heuristicScan({ filename: "eicar.txt", bytes: enc(scanning.EICAR_STRING) }).verdict, "malicious");
	assert.equal(scanning.heuristicScan({ filename: "x.bin", bytes: enc("hi"), sha256: scanning.EICAR_SHA256 }).verdict, "malicious");
});

test("disguised Windows program is malicious, honest exe is suspicious", () => {
	const mz = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
	assert.equal(scanning.heuristicScan({ filename: "invoice.pdf", bytes: mz }).verdict, "malicious");
	assert.equal(scanning.heuristicScan({ filename: "setup.exe", bytes: mz }).verdict, "suspicious");
	assert.equal(scanning.sniffType(mz), "pe");
});

test("plain text and real PDF are clean", () => {
	assert.equal(scanning.heuristicScan({ filename: "notes.txt", bytes: enc("hello") }).verdict, "clean");
	assert.equal(scanning.heuristicScan({ filename: "doc.pdf", bytes: enc("%PDF-1.7 rest") }).verdict, "clean");
});

test("HTML disguised as PDF and macro Office docs are suspicious", () => {
	assert.equal(scanning.heuristicScan({ filename: "doc.pdf", bytes: enc("<html><body>login</body></html>") }).verdict, "suspicious");
	const macroDoc = makeZip("word/vbaProject.bin", "macro");
	assert.equal(scanning.heuristicScan({ filename: "report.docx", bytes: macroDoc }).verdict, "suspicious");
	assert.deepEqual(scanning.zipEntryNames(macroDoc), ["word/vbaProject.bin"]);
});

test("zip with executable inside is suspicious and unpacks in thorough mode", async () => {
	const zip = makeZip("payload.exe", "MZ....");
	assert.equal(scanning.heuristicScan({ filename: "files.zip", bytes: zip }).verdict, "suspicious");
	const unpacked = await scanning.unpackArchive("files.zip", zip);
	assert.equal(unpacked.entries.length, 1);
	assert.equal(unpacked.entries[0].name, "payload.exe");
});

test("clamd reply parsing and INSTREAM framing", () => {
	assert.deepEqual(scanning.parseClamAvReply("stream: OK"), { status: "clean" });
	assert.deepEqual(scanning.parseClamAvReply("stream: Eicar-Signature FOUND"), { status: "infected", signature: "Eicar-Signature" });
	assert.deepEqual(scanning.parseClamAvReply("stream: Eicar-Test-Signature FOUND\0"), { status: "infected", signature: "Eicar-Test-Signature" });
	assert.equal(scanning.parseClamAvReply("stream: ERROR").status, "unavailable");
	const chunks = scanning.instreamChunks(enc("abc"), 2);
	assert.equal(chunks.length, 3);
	assert.equal(new DataView(chunks[0].buffer).getUint32(0, false), 2);
	assert.equal(chunks[2].length, 4);
});

test("hash blocklist parsing and action mapping", () => {
	const hash = "a".repeat(64);
	assert.deepEqual(scanning.parseHashBlocklist(`${hash}\nnot-a-hash, ${hash}`), [hash]);
	const settings = { level: "mild", action: "quarantine", malwareBazaar: true, hashBlocklist: [] };
	assert.equal(scanning.actionForFinding(settings, { verdict: "malicious" }), "quarantine");
	assert.equal(scanning.actionForFinding(settings, { verdict: "suspicious" }), "flag");
	assert.equal(scanning.actionForFinding(settings, { verdict: "clean" }), "none");
});

test("clamd VERSION reply parsing", () => {
	assert.deepEqual(
		scanning.parseClamAvVersion("ClamAV 1.5.1/27750/Tue Dec 16 09:24:03 2026"),
		{ raw: "ClamAV 1.5.1/27750/Tue Dec 16 09:24:03 2026", engineVersion: "1.5.1", signatureVersion: "27750", signatureDate: "Tue Dec 16 09:24:03 2026" },
	);
	assert.deepEqual(scanning.parseClamAvVersion("garbage"), { raw: "garbage" });
});

test("clamd failure hints match the failure class", () => {
	assert.match(scanning.clamAvHints("getaddrinfo ENOTFOUND open-workspace-clamav")[0], /COMPOSE_PROFILES=scanning/);
	assert.match(scanning.clamAvHints("connect ECONNREFUSED 172.18.0.5:3310")[0], /refuses connections/);
	assert.match(scanning.clamAvHints("connect ECONNREFUSED 172.18.0.5:3310")[1], /137/);
	assert.match(scanning.clamAvHints("clamd timed out after 5000 ms")[0], /did not answer in time/);
	assert.match(scanning.clamAvHints("CLAMAV_HOST is not set", false)[0], /CLAMAV_HOST is not set/);
});

test("clamAvPing reports version/latency and records diagnostics; refusal records the error", async () => {
	const { createServer } = await import("node:net");
	const server = createServer((socket) => {
		socket.on("data", (chunk) => {
			const command = chunk.toString("utf8");
			if (command.includes("PING")) socket.end("PONG\0");
			else if (command.includes("VERSION")) socket.end("ClamAV 1.5.1/27750/Tue Dec 16 09:24:03 2026\0");
			else socket.end("stream: OK\0");
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const { port } = server.address();
		const ping = await scanning.clamAvPing({ host: "127.0.0.1", port, timeoutMs: 5_000 });
		assert.equal(ping.ok, true);
		assert.equal(ping.versionInfo.engineVersion, "1.5.1");
		assert.equal(ping.versionInfo.signatureVersion, "27750");
		assert.equal(typeof ping.latencyMs, "number");
		assert.equal(scanning.clamAvDiagnostics().lastVersion.signatureVersion, "27750");
		assert.ok(scanning.clamAvDiagnostics().lastOkAt >= ping.checkedAt);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
	// Nothing listens on the just-closed port now: refused, and recorded with a timestamp.
	const refused = await scanning.clamAvPing({ host: "127.0.0.1", port: 1, timeoutMs: 2_000 });
	assert.equal(refused.ok, false);
	assert.match(scanning.clamAvDiagnostics().lastError.message, /ECONNREFUSED/);
	assert.ok(scanning.clamAvDiagnostics().lastError.at >= refused.checkedAt);
});
