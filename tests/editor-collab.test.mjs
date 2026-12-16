import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "open-workspace-editor-collab-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "bundle.mjs");

await build({
	stdin: {
		contents: `
			export * from "./src/lib/editor/collab-ops.ts";
			export * from "./src/lib/editor/collab-client.ts";
			export * from "./src/lib/editor/offline-backup.ts";
			export * from "./src/lib/editor/save-session.ts";
			export { CollabHub } from "./server/runtime/collab-hub.ts";
		`,
		resolveDir: root,
		sourcefile: "editor-collab-test-entry.ts",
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

const {
	diffText,
	applyTextOp,
	composeTextOps,
	transformTextOps,
	diffWorkbook,
	applyCollabOp,
	validateCollabOp,
	CollabDocClient,
	writeOfflineBackup,
	readOfflineBackup,
	clearOfflineBackup,
	EditorSaveSession,
	EditorSaveError,
	makeVersionToken,
	CollabHub,
} = await import(pathToFileURL(outfile).href);

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

// Deterministic PRNG so convergence fuzzing is reproducible.
function rng(seed) {
	let state = seed >>> 0;
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

function randomEdit(rand, doc) {
	const pos = Math.floor(rand() * (doc.length + 1));
	if (rand() < 0.5 || doc.length === 0) {
		const text = "xyz"[Math.floor(rand() * 3)].repeat(1 + Math.floor(rand() * 3));
		return doc.slice(0, pos) + text + doc.slice(pos);
	}
	const len = 1 + Math.floor(rand() * Math.min(4, doc.length - pos || 1));
	return doc.slice(0, pos) + doc.slice(pos + len);
}

test("text OT: concurrent splice diffs converge (fuzz)", () => {
	const rand = rng(42);
	for (let round = 0; round < 500; round += 1) {
		const doc = "abcdefghij".slice(0, 3 + Math.floor(rand() * 8));
		const aDoc = randomEdit(rand, doc);
		const bDoc = randomEdit(rand, doc);
		const a = diffText(doc, aDoc);
		const b = diffText(doc, bDoc);
		if (!a || !b) continue;
		const [aPrime, bPrime] = transformTextOps(a.ops, b.ops);
		assert.equal(applyTextOp(aDoc, bPrime), applyTextOp(bDoc, aPrime), `round ${round}: ${doc} / ${aDoc} / ${bDoc}`);
	}
});

test("text OT: compose equals sequential apply", () => {
	const rand = rng(7);
	for (let round = 0; round < 200; round += 1) {
		const doc = "0123456789";
		const mid = randomEdit(rand, doc);
		const end = randomEdit(rand, mid);
		const a = diffText(doc, mid);
		const b = diffText(mid, end);
		if (!a || !b) continue;
		assert.equal(applyTextOp(doc, composeTextOps(a.ops, b.ops)), end);
	}
});

test("workbook diff: cell edits become cells op, structural becomes snapshot", () => {
	const before = JSON.stringify({
		sheets: { s1: { name: "List1", cellData: { 0: { 0: { v: "a" }, 1: { v: 1 } } } } },
		sheetOrder: ["s1"],
	});
	const cellEdit = JSON.stringify({
		sheets: { s1: { name: "List1", cellData: { 0: { 0: { v: "b" } } } } },
		sheetOrder: ["s1"],
	});
	const op = diffWorkbook(before, cellEdit);
	assert.equal(op.kind, "cells");
	assert.deepEqual(
		op.cells.sort((x, y) => x.col - y.col),
		[
			{ sheet: "s1", row: 0, col: 0, cell: { v: "b" } },
			{ sheet: "s1", row: 0, col: 1, cell: null },
		],
	);
	assert.equal(JSON.parse(applyCollabOp(before, op)).sheets.s1.cellData[0][0].v, "b");

	const renamed = JSON.stringify({
		sheets: { s1: { name: "Nový", cellData: { 0: { 0: { v: "a" }, 1: { v: 1 } } } } },
		sheetOrder: ["s1"],
	});
	assert.equal(diffWorkbook(before, renamed).kind, "snapshot");
	assert.equal(diffWorkbook(before, before), null);
});

test("validateCollabOp rejects malformed ops", () => {
	assert.equal(validateCollabOp({ kind: "text", ops: [{ r: -1 }] }), null);
	assert.equal(validateCollabOp({ kind: "text", ops: [{ i: "" }] }), null);
	assert.equal(validateCollabOp({ kind: "cells", cells: [{ sheet: "s", row: -1, col: 0, cell: null }] }), null);
	assert.equal(validateCollabOp({ kind: "nope" }), null);
	assert.ok(validateCollabOp({ kind: "text", ops: [{ r: 2 }, { i: "x" }] }));
});

// --- Hub + client integration over fake sockets ----------------------------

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

/** A CollabDocClient wired to a hub room through a fake socket. */
function connectClient(hub, roomId, user, { canWrite = true } = {}) {
	const peer = { socket: fakeSocket(), doc: null, diverged: false };
	const socket = peer.socket;
	const client = new CollabDocClient(
		{
			send: (message) => {
				if (peer.socket.readyState !== 1) return false;
				peer.socket.emit("message", JSON.stringify(message));
				return true;
			},
			onRemoteDoc: (doc) => {
				peer.doc = doc;
			},
			onGap: () => client.requestSync(),
		},
		`key-${user.id}`,
	);
	peer.client = client;
	peer.pump = () => {
		for (const msg of peer.socket.sent.splice(0)) {
			if (msg.type === "welcome") {
				peer.welcome = msg;
				client.setConnected(true);
				if (msg.hasState && !client.isInitialized) {
					client.init(msg.state, msg.seq, msg.epoch);
					peer.doc = msg.state;
				}
			} else if (msg.type === "op") {
				client.receiveRemote(msg.seq, msg.op);
			} else if (msg.type === "op-ack") {
				client.receiveAck(msg.seq, msg.opId);
			} else if (msg.type === "sync-ops") {
				client.receiveSyncOps(msg.ops);
				client.resendOutstanding();
			} else if (msg.type === "state") {
				peer.stateMsg = msg;
				if (!client.hasPending) {
					client.init(msg.state, msg.seq, msg.epoch);
					peer.doc = msg.state;
				} else {
					peer.diverged = true;
				}
			} else if (msg.type === "state-ack") {
				if (client.document !== null && !client.hasPending) client.init(client.document, msg.seq, msg.epoch);
			} else if (msg.type === "op-rejected") {
				peer.rejected = msg;
			} else if (msg.type === "saved") {
				peer.savedMsg = msg;
			}
		}
	};
	peer.init = (state, baseRevision = 0) => {
		client.init(state, peer.welcome?.seq ?? 0, peer.welcome?.epoch ?? null);
		peer.doc = state;
		peer.socket.emit("message", JSON.stringify({ type: "init", state, baseRevision }));
	};
	peer.edit = (nextDoc, op) => {
		peer.doc = nextDoc;
		client.localEdit(nextDoc, op);
	};
	hub.attach(roomId, socket, user, { canWrite });
	peer.pump();
	return peer;
}

test("hub: two writers co-edit text and converge, late joiner adopts room state", () => {
	const hub = new CollabHub();
	const a = connectClient(hub, "file:doc1", { id: "u1", name: "A", email: "a@x.cz" });
	a.init("hello world", 5);
	a.pump();

	const b = connectClient(hub, "file:doc1", { id: "u2", name: "B", email: "b@x.cz" });
	assert.equal(b.doc, "hello world"); // adopted unsaved room state from welcome

	// Concurrent edits at the same time (neither has seen the other's op):
	// A appends, B prepends. Deliver in hub order afterwards.
	a.edit("hello world!");
	b.edit(">> hello world");
	a.pump();
	b.pump();
	assert.equal(a.doc, ">> hello world!");
	assert.equal(b.doc, ">> hello world!");
	assert.equal(a.client.hasPending, false);
	assert.equal(b.client.hasPending, false);

	// Late joiner sees the converged, still-unsaved state.
	const c = connectClient(hub, "file:doc1", { id: "u3", name: "C", email: "c@x.cz" });
	assert.equal(c.doc, ">> hello world!");
});

test("hub: view-only peer cannot inject ops or init state", () => {
	const hub = new CollabHub();
	const a = connectClient(hub, "file:doc2", { id: "u1", name: "A", email: "a@x.cz" });
	a.init("base", 1);
	a.pump();
	const viewer = connectClient(hub, "file:doc2", { id: "u2", name: "V", email: "v@x.cz" }, { canWrite: false });
	viewer.socket.emit(
		"message",
		JSON.stringify({
			type: "op",
			opId: "evil:1",
			clientKey: "evil",
			baseSeq: 0,
			op: { kind: "snapshot", state: "pwned" },
		}),
	);
	viewer.socket.emit("message", JSON.stringify({ type: "init", state: "pwned", baseRevision: 99 }));
	a.pump();
	assert.equal(a.doc, "base");
	const late = connectClient(hub, "file:doc2", { id: "u3", name: "C", email: "c@x.cz" });
	assert.equal(late.doc, "base");
});

test("hub: stale snapshot op is rejected, sender gets resync state", () => {
	const hub = new CollabHub();
	const a = connectClient(hub, "file:sheet1", { id: "u1", name: "A", email: "a@x.cz" });
	const wb = JSON.stringify({ sheets: { s1: { cellData: {} } }, sheetOrder: ["s1"] });
	a.init(wb, 2);
	a.pump();
	const b = connectClient(hub, "file:sheet1", { id: "u2", name: "B", email: "b@x.cz" });

	// B edits a cell (sequenced), A meanwhile sends a structural snapshot
	// based on the old seq: rejected instead of dropping B's cell.
	const bNext = applyCollabOp(wb, { kind: "cells", cells: [{ sheet: "s1", row: 0, col: 0, cell: { v: 42 } }] });
	b.edit(bNext, { kind: "cells", cells: [{ sheet: "s1", row: 0, col: 0, cell: { v: 42 } }] });
	b.pump();
	// A has not pumped the remote op yet, so its snapshot is based on seq 0.
	a.edit(JSON.stringify({ sheets: { s1: { name: "X", cellData: {} } }, sheetOrder: ["s1"] }), {
		kind: "snapshot",
		state: JSON.stringify({ sheets: { s1: { name: "X", cellData: {} } }, sheetOrder: ["s1"] }),
	});
	a.pump();
	assert.equal(a.rejected?.reason, "stale-snapshot");
	assert.equal(a.diverged, true); // local snapshot kept, conflict flow decides
});

test("hub: offline edits queue, reconnect catch-up merges and dedupes resend", () => {
	const hub = new CollabHub();
	const a = connectClient(hub, "file:doc3", { id: "u1", name: "A", email: "a@x.cz" });
	a.init("start", 1);
	a.pump();
	const b = connectClient(hub, "file:doc3", { id: "u2", name: "B", email: "b@x.cz" });

	// A goes offline and keeps typing; B edits meanwhile.
	a.client.setConnected(false);
	a.socket.readyState = 3;
	a.edit("start A1");
	a.edit("start A1 A2");
	assert.equal(a.client.hasPending, true);
	b.edit("B: start");
	b.pump();

	// A reconnects (new socket, same client): sync missed ops, resend queue.
	const socket2 = fakeSocket();
	a.socket = socket2;
	hub.attach("file:doc3", socket2, { id: "u1", name: "A", email: "a@x.cz" }, { canWrite: true });
	a.client.setConnected(true);
	a.client.requestSync();
	a.pump(); // welcome + sync-ops -> resendOutstanding inside pump
	a.pump();
	b.pump();
	assert.equal(a.doc, "B: start A1 A2");
	assert.equal(b.doc, "B: start A1 A2");
	assert.equal(a.client.hasPending, false);

	// Resending the same op again (lost ack) must not duplicate text.
	const seqBefore = a.client.currentSeq;
	a.client.resendOutstanding();
	a.pump();
	b.pump();
	assert.equal(a.client.currentSeq, seqBefore);
	assert.equal(b.doc, "B: start A1 A2");
});

test("hub: saved broadcast carries revision+seq for base adoption", () => {
	const hub = new CollabHub();
	const a = connectClient(hub, "file:doc4", { id: "u1", name: "A", email: "a@x.cz" });
	a.init("x", 3);
	a.pump();
	const b = connectClient(hub, "file:doc4", { id: "u2", name: "B", email: "b@x.cz" });
	a.edit("xy");
	a.pump();
	b.pump();
	a.socket.emit("message", JSON.stringify({ type: "saved", updatedAt: "2026-12-16T10:00:00.000Z", revision: 4, seq: 1 }));
	b.pump();
	assert.equal(b.savedMsg.revision, 4);
	assert.equal(b.savedMsg.seq, 1);
});

// --- Offline backup + save session ------------------------------------------

function fakeStorage() {
	const map = new Map();
	return {
		getItem: (k) => map.get(k) ?? null,
		setItem: (k, v) => map.set(k, v),
		removeItem: (k) => map.delete(k),
		map,
	};
}

test("offline backup round-trips and clears", () => {
	const storage = fakeStorage();
	assert.equal(writeOfflineBackup({ fileId: "f1", payload: { content: "x" }, baseToken: "rev:2", savedAt: 1 }, storage), true);
	assert.deepEqual(readOfflineBackup("f1", storage).payload, { content: "x" });
	clearOfflineBackup("f1", storage);
	assert.equal(readOfflineBackup("f1", storage), null);
	// Oversized payloads are refused, not truncated.
	assert.equal(
		writeOfflineBackup({ fileId: "f2", payload: { content: "x".repeat(3_000_000) }, baseToken: null, savedAt: 1 }, storage),
		false,
	);
});

test("save session: offline queue syncs on reconnect, backup written and cleared", async () => {
	const statuses = [];
	let online = false;
	const saved = [];
	const session = new EditorSaveSession({
		debounceMs: 5,
		retryDelaysMs: [5],
		backupFileId: "f-offline",
		isOnline: () => online,
		save: async (payload) => {
			saved.push(payload.content);
			return { token: "rev:2" };
		},
		onStatus: (status) => statuses.push(status),
	});
	session.reset(makeVersionToken(1));
	session.markDirty({ content: "offline edit" });
	await tick(20);
	assert.equal(session.currentStatus, "offline");
	assert.deepEqual(saved, []);

	online = true;
	session.setOnline(true);
	await tick(20);
	assert.deepEqual(saved, ["offline edit"]);
	assert.equal(session.currentStatus, "saved");
	assert.equal(session.baseVersion, "rev:2");
});

test("save session: adopting a peer-saved base revision avoids a spurious 409", async () => {
	const calls = [];
	let conflict = true;
	const session = new EditorSaveSession({
		debounceMs: 5,
		retryDelaysMs: [5],
		save: async (payload, baseToken) => {
			calls.push(baseToken);
			if (conflict && baseToken === "rev:1") throw new EditorSaveError(409, "conflict", "rev:2");
			return { token: "rev:3" };
		},
		onStatus: () => undefined,
	});
	session.reset(makeVersionToken(1));
	session.markDirty({ content: "mine" });
	const done = session.saveNow();
	// Peer save broadcast arrives while our PUT is in flight.
	session.adoptBaseToken("rev:2");
	await done;
	assert.equal(session.currentStatus, "saved");
	assert.deepEqual(calls, ["rev:1", "rev:2"]);
});

test("save session: restored backup syncs or conflicts by mode", async () => {
	const saved = [];
	const session = new EditorSaveSession({
		debounceMs: 5,
		retryDelaysMs: [5],
		save: async (payload, baseToken, force) => {
			saved.push({ payload, baseToken, force });
			return { token: "rev:6" };
		},
		onStatus: () => undefined,
	});
	session.reset(makeVersionToken(5));
	session.restoreBackup({ content: "from backup" }, "conflict");
	assert.equal(session.currentStatus, "conflict");
	await session.resolveConflict("overwrite");
	assert.deepEqual(saved, [{ payload: { content: "from backup" }, baseToken: "rev:5", force: true }]);
});
