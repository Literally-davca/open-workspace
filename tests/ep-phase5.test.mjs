import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createWopiToken, sanitizeWopiFileId, verifyWopiToken } from "../src/lib/drive/collabora.ts";
import { parseImapCommand } from "../server/runtime/imap-parser.ts";
import { isFeatureEnabled } from "../src/lib/features/ep-features.ts";
import { resolveWorkspaceAppIcon, WORKSPACE_APP_ICONS } from "../src/lib/apps/workspace-icons.ts";
import { BUILTIN_TEMPLATES, classifyDriveFile, workspaceFileUrl } from "../src/lib/workspace/files.ts";
import { parseWorkspaceSearchQuery } from "../src/lib/workspace/search-query.ts";
import { blobStorageKey, computeBlobHash } from "../src/lib/drive/versions.ts";
import { createLiveKitToken, sanitizeRoomCode } from "../src/lib/workspace/livekit.ts";
import { defaultEnabledModulesMap } from "../src/lib/workspace/modules.ts";
import { decryptDriveBytes, encryptDriveBytes, isEncryptedDrivePayload, shouldEncryptDriveForUser } from "../src/lib/drive/encryption.ts";

test("Collabora WOPI tokens sign, verify, reject tampering, and sanitize file IDs", () => {
	const env = { WOPI_SECRET: "test-wopi-secret-xyz" };
	const { token } = createWopiToken(env, {
		fileId: "doc_123",
		filename: "smlouva.docx",
		userId: "usr_1",
		userName: "David",
		canWrite: true,
	});

	const valid = verifyWopiToken(env, token);
	assert.equal(valid?.fileId, "doc_123");
	assert.equal(valid?.canWrite, true);

	assert.equal(verifyWopiToken(env, `${token}tampered`), null);
	assert.equal(sanitizeWopiFileId("doc_123.docx"), "doc_123.docx");
	assert.throws(() => sanitizeWopiFileId("../../etc/passwd"));
});

test("classic IMAP4rev1 command parser handles quoted arguments and UID commands", () => {
	const login = parseImapCommand('A001 LOGIN "david@emptypockets.eu" "my secret pass"');
	assert.deepEqual(login, {
		tag: "A001",
		command: "LOGIN",
		args: ['"david@emptypockets.eu"', '"my secret pass"'],
	});

	const fetch = parseImapCommand("A002 UID FETCH 1:* (FLAGS RFC822.SIZE)");
	assert.equal(fetch?.tag, "A002");
	assert.equal(fetch?.command, "UID");
	assert.equal(fetch?.args[0], "FETCH");
});

test("registrationLocked and collabora feature toggles work via env", async () => {
	assert.equal(await isFeatureEnabled("registrationLocked", { FEATURE_REGISTRATION_LOCKED: "1" }), true);
	assert.equal(await isFeatureEnabled("registrationLocked", { FEATURE_REGISTRATION_LOCKED: "0" }), false);
	assert.equal(await isFeatureEnabled("collabora", { FEATURE_COLLABORA: "1" }), true);
});

