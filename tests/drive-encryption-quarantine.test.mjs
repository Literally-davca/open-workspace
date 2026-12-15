import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-drive-enc-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `
			export {
				decryptDriveBytes, driveEncryptionKeyProblem, encryptDriveBytes,
				getDriveEncryptionPolicy, hasStrongDriveEncryptionKey,
			} from "./src/lib/drive/encryption.ts";
			export { isQuarantined, isQuarantinedFromRecords } from "./src/lib/scanning/store.ts";
		`,
		resolveDir: root,
		sourcefile: "drive-encryption-test-entry.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	alias: { "@": join(root, "src") },
	external: ["node:*"],
});
const mod = await import(pathToFileURL(join(directory, "entry.mjs")).href);

// The module falls back to process.env; make the test environment explicit.
for (const name of ["DRIVE_ENCRYPTION_KEY", "BACKUP_RECOVERY_SECRET", "EP_SETUP_TOKEN"]) delete process.env[name];

const enc = (text) => new TextEncoder().encode(text);
const dec = (bytes) => new TextDecoder().decode(bytes);
const STRONG = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/** Encrypts exactly like the pre-fix code: SHA256("ep-drive-enc-v1:" + raw). */
function legacyEncrypt(plain, rawKeyMaterial) {
	const key = crypto.createHash("sha256").update(`ep-drive-enc-v1:${rawKeyMaterial}`).digest();
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
	const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
	return new Uint8Array(Buffer.concat([Buffer.from("EPENC1", "ascii"), iv, cipher.getAuthTag(), encrypted]));
}

test("encrypt refuses missing, empty, whitespace, short and placeholder keys", () => {
	for (const env of [
		{},
		{ DRIVE_ENCRYPTION_KEY: "" },
		{ DRIVE_ENCRYPTION_KEY: "   " },
		{ DRIVE_ENCRYPTION_KEY: "short" },
		{ DRIVE_ENCRYPTION_KEY: "open-workspace-default-drive-key" },
		{ DRIVE_ENCRYPTION_KEY: "replace-with-random-32-byte-hex-key" },
		// Fallback secrets no longer count as an encryption key for new data.
		{ BACKUP_RECOVERY_SECRET: STRONG },
		{ EP_SETUP_TOKEN: STRONG },
		{ DRIVE_ENCRYPTION_KEY: "", BACKUP_RECOVERY_SECRET: STRONG },
	]) {
		assert.throws(() => mod.encryptDriveBytes(enc("secret"), env), /DRIVE_ENCRYPTION_KEY/, JSON.stringify(env));
		assert.equal(mod.hasStrongDriveEncryptionKey(env), false, JSON.stringify(env));
		assert.match(mod.driveEncryptionKeyProblem(env), /openssl rand -hex 32/);
	}
});

test("encrypt/decrypt roundtrip with a strong dedicated key", () => {
	const env = { DRIVE_ENCRYPTION_KEY: STRONG };
	assert.equal(mod.hasStrongDriveEncryptionKey(env), true);
	assert.equal(mod.driveEncryptionKeyProblem(env), null);
	const stored = mod.encryptDriveBytes(enc("hello drive"), env);
	assert.equal(dec(stored.subarray(0, 6)), "EPENC1");
	assert.equal(dec(mod.decryptDriveBytes(stored, env)), "hello drive");
	// Surrounding whitespace in the configured value is trimmed consistently.
	assert.equal(dec(mod.decryptDriveBytes(stored, { DRIVE_ENCRYPTION_KEY: `  ${STRONG}  ` })), "hello drive");
	// Without the key the data does not open under any legacy derivation.
	assert.throws(() => mod.decryptDriveBytes(stored, {}), /Could not decrypt/);
	assert.throws(() => mod.decryptDriveBytes(stored, { DRIVE_ENCRYPTION_KEY: "" }), /Could not decrypt/);
});

