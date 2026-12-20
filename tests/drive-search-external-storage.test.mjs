import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-drive-search-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		searchCore: join(root, "src/lib/drive-search/core.ts"),
		searchI18n: join(root, "src/lib/drive-search/i18n.ts"),
		externalCore: join(root, "src/lib/external-storage/core.ts"),
		externalCrypto: join(root, "src/lib/external-storage/crypto.ts"),
		externalClients: join(root, "src/lib/external-storage/clients.ts"),
		externalI18n: join(root, "src/lib/external-storage/i18n.ts"),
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
const searchCore = await import(pathToFileURL(join(dir, "searchCore.mjs")).href);
const searchI18n = await import(pathToFileURL(join(dir, "searchI18n.mjs")).href);
const externalCore = await import(pathToFileURL(join(dir, "externalCore.mjs")).href);
const externalCrypto = await import(pathToFileURL(join(dir, "externalCrypto.mjs")).href);
const externalClients = await import(pathToFileURL(join(dir, "externalClients.mjs")).href);
const externalI18n = await import(pathToFileURL(join(dir, "externalI18n.mjs")).href);

test("snippet folds diacritics but shows the original text", () => {
	const snippet = searchCore.makeSnippet("Příliš žluťoučký kůň úpěl ďábelské ódy a smlouva platí.", "prilis smlouva");
	assert.match(snippet, /Příliš/);
	assert.equal(searchCore.makeSnippet("nic tu není", "smlouva").includes("…"), false);
});

test("ranking prefers all terms and name matches", () => {
	const rows = [
		{ name: "a.pdf", textNorm: "smlouva smlouva smlouva" },
		{ name: "smlouva-2026.pdf", textNorm: "smlouva najem" },
		{ name: "b.pdf", textNorm: "uplne jiny text" },
	];
	const ranked = searchCore.rankDriveTextHits("smlouva najem", rows);
	assert.equal(ranked.length, 2);
	assert.equal(ranked[0].name, "smlouva-2026.pdf");
});

test("settings clamp and indexability", () => {
	const settings = searchCore.normalizeDriveTextSettings({ maxFileBytes: 10, sweepBatch: 9999, enabled: false });
	assert.equal(settings.enabled, false);
	assert.equal(settings.maxFileBytes, 64 * 1024);
	assert.equal(settings.sweepBatch, 200);
	assert.equal(searchCore.isIndexableDriveFile("scan.PDF", "application/octet-stream"), true);
	assert.equal(searchCore.isIndexableDriveFile("movie.mp4", "video/mp4"), false);
	assert.equal(searchCore.needsOcr("photo.jpg", "image/jpeg"), true);
});

test("mount input validation and path safety", () => {
	const mount = externalCore.validateMountInput({
		name: "NAS", kind: "s3",
		config: { endpoint: "minio.example.com:9000", bucket: "docs", prefix: "/team/" },
		secrets: { accessKeyId: "ak", secretAccessKey: "sk" },
	});
	assert.equal(mount.config.prefix, "team");
	assert.equal(mount.enabled, true);
	assert.throws(() => externalCore.validateMountInput({ name: "x", kind: "s3", config: {} }), /bucket/);
	assert.throws(() => externalCore.validateMountInput({ name: "x", kind: "webdav", config: { baseUrl: "http://dav.example.com" } }), /https/);
	assert.throws(() => externalCore.normalizeExternalPath("../etc/passwd"), /inside/);
	assert.equal(externalCore.joinExternalPath("team", "a/b.txt"), "team/a/b.txt");
});

test("endpoint policy: metadata always blocked, LAN only when admin allows", () => {
	assert.match(externalCore.ipBlockReason("169.254.169.254", true), /metadata/);
	assert.match(externalCore.ipBlockReason("192.168.1.10", false), /private/);
	assert.equal(externalCore.ipBlockReason("192.168.1.10", true), null);
	assert.equal(externalCore.ipBlockReason("8.8.8.8", false), null);
	assert.match(externalCore.hostBlockReason("metadata.google.internal", true), /metadata/);
	assert.match(externalCore.hostBlockReason("nas.local", false), /local/);
	assert.equal(externalCore.hostBlockReason("nas.local", true), null);
});

