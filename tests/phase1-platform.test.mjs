import test from "node:test";
import assert from "node:assert/strict";

import { resolveModuleAccess, resolveModuleAccessDetailed, accessLevelAtLeast, requiredLevelForRequest, moduleIdForApiPath } from "../src/lib/workspace/module-access.ts";
import { sanitizeAppsMenuLayout, appCategoryForId } from "../src/lib/workspace/apps-menu-prefs.ts";
import { evaluateToolPolicy, inferToolModuleId, inferToolIsWrite, toolCategory } from "../src/lib/agent/tool-policies.ts";
import { encryptApiKey, decryptApiKey, validateUserProviderInput, byoEncryptionSecret } from "../src/lib/agent/user-provider.ts";
import { sanitizeAiProviderPolicy } from "../src/lib/workspace/preferences.ts";

test("module-access: admin manager; business modules admin-only default; ordinary modules write for signed-in", () => {
	assert.equal(resolveModuleAccess({ id: "u1", role: "admin" }, "crm", []), "manager");
	assert.equal(resolveModuleAccess({ id: "u1", role: "user", isPrimaryAdmin: true }, "crm", []), "manager");
	assert.equal(resolveModuleAccess({ id: "u2", role: "user" }, "crm", []), "none");
	assert.equal(resolveModuleAccess({ id: "u2", role: "user" }, "warehouse", []), "none");
	assert.equal(resolveModuleAccess({ id: "u2", role: "user" }, "drive", []), "write");
	// Ordinary modules are usable by signed-in members without a grant.
	for (const moduleId of ["mail", "calendar", "docs", "tasks", "chat", "tables", "sites", "mind", "automate", "market"]) {
		assert.equal(resolveModuleAccess({ id: "u2", role: "user" }, moduleId, []), "write", moduleId);
	}
	// Business / admin-only modules stay admin-only without a grant.
	for (const moduleId of ["crm", "dashboards", "accounting", "warehouse", "guard", "vault", "sign"]) {
		assert.equal(resolveModuleAccess({ id: "u2", role: "user" }, moduleId, []), "none", moduleId);
	}
	// Guests only get Drive by default.
	assert.equal(resolveModuleAccess({ id: "g1", role: "guest" }, "drive", []), "write");
	assert.equal(resolveModuleAccess({ id: "g1", role: "guest" }, "mail", []), "none");
	// Detailed resolver distinguishes explicit grants from defaults
	// (legacy warehouse/accounting lists only apply without a grant).
	assert.deepEqual(resolveModuleAccessDetailed({ id: "u2", role: "user" }, "warehouse", []),
		{ level: "none", explicit: false, source: "default" });
	assert.equal(resolveModuleAccessDetailed({ id: "u2", role: "user" }, "warehouse", [
		{ id: "x", moduleId: "warehouse", subjectType: "user", subjectId: "u2", level: "read", updatedAt: 1 },
	]).explicit, true);
});

test("module-access: required level follows the HTTP method (read cannot write)", () => {
	assert.equal(requiredLevelForRequest({ method: "GET" }), "read");
	assert.equal(requiredLevelForRequest({ method: "POST" }), "write");
	assert.equal(requiredLevelForRequest({ method: "DELETE" }), "write");
	assert.equal(requiredLevelForRequest({ method: "POST", url: "https://x/api/crm/records/search" }), "read");
});

test("module-access: API path mapping for the proxy gate", () => {
	assert.equal(moduleIdForApiPath("/api/messages"), "mail");
	assert.equal(moduleIdForApiPath("/api/calendar/events"), "calendar");
	assert.equal(moduleIdForApiPath("/api/workspace/files", new URLSearchParams("kind=sheet")), "sheets");
	assert.equal(moduleIdForApiPath("/api/workspace/forms/abc/submit"), null); // public submit
	assert.equal(moduleIdForApiPath("/api/crm/records"), null); // own guard
	assert.equal(moduleIdForApiPath("/api/profile/apps-menu"), null);
});

