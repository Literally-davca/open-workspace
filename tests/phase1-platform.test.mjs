import test from "node:test";
import assert from "node:assert/strict";

import { resolveModuleAccess, accessLevelAtLeast } from "../src/lib/workspace/module-access.ts";
import { sanitizeAppsMenuLayout, appCategoryForId } from "../src/lib/workspace/apps-menu-prefs.ts";
import { evaluateToolPolicy, inferToolModuleId } from "../src/lib/agent/tool-policies.ts";
import { encryptApiKey, decryptApiKey, validateUserProviderInput } from "../src/lib/agent/user-provider.ts";
import { sanitizeAiProviderPolicy } from "../src/lib/workspace/preferences.ts";

test("module-access: admin/primary_admin always gets manager; newly enabled modules default to none for non-admin; drive defaults to write", () => {
	assert.equal(resolveModuleAccess({ id: "u1", role: "admin" }, "crm", []), "manager");
	assert.equal(resolveModuleAccess({ id: "u1", role: "user", isPrimaryAdmin: true }, "crm", []), "manager");
	assert.equal(resolveModuleAccess({ id: "u2", role: "user" }, "crm", []), "none");
	assert.equal(resolveModuleAccess({ id: "u2", role: "user" }, "warehouse", []), "none");
	assert.equal(resolveModuleAccess({ id: "u2", role: "user" }, "drive", []), "write");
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