test("S3 and WebDAV listings parse into entries", () => {
	const s3 = externalCore.parseS3List(`<?xml version="1.0"?><ListBucketResult>
		<CommonPrefixes><Prefix>team/reports/</Prefix></CommonPrefixes>
		<Contents><Key>team/a.txt</Key><Size>12</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>
		<Contents><Key>team/</Key><Size>0</Size></Contents>
		<IsTruncated>false</IsTruncated></ListBucketResult>`, "team");
	assert.deepEqual(s3.entries.map((e) => [e.name, e.kind]), [["reports", "folder"], ["a.txt", "file"]]);

	const dav = externalCore.parseWebDavList(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">
		<d:response><d:href>/dav/docs/</d:href><d:propstat><d:prop><d:displayname>docs</d:displayname><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
		<d:response><d:href>/dav/docs/smlouva%20a.pdf</d:href><d:propstat><d:prop><d:displayname>smlouva a.pdf</d:displayname><d:resourcetype/><d:getcontentlength>99</d:getcontentlength><d:getcontenttype>application/pdf</d:getcontenttype></d:prop></d:propstat></d:response>
		</d:multistatus>`, "docs");
	assert.equal(dav.length, 1);
	assert.equal(dav[0].name, "smlouva a.pdf");
	assert.equal(dav[0].path, "docs/smlouva a.pdf");
	assert.equal(dav[0].size, 99);
});

test("credentials encrypt fail-closed and round-trip per mount", () => {
	assert.equal(externalCrypto.hasExternalStorageKey({}), false);
	assert.throws(() => externalCrypto.encryptMountSecrets("{}", "mnt1", {}), /never stored unencrypted/);
	const env = { EXTERNAL_STORAGE_ENCRYPTION_KEY: "x".repeat(40) };
	const stored = externalCrypto.encryptMountSecrets(JSON.stringify({ password: "tajne" }), "mnt1", env);
	assert.equal(stored.includes("tajne"), false);
	assert.deepEqual(JSON.parse(externalCrypto.decryptMountSecrets(stored, "mnt1", env)), { password: "tajne" });
	assert.throws(() => externalCrypto.decryptMountSecrets(stored, "mnt2", env));
});

test("SFTP/SMB report the missing library instead of pretending", async () => {
	const client = externalClients.externalClient("sftp", { host: "nas.example.com" }, {});
	await assert.rejects(() => client.list(""), /not available in this build/);
});

test("i18n dictionaries have EN/CS parity", () => {
	for (const table of [searchI18n.DRIVE_SEARCH_STRINGS, externalI18n.EXTERNAL_STORAGE_STRINGS]) {
		assert.deepEqual(Object.keys(table.cs).sort(), Object.keys(table.en).sort());
	}
	assert.match(externalI18n.externalStorageText("cs", "external.title"), /Externí/);
});

test("migrations, journals and backup registration cover the new tables", () => {
	const files = [
		"drizzle/migrations/0142_ep_drive_text_external_storage.sql",
		"drizzle/migrations-pg/0066_ep_drive_text_external_storage.sql",
		"drizzle/migrations-mysql/0066_ep_drive_text_external_storage.sql",
	];
	for (const file of files) {
		const sql = readFileSync(join(root, file), "utf8");
		for (const table of ["ep_drive_text_settings", "ep_drive_text_index", "ep_external_storage_settings", "ep_external_mounts"]) {
			assert.ok(sql.includes(table), `${file} missing ${table}`);
		}
		assert.match(sql, /ep_external_storage_settings \(id VARCHAR\(32\) PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0/);
	}
	assert.match(readFileSync(join(root, files[2]), "utf8"), /LONGTEXT/);
	for (const journal of ["drizzle/migrations/meta/_journal.json", "drizzle/migrations-pg/meta/_journal.json", "drizzle/migrations-mysql/meta/_journal.json"]) {
		assert.ok(readFileSync(join(root, journal), "utf8").includes("ep_drive_text_external_storage"), journal);
	}
	for (const backup of ["src/lib/backups/tables.ts", "src/lib/backups/table-groups.ts"]) {
		const source = readFileSync(join(root, backup), "utf8");
		for (const table of ["ep_drive_text_index", "ep_external_mounts"]) assert.ok(source.includes(table), `${backup} missing ${table}`);
	}
});

test("wiring: Ctrl+K, Drive listing, upload hook, sweep and assistant tool", () => {
	const read = (path) => readFileSync(join(root, path), "utf8");
	assert.match(read("src/app/api/workspace/search/route.ts"), /searchDriveContent/);
	assert.match(read("packages/plugin-app-drive/src/routes/drive/items/route.ts"), /contentSnippet/);
	assert.match(read("packages/plugin-app-drive/src/routes/drive/upload/[id]/route.ts"), /indexDriveFileById/);
	assert.match(read("src/lib/scheduled/jobs.ts"), /runDriveTextIndexSweep/);
	assert.match(read("src/lib/tools/registry.ts"), /driveSearchTools/);
	assert.match(read("src/lib/drive-search/service.ts"), /extractGuardText/);
	assert.match(read("src/lib/drive/access.ts"), /purgeDriveTextItems/);
});