test("module-access: precedence user > highest group > role", () => {
	const grants = [
		{ id: "g1", moduleId: "crm", subjectType: "role", subjectId: "user", level: "read", updatedAt: 1 },
		{ id: "g2", moduleId: "crm", subjectType: "group", subjectId: "sales", level: "write", updatedAt: 1 },
		{ id: "g3", moduleId: "crm", subjectType: "group", subjectId: "leads", level: "manager", updatedAt: 1 },
		{ id: "g4", moduleId: "crm", subjectType: "user", subjectId: "u-blocked", level: "none", updatedAt: 1 },
	];

	// Role only -> read
	assert.equal(resolveModuleAccess({ id: "u-plain", role: "user" }, "crm", grants), "read");
	// Group overrides role -> highest group (manager)
	assert.equal(resolveModuleAccess({ id: "u-sales", role: "user", groupIds: ["sales", "leads"] }, "crm", grants), "manager");
	// Explicit user grant overrides group & role (even to 'none')
	assert.equal(resolveModuleAccess({ id: "u-blocked", role: "user", groupIds: ["leads"] }, "crm", grants), "none");
	assert.equal(accessLevelAtLeast("write", "read"), true);
	assert.equal(accessLevelAtLeast("read", "write"), false);
});

test("apps-menu-prefs: sanitizes duplicates, custom folders, and categorizes apps", () => {
	const clean = sanitizeAppsMenuLayout({
		pinned: ["app-crm", "app-crm", "  ", "app-drive"],
		hidden: ["app-market"],
		order: ["app-drive", "app-crm"],
		folders: [
			{ id: "f1", name: "Sales", appIds: ["app-crm", "app-crm", "app-dashboards"] },
			{ id: "f1", name: "Duplicate", appIds: [] },
			{ id: "", name: "Invalid", appIds: [] },
		],
	});
	assert.deepEqual(clean.pinned, ["app-crm", "app-drive"]);
	assert.deepEqual(clean.hidden, ["app-market"]);
	assert.equal(clean.folders.length, 1);
	assert.deepEqual(clean.folders[0].appIds, ["app-crm", "app-dashboards"]);
	assert.equal(appCategoryForId("app-crm"), "business");
	assert.equal(appCategoryForId("app-email"), "communication");
	assert.equal(appCategoryForId("app-drive"), "office");
});

test("tool-policies: enforces tool > module specificity, read vs write, and confirmMode", () => {
	assert.equal(inferToolModuleId("crm_add_activity"), "crm");
	assert.equal(inferToolModuleId("warehouse_propose_movement"), "warehouse");

	const policies = [
		{ id: "p1", targetType: "module", targetId: "crm", subjectType: "role", subjectId: "user", access: "read", confirmMode: "always", updatedAt: 1 },
		{ id: "p2", targetType: "tool", targetId: "crm_add_activity", subjectType: "user", subjectId: "u-sales", access: "write", confirmMode: "auto", updatedAt: 1 },
	];

	// Regular user can read crm, cannot write crm
	assert.deepEqual(
		evaluateToolPolicy({ id: "u-plain", role: "user" }, { name: "crm_list", isWrite: false }, policies),
		{ allowed: true, confirmMode: "always" },
	);
	assert.deepEqual(
		evaluateToolPolicy({ id: "u-plain", role: "user" }, { name: "crm_add_activity", isWrite: true }, policies),
		{ allowed: false, confirmMode: "always" },
	);
	// Specific user tool override grants write + auto confirm
	assert.deepEqual(
		evaluateToolPolicy({ id: "u-sales", role: "user" }, { name: "crm_add_activity", isWrite: true }, policies),
		{ allowed: true, confirmMode: "auto" },
	);
});