test("all 8 custom Workspace app SVG icons exist in public/icons/apps", () => {
	for (const relPath of Object.values(WORKSPACE_APP_ICONS)) {
		const abs = path.join(process.cwd(), "public", relPath.replace(/^\//, ""));
		assert.ok(fs.existsSync(abs), `Missing icon file: ${abs}`);
	}
});

test("resolveWorkspaceAppIcon maps app IDs and legacy /app-icons paths to custom SVGs", () => {
	assert.equal(resolveWorkspaceAppIcon("app-email"), "/icons/apps/mail.svg");
	assert.equal(resolveWorkspaceAppIcon("/app-icons/app-drive.png"), "/icons/apps/drive.svg");
	assert.equal(resolveWorkspaceAppIcon("/app-icons/app-calendar.png"), "/icons/apps/calendar.svg");
	assert.equal(resolveWorkspaceAppIcon("/icons/apps/custom.svg"), "/icons/apps/custom.svg");
});

test("oidc config defaults allowUnverifiedEmailLink to true and availability-utils exposes Docs, Sheets, Slides", () => {
	const oidcSource = fs.readFileSync(path.join(process.cwd(), "src/lib/auth/oidc.ts"), "utf8");
	assert.match(oidcSource, /allowUnverifiedEmailLink:\s*readEnv\(env,\s*"OIDC_ALLOW_UNVERIFIED_EMAIL_LINK"\)\.toLowerCase\(\)\s*!==\s*"false"/);
	assert.match(oidcSource, /claims\.emailVerified === false && !config\.allowUnverifiedEmailLink/);

	const availSource = fs.readFileSync(path.join(process.cwd(), "src/lib/apps/availability-utils.ts"), "utf8");
	assert.match(availSource, /id:\s*"app-docs"/);
	assert.match(availSource, /id:\s*"app-sheets"/);
	assert.match(availSource, /id:\s*"app-slides"/);
	assert.doesNotMatch(availSource, /id:\s*"app-shared-drives"/);
	assert.match(availSource, /resolveWorkspaceAppIcon/);
});

test("workspace files classifier, URLs, templates, and global Ctrl+K search query parser work", () => {
	assert.equal(classifyDriveFile("Notes.epdoc", "application/octet-stream"), "doc");
	assert.equal(classifyDriveFile("Budget.xlsx", "application/octet-stream"), "sheet");
	assert.equal(classifyDriveFile("Deck.pptx", "application/octet-stream"), "slide");
	assert.equal(workspaceFileUrl("doc", "drv_1"), "/docs/drv_1");
	assert.equal(workspaceFileUrl("sheet", "drv_2"), "/sheets/drv_2");
	assert.equal(workspaceFileUrl("slide", "drv_3"), "/slides/drv_3");
	assert.ok(BUILTIN_TEMPLATES.some((t) => t.kind === "doc"));
	assert.ok(BUILTIN_TEMPLATES.some((t) => t.kind === "sheet"));
	assert.ok(BUILTIN_TEMPLATES.some((t) => t.kind === "slide"));

	const parsed = parseWorkspaceSearchQuery("from:david@emptypockets.eu is:unread type:doc after:2026-01-01 quarterly report");
	assert.equal(parsed.from, "david@emptypockets.eu");
	assert.equal(parsed.unread, true);
	assert.equal(parsed.driveType, "doc");
	assert.equal(parsed.after, "2026-01-01");
	assert.equal(parsed.text, "quarterly report");
});

test("all 12 vendored AGPL-3.0 plugins exist in packages/ with LICENSE files", () => {
	const expected = [
		"app-booking", "app-calendar", "app-contacts", "app-drive", "app-email", "app-launcher",
		"db-postgres", "db-postgres-js", "email-client", "email-notes", "email-smtp", "email-unified-inbox",
	];
	for (const id of expected) {
		const dir = path.join(process.cwd(), "packages", `plugin-${id}`);
		assert.ok(fs.existsSync(path.join(dir, "package.json")), `Missing package.json in plugin-${id}`);
		assert.ok(fs.existsSync(path.join(dir, "LICENSE")), `Missing LICENSE in plugin-${id}`);
	}
});

test("git-style Drive version hashing is deterministic and content-addressed", () => {
	const h1 = computeBlobHash("hello workspace");
	const h2 = computeBlobHash("hello workspace");
	const h3 = computeBlobHash("hello workspace v2");
	assert.equal(h1, h2);
	assert.notEqual(h1, h3);
	assert.equal(h1.length, 64);
	assert.equal(blobStorageKey(h1), `drive-blobs/${h1.slice(0, 2)}/${h1}`);
});

test("LiveKit HS256 JWT token signing and room code sanitization work", () => {
	assert.equal(sanitizeRoomCode("Team-Sync_01"), "team-sync_01");
	assert.throws(() => sanitizeRoomCode("ab"));
	const jwt = createLiveKitToken(
		{ apiKey: "devkey", apiSecret: "devsecret" },
		{ identity: "usr_1", name: "David", room: "team-sync" },
	);
	const parts = jwt.split(".");
	assert.equal(parts.length, 3);
	const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
	assert.equal(payload.iss, "devkey");
	assert.equal(payload.sub, "usr_1");
	assert.equal(payload.video.room, "team-sync");
	assert.equal(payload.video.roomJoin, true);
});

test("default workspace modules enable ONLY drive by default", () => {
	const map = defaultEnabledModulesMap();
	assert.equal(map.drive, true);
	for (const [key, enabled] of Object.entries(map)) {
		if (key !== "drive") assert.equal(enabled, false, `Module ${key} should default to false`);
	}
});

test("Drive AES-256-GCM encryption round-trips, passes through plaintext, and enforces user policy", () => {
	const env = { DRIVE_ENCRYPTION_KEY: "unit-test-drive-key" };
	const plain = new TextEncoder().encode("Top secret workspace document");
	const enc = encryptDriveBytes(plain, env);
	assert.equal(isEncryptedDrivePayload(enc), true);
	assert.equal(isEncryptedDrivePayload(plain), false);
	assert.deepEqual(decryptDriveBytes(enc, env), plain);
	assert.deepEqual(decryptDriveBytes(plain, env), plain);

	assert.equal(shouldEncryptDriveForUser({ mode: "off", userIds: ["u1"], updatedAt: null }, "u1"), false);
	assert.equal(shouldEncryptDriveForUser({ mode: "all", userIds: [], updatedAt: null }, "u2"), true);
	assert.equal(shouldEncryptDriveForUser({ mode: "selected", userIds: ["u1"], updatedAt: null }, "u1"), true);
	assert.equal(shouldEncryptDriveForUser({ mode: "selected", userIds: ["u1"], updatedAt: null }, "u2"), false);
});
