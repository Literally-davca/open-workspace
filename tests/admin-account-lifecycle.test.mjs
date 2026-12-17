import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bundleDirectory = mkdtempSync(join(root, "node_modules", "mailflare-account-lifecycle-bundle-"));
after(() => rmSync(bundleDirectory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
			export { deleteAccounts, restoreAccount, purgeAccountNow, runAccountRetention } from "./src/lib/accounts/deletion.ts";
			export { ACCOUNT_RESTORE_DAYS, getAccountPurgeCutoff } from "./src/lib/accounts/deletion-utils.ts";
			export { createUserAccountSchema } from "./src/lib/validators.ts";
			export { createAccountResponse } from "./src/app/api/accounts/create.ts";
		`,
		resolveDir: root,
		sourcefile: "account-lifecycle-test-entry.ts",
	},
	outfile: join(bundleDirectory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	tsconfig: join(root, "tsconfig.json"),
	packages: "external",
	alias: {
		"next/headers": "next/headers.js",
		"next/server": "next/server.js",
		"cloudflare:workers": "./server/runtime/cloudflare-workers.ts",
	},
	logLevel: "silent",
});
const {
	SqliteDatabase, applyMigrations, deleteAccounts, restoreAccount, purgeAccountNow, runAccountRetention,
	ACCOUNT_RESTORE_DAYS, getAccountPurgeCutoff, createUserAccountSchema, createAccountResponse,
} = await import(pathToFileURL(join(bundleDirectory, "entry.mjs")).href);

const DAY = 24 * 60 * 60_000;
const primary = { id: "admin-1", email: "admin@example.com", name: "Admin", role: "admin", isPrimaryAdmin: true, canManageUsers: true, disabled: false, deletedAt: null };
const manager = { id: "admin-2", email: "manager@example.com", name: "Manager", role: "admin", isPrimaryAdmin: false, canManageUsers: true, disabled: false, deletedAt: null };
const plainUser = { id: "user-9", email: "plain@example.com", name: "Plain", role: "user", isPrimaryAdmin: false, canManageUsers: false, disabled: false, deletedAt: null };

async function setup(t) {
	const directory = mkdtempSync(join(tmpdir(), "mailflare-lifecycle-"));
	const database = new SqliteDatabase(join(directory, "mailflare.sqlite"));
	t.after(() => {
		database.db.close();
		rmSync(directory, { recursive: true, force: true });
	});
	await applyMigrations(database, join(root, "drizzle", "migrations"));
	database.db.exec(`
		INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, can_manage_users, created_at) VALUES
			('admin-1', 'admin@example.com', 'hash', 'Admin', 'admin', 1, 1, 1),
			('admin-2', 'manager@example.com', 'hash', 'Manager', 'admin', 0, 1, 1),
			('user-1', 'source@example.com', 'hash', 'Source User', 'user', 0, 0, 1),
			('user-2', 'target@example.com', 'hash', 'Target User', 'user', 0, 0, 1);
		INSERT INTO domains (id, user_id, hostname, zone_id, status, receiving_provider, created_at) VALUES ('domain-1', 'admin-1', 'example.com', 'external-account', 'active', 'none', 1);
		INSERT INTO mailboxes (id, user_id, domain_id, local_part, created_at) VALUES
			('mbx-1', 'user-1', 'domain-1', 'source', 1),
			('mbx-2', 'user-2', 'domain-1', 'target', 1);
		INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES ('sess-1', 'user-1', 'tok', 9999999999, 1);
	`);
	const env = { DB: database, BUCKET: { get: async () => null, delete: async () => {}, put: async () => {} } };
	const one = (sql, ...binds) => database.db.prepare(sql).bind(...binds).get();
	const all = (sql, ...binds) => database.db.prepare(sql).bind(...binds).all();
	return { database, env, one, all };
}

function seedSourceData(database) {
	database.db.exec(`
		INSERT INTO drive_items (id, owner_id, parent_id, kind, name, size, created_at, updated_at) VALUES
			('file-1', 'user-1', NULL, 'file', 'report.txt', 10, 1, 1),
			('file-2', 'user-2', NULL, 'file', 'own.txt', 10, 1, 1);
		INSERT INTO calendar_events (id, user_id, title, attendees, starts_at, ends_at, time_zone, created_at, updated_at)
			VALUES ('evt-1', 'user-1', 'Standup', '[]', 1, 2, 'Europe/Prague', 1, 1);
		INSERT INTO contacts (id, user_id, email, display_name, created_at) VALUES
			('c-1', 'user-1', 'friend@example.net', 'Friend', 1),
			('c-2', 'user-1', 'shared@example.net', 'Shared (source)', 1),
			('c-3', 'user-2', 'shared@example.net', 'Shared (target)', 1);
		INSERT INTO ep_tasks (id, user_id, list_name, title, created_at, updated_at) VALUES ('task-1', 'user-1', 'Work', 'Do it', 1, 1);
		INSERT INTO ep_task_lists (id, user_id, name, created_at) VALUES
			('list-1', 'user-1', 'Work', 1),
			('list-2', 'user-2', 'Work', 1);
		INSERT INTO ep_keep_notes (id, user_id, title, created_at, updated_at) VALUES ('note-1', 'user-1', 'Idea', 1, 1);
		INSERT INTO ep_ai_memories (id, user_id, content_enc, created_at, updated_at) VALUES ('mem-1', 'user-1', 'ciphertext', 1, 1);
		INSERT INTO ep_user_quotas (user_id, quota_bytes, updated_at) VALUES ('user-1', 1073741824, 1);
		INSERT INTO domains (id, user_id, hostname, zone_id, status, receiving_provider, created_at) VALUES ('domain-2', 'user-1', 'source.example.com', 'external-account', 'active', 'none', 1);
	`);
}

test("restore window is 30 days", () => {
	assert.equal(ACCOUNT_RESTORE_DAYS, 30);
	const now = new Date("2026-12-17T12:00:00Z");
	assert.equal(getAccountPurgeCutoff(now).getTime(), now.getTime() - 30 * DAY);
});

test("create schema: password or invite, name and quota pass through", () => {
	assert.equal(createUserAccountSchema.safeParse({ username: "a", domainId: "d" }).success, false);
	const invite = createUserAccountSchema.parse({ username: "a", domainId: "d", invite: true, inviteEmail: "a@example.net", name: "A B", quotaBytes: 1024 });
	assert.equal(invite.name, "A B");
	assert.equal(invite.quotaBytes, 1024);
	assert.equal(createUserAccountSchema.parse({ username: "a", domainId: "d", password: "long-enough" }).invite, false);
});

test("admin creates an invited user with name and quota; invite link sets the password", async (t) => {
	const { env, one } = await setup(t);
	const response = await createAccountResponse(env, primary, createUserAccountSchema.parse({
		username: "newbie", domainId: "domain-1", name: "New Bie", invite: true, quotaBytes: 5 * 1024 ** 3, role: "user", useAllDomains: false, aliases: [],
	}), { origin: "https://workspace.example.com" });
	assert.equal(response.status, 201);
	const body = await response.json();
	assert.equal(body.account.name, "New Bie");
	assert.match(body.inviteLink, /^https:\/\/workspace\.example\.com\/reset-password\?token=/);
	const user = one("SELECT id, password_hash FROM users WHERE email = 'newbie@example.com'");
	assert.equal(user.password_hash, "!passkey-only");
	assert.equal(one("SELECT quota_bytes FROM ep_user_quotas WHERE user_id = ?", user.id).quota_bytes, 5 * 1024 ** 3);
	assert.equal(one("SELECT COUNT(*) AS n FROM password_reset_tokens WHERE user_id = ?", user.id).n, 1);
	assert.equal(one("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.account_created' AND target_user_id = ?", user.id).n, 1);
});

test("soft delete disables, signs out, audits; restore brings the account back", async (t) => {
	const { env, one } = await setup(t);
	assert.equal((await deleteAccounts(env, plainUser, { ids: ["user-1"] })).status, 403);
	assert.equal((await deleteAccounts(env, primary, { ids: ["admin-1"] })).ok, false, "own account");
	assert.equal((await deleteAccounts(env, manager, { ids: ["admin-1"] })).ok, false, "primary admin");
	assert.equal((await deleteAccounts(env, manager, { ids: ["admin-2"] })).ok, false, "own account (manager)");

	const result = await deleteAccounts(env, primary, { ids: ["user-1"] });
	assert.deepEqual(result, { ok: true, deleted: 1, mergeScheduled: false });
	const deleted = one("SELECT disabled, deleted_at FROM users WHERE id = 'user-1'");
	assert.equal(deleted.disabled, 1);
	assert.ok(deleted.deleted_at > 0);
	assert.equal(one("SELECT COUNT(*) AS n FROM sessions WHERE user_id = 'user-1'").n, 0);
	assert.equal((await deleteAccounts(env, primary, { ids: ["user-1"] })).status, 409, "already deleted");

	assert.equal((await restoreAccount(env, primary, "user-1")).ok, true);
	const restored = one("SELECT disabled, deleted_at FROM users WHERE id = 'user-1'");
	assert.equal(restored.disabled, 0);
	assert.equal(restored.deleted_at, null);
	const actions = one("SELECT GROUP_CONCAT(action) AS actions FROM audit_logs WHERE target_user_id = 'user-1'").actions;
	assert.match(actions, /admin\.account_deleted/);
	assert.match(actions, /admin\.account_restored/);
});

test("purge job waits the full 30 days, then removes the account and its ep data", async (t) => {
	const { database, env, one } = await setup(t);
	seedSourceData(database);
	await deleteAccounts(env, primary, { ids: ["user-1"] });
	const deletedAt = new Date(one("SELECT deleted_at FROM users WHERE id = 'user-1'").deleted_at * 1000);

	assert.equal(await runAccountRetention(env, new Date(deletedAt.getTime() + 29 * DAY)), 0);
	assert.ok(one("SELECT id FROM users WHERE id = 'user-1'"));
	assert.equal(await runAccountRetention(env, new Date(deletedAt.getTime() + 30 * DAY + 1000)), 1);
	assert.equal(one("SELECT id FROM users WHERE id = 'user-1'"), undefined);
	assert.equal(one("SELECT COUNT(*) AS n FROM drive_items WHERE owner_id = 'user-1'").n, 0);
	assert.equal(one("SELECT COUNT(*) AS n FROM ep_keep_notes WHERE user_id = 'user-1'").n, 0);
	assert.equal(one("SELECT COUNT(*) AS n FROM ep_ai_memories WHERE user_id = 'user-1'").n, 0);
	assert.equal(one("SELECT COUNT(*) AS n FROM ep_user_quotas WHERE user_id = 'user-1'").n, 0);
	assert.equal(one("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.account_purged'").n, 1);
});

test("merge is deferred: restore cancels it, immediate completion moves data with a report", async (t) => {
	const { database, env, one, all } = await setup(t);
	seedSourceData(database);

	const scheduled = await deleteAccounts(env, primary, { ids: ["user-1"], transferToId: "user-2" });
	assert.equal(scheduled.mergeScheduled, true);
	// Nothing has moved yet: the source is restorable with its data intact.
	assert.equal(one("SELECT owner_id FROM drive_items WHERE id = 'file-1'").owner_id, "user-1");
	assert.equal(one("SELECT status FROM ep_account_merges WHERE source_user_id = 'user-1'").status, "pending");

	await restoreAccount(env, primary, "user-1");
	assert.equal(one("SELECT status FROM ep_account_merges WHERE source_user_id = 'user-1'").status, "cancelled");
	assert.equal(one("SELECT owner_id FROM drive_items WHERE id = 'file-1'").owner_id, "user-1");

	// Schedule again and complete immediately; wrong confirmation is refused first.
	await deleteAccounts(env, primary, { ids: ["user-1"], transferToId: "user-2" });
	assert.equal((await purgeAccountNow(env, primary, "user-1", "not the email")).status, 400);
	assert.ok(one("SELECT id FROM users WHERE id = 'user-1'"));

	const purged = await purgeAccountNow(env, primary, "user-1", "source@example.com");
	assert.equal(purged.ok, true);
	assert.equal(one("SELECT id FROM users WHERE id = 'user-1'"), undefined);
	// Drive file landed in a "Files from" folder on the target; calendar, mail, tasks, notes moved.
	const file = one("SELECT owner_id, parent_id FROM drive_items WHERE id = 'file-1'");
	assert.equal(file.owner_id, "user-2");
	assert.match(one("SELECT name FROM drive_items WHERE id = ?", file.parent_id).name, /^Files from /);
	assert.equal(one("SELECT user_id FROM calendar_events WHERE id = 'evt-1'").user_id, "user-2");
	assert.equal(one("SELECT user_id FROM mailboxes WHERE id = 'mbx-1'").user_id, "user-2");
	assert.equal(one("SELECT user_id FROM domains WHERE id = 'domain-2'").user_id, "user-2");
	assert.equal(one("SELECT user_id FROM ep_tasks WHERE id = 'task-1'").user_id, "user-2");
	assert.equal(one("SELECT user_id FROM ep_keep_notes WHERE id = 'note-1'").user_id, "user-2");
	// Conflicts: duplicate contact skipped, clashing task list renamed and its tasks followed.
	assert.equal(one("SELECT COUNT(*) AS n FROM contacts WHERE user_id = 'user-2'").n, 2);
	assert.equal(purged.report.skipped.contacts, 1);
	assert.ok(purged.report.renamed.some((entry) => entry.includes("task list Work")));
	assert.equal(one("SELECT list_name FROM ep_tasks WHERE id = 'task-1'").list_name, "Work (from Source User)");
	// Quota moved (target had none); AI memories were not merged and are gone.
	assert.equal(one("SELECT quota_bytes FROM ep_user_quotas WHERE user_id = 'user-2'").quota_bytes, 1073741824);
	assert.equal(one("SELECT COUNT(*) AS n FROM ep_ai_memories").n, 0);
	const merge = one("SELECT status, report_json FROM ep_account_merges WHERE source_user_id = 'user-1' AND status = 'completed'");
	assert.ok(merge.report_json.includes("driveItems"));
	const actions = all("SELECT action FROM audit_logs").map((row) => row.action);
	for (const action of ["admin.account_merge_scheduled", "admin.account_merge_completed", "admin.account_purged"]) {
		assert.ok(actions.includes(action), action);
	}
});

test("merge also completes from the retention job after 30 days", async (t) => {
	const { database, env, one } = await setup(t);
	seedSourceData(database);
	await deleteAccounts(env, primary, { ids: ["user-1"], transferToId: "user-2" });
	const deletedAt = new Date(one("SELECT deleted_at FROM users WHERE id = 'user-1'").deleted_at * 1000);
	assert.equal(await runAccountRetention(env, new Date(deletedAt.getTime() + 31 * DAY)), 1);
	assert.equal(one("SELECT owner_id FROM drive_items WHERE id = 'file-1'").owner_id, "user-2");
	assert.equal(one("SELECT status FROM ep_account_merges WHERE source_user_id = 'user-1'").status, "completed");
});

test("the last active admin cannot be deleted or merged away", async (t) => {
	const { database, env } = await setup(t);
	// Deleting the second admin is fine while the primary admin remains.
	assert.equal((await deleteAccounts(env, primary, { ids: ["admin-2"] })).ok, true);
	// Broken state: the primary flag is lost and admin-2 is the only active admin left.
	// Even a (stale) primary-admin actor must not remove them.
	database.db.exec(`
		UPDATE users SET is_primary_admin = 0, role = 'user' WHERE id = 'admin-1';
		UPDATE users SET deleted_at = NULL, disabled = 0 WHERE id = 'admin-2';
	`);
	const blocked = await deleteAccounts(env, primary, { ids: ["admin-2"], transferToId: "user-2" });
	assert.equal(blocked.ok, false);
	assert.match(blocked.error, /last active admin/);
	// With another active admin present again, the same deletion goes through.
	database.db.exec("UPDATE users SET role = 'admin' WHERE id = 'admin-1'");
	assert.equal((await deleteAccounts(env, primary, { ids: ["admin-2"] })).ok, true);
});
