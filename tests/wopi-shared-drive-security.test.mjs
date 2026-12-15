import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

delete process.env.WOPI_SECRET;

async function load(entry) {
	const out = await build({
		stdin: { contents: entry, resolveDir: process.cwd(), sourcefile: "entry.ts" },
		bundle: true,
		write: false,
		format: "esm",
		platform: "node",
		logLevel: "silent",
	});
	return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
}

const wopi = await load(
	`export { createWopiToken, verifyWopiToken, isWopiConfigured, WOPI_TOKEN_TTL_MS } from "./src/lib/drive/collabora.ts";`,
);
const shared = await load(
	`export { canManageSharedDrive, createSharedDrive } from "./src/lib/drive/shared-drives.ts";`,
);

const claims = { fileId: "drv_1", filename: "a.docx", userId: "u1", userName: "U", canWrite: false };
const strong = { WOPI_SECRET: "x".repeat(48) };

test("WOPI is fail-closed without a strong secret (no known fallback)", () => {
	for (const env of [
		{},
		{ WOPI_SECRET: "" },
		{ WOPI_SECRET: "ep-wopi-dev-secret" },
		{ WOPI_SECRET: "openworkspace_wopi_secret_change_me" },
		{ WOPI_SECRET: "short-but-set" },
		// Other deployment secrets must not silently become the WOPI secret.
		{ BACKUP_RECOVERY_SECRET: "y".repeat(48), EP_SETUP_TOKEN: "z".repeat(48) },
	]) {
		assert.equal(wopi.isWopiConfigured(env), false, JSON.stringify(env));
		assert.throws(() => wopi.createWopiToken(env, claims), /WOPI_SECRET/);
		assert.equal(wopi.verifyWopiToken(env, "anything.anything"), null);
	}
});

test("WOPI token round-trips claims, keeps canWrite, and expires within an hour", () => {
	assert.equal(wopi.isWopiConfigured(strong), true);
	const { token, ttl } = wopi.createWopiToken(strong, claims);
	assert.ok(ttl - Date.now() <= wopi.WOPI_TOKEN_TTL_MS && ttl > Date.now());
	const verified = wopi.verifyWopiToken(strong, token);
	assert.equal(verified.fileId, "drv_1");
	assert.equal(verified.userId, "u1");
	assert.equal(verified.canWrite, false);
	// Tampering with the payload (e.g. flipping canWrite) breaks the signature.
	const [payload, sig] = token.split(".");
	const forged = JSON.parse(Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString());
	forged.canWrite = true;
	const forgedPayload = Buffer.from(JSON.stringify(forged)).toString("base64url");
	assert.equal(wopi.verifyWopiToken(strong, `${forgedPayload}.${sig}`), null);
	// A token signed under another secret, and an expired token, are rejected.
	assert.equal(wopi.verifyWopiToken({ WOPI_SECRET: "q".repeat(48) }, token), null);
	const expired = wopi.createWopiToken(strong, claims, -1000).token;
	assert.equal(wopi.verifyWopiToken(strong, expired), null);
});

test("only a manager of that drive (or primary admin) can manage a shared drive", () => {
	const drive = {
		id: "shd_x",
		createdBy: "creator",
		members: [
			{ userId: "creator", role: "manager", addedAt: 0 },
			{ userId: "ed", role: "editor", addedAt: 0 },
			{ userId: "view", role: "viewer", addedAt: 0 },
		],
	};
	assert.equal(shared.canManageSharedDrive(drive, "creator", false), true);
	assert.equal(shared.canManageSharedDrive(drive, "ed", false), false);
	assert.equal(shared.canManageSharedDrive(drive, "view", false), false);
	assert.equal(shared.canManageSharedDrive(drive, "outsider", false), false);
	assert.equal(shared.canManageSharedDrive(drive, "outsider", true), true);
});

test("new shared drive ids carry full nanoid entropy", async () => {
	const bound = [];
	const db = {
		prepare(sql) {
			return {
				bind(...args) {
					bound.push([sql, args]);
					return this;
				},
				async run() {},
				async first() {
					return null;
				},
				async all() {
					return { results: [] };
				},
			};
		},
	};
	const a = await shared.createSharedDrive(db, { name: "A", createdBy: "u1" });
	const b = await shared.createSharedDrive(db, { name: "B", createdBy: "u1" });
	assert.match(a.id, /^shd_[A-Za-z0-9_-]{21}$/);
	assert.notEqual(a.id, b.id);
});
