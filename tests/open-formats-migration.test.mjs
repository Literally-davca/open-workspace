import assert from "node:assert/strict";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp(
	"open-formats-migration",
	`
		export { createSession } from "./src/lib/auth/session.ts";
		export { GET as getWorkspaceFile } from "./src/app/api/workspace/files/[id]/route.ts";
	`,
);

test("opening a legacy file in its editor migrates it to .open* exactly once", async (t) => {
	const { env, sqlite } = await newDatabase(
		t,
		`
		INSERT INTO users (id, email, password_hash, name, created_at) VALUES
			('owner', 'owner@example.com', 'hash', 'Owner', 1),
			('viewer', 'viewer@example.com', 'hash', 'Viewer', 1);
		INSERT INTO drive_items (id, owner_id, parent_id, kind, name, r2_key, size, content_type, revision, created_at, updated_at) VALUES
			('doc-1', 'owner', NULL, 'file', 'Zápis.epdoc', 'drive/owner/doc-1', 11, 'application/vnd.ep-workspace.doc+html', 3, 1, 2),
			('deck-1', 'owner', NULL, 'file', 'Pitch.pptx', 'drive/owner/deck-1', 4, 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 0, 1, 2);
		INSERT INTO drive_shares (id, item_id, user_id, role, created_at) VALUES
			('share-1', 'doc-1', 'viewer', 'view', 1);
		`,
	);
	const objects = new Map([
		["drive/owner/doc-1", new TextEncoder().encode("<p>ahoj</p>")],
		["drive/owner/deck-1", new Uint8Array([0x50, 0x4b, 0x03, 0x04])],
	]);
	env.BUCKET = {
		async get(key) {
			const bytes = objects.get(key);
			return bytes ? { size: bytes.byteLength, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } : null;
		},
		async put(key, bytes) {
			objects.set(key, new Uint8Array(bytes));
		},
	};
	globalThis.__mailflareNodeEnv = env;
	t.after(() => {
		delete globalThis.__mailflareNodeEnv;
	});

	async function open(userId, id) {
		const token = await app.createSession(env, userId);
		const res = await app.getWorkspaceFile(
			new Request(`http://mailflare.local/api/workspace/files/${id}`, {
				headers: { Origin: "http://mailflare.local", Authorization: `Bearer ${token}` },
			}),
			{ params: Promise.resolve({ id }) },
		);
		assert.equal(res.status, 200);
		return res.json();
	}
	const row = (id) => sqlite.prepare("SELECT name, content_type, revision, updated_at, r2_key FROM drive_items WHERE id = ?").get(id);

	// A view-only share reads the legacy file but must not rename it.
	const viewed = await open("viewer", "doc-1");
	assert.equal(viewed.file.name, "Zápis.epdoc");
	assert.equal(viewed.content, "<p>ahoj</p>");
	assert.equal(row("doc-1").name, "Zápis.epdoc");

	// The owner opening it migrates name + type, bumps revision, keeps
	// updated_at, the object key and the bytes.
	const opened = await open("owner", "doc-1");
	assert.equal(opened.file.name, "Zápis.opendocs");
	assert.equal(opened.file.contentType, "application/vnd.open-workspace.docs+html");
	assert.equal(opened.file.revision, 4);
	assert.equal(opened.content, "<p>ahoj</p>");
	assert.deepEqual({ ...row("doc-1") }, {
		name: "Zápis.opendocs",
		content_type: "application/vnd.open-workspace.docs+html",
		revision: 4,
		updated_at: 2,
		r2_key: "drive/owner/doc-1",
	});

	// Idempotent: a second open changes nothing and writes no second audit row.
	const reopened = await open("owner", "doc-1");
	assert.equal(reopened.file.name, "Zápis.opendocs");
	assert.equal(reopened.file.revision, 4);
	const audits = sqlite.prepare("SELECT action, metadata FROM audit_logs WHERE action = 'drive.format_migrated'").all();
	assert.equal(audits.length, 1);
	assert.match(audits[0].metadata, /"fromExtension":"\.epdoc"/);
	assert.match(audits[0].metadata, /"toExtension":"\.opendocs"/);

	// A legacy .pptx deck adopts .openslides on open.
	const deck = await open("owner", "deck-1");
	assert.equal(deck.file.name, "Pitch.openslides");
	assert.equal(deck.file.contentType, "application/vnd.open-workspace.slides+zip");
	assert.equal(row("deck-1").name, "Pitch.openslides");
});
