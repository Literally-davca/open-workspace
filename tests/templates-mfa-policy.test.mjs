import assert from "node:assert/strict";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp("templates-mfa-policy", `
	export { encryptTotpSecret, decryptTotpSecret, upgradedTotpSecret, isEncryptedTotpSecret, TotpEncryptionKeyError } from "./src/lib/auth/totp-secret.ts";
	export { evaluateMfaPolicy, getMfaPolicy, setMfaPolicy, normalizeMfaPolicy } from "./src/lib/auth/mfa-policy.ts";
	export { beginMfaEnrollment, confirmMfaEnrollment, verifySecondFactor } from "./src/lib/auth/mfa.ts";
	export { totp } from "./src/lib/auth/totp.ts";
	export { BUILTIN_TEMPLATES, localizeBuiltinTemplate, templatePreviewLines, isValidTemplateContent, parseSlideTemplateContent } from "./src/lib/workspace/files.ts";
`, {
	// Branding pulls in generated plugin modules that a fresh worktree lacks;
	// enrolment only needs the app name for the otpauth issuer.
	mocks: {
		"@/lib/branding/service": "export async function getBranding(){return {appName:'Open Workspace'}}",
	},
});

const KEY = "test-totp-key-that-is-long-enough-0123456789";
const keyEnv = { TOTP_ENCRYPTION_KEY: KEY };
const SECRET = "JBSWY3DPEHPK3PXP";
const seed = `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES ('u1', 'u1@example.com', 'hash', 'U', 'user', 1);`;

test("totp secret encryption round-trips and is bound to the user", () => {
	const stored = app.encryptTotpSecret(SECRET, "u1", keyEnv);
	assert.ok(stored.startsWith("eptotp1:"));
	assert.ok(!stored.includes(SECRET));
	assert.equal(app.decryptTotpSecret(stored, "u1", keyEnv), SECRET);
	assert.throws(() => app.decryptTotpSecret(stored, "u2", keyEnv), app.TotpEncryptionKeyError);
	assert.throws(() => app.decryptTotpSecret(stored, "u1", {}), app.TotpEncryptionKeyError);
});

test("enrolment storage fails closed without a strong key", () => {
	assert.throws(() => app.encryptTotpSecret(SECRET, "u1", {}), app.TotpEncryptionKeyError);
	assert.throws(() => app.encryptTotpSecret(SECRET, "u1", { TOTP_ENCRYPTION_KEY: "short" }), app.TotpEncryptionKeyError);
	assert.throws(() => app.encryptTotpSecret(SECRET, "u1", { TOTP_ENCRYPTION_KEY: "change-me" }), app.TotpEncryptionKeyError);
	// DRIVE_ENCRYPTION_KEY is the documented fallback.
	const stored = app.encryptTotpSecret(SECRET, "u1", { DRIVE_ENCRYPTION_KEY: KEY });
	assert.equal(app.decryptTotpSecret(stored, "u1", { DRIVE_ENCRYPTION_KEY: KEY }), SECRET);
});

test("legacy plaintext secrets still read and upgrade to ciphertext", () => {
	assert.equal(app.decryptTotpSecret(SECRET, "u1", {}), SECRET);
	const upgraded = app.upgradedTotpSecret(SECRET, "u1", keyEnv);
	assert.ok(app.isEncryptedTotpSecret(upgraded));
	assert.equal(app.decryptTotpSecret(upgraded, "u1", keyEnv), SECRET);
	assert.equal(app.upgradedTotpSecret(upgraded, "u1", keyEnv), null, "already encrypted");
	assert.equal(app.upgradedTotpSecret(SECRET, "u1", {}), null, "no key yet");
	assert.throws(() => app.decryptTotpSecret("not a secret!!", "u1", keyEnv), app.TotpEncryptionKeyError);
});

