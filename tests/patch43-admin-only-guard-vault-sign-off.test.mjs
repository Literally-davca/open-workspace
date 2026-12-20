import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(path, "utf8");
const en = JSON.parse(read("src/lib/i18n/en.json"));
const cs = JSON.parse(read("public/locales/cs.json"));

// David, 2026-12-20: OpenGuard is a plugin + Admin setting, never an app;
// OpenVault likewise only in Admin; OpenSign is completely disabled until
// a signing authority / certification exists.
test("guard and vault are admin-only modules without app tiles", () => {
	const modules = read("src/lib/workspace/modules.ts");
	assert.match(modules, /id: "guard"[^}]*adminOnly: true/);
	assert.match(modules, /id: "vault"[^}]*adminOnly: true/);
	assert.doesNotMatch(modules, /app-guard|app-vault|app-sign/);
	for (const file of ["src/lib/apps/availability-utils.ts", "src/components/apps-menu.tsx"]) {
		assert.doesNotMatch(read(file), /app-guard|app-vault|app-sign/, file);
	}
});

test("guard and vault screens live under the admin layout and nav", () => {
	assert.ok(existsSync("src/app/(admin)/guard/page.tsx"));
	assert.ok(existsSync("src/app/(admin)/vault/page.tsx"));
	assert.equal(existsSync("src/app/guard/page.tsx"), false);
	assert.equal(existsSync("src/app/vault/page.tsx"), false);
	assert.match(read("src/app/(admin)/guard/layout.tsx"), /WorkspaceModuleGate moduleId="guard"/);
	assert.match(read("src/app/(admin)/vault/layout.tsx"), /WorkspaceModuleGate moduleId="vault"/);
	const nav = read("src/components/admin-nav.tsx");
	assert.match(nav, /href: "\/guard", labelKey: "apps\.guard"/);
	assert.match(nav, /href: "\/vault", labelKey: "apps\.vault"/);
	const home = read("src/app/(admin)/admin/page.tsx");
	assert.match(home, /href: "\/guard",\s+titleKey: "apps\.guard",\s+descriptionKey: "admin\.section\.guard"/);
	assert.match(home, /href: "\/vault",\s+titleKey: "apps\.vault",\s+descriptionKey: "admin\.section\.vault"/);
	assert.match(read("src/components/admin-page-titles.ts"), /"\/guard": "apps\.guard"/);
	assert.match(read("src/components/admin-page-titles.ts"), /"\/vault": "apps\.vault"/);
	for (const key of ["admin.section.guard", "admin.section.vault", "plugins.unavailable"]) {
		assert.ok(en[key], `en ${key}`);
		assert.ok(cs[key], `cs ${key}`);
	}
	// The moved pages use the admin shell, not their own app header.
	for (const file of ["src/app/(admin)/guard/page.tsx", "src/app/(admin)/vault/page.tsx"]) {
		assert.doesNotMatch(read(file), /AppHeader/, file);
	}
	// Guard test scans are admin-only now, like rules and incidents.
	for (const file of ["src/app/api/guard/scan/route.ts", "src/app/api/guard/scan-file/route.ts"]) {
		assert.match(read(file), /requireGuardAdmin/, file);
	}
});

test("sign is hard-disabled: cannot be enabled whatever the DB says", () => {
	const modules = read("src/lib/workspace/modules.ts");
	assert.match(modules, /id: "sign"[^}]*defaultEnabled: false, unavailable: true/);
	assert.match(modules, /if \(mod\.unavailable\) map\[mod\.id\] = false/);
	assert.match(modules, /if \(enabled && isWorkspaceModuleUnavailable\(moduleId\)\) enabled = false/);
	const api = read("src/app/api/admin/modules/route.ts");
	assert.match(api, /isWorkspaceModuleUnavailable/);
	assert.match(api, /status: 403/);
	const plugins = read("src/app/(admin)/plugins/page.tsx");
	assert.match(plugins, /disabled=\{savingId === mod\.id \|\| mod\.unavailable\}/);
	assert.match(plugins, /plugins\.unavailable/);
});
