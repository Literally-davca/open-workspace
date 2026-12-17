import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const built = await build({
	stdin: {
		contents: `
			export * from "./src/lib/drive/versions.ts";
			export * from "./src/lib/drive/shared-drives.ts";
			export * from "./src/lib/drive/shared-backup.ts";
			export * from "./src/lib/drive/zip.ts";
		`,
		resolveDir: root,
		sourcefile: "shared-drive-entry.ts",
	},
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	write: false,
	logLevel: "silent",
});
const lib = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`);

const drive = {
	id: "shd_team", name: "Team", description: null, quotaBytes: null,
	createdBy: "creator", createdAt: 1,
	members: [
		{ userId: "creator", role: "manager", addedAt: 1 },
		{ userId: "mgr", role: "manager", addedAt: 1 },
		{ userId: "ed", role: "editor", addedAt: 1 },
		{ userId: "view", role: "viewer", addedAt: 1 },
	],
};

test("shared-drive version permissions follow the drive role", () => {
	assert.deepEqual(lib.sharedDriveVersionPermissions("viewer"), { canRead: true, canEdit: false, canDelete: false });
	assert.deepEqual(lib.sharedDriveVersionPermissions("editor"), { canRead: true, canEdit: true, canDelete: false });
	assert.deepEqual(lib.sharedDriveVersionPermissions("manager"), { canRead: true, canEdit: true, canDelete: true });
	assert.deepEqual(lib.sharedDriveVersionPermissions(null), { canRead: false, canEdit: false, canDelete: false });
	assert.equal(lib.sharedDriveRoleFor(drive, "ed"), "editor");
	assert.equal(lib.sharedDriveRoleFor(drive, "outsider"), null);
	// Backup: every member (viewer reads the whole drive) + primary admin export;
	// only a manager (or primary admin) restores into an existing drive.
	assert.equal(lib.canExportSharedDrive(drive, "view", false), true);
	assert.equal(lib.canExportSharedDrive(drive, "outsider", false), false);
	assert.equal(lib.canExportSharedDrive(drive, "outsider", true), true);
	assert.equal(lib.canImportIntoSharedDrive(drive, "ed", false), false);
	assert.equal(lib.canImportIntoSharedDrive(drive, "mgr", false), true);
	assert.equal(lib.canImportIntoSharedDrive(drive, "outsider", true), true);
});

/** Minimal D1 stand-in covering versions + the shared-drive ancestry lookup. */
function fakeDb() {
	const versions = [];
	const userSettings = new Map();
	const items = new Map([
		["shd_team", { parent_id: null }],
		["folder1", { parent_id: "shd_team" }],
		["shared-file", { parent_id: "folder1" }],
		["personal-file", { parent_id: null }],
	]);
	const run = (sql, args) => {
		if (sql.startsWith("CREATE") || sql.startsWith("ALTER")) return {};
		if (sql.startsWith("INSERT INTO ep_drive_versions")) {
			const [id, item_id, sha256, object_key, size, content_type, message, created_by, created_at, name, keep_forever] = args;
			versions.push({ id, item_id, sha256, object_key, size, content_type, message, created_by, created_at, name, keep_forever });
		} else if (sql.startsWith("DELETE FROM ep_drive_versions")) {
			const index = versions.findIndex((row) => row.id === args[0]);
			if (index >= 0) versions.splice(index, 1);
		} else if (sql.startsWith("INSERT INTO ep_drive_version_user_settings")) {
			userSettings.set(args[0], { max_versions: args[1] });
		} else if (sql.startsWith("UPDATE ep_drive_version_user_settings")) {
			userSettings.set(args[2], { max_versions: args[0] });
		} else if (sql.startsWith("UPDATE ep_drive_versions SET name")) {
			const row = versions.find((entry) => entry.id === args[2]);
			if (row) Object.assign(row, { name: args[0], keep_forever: args[1] });
		} else {
			throw new Error(`fakeDb run: unhandled SQL: ${sql}`);
		}
		return {};
	};
	const first = (sql, args) => {
		if (sql.includes("FROM ep_shared_drives")) return args[0] === "shd_team" ? { id: "shd_team" } : null;
		if (sql.includes("FROM drive_items")) return items.get(args[0]) ?? null;
		if (sql.includes("ep_drive_version_user_settings")) return userSettings.get(args[0]) ?? null;
		if (sql.includes("ep_drive_version_settings")) return null;
		if (sql.includes("COUNT(*)")) return { total: versions.filter((row) => row.item_id === args[0]).length };
		if (sql.includes("FROM ep_drive_versions WHERE object_key")) return versions.find((row) => row.object_key === args[0]) ?? null;
		if (sql.includes("FROM ep_drive_versions")) {
			const rows = versions.filter((row) => row.item_id === args[0]).sort((a, b) => b.created_at - a.created_at);
			return rows[0] ?? null;
		}
		throw new Error(`fakeDb first: unhandled SQL: ${sql}`);
	};
	const all = (sql, args) => ({
		results: versions.filter((row) => row.item_id === args[0]).sort((a, b) => b.created_at - a.created_at),
	});
	return {
		versions,
		prepare(sql) {
			return {
				bind: (...args) => ({
					run: async () => run(sql, args),
					first: async () => first(sql, args),
					all: async () => all(sql, args),
				}),
				run: async () => run(sql, []),
				first: async () => first(sql, []),
				all: async () => all(sql, []),
			};
		},
	};
}

function fakeBucket() {
	const objects = new Map();
	return {
		objects,
		head: async (key) => (objects.has(key) ? { size: objects.get(key).byteLength } : null),
		get: async (key) => (objects.has(key) ? { size: objects.get(key).byteLength, arrayBuffer: async () => objects.get(key).buffer } : null),
		put: async (key, bytes) => { objects.set(key, new Uint8Array(bytes)); },
		delete: async (key) => { objects.delete(key); },
	};
}

test("shared-drive files version like personal ones, pruned by the admin cap only", async () => {
	const db = fakeDb();
	const bucket = fakeBucket();
	// The drive creator's personal cap of 1 must not shrink shared history.
	await lib.saveUserDriveVersionSettings(db, "creator", 1);
	assert.equal(await lib.isSharedDriveItem(db, "shared-file"), true);
	assert.equal(await lib.isSharedDriveItem(db, "personal-file"), false);
	for (const [index, text] of ["one", "two", "three"].entries()) {
		await lib.recordDriveVersion(db, bucket, {
			itemId: "shared-file", bytes: new TextEncoder().encode(text), contentType: "text/plain",
			createdBy: "ed", ownerId: "creator", message: `save ${index}`,
		});
		// Distinct created_at so ordering/pruning see separate versions.
		db.versions[db.versions.length - 1].created_at += index * 1000;
	}
	const shared = await lib.listDriveVersions(db, "shared-file");
	assert.equal(shared.length, 3);
	assert.equal(shared[0].createdBy, "ed");

	// The same cap does prune the creator's personal file.
	for (const [index, text] of ["a", "b", "c"].entries()) {
		await lib.recordDriveVersion(db, bucket, {
			itemId: "personal-file", bytes: new TextEncoder().encode(text), contentType: "text/plain",
			createdBy: "creator", ownerId: "creator", message: `save ${index}`,
		});
		const row = db.versions[db.versions.length - 1];
		if (row) row.created_at += index * 1000;
	}
	assert.ok((await lib.listDriveVersions(db, "personal-file")).length < 3);
});

test("backup plan keeps structure, hides trashed subtrees and enforces limits", () => {
	const row = (id, kind, name, parentId, extra = {}) => ({
		id, kind, name, parentId, size: 10, trashedAt: null, uploadId: null, ...extra,
	});
	const descendants = [
		row("f1", "folder", "Docs", "shd_team"),
		row("a", "file", "a.txt", "f1"),
		row("b", "file", "b.txt", "shd_team"),
		row("empty", "folder", "Empty", "shd_team"),
		row("trash", "folder", "Old", "shd_team", { trashedAt: new Date() }),
		row("c", "file", "c.txt", "trash"),
		row("up", "file", "pending.bin", "shd_team", { uploadId: "u1" }),
	];
	const plan = lib.planSharedDriveBackup("shd_team", descendants);
	assert.deepEqual(plan.files.map((f) => f.path).sort(), ["Docs/a.txt", "b.txt"]);
	assert.deepEqual(plan.folders.map((f) => f.path), ["Docs/", "Empty/", "Old/"].filter((p) => p !== "Old/"));
	assert.equal(plan.skipped.length, 1);
	assert.match(plan.skipped[0], /pending\.bin/);
	assert.throws(
		() => lib.planSharedDriveBackup("shd_team", descendants, { maxFiles: 1 }),
		(error) => error.code === "too_many_files" && /backup limit of 1 files/.test(error.message),
	);
	assert.throws(
		() => lib.planSharedDriveBackup("shd_team", descendants, { maxBytes: 15 }),
		(error) => error.code === "too_large",
	);
});

test("backup zip round-trips files, empty folders and the manifest", () => {
	const manifest = {
		kind: "open-workspace-shared-drive-backup", version: 1, driveId: "shd_team", driveName: "Team",
		exportedAt: "2026-12-17T00:00:00.000Z", exportedBy: "mgr", files: 2, folders: 2, totalBytes: 11, skipped: [],
	};
	const zip = lib.buildZip([
		{ path: lib.SHARED_DRIVE_BACKUP_MANIFEST, bytes: new TextEncoder().encode(JSON.stringify(manifest)) },
		{ path: "Docs/", bytes: new Uint8Array(0) },
		{ path: "Docs/a.txt", bytes: new TextEncoder().encode("hello") },
		{ path: "Empty/", bytes: new Uint8Array(0) },
		{ path: "b.txt", bytes: new TextEncoder().encode("world!") },
	]);
	const parsed = lib.parseSharedDriveBackup(zip);
	assert.equal(parsed.manifest.driveName, "Team");
	assert.deepEqual(parsed.files.map((f) => f.path), ["Docs/a.txt", "b.txt"]);
	assert.equal(new TextDecoder().decode(parsed.files[0].bytes), "hello");
	assert.deepEqual(parsed.folders, ["Docs", "Empty"]);
	assert.equal(parsed.totalBytes, 11);

	// Re-zipped inside a wrapping folder: the wrapper is packaging, not content.
	const wrapped = lib.buildZip([
		{ path: `Team-backup/${lib.SHARED_DRIVE_BACKUP_MANIFEST}`, bytes: new TextEncoder().encode(JSON.stringify(manifest)) },
		{ path: "Team-backup/Docs/a.txt", bytes: new TextEncoder().encode("hello") },
	]);
	assert.deepEqual(lib.parseSharedDriveBackup(wrapped).files.map((f) => f.path), ["Docs/a.txt"]);
});

test("backup reader rejects zip-slip, duplicates, symlinks and limit breaches", () => {
	const entry = (path, text = "x") => ({ path, bytes: new TextEncoder().encode(text) });
	for (const evil of ["../evil.txt", "a/../../evil.txt", "/abs.txt", "C:/evil.txt", "a\\evil.txt", "./evil.txt"]) {
		assert.equal(lib.sanitizeBackupPath(evil), null, evil);
	}
	// Paths the zip writer itself preserves must be rejected by the reader.
	for (const evil of ["../evil.txt", "a/../../evil.txt", "./evil.txt", "C:/evil.txt"]) {
		assert.throws(
			() => lib.parseSharedDriveBackup(lib.buildZip([entry(evil)])),
			(error) => error.code === "unsafe_path",
			evil,
		);
	}
	assert.equal(lib.sanitizeBackupPath("a/b c.txt"), "a/b c.txt");
	assert.equal(lib.sanitizeBackupPath("a/b/"), "a/b/");
	// Duplicate paths (the writer dedupes, so patch the second name in place).
	const dup = lib.buildZip([entry("a.txt"), entry("b.txt")]);
	for (let i = 0; i + 5 <= dup.byteLength; i += 1) {
		if (new TextDecoder().decode(dup.subarray(i, i + 5)) === "b.txt") dup[i] = "a".charCodeAt(0);
	}
	assert.throws(() => lib.parseSharedDriveBackup(dup), (error) => error.code === "duplicate_path");
	// Symlink: patch the central-directory external attrs to a unix symlink.
	const zip = lib.buildZip([entry("link.txt", "/etc/passwd")]);
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	for (let i = 0; i + 46 <= zip.byteLength; i += 1) {
		if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 38, (0o120777 << 16) >>> 0, true);
	}
	assert.throws(() => lib.parseSharedDriveBackup(zip), (error) => error.code === "unsafe_path");
	assert.throws(
		() => lib.parseSharedDriveBackup(lib.buildZip([entry("a.txt"), entry("b.txt")]), { maxFiles: 1 }),
		(error) => error.code === "too_many_files",
	);
	assert.throws(
		() => lib.parseSharedDriveBackup(lib.buildZip([entry("a.txt", "0123456789")]), { maxBytes: 5 }),
		(error) => error.code === "too_large",
	);
	assert.throws(
		() => lib.parseSharedDriveBackup(new TextEncoder().encode("not a zip at all........")),
		(error) => error.code === "invalid_archive",
	);
	// Corrupted payload fails the CRC integrity check.
	const corrupt = lib.buildZip([entry("a.txt", "hello world hello")]);
	corrupt[40] ^= 0xff;
	assert.throws(() => lib.parseSharedDriveBackup(corrupt), (error) => error.code === "invalid_archive");
});

test("routes wire the permissions, audit log and WebDAV shared access", () => {
	const versionsRoute = readFileSync(join(root, "src/app/api/drive/items/[id]/versions/route.ts"), "utf8");
	assert.match(versionsRoute, /sharedDriveVersionPermissions/);
	assert.match(versionsRoute, /Only the owner or the shared drive manager can delete versions/);
	const backupRoute = readFileSync(join(root, "src/app/api/drive/shared-drives/[id]/backup/route.ts"), "utf8");
	assert.match(backupRoute, /canExportSharedDrive/);
	assert.match(backupRoute, /canImportIntoSharedDrive/);
	assert.match(backupRoute, /drive\.shared_backup_exported/);
	assert.match(backupRoute, /drive\.shared_backup_imported/);
	const webdav = readFileSync(join(root, "src/lib/drive/webdav.ts"), "utf8");
	assert.match(webdav, /listSharedDrivesForUser/);
	assert.match(webdav, /sharedReadOnly/);
	const publicRoute = readFileSync(join(root, "packages/plugin-app-drive/src/routes/drive/public/[token]/route.ts"), "utf8");
	assert.match(publicRoute, /recordDriveVersion/);
});
