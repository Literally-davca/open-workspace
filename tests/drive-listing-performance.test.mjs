import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const INDEXES = [
	"drive_items_parent_idx",
	"drive_items_owner_updated_idx",
	"drive_shares_user_created_idx",
	"ep_drive_stars_user_created_idx",
];

test("drive listing indexes exist in every dialect migration and bundle", () => {
	for (const path of [
		"drizzle/migrations/0136_ep_drive_listing_indexes.sql",
		"drizzle/migrations-pg/0060_ep_drive_listing_indexes.sql",
		"drizzle/migrations-mysql/0060_ep_drive_listing_indexes.sql",
		"src/lib/migrations/bundle.json",
		"src/lib/migrations/bundle-postgres.json",
		"src/lib/migrations/bundle-mysql.json",
	]) {
		const content = readFileSync(join(root, path), "utf8");
		for (const index of INDEXES) assert.ok(content.includes(index), `${path} is missing ${index}`);
	}
});

test("folder, recent, trash and shared listings use the new indexes instead of scans/sorts", () => {
	const db = new Database(":memory:");
	db.exec(`
		CREATE TABLE drive_items (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, parent_id TEXT, kind TEXT NOT NULL,
			name TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, content_type TEXT NOT NULL DEFAULT 'x',
			upload_id TEXT, link_token TEXT, trashed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
		CREATE INDEX drive_items_owner_parent_idx ON drive_items (owner_id, parent_id);
		CREATE TABLE drive_shares (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, created_at INTEGER NOT NULL);
		CREATE INDEX drive_shares_user_idx ON drive_shares (user_id);
		CREATE TABLE ep_drive_stars (user_id TEXT NOT NULL, item_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, item_id));
	`);
	const insert = db.prepare("INSERT INTO drive_items VALUES (?, ?, ?, 'file', ?, 1, 'application/pdf', NULL, NULL, ?, 1, ?)");
	db.exec("BEGIN");
	for (let i = 0; i < 3000; i++) insert.run(`f${i}`, i % 3 ? "me" : "other", i % 10 ? "folder1" : null, `doc-${i}.pdf`, i % 17 ? null : 100 + i, 1000 + i);
	db.exec("COMMIT");
	db.prepare("INSERT INTO drive_shares VALUES ('s1', 'f1', 'me', 'view', 5)").run();

	const migration = readFileSync(join(root, "drizzle/migrations/0136_ep_drive_listing_indexes.sql"), "utf8");
	db.exec(migration.replaceAll("--> statement-breakpoint", ""));

	const plan = (sql, ...args) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((row) => row.detail).join(" | ");
	const folder = plan("SELECT id FROM drive_items WHERE parent_id = ? AND trashed_at IS NULL AND upload_id IS NULL ORDER BY updated_at DESC LIMIT 1001", "folder1");
	assert.match(folder, /drive_items_parent_idx/);
	assert.doesNotMatch(folder, /SCAN drive_items(?! USING)/);
	const recent = plan("SELECT id FROM drive_items WHERE owner_id = 'me' AND kind = 'file' AND trashed_at IS NULL AND upload_id IS NULL ORDER BY updated_at DESC LIMIT 101");
	assert.match(recent, /drive_items_owner_updated_idx/);
	assert.doesNotMatch(recent, /TEMP B-TREE/);
	const trash = plan("SELECT id FROM drive_items WHERE owner_id = 'me' AND trashed_at IS NOT NULL ORDER BY trashed_at DESC LIMIT 1001");
	assert.match(trash, /drive_items_owner_updated_idx/);
	assert.doesNotMatch(trash, /TEMP B-TREE/);
	const shared = plan("SELECT i.id FROM drive_shares s JOIN drive_items i ON i.id = s.item_id WHERE s.user_id = 'me' AND i.trashed_at IS NULL ORDER BY s.created_at DESC LIMIT 1001");
	assert.match(shared, /drive_shares_user_created_idx/);
	assert.doesNotMatch(shared, /TEMP B-TREE/);
	const starred = plan("SELECT item_id FROM ep_drive_stars WHERE user_id = 'me' ORDER BY created_at DESC LIMIT 201");
	assert.match(starred, /ep_drive_stars_user_created_idx/);
});