test("legacy data stays readable: empty, default, backup/setup secrets, short key", () => {
	const plain = enc("legacy contents");
	// Compose injected DRIVE_ENCRYPTION_KEY="" -> key derived from "".
	assert.equal(dec(mod.decryptDriveBytes(legacyEncrypt(plain, ""), { DRIVE_ENCRYPTION_KEY: "" })), "legacy contents");
	assert.equal(dec(mod.decryptDriveBytes(legacyEncrypt(plain, ""), {})), "legacy contents");
	// Nothing configured at all -> hard-coded default.
	assert.equal(dec(mod.decryptDriveBytes(legacyEncrypt(plain, "open-workspace-default-drive-key"), {})), "legacy contents");
	// Whitespace-only value was used verbatim by the old derivation.
	assert.equal(dec(mod.decryptDriveBytes(legacyEncrypt(plain, "  "), { DRIVE_ENCRYPTION_KEY: "  " })), "legacy contents");
	// Fallback secrets.
	assert.equal(dec(mod.decryptDriveBytes(legacyEncrypt(plain, "backup-secret-value"), { BACKUP_RECOVERY_SECRET: "backup-secret-value" })), "legacy contents");
	assert.equal(dec(mod.decryptDriveBytes(legacyEncrypt(plain, "setup-token-value"), { EP_SETUP_TOKEN: "setup-token-value" })), "legacy contents");
	// A short dedicated key that used to be accepted.
	assert.equal(dec(mod.decryptDriveBytes(legacyEncrypt(plain, "abc"), { DRIVE_ENCRYPTION_KEY: "abc" })), "legacy contents");
	// Legacy data also opens after a strong key is configured (read-only fallback),
	// while new data is written under the strong key only.
	const env = { DRIVE_ENCRYPTION_KEY: STRONG };
	assert.equal(dec(mod.decryptDriveBytes(legacyEncrypt(plain, ""), env)), "legacy contents");
	assert.throws(() => mod.decryptDriveBytes(mod.encryptDriveBytes(plain, env), {}), /Could not decrypt/);
	// Plaintext passes through untouched.
	assert.equal(dec(mod.decryptDriveBytes(plain, {})), "legacy contents");
});

test("encryption policy fails closed for writes, degrades for reads", async () => {
	const brokenDb = { prepare: () => ({ run: async () => { throw new Error("db down"); }, bind: () => ({ first: async () => { throw new Error("db down"); } }), first: async () => { throw new Error("db down"); } }) };
	assert.deepEqual(await mod.getDriveEncryptionPolicy(brokenDb), { mode: "off", userIds: [], updatedAt: null });
	await assert.rejects(() => mod.getDriveEncryptionPolicy(brokenDb, { forWrite: true }), /refusing to store/);
	await assert.rejects(() => mod.getDriveEncryptionPolicy(undefined, { forWrite: true }), /refusing to store/);
	assert.deepEqual(await mod.getDriveEncryptionPolicy(undefined), { mode: "off", userIds: [], updatedAt: null });
});

test("quarantine semantics: only an explicit release lifts it", () => {
	const rec = (quarantineState) => ({ quarantineState });
	assert.equal(mod.isQuarantinedFromRecords([]), false);
	assert.equal(mod.isQuarantinedFromRecords([rec("none")]), false);
	assert.equal(mod.isQuarantinedFromRecords([rec("quarantined")]), true);
	// A newer clean/flagged/skipped scan (state "none") must not lift quarantine,
	// whichever order the records are listed in.
	assert.equal(mod.isQuarantinedFromRecords([rec("quarantined"), rec("none")]), true);
	assert.equal(mod.isQuarantinedFromRecords([rec("none"), rec("quarantined")]), true);
	// Explicit release does.
	assert.equal(mod.isQuarantinedFromRecords([rec("released"), rec("none")]), false);
	assert.equal(mod.isQuarantinedFromRecords([rec("released"), rec("quarantined")]), true);
});

test("isQuarantined fails closed on DB error and recovers afterwards", async () => {
	let dbDown = true;
	let quarantinedRow = null;
	const env = {
		DB: {
			prepare: () => ({
				run: async () => { if (dbDown) throw new Error("db down"); return {}; },
				bind: () => ({ first: async () => { if (dbDown) throw new Error("db down"); return quarantinedRow; } }),
				first: async () => { if (dbDown) throw new Error("db down"); return quarantinedRow; },
			}),
		},
	};
	assert.equal(await mod.isQuarantined(env, "item-1"), true);
	dbDown = false;
	assert.equal(await mod.isQuarantined(env, "item-1"), false);
	quarantinedRow = { quarantine_state: "quarantined" };
	assert.equal(await mod.isQuarantined(env, "item-1"), true);
});
