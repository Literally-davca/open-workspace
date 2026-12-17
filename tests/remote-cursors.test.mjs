import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "open-workspace-remote-cursors-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "bundle.mjs");

await build({
	entryPoints: [join(root, "src/components/workspace/remote-cursors.tsx")],
	outfile,
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});

const { collectRemoteCursors, sanitizePeerColor } = await import(pathToFileURL(outfile).href);

const peer = (clientId, extra = {}) => ({
	clientId,
	userId: `user-${clientId}`,
	name: `Peer ${clientId}`,
	email: `${clientId}@example.test`,
	color: "#db2777",
	canWrite: true,
	...extra,
});

test("collectRemoteCursors merges peer cursor with live cursor frames, live wins", () => {
	const peers = [
		peer("self", { cursor: { kind: "doc", label: "¶ 1", from: 1, to: 1 } }),
		peer("a", { cursor: { kind: "doc", label: "¶ 5", from: 5, to: 5 } }),
		peer("b"),
	];
	const cursors = {
		a: { peer: peer("a"), cursor: { kind: "doc", label: "¶ 9", from: 9, to: 12 } },
		b: { peer: peer("b"), cursor: { kind: "doc", label: "¶ 3", from: 3, to: 3 } },
	};
	const result = collectRemoteCursors(peers, cursors, "self", "doc");
	assert.deepEqual(
		result.map((entry) => [entry.clientId, entry.cursor.from, entry.cursor.to]),
		[
			["a", 9, 12],
			["b", 3, 3],
		],
	);
	assert.equal(result[0].name, "Peer a");
	assert.equal(result[0].color, "#db2777");
});

test("collectRemoteCursors filters other editor kinds but keeps kind-less payloads", () => {
	const peers = [
		peer("sheet-peer", { cursor: { kind: "sheet", label: "B4", row: 3, col: 1 } }),
		peer("legacy", { cursor: { label: "¶ 2", from: 2, to: 2 } }),
		peer("idle"),
	];
	const result = collectRemoteCursors(peers, {}, "self", "doc");
	assert.deepEqual(
		result.map((entry) => entry.clientId),
		["legacy"],
	);
});

test("sanitizePeerColor only accepts #rrggbb from the wire", () => {
	assert.equal(sanitizePeerColor("#2563EB"), "#2563eb");
	assert.match(sanitizePeerColor("red; background:url(x)", "a"), /^#[0-9a-f]{6}$/);
	assert.match(sanitizePeerColor(undefined, "b"), /^#[0-9a-f]{6}$/);
	assert.equal(sanitizePeerColor("nope", "same"), sanitizePeerColor("also-nope", "same"));
});