test("enrolment stores ciphertext, confirm and login verify, recovery code is one-time", async (t) => {
	const { env, sqlite } = await newDatabase(t, seed);
	const fullEnv = { ...env, ...keyEnv };
	const enrollment = await app.beginMfaEnrollment(fullEnv, { id: "u1", email: "u1@example.com" });
	const stored = sqlite.prepare("SELECT totp_secret AS s FROM users WHERE id = 'u1'").get().s;
	assert.ok(stored.startsWith("eptotp1:"), "stored secret is ciphertext");
	assert.ok(!stored.includes(enrollment.secret));
	assert.ok(enrollment.qrSvg.includes("<svg"));

	const user = { id: "u1", totpSecret: stored, totpEnabled: false };
	const code = await app.totp(enrollment.secret);
	const confirmed = await app.confirmMfaEnrollment(fullEnv, user, code);
	assert.equal(confirmed.ok, true);
	assert.equal(confirmed.recoveryCodes.length, 8);

	const enabled = { id: "u1", totpSecret: stored, totpEnabled: true };
	// The confirming code is spent; a recovery code works exactly once.
	assert.equal(await app.verifySecondFactor(fullEnv, enabled, code), null);
	assert.equal(await app.verifySecondFactor(fullEnv, enabled, confirmed.recoveryCodes[0]), "recovery");
	assert.equal(await app.verifySecondFactor(fullEnv, enabled, confirmed.recoveryCodes[0]), null);
});

test("enrolment without an encryption key is refused, nothing stored", async (t) => {
	const { env, sqlite } = await newDatabase(t, seed);
	await assert.rejects(
		() => app.beginMfaEnrollment(env, { id: "u1", email: "u1@example.com" }),
		app.TotpEncryptionKeyError,
	);
	assert.equal(sqlite.prepare("SELECT totp_secret AS s FROM users WHERE id = 'u1'").get().s, null);
});

test("a legacy plaintext secret is upgraded on first successful verify", async (t) => {
	const { env, sqlite } = await newDatabase(
		t,
		seed.replace("created_at)", "totp_secret, totp_enabled, created_at)").replace("'user', 1)", `'user', '${SECRET}', 1, 1)`),
	);
	const fullEnv = { ...env, ...keyEnv };
	const user = { id: "u1", totpSecret: SECRET, totpEnabled: true };
	assert.equal(await app.verifySecondFactor(fullEnv, user, await app.totp(SECRET)), "totp");
	const stored = sqlite.prepare("SELECT totp_secret AS s FROM users WHERE id = 'u1'").get().s;
	assert.ok(stored.startsWith("eptotp1:"), "plaintext upgraded after verify");
});

test("mfa policy evaluation: coverage, grace, setup-required, satisfied", () => {
	const start = new Date("2026-01-01T00:00:00Z");
	const policy = { enforcement: "all", graceDays: 14, enforcedSince: start };
	const user = { role: "user", createdAt: new Date("2025-06-01T00:00:00Z") };
	assert.equal(app.evaluateMfaPolicy(policy, user, true, start).state, "satisfied");
	assert.equal(app.evaluateMfaPolicy(policy, user, false, new Date("2026-01-10T00:00:00Z")).state, "grace");
	const after = app.evaluateMfaPolicy(policy, user, false, new Date("2026-01-16T00:00:00Z"));
	assert.equal(after.state, "setup-required");
	assert.equal(after.deadline.toISOString(), "2026-01-15T00:00:00.000Z");
	// A new account gets its grace from creation, not from policy start.
	const fresh = { role: "user", createdAt: new Date("2026-02-01T00:00:00Z") };
	assert.equal(app.evaluateMfaPolicy(policy, fresh, false, new Date("2026-02-10T00:00:00Z")).state, "grace");
	// Admins-only does not cover plain users; off covers nobody.
	assert.equal(app.evaluateMfaPolicy({ ...policy, enforcement: "admins" }, user, false, start).state, "not-covered");
	assert.equal(app.evaluateMfaPolicy({ ...policy, enforcement: "admins" }, { ...user, role: "admin" }, false, start).state, "grace");
	assert.equal(app.evaluateMfaPolicy({ enforcement: "off", graceDays: 14, enforcedSince: null }, user, false, start).state, "not-covered");
	// Zero grace means setup at the next sign-in.
	assert.equal(app.evaluateMfaPolicy({ ...policy, graceDays: 0 }, user, false, new Date(start.getTime() + 1000)).state, "setup-required");
	assert.deepEqual(app.normalizeMfaPolicy({ mfaEnforcement: "bogus", mfaGraceDays: 999 }), {
		enforcement: "off",
		graceDays: 90,
		enforcedSince: null,
	});
});

