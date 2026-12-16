import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "open-workspace-editor-save-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "bundle.mjs");

await build({
	stdin: {
		contents: `
			export * from "./src/lib/editor/save-session.ts";
			export { CollabHub, parseCollabRoomPath } from "./server/runtime/collab-hub.ts";
		`,
		resolveDir: root,
		sourcefile: "editor-save-test-entry.ts",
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

const { EditorSaveSession, EditorSaveError, makeVersionToken, putWorkspaceFile, CollabHub, parseCollabRoomPath } =
	await import(pathToFileURL(outfile).href);

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function makeSession(save, statuses = []) {
	const session = new EditorSaveSession({
		debounceMs: 5,
		retryDelaysMs: [5, 5],
		save,
		onStatus: (status) => statuses.push(status),
	});
	session.reset(makeVersionToken("2026-12-16T10:00:00.000Z", "hash-a"));
	statuses.length = 0;
	return session;
}

test("autosave debounces and sends the loaded version token", async () => {
	const calls = [];
	const statuses = [];
	const session = makeSession(async (payload, baseToken, force) => {
		calls.push({ payload, baseToken, force });
		return { token: makeVersionToken("2026-12-16T10:00:05.000Z", "hash-b") };
	}, statuses);

	session.markDirty({ content: "a" });
	session.markDirty({ content: "ab" });
	assert.equal(session.currentStatus, "unsaved");
	await tick(30);

	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0].payload, { content: "ab" });
	assert.equal(calls[0].baseToken, "2026-12-16T10:00:00.000Z|hash-a");
	assert.equal(calls[0].force, false);
	assert.equal(session.currentStatus, "saved");
	assert.equal(session.baseVersion, "2026-12-16T10:00:05.000Z|hash-b");
	assert.deepEqual(statuses, ["unsaved", "saving", "saved"]);
});

test("edits during an in-flight save are saved next, never marked saved early", async () => {
	const saved = [];
	let releaseFirst;
	const session = makeSession(async (payload) => {
		saved.push(payload.content);
		if (saved.length === 1) await new Promise((resolve) => (releaseFirst = resolve));
		return { token: `t${saved.length}|h${saved.length}` };
	});

	session.markDirty({ content: "first" });
	const done = session.saveNow();
	await tick(5);
	session.markDirty({ content: "second" });
	releaseFirst();
	await done;

	assert.deepEqual(saved, ["first", "second"]);
	assert.equal(session.currentStatus, "saved");
	assert.equal(session.isDirty, false);
});

test("409 keeps local changes, stops autosave, overwrite forces with the same payload", async () => {
	const calls = [];
	let conflict = true;
	const session = makeSession(async (payload, baseToken, force) => {
		calls.push({ payload, force });
		if (conflict) throw new EditorSaveError(409, "conflict", "t9|hash-peer");
		return { token: "t10|hash-mine" };
	});

	session.markDirty({ content: "mine" });
	await session.saveNow();
	assert.equal(session.currentStatus, "conflict");
	assert.deepEqual(session.pendingPayload, { content: "mine" });
	assert.equal(session.conflictVersion, "t9|hash-peer");

	// Typing more while in conflict must not trigger another PUT.
	session.markDirty({ content: "mine v2" });
	await tick(20);
	assert.equal(calls.length, 1);

	conflict = false;
	await session.resolveConflict("overwrite");
	assert.equal(calls.length, 2);
	assert.deepEqual(calls[1].payload, { content: "mine v2" });
	assert.equal(calls[1].force, true);
	assert.equal(session.currentStatus, "saved");
});

test("conflict discard drops the local payload", async () => {
	const session = makeSession(async () => {
		throw new EditorSaveError(409, "conflict", "t9|hash-peer");
	});
	session.markDirty({ content: "mine" });
	await session.saveNow();
	await session.resolveConflict("discard");
	assert.equal(session.pendingPayload, null);
	assert.equal(session.currentStatus, "saved");
});

test("transient failure stays dirty, reports error and retries with backoff", async () => {
	let attempts = 0;
	const statuses = [];
	const session = makeSession(async () => {
		attempts += 1;
		if (attempts < 3) throw new EditorSaveError(500, "boom");
		return { token: "t3|h3" };
	}, statuses);

	session.markDirty({ content: "x" });
	await session.saveNow();
	assert.equal(session.currentStatus, "error");
	assert.deepEqual(session.pendingPayload, { content: "x" });

	await tick(60);
	assert.equal(attempts, 3);
	assert.equal(session.currentStatus, "saved");
	assert.ok(statuses.includes("error"));
});

test("a newer edit during a failed save wins over the failed payload", async () => {
	const payloads = [];
	let release;
	const session = makeSession(async (payload) => {
		payloads.push(payload.content);
		if (payloads.length === 1) {
			await new Promise((resolve) => (release = resolve));
			throw new EditorSaveError(503, "down");
		}
		return { token: "t2|h2" };
	});

	session.markDirty({ content: "old" });
	const done = session.saveNow();
	await tick(5);
	session.markDirty({ content: "new" });
	release();
	await done;
	assert.deepEqual(session.pendingPayload, { content: "new" });

	await tick(30); // backoff retry
	assert.deepEqual(payloads, ["old", "new"]);
	assert.equal(session.currentStatus, "saved");
});

test("putWorkspaceFile splits the token and surfaces 409 with the server token", async () => {
	let seenBody;
	const fetchOk = async (_url, init) => {
		seenBody = JSON.parse(init.body);
		return { ok: true, status: 200, json: async () => ({ updatedAt: "2026-12-16T10:01:00.000Z", version: "hash-b" }) };
	};
	const result = await putWorkspaceFile("file 1", { content: "x" }, "2026-12-16T10:00:00.000Z|hash-a", false, fetchOk);
	assert.equal(seenBody.baseUpdatedAt, "2026-12-16T10:00:00.000Z");
	assert.equal(seenBody.baseVersion, "hash-a");
	assert.equal(result.token, "2026-12-16T10:01:00.000Z|hash-b");

	const fetchConflict = async () => ({
		ok: false,
		status: 409,
		json: async () => ({ error: "changed", updatedAt: "2026-12-16T10:02:00.000Z", version: "hash-peer" }),
	});
	await assert.rejects(
		() => putWorkspaceFile("f", { content: "x" }, "2026-12-16T10:00:00.000Z|hash-a", false, fetchConflict),
		(error) => error instanceof EditorSaveError && error.status === 409 && error.serverToken.endsWith("|hash-peer"),
	);
});

function fakeSocket() {
	const handlers = new Map();
	return {
		readyState: 1,
		sent: [],
		on(event, fn) {
			handlers.set(event, fn);
		},
		emit(event, arg) {
			handlers.get(event)?.(arg);
		},
		send(data) {
			this.sent.push(JSON.parse(data));
		},
		ping() {},
		terminate() {
			this.readyState = 3;
			this.emit("close");
		},
	};
}

test("collab hub: presence, view-only peers cannot inject sync or saved", () => {
	const hub = new CollabHub();
	const writer = fakeSocket();
	const viewer = fakeSocket();
	hub.attach("file:abc", writer, { id: "u1", name: "Writer", email: "w@example.cz" }, { canWrite: true });
	hub.attach("file:abc", viewer, { id: "u2", name: "Viewer", email: "v@example.cz" }, { canWrite: false });

	assert.equal(hub.getPeerCount("file:abc"), 2);
	const welcome = viewer.sent.find((m) => m.type === "welcome");
	assert.equal(welcome.peers.length, 2);
	assert.equal(welcome.self.canWrite, false);

	// Viewer tries to inject a snapshot and a saved event: both dropped.
	viewer.emit("message", JSON.stringify({ type: "snapshot", payload: { evil: true } }));
	viewer.emit("message", JSON.stringify({ type: "saved", updatedAt: "2026-12-16T10:00:00.000Z" }));
	assert.equal(writer.sent.filter((m) => m.type === "sync" || m.type === "saved").length, 0);

	// Writer's saved event reaches the viewer.
	writer.emit("message", JSON.stringify({ type: "saved", updatedAt: "2026-12-16T10:00:01.000Z" }));
	assert.equal(viewer.sent.filter((m) => m.type === "saved").length, 1);

	// Cursor from viewer is allowed (presence), oversized cursor is not.
	viewer.emit("message", JSON.stringify({ type: "cursor", payload: { x: 1 } }));
	viewer.emit("message", JSON.stringify({ type: "cursor", payload: { blob: "x".repeat(20_000) } }));
	assert.equal(writer.sent.filter((m) => m.type === "cursor").length, 1);

	viewer.emit("close");
	assert.equal(hub.getPeerCount("file:abc"), 1);
	writer.emit("close");
	assert.equal(hub.getRoomCount(), 0);
});

test("parseCollabRoomPath validates room ids", () => {
	assert.equal(parseCollabRoomPath("/api/collab/file%3Aabc-123"), "file:abc-123");
	assert.equal(parseCollabRoomPath("/api/collab/craft%3Awordcraft"), "craft:wordcraft");
	assert.equal(parseCollabRoomPath("/api/realtime"), null);
	assert.equal(parseCollabRoomPath("/api/collab/..%2Fetc"), null);
	assert.equal(parseCollabRoomPath("/api/collab/a"), null);
});