test("byo-ai-provider: AES-GCM encryption round-trip and admin allow-list validation", async () => {
	const enc = await encryptApiKey("sk-test-secret-12345", "super-secret-salt");
	assert.ok(enc.startsWith("v1:"));
	assert.notEqual(enc, "sk-test-secret-12345");
	assert.equal(await decryptApiKey(enc, "super-secret-salt"), "sk-test-secret-12345");

	const disabledPolicy = sanitizeAiProviderPolicy({ allowUserByoKeys: false, allowedPresets: ["openai"] });
	assert.throws(() => validateUserProviderInput({ preset: "openai" }, disabledPolicy), /disabled/i);

	const enabledPolicy = sanitizeAiProviderPolicy({ allowUserByoKeys: true, allowedPresets: ["openai", "custom"] });
	assert.throws(() => validateUserProviderInput({ preset: "groq" }, enabledPolicy), /not enabled/i);
	assert.throws(() => validateUserProviderInput({ preset: "custom", baseUrl: "http://insecure.local" }, enabledPolicy), /HTTPS/i);
	assert.deepEqual(
		validateUserProviderInput({ preset: "custom", baseUrl: "https://llm.example.com/v1/", model: "llama3" }, enabledPolicy),
		{ preset: "custom", baseUrl: "https://llm.example.com/v1", model: "llama3" },
	);
});

test("tool-policies: category layer and most-restrictive group win", () => {
	assert.equal(toolCategory({ name: "crm_list" }), "business");
	assert.equal(toolCategory({ name: "send_email" }), "communication");
	assert.equal(inferToolIsWrite({ name: "crm_delete_record", confirmInChat: true }), true);
	assert.equal(inferToolIsWrite({ name: "crm_list" }), false);
	assert.equal(inferToolIsWrite({ name: "anything", readOnly: true }), false);

	const policies = [
		{ id: "c1", targetType: "category", targetId: "business", subjectType: "role", subjectId: "user", access: "read", confirmMode: "always", updatedAt: 1 },
		{ id: "m1", targetType: "module", targetId: "crm", subjectType: "role", subjectId: "user", access: "write", confirmMode: "always", updatedAt: 1 },
	];
	// Category beats module: CRM writes are blocked by the business rule.
	assert.equal(evaluateToolPolicy({ id: "u1", role: "user" }, { name: "crm_create_record", isWrite: true }, policies).allowed, false);
	assert.equal(evaluateToolPolicy({ id: "u1", role: "user" }, { name: "crm_list", isWrite: false }, policies).allowed, true);

	const groupPolicies = [
		{ id: "g1", targetType: "module", targetId: "crm", subjectType: "group", subjectId: "sales", access: "write", confirmMode: "auto", updatedAt: 1 },
		{ id: "g2", targetType: "module", targetId: "crm", subjectType: "group", subjectId: "restricted", access: "read", confirmMode: "always", updatedAt: 1 },
	];
	// Being in a restricted group never widens access.
	assert.deepEqual(
		evaluateToolPolicy({ id: "u1", role: "user", groupIds: ["sales", "restricted"] }, { name: "crm_create_record", isWrite: true }, groupPolicies),
		{ allowed: false, confirmMode: "always" },
	);
});

test("byo: encryption secret is fail-closed (no known fallback)", () => {
	assert.equal(byoEncryptionSecret({}), null);
	assert.equal(byoEncryptionSecret({ AUTH_SECRET: "x".repeat(64) }), null);
	assert.equal(byoEncryptionSecret({ DRIVE_ENCRYPTION_KEY: "short" }), null);
	assert.equal(byoEncryptionSecret({ DRIVE_ENCRYPTION_KEY: "k".repeat(32) }), "k".repeat(32));
	assert.equal(
		byoEncryptionSecret({ AI_BYO_ENCRYPTION_KEY: "a".repeat(32), DRIVE_ENCRYPTION_KEY: "k".repeat(32) }),
		"a".repeat(32),
	);
});
