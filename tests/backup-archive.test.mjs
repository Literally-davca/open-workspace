import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "ow-backup-archive-test-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `export { packTarGz, unpackTarGz, parseFullBackup, driveEncryptionKeyFingerprint, FULL_BACKUP_FORMAT } from "./src/lib/backups/archive.ts";`,
		resolveDir: root,
		sourcefile: "backup-archive-test-entry.js",
	},
	outfile: join(outDir, "archive.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});

const { packTarGz, unpackTarGz, parseFullBackup, driveEncryptionKeyFingerprint, FULL_BACKUP_FORMAT } = await import(
	pathToFileURL(join(outDir, "archive.mjs")).href
);

import crypto from "node:crypto";
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

function makeArchive({ corrupt = false } = {}) {
	const database = new TextEncoder().encode(JSON.stringify({
		format: "mailflare-database-backup",
		version: 2,
		createdAt: new Date().toISOString(),
		tables: Object.fromEntries(["users","domains","mailboxes","mailbox_access","contacts","folders","mailbox_promotion_settings","mailbox_sender_preferences","api_keys","messages","message_attachments","outbound_jobs","routing_rules","webhooks","webhook_deliveries","sessions","audit_logs","backup_settings","backups","app_settings","license_settings"].map((t) => [t, []]).concat([["users", [{ id: "u1" }]], ["ep_tasks", [{ id: "t1", title: "Úkol" }]]])),
	}));
	const blob = new TextEncoder().encode("EPENC1-fake-ciphertext");
	const files = new Map([["database.json", database], ["blobs/drive/u1/file-1", blob]]);
	const manifest = {
		format: FULL_BACKUP_FORMAT,
		version: 1,
		createdAt: new Date().toISOString(),
		appVersion: "test",
		database: { tables: 2, rows: 2 },
		blobs: { count: 1, bytes: blob.byteLength, missing: [] },
		driveEncryptionKeyFingerprint: driveEncryptionKeyFingerprint({ DRIVE_ENCRYPTION_KEY: "test-key" }),
		entries: [...files].map(([path, data]) => ({ path, size: data.byteLength, sha256: sha256(data) })),
	};
	if (corrupt) manifest.entries[1].sha256 = "0".repeat(64);
	files.set("manifest.json", new TextEncoder().encode(JSON.stringify(manifest)));
	return packTarGz(files);
}

test("tar.gz round-trip keeps long paths and binary data", () => {
	const data = new Uint8Array([0, 1, 2, 250, 255]);
	const longPath = `blobs/${"a".repeat(120)}/file.bin`;
	const files = unpackTarGz(packTarGz(new Map([[longPath, data]])));
	assert.deepEqual([...files.get(longPath)], [...data]);
});

test("full backup archive parses and verifies checksums", () => {
	const archive = parseFullBackup(makeArchive());
	assert.equal(archive.manifest.blobs.count, 1);
	assert.equal(new TextDecoder().decode(archive.blobs.get("drive/u1/file-1")), "EPENC1-fake-ciphertext");
});

test("checksum mismatch is rejected", () => {
	assert.throws(() => parseFullBackup(makeArchive({ corrupt: true })), /checksum mismatch/);
});

test("corrupt gzip is rejected", () => {
	assert.throws(() => parseFullBackup(new TextEncoder().encode("not a backup")), /not a valid gzip/);
});

test("key fingerprint differs per key and never equals the key", () => {
	const a = driveEncryptionKeyFingerprint({ DRIVE_ENCRYPTION_KEY: "key-a" });
	const b = driveEncryptionKeyFingerprint({ DRIVE_ENCRYPTION_KEY: "key-b" });
	assert.notEqual(a, b);
	assert.equal(a.length, 16);
});
