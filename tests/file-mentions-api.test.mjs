import assert from "node:assert/strict";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp(
	"file-mentions",
	`
		export { createSession } from "./src/lib/auth/session.ts";
		export { GET as searchMentions, POST as resolveMentions } from "./src/app/api/workspace/file-mentions/route.ts";
	`,
);

test("file mentions resolve and search only with Drive access", async (t) => {
	const { env, sqlite } = await newDatabase(
		t,
		`
		INSERT INTO users (id, email, password_hash, name, created_at) VALUES
			('owner', 'owner@example.com', 'hash', 'Owner', 1),
			('viewer', 'viewer@example.com', 'hash', 'Viewer', 1),
			('stranger', 'stranger@example.com', 'hash', 'Stranger', 1);
		INSERT INTO drive_items (id, owner_id, parent_id, kind, name, size, content_type, created_at, updated_at) VALUES
			('folder-1', 'owner', NULL, 'folder', 'Sdílená složka', 0, '', 1, 2),
			('doc-1', 'owner', 'folder-1', 'file', 'Rozpočet.epdoc', 10, 'application/vnd.ep-workspace.doc+html', 1, 3),
			('doc-2', 'owner', NULL, 'file', 'Tajný plán.epdoc', 10, 'application/vnd.ep-workspace.doc+html', 1, 4);
		INSERT INTO drive_shares (id, item_id, user_id, role, created_at) VALUES
			('share-1', 'folder-1', 'viewer', 'view', 1);
		`,
	);
	assert.ok(sqlite);
	globalThis.__mailflareNodeEnv = env;
	t.after(() => {
		delete globalThis.__mailflareNodeEnv;
	});

	async function headersFor(userId) {
		const token = await app.createSession(env, userId);
		return { Origin: "http://mailflare.local", Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
	}
	async function resolve(userId, ids) {
		const res = await app.resolveMentions(
			new Request("http://mailflare.local/api/workspace/file-mentions", {
				method: "POST",
				headers: await headersFor(userId),
				body: JSON.stringify({ ids }),
			}),
		);
		assert.equal(res.status, 200);
		return (await res.json()).files;
	}
	async function search(userId, q) {
		const res = await app.searchMentions(
			new Request(`http://mailflare.local/api/workspace/file-mentions?q=${encodeURIComponent(q)}`, {
				headers: await headersFor(userId),
			}),
		);
		assert.equal(res.status, 200);
		return (await res.json()).files;
	}

	// Owner resolves everything, with a Docs link and the suffix stripped.
	assert.deepEqual(await resolve("owner", ["doc-1"]), [
		{ id: "doc-1", accessible: true, name: "Rozpočet", kind: "file", docKind: "doc", href: "/docs/doc-1", role: "owner" },
	]);

	// Viewer inherits access through the shared folder, but not to doc-2.
	const viewerFiles = await resolve("viewer", ["doc-1", "doc-2"]);
	assert.equal(viewerFiles[0].accessible, true);
	assert.equal(viewerFiles[0].name, "Rozpočet");
	assert.deepEqual(viewerFiles[1], { id: "doc-2", accessible: false });

	// Stranger learns neither the name nor a link — not even that it exists.
	assert.deepEqual(await resolve("stranger", ["doc-1", "doc-2", "missing"]), [
		{ id: "doc-1", accessible: false },
		{ id: "doc-2", accessible: false },
		{ id: "missing", accessible: false },
	]);

	// Picker search follows the same access rules.
	assert.deepEqual((await search("viewer", "rozpo")).map((file) => file.id), ["doc-1"]);
	assert.deepEqual(await search("viewer", "tajný"), []);
	assert.deepEqual(await search("stranger", ""), []);
	assert.deepEqual((await search("owner", "")).map((file) => file.id).sort(), ["doc-1", "doc-2", "folder-1"]);
});