test("mfa policy persists; widening restarts grace, retuning keeps the start", async (t) => {
	const { env, sqlite } = await newDatabase(t, seed);
	assert.equal((await app.getMfaPolicy(env)).enforcement, "off");
	const t0 = new Date("2026-01-01T00:00:00Z");
	await app.setMfaPolicy(env, { enforcement: "admins", graceDays: 7 }, t0);
	let policy = await app.getMfaPolicy(env);
	assert.equal(policy.enforcement, "admins");
	assert.equal(policy.enforcedSince.getTime(), t0.getTime());
	// Retune grace only: start stays.
	await app.setMfaPolicy(env, { enforcement: "admins", graceDays: 30 }, new Date("2026-01-05T00:00:00Z"));
	policy = await app.getMfaPolicy(env);
	assert.equal(policy.graceDays, 30);
	assert.equal(policy.enforcedSince.getTime(), t0.getTime());
	// Widen to everyone: clock restarts so newly covered users get full grace.
	await app.setMfaPolicy(env, { enforcement: "all", graceDays: 30 }, new Date("2026-02-01T00:00:00Z"));
	policy = await app.getMfaPolicy(env);
	assert.equal(policy.enforcedSince.toISOString(), "2026-02-01T00:00:00.000Z");
	await app.setMfaPolicy(env, { enforcement: "off", graceDays: 14 });
	policy = await app.getMfaPolicy(env);
	assert.equal(policy.enforcement, "off");
	assert.equal(policy.enforcedSince, null);
	// The migration created the templates table and policy columns.
	const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ep_workspace_templates'").all();
	assert.equal(tables.length, 1);
	const columns = sqlite.prepare("PRAGMA table_info(app_settings)").all().map((c) => c.name);
	for (const column of ["mfa_enforcement", "mfa_grace_days", "mfa_enforced_since"]) assert.ok(columns.includes(column), column);
});

test("builtin templates cover all kinds in cs and en, slides carry a real deck", () => {
	for (const kind of ["doc", "sheet", "slide"]) {
		const ofKind = app.BUILTIN_TEMPLATES.filter((tpl) => tpl.kind === kind);
		assert.ok(ofKind.length >= 3, `${kind} gallery`);
		for (const tpl of ofKind) {
			assert.ok(tpl.category, `${tpl.id} category`);
			assert.ok(tpl.cs?.name && tpl.cs?.content, `${tpl.id} cs variant`);
			assert.equal(app.isValidTemplateContent(kind, tpl.content), true, `${tpl.id} en content valid`);
			assert.equal(app.isValidTemplateContent(kind, tpl.cs.content), true, `${tpl.id} cs content valid`);
			const cs = app.localizeBuiltinTemplate(tpl, "cs");
			assert.equal(cs.name, tpl.cs.name);
			assert.ok(app.templatePreviewLines(kind, cs.content).length > 0, `${tpl.id} preview`);
		}
	}
	const pitch = app.BUILTIN_TEMPLATES.find((tpl) => tpl.id === "tpl-slide-pitch");
	assert.ok(app.parseSlideTemplateContent(pitch.content).length >= 4, "pitch deck is not blank");
	assert.equal(app.parseSlideTemplateContent("not json"), null);
	assert.equal(app.isValidTemplateContent("sheet", "{broken"), false);
	assert.equal(app.isValidTemplateContent("slide", "[]"), false);
	assert.equal(app.isValidTemplateContent("doc", "<h1>x</h1>"), true);
	assert.equal(app.isValidTemplateContent("sheet", ""), true, "blank start");
});

test("template previews are plain text lines per kind", () => {
	assert.deepEqual(app.templatePreviewLines("doc", "<h1>Title</h1><p>Body &amp; more</p><script>alert(1)</script>"), [
		"Title",
		"Body & more",
	]);
	const sheet = app.BUILTIN_TEMPLATES.find((tpl) => tpl.id === "tpl-sheet-budget");
	assert.ok(app.templatePreviewLines("sheet", sheet.content)[0].includes("Category"));
	const slide = app.BUILTIN_TEMPLATES.find((tpl) => tpl.id === "tpl-slide-school");
	assert.equal(app.templatePreviewLines("slide", app.localizeBuiltinTemplate(slide, "cs").content)[0], "Název tématu");
});
