import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import test from "node:test";
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const built = await build({
	stdin: {
		contents: `
			export * from "./src/lib/drive/versions.ts";
			export * from "./src/lib/drive/labels.ts";
			export * from "./src/lib/drive/bulk-rename.ts";
			export * from "./src/lib/drive/zip.ts";
		`,
		resolveDir: root,
		sourcefile: "drive-versions-bulk-entry.ts",
	},
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	write: false,
	logLevel: "silent",
});
const lib = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`);

/** In-memory stand-in for the D1 prepare/bind/first/run/all surface the drive libs use. */
function fakeDb() {
	const versions = [];
	const adminSettings = new Map();
	const userSettings = new Map();
	const labels = [];
	const labelItems = [];
	const run = (sql, args) => {
		if (sql.startsWith("CREATE") || sql.startsWith("ALTER")) return {};
		if (sql.startsWith("INSERT INTO ep_drive_versions")) {
			const [id, item_id, sha256, object_key, size, content_type, message, created_by, created_at, name, keep_forever] = args;
			versions.push({ id, item_id, sha256, object_key, size, content_type, message, created_by, created_at, name, keep_forever });
		} else if (sql.startsWith("UPDATE ep_drive_versions SET sha256")) {
			const [sha256, object_key, size, content_type, message, created_at, id] = args;
			Object.assign(versions.find((row) => row.id === id), { sha256, object_key, size, content_type, message, created_at });
		} else if (sql.startsWith("UPDATE ep_drive_versions SET name")) {
			const [name, keep_forever, a, b] = args;
			const row = b === undefined ? versions.find((entry) => entry.id === a) : versions.find((entry) => entry.item_id === a && entry.id === b);
			Object.assign(row, { name, keep_forever });
		} else if (sql.startsWith("DELETE FROM ep_drive_versions")) {
			const index = versions.findIndex((row) => row.id === args[0]);
			if (index >= 0) versions.splice(index, 1);
		} else if (sql.startsWith("INSERT INTO ep_drive_version_settings")) {
			adminSettings.set("default", { max_versions: args[0], max_age_days: args[1] });
		} else if (sql.startsWith("UPDATE ep_drive_version_settings")) {
			adminSettings.set("default", { max_versions: args[0], max_age_days: args[1] });
		} else if (sql.startsWith("INSERT INTO ep_drive_version_user_settings")) {
			userSettings.set(args[0], { max_versions: args[1] });
		} else if (sql.startsWith("UPDATE ep_drive_version_user_settings")) {
			userSettings.set(args[2], { max_versions: args[0] });
		} else if (sql.startsWith("INSERT INTO ep_drive_labels")) {
			const [id, owner_id, name, color, created_at] = args;
			labels.push({ id, owner_id, name, color, created_at });
		} else if (sql.startsWith("UPDATE ep_drive_labels")) {
			const [name, color, id, owner_id] = args;
			Object.assign(labels.find((row) => row.id === id && row.owner_id === owner_id), { name, color });
		} else if (sql.startsWith("DELETE FROM ep_drive_label_items WHERE label_id = ? AND")) {
			const index = labelItems.findIndex((row) => row.label_id === args[0] && row.item_id === args[1]);
			if (index >= 0) labelItems.splice(index, 1);
		} else if (sql.startsWith("DELETE FROM ep_drive_label_items")) {
			for (let i = labelItems.length - 1; i >= 0; i -= 1) if (labelItems[i].label_id === args[0]) labelItems.splice(i, 1);
		} else if (sql.startsWith("DELETE FROM ep_drive_labels")) {
			const index = labels.findIndex((row) => row.id === args[0] && row.owner_id === args[1]);
			if (index >= 0) labels.splice(index, 1);
		} else if (sql.startsWith("INSERT INTO ep_drive_label_items")) {
			labelItems.push({ label_id: args[0], item_id: args[1], created_at: args[2] });
		} else {
			throw new Error(`fakeDb run: unhandled SQL: ${sql}`);
		}
		return {};
	};
	const first = (sql, args) => {
		if (sql.includes("FROM ep_drive_version_settings")) {
			const row = adminSettings.get("default");
			return row ? { id: "default", ...row } : null;
		}
		if (sql.includes("FROM ep_drive_version_user_settings")) {
			const row = userSettings.get(args[0]);
			return row ? { user_id: args[0], ...row } : null;
		}
		if (sql.includes("COUNT(*)")) return { total: versions.filter((row) => row.item_id === args[0]).length };
		if (sql.includes("FROM ep_drive_versions WHERE object_key")) return versions.find((row) => row.object_key === args[0]) ?? null;
		if (sql.includes("FROM ep_drive_versions WHERE item_id = ? AND id")) {
			return versions.find((row) => row.item_id === args[0] && row.id === args[1]) ?? null;
		}
		if (sql.includes("FROM ep_drive_versions")) {
			return versions.filter((row) => row.item_id === args[0]).sort((a, b) => b.created_at - a.created_at)[0] ?? null;
		}
		if (sql.includes("FROM ep_drive_labels")) {
			return labels.find((row) => row.id === args[0] && row.owner_id === args[1]) ?? null;
		}
		if (sql.includes("FROM ep_drive_label_items")) {
			return labelItems.find((row) => row.label_id === args[0] && row.item_id === args[1]) ?? null;
		}
		throw new Error(`fakeDb first: unhandled SQL: ${sql}`);
	};
	const all = (sql, args) => {
		if (sql.includes("FROM ep_drive_versions")) {
			const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? Infinity);
			return {
				results: versions.filter((row) => row.item_id === args[0])
					.sort((a, b) => b.created_at - a.created_at).slice(0, limit),
			};
		}
		if (sql.includes("FROM ep_drive_labels l")) {
			return {
				results: labels.filter((row) => row.owner_id === args[0]).map((row) => ({
					...row,
					item_count: labelItems.filter((entry) => entry.label_id === row.id).length,
				})),
			};
		}
		if (sql.includes("FROM ep_drive_label_items i")) {
			const [ownerId, ...itemIds] = args;
			return {
				results: labelItems
					.filter((entry) => itemIds.includes(entry.item_id))
					.flatMap((entry) => {
						const label = labels.find((row) => row.id === entry.label_id && row.owner_id === ownerId);
						return label ? [{ item_id: entry.item_id, id: label.id, name: label.name, color: label.color }] : [];
					}),
			};
		}
		throw new Error(`fakeDb all: unhandled SQL: ${sql}`);
	};
	return {
		versions, labels, labelItems,
		prepare(sql) {
			return {
				bind(...args) {
					return {
						run: async () => run(sql, args),
						first: async () => first(sql, args),
						all: async () => all(sql, args),
					};
				},
				run: async () => run(sql, []),
				first: async () => first(sql, []),
			};
		},
	};
}

const fakeBucket = () => {
	const store = new Map();
	return {
		store,
		async head(key) { return store.has(key) ? { size: store.get(key).byteLength } : null; },
		async get(key) {
			if (!store.has(key)) return null;
			const bytes = store.get(key);
			return { size: bytes.byteLength, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
		},
		async put(key, bytes) { store.set(key, bytes); },
		async delete(key) { store.delete(key); },
	};
};

const save = (db, bucket, itemId, text, extra = {}) => lib.recordDriveVersion(db, bucket, {
	itemId,
	bytes: new TextEncoder().encode(text),
	contentType: "application/octet-stream",
	createdBy: "owner-1",
	ownerId: "owner-1",
	message: "Uploaded",
	...extra,
});

test("versions: naming identical content labels the newest version instead of duplicating it", async () => {
	const db = fakeDb(); const bucket = fakeBucket();
	const first = await save(db, bucket, "file-1", "same bytes");
	const named = await save(db, bucket, "file-1", "same bytes", { name: "Milestone", message: "Named version" });
	assert.equal(named.id, first.id);
	assert.equal(named.name, "Milestone");
	assert.equal(named.keepForever, true);
	assert.equal(db.versions.length, 1);
	const renamed = await lib.updateDriveVersion(db, "file-1", first.id, { name: null });
	assert.equal(renamed.name, null);
	assert.equal(renamed.keepForever, false);
});

test("versions: admin cap prunes oldest ordinary versions, named ones survive, user can only lower", async () => {
	const db = fakeDb(); const bucket = fakeBucket();
	await lib.saveAdminDriveVersionSettings(db, { maxVersions: 3, maxAgeDays: 0, updatedBy: "admin" });
	await save(db, bucket, "file-1", "v1");
	await save(db, bucket, "file-1", "v2", { name: "Keep me" });
	for (const text of ["v3", "v4", "v5", "v6"]) await save(db, bucket, "file-1", text);
	const listed = await lib.listDriveVersions(db, "file-1");
	// 3 ordinary (newest + 2) plus the named one on top.
	assert.equal(listed.length, 4);
	assert.ok(listed.some((version) => version.name === "Keep me"));
	assert.equal(listed[0].versionNumber, 4);

	const settings = await lib.saveUserDriveVersionSettings(db, "owner-1", 100);
	assert.equal(settings.effectiveMaxVersions, 3, "user limit cannot raise the admin cap");
	const lowered = await lib.saveUserDriveVersionSettings(db, "owner-1", 1);
	assert.equal(lowered.effectiveMaxVersions, 1);
	await save(db, bucket, "file-1", "v7");
	const after = await lib.listDriveVersions(db, "file-1");
	assert.equal(after.length, 2, "newest + named");
	assert.ok(after.some((version) => version.name === "Keep me"));
});

test("versions: deleting a version keeps a blob another file still references", async () => {
	const db = fakeDb(); const bucket = fakeBucket();
	const a = await save(db, bucket, "file-a", "shared content");
	const b = await save(db, bucket, "file-b", "shared content");
	assert.equal(a.objectKey, b.objectKey);
	assert.equal(await lib.deleteDriveVersion(db, bucket, "file-a", a.id), true);
	assert.ok(bucket.store.has(a.objectKey), "blob survives while file-b references it");
	assert.equal(await lib.deleteDriveVersion(db, bucket, "file-b", b.id), true);
	assert.ok(!bucket.store.has(a.objectKey), "blob goes with the last reference");
	assert.equal(await lib.deleteDriveVersion(db, bucket, "file-b", b.id), false);
});

test("versions: age cap prunes old unnamed versions but never the newest", async () => {
	const db = fakeDb(); const bucket = fakeBucket();
	await lib.saveAdminDriveVersionSettings(db, { maxVersions: 0, maxAgeDays: 30, updatedBy: "admin" });
	await save(db, bucket, "file-1", "old");
	db.versions[0].created_at = Date.now() - 60 * 86_400_000;
	await save(db, bucket, "file-1", "new");
	const listed = await lib.listDriveVersions(db, "file-1");
	assert.equal(listed.length, 1);
});

test("labels: create, duplicate guard, attach, list per item, delete", async () => {
	const db = fakeDb();
	const created = await lib.createDriveLabel(db, "user-1", "Invoices", "blue");
	assert.equal(created.name, "Invoices");
	assert.equal(await lib.createDriveLabel(db, "user-1", "invoices", "red"), "duplicate");
	assert.equal(await lib.ownsDriveLabel(db, "user-2", created.id), false);
	await lib.setDriveLabelOnItem(db, created.id, "item-1", true);
	await lib.setDriveLabelOnItem(db, created.id, "item-1", true);
	const byItem = await lib.driveLabelsForItems(db, "user-1", ["item-1", "item-2"]);
	assert.deepEqual(byItem.get("item-1").map((label) => label.name), ["Invoices"]);
	assert.equal(byItem.has("item-2"), false);
	const listed = await lib.listDriveLabels(db, "user-1");
	assert.equal(listed[0].itemCount, 1);
	await lib.setDriveLabelOnItem(db, created.id, "item-1", false);
	assert.equal((await lib.listDriveLabels(db, "user-1"))[0].itemCount, 0);
	assert.equal(await lib.deleteDriveLabel(db, "user-1", created.id), true);
	assert.equal((await lib.listDriveLabels(db, "user-1")).length, 0);
});

test("bulk rename: pattern numbering, extension handling, find/replace, collisions", () => {
	const items = [
		{ id: "1", name: "IMG_0001.jpg", kind: "file" },
		{ id: "2", name: "IMG_0002.jpg", kind: "file" },
		{ id: "3", name: "Notes", kind: "folder" },
	];
	const patterned = lib.planBulkRename(items, { mode: "pattern", pattern: "Foto {n:03}", startAt: 7 });
	assert.deepEqual(patterned.map((entry) => entry.to), ["Foto 007.jpg", "Foto 008.jpg", "Foto 009"]);
	const withExt = lib.planBulkRename(items.slice(0, 1), { mode: "pattern", pattern: "{name}-edit{ext}" });
	assert.equal(withExt[0].to, "IMG_0001-edit.jpg");
	const replaced = lib.planBulkRename(items, { mode: "replace", find: "IMG_", replace: "Photo " });
	assert.deepEqual(replaced.map((entry) => entry.to), ["Photo 0001.jpg", "Photo 0002.jpg", null]);
	assert.equal(replaced[2].error, "unchanged");
	const regex = lib.planBulkRename(items.slice(0, 1), { mode: "replace", find: "\\d+", replace: "X", regex: true });
	assert.equal(regex[0].to, "IMG_X.jpg");
	const colliding = lib.planBulkRename(items.slice(0, 2), { mode: "pattern", pattern: "same" });
	assert.ok(colliding.every((entry) => entry.error === "name_collision" && entry.to === null));
	assert.equal(lib.validateBulkRenameSpec({ mode: "replace", find: "(", replace: "", regex: true }), null);
	assert.equal(lib.validateBulkRenameSpec({ mode: "pattern", pattern: "" }), null);
});

test("zip: entries round-trip through the central directory, duplicates disambiguated", () => {
	const zip = lib.buildZip([
		{ path: "folder/a.txt", bytes: new TextEncoder().encode("hello ".repeat(100)) },
		{ path: "folder/a.txt", bytes: new TextEncoder().encode("second") },
		{ path: "b.bin", bytes: new Uint8Array([1, 2, 3]) },
	]);
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	// End of central directory is the last 22 bytes.
	const end = zip.byteLength - 22;
	assert.equal(view.getUint32(end, true), 0x06054b50);
	assert.equal(view.getUint16(end + 10, true), 3);
	let offset = view.getUint32(end + 16, true);
	const names = [];
	for (let i = 0; i < 3; i += 1) {
		assert.equal(view.getUint32(offset, true), 0x02014b50);
		const nameLength = view.getUint16(offset + 28, true);
		const name = new TextDecoder().decode(zip.subarray(offset + 46, offset + 46 + nameLength));
		names.push(name);
		const method = view.getUint16(offset + 10, true);
		const compressedSize = view.getUint32(offset + 20, true);
		const localOffset = view.getUint32(offset + 42, true);
		const localNameLength = view.getUint16(localOffset + 26, true);
		const payload = zip.subarray(localOffset + 30 + localNameLength, localOffset + 30 + localNameLength + compressedSize);
		const plain = method === 8 ? inflateRawSync(payload) : payload;
		if (name === "folder/a.txt") assert.equal(new TextDecoder().decode(plain), "hello ".repeat(100));
		if (name === "folder/a (2).txt") assert.equal(new TextDecoder().decode(plain), "second");
		offset += 46 + nameLength;
	}
	assert.deepEqual(names, ["folder/a.txt", "folder/a (2).txt", "b.bin"]);
	assert.equal(lib.crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("QA-C: zip dedupe does not shadow a real ' (2)' name; bulk rename collisions are per-folder", () => {
	assert.deepEqual(
		lib.dedupeZipPaths(["a.txt", "a.txt", "a (2).txt"]),
		["a.txt", "a (3).txt", "a (2).txt"],
	);
	const acrossFolders = lib.planBulkRename(
		[
			{ id: "1", name: "x1.txt", kind: "file", group: "folder-a" },
			{ id: "2", name: "x2.txt", kind: "file", group: "folder-b" },
		],
		{ mode: "replace", find: "x1", replace: "same" },
	);
	// Second item is unchanged here; use pattern without sequence instead:
	const patterned = lib.planBulkRename(
		[
			{ id: "1", name: "x1.txt", kind: "file", group: "folder-a" },
			{ id: "2", name: "x2.txt", kind: "file", group: "folder-b" },
		],
		{ mode: "pattern", pattern: "same" },
	);
	assert.deepEqual(patterned.map((entry) => entry.to), ["same.txt", "same.txt"], "same target in different folders is fine");
	assert.ok(acrossFolders[0].to === "same.txt");
});
