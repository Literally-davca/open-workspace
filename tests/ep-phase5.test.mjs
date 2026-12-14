import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createWopiToken, sanitizeWopiFileId, verifyWopiToken } from "../src/lib/drive/collabora.ts";
import { parseImapCommand } from "../server/runtime/imap-parser.ts";
import { isFeatureEnabled } from "../src/lib/features/ep-features.ts";
import { resolveWorkspaceAppIcon, WORKSPACE_APP_ICONS } from "../src/lib/apps/workspace-icons.ts";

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

test("oidc config defaults allowUnverifiedEmailLink to true and availability-utils exposes shared drives & editor", () => {
	const oidcSource = fs.readFileSync(path.join(process.cwd(), "src/lib/auth/oidc.ts"), "utf8");
	assert.match(oidcSource, /allowUnverifiedEmailLink:\s*readEnv\(env,\s*"OIDC_ALLOW_UNVERIFIED_EMAIL_LINK"\)\.toLowerCase\(\)\s*!==\s*"false"/);
	assert.match(oidcSource, /claims\.emailVerified === false && !config\.allowUnverifiedEmailLink/);

	const availSource = fs.readFileSync(path.join(process.cwd(), "src/lib/apps/availability-utils.ts"), "utf8");
	assert.match(availSource, /id:\s*"app-shared-drives"/);
	assert.match(availSource, /id:\s*"app-editor"/);
	assert.match(availSource, /resolveWorkspaceAppIcon/);
});
