#!/usr/bin/env node
/**
 * Starts the production server (dist/server.mjs) for the Playwright suite
 * against a throwaway data directory, so every e2e run begins from a truly
 * fresh install: empty SQLite database in DATA_DIR, registration locked,
 * first admin created by the spec through the real setup flow.
 *
 * Requires a prior `npm run build`. Playwright's webServer runs this script
 * and waits for /api/setup/status; locally you can also run it by hand and
 * point PLAYWRIGHT_BASE_URL at it.
 *
 * Env overrides: E2E_PORT (3100), E2E_DATA_DIR (test-results/e2e-data),
 * E2E_SETUP_TOKEN (e2e-setup-token).
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = join(root, "dist", "server.mjs");
if (!existsSync(serverEntry)) {
	console.error("dist/server.mjs is missing — run `npm run build` before the e2e suite.");
	process.exit(1);
}

const port = Number(process.env.E2E_PORT ?? 3100) || 3100;
const dataDir = resolve(root, process.env.E2E_DATA_DIR ?? join("test-results", "e2e-data"));
// The data dir is wiped below; refuse anything that is not a dedicated
// directory inside this checkout, so a stray E2E_DATA_DIR can never delete
// a real installation's data (or the checkout itself).
if (dataDir === root || !dataDir.startsWith(`${root}${sep}`)) {
	console.error(`Refusing to wipe E2E_DATA_DIR outside the checkout: ${dataDir}`);
	process.exit(1);
}
// Fresh install on every run: never reuse a previous run's database.
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

const env = {
	...process.env,
	NODE_ENV: "production",
	MAILFLARE_RUNTIME: "node",
	NEXT_TELEMETRY_DISABLED: "1",
	PORT: String(port),
	DATA_DIR: dataDir,
	APP_URL: `http://127.0.0.1:${port}`,
	EP_SETUP_TOKEN: process.env.E2E_SETUP_TOKEN ?? "e2e-setup-token",
	FEATURE_REGISTRATION_LOCKED: "1",
	FEATURE_COLLABORA: "0",
	// No inbound mail listener in tests (0 disables it).
	SMTP_INBOUND_PORT: "0",
};
// Determinism: the suite must never touch a configured external database or
// integration from the developer's/CI environment — local SQLite only.
for (const key of [
	"DATABASE_URL",
	"DATABASE_DRIVER",
	"DATABASE_AUTH_TOKEN",
	"GOTENBERG_URL",
	"COLLABORA_URL",
	"WOPI_SECRET",
	"LIVEKIT_INTERNAL_URL",
	"LIVEKIT_URL",
	"CLAMAV_HOST",
]) {
	delete env[key];
}

console.log(`e2e server: http://127.0.0.1:${port} (data dir ${dataDir})`);
const child = spawn(process.execPath, [serverEntry], { cwd: root, env, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => child.kill(signal));
}
child.on("exit", (code, signal) => {
	process.exit(code ?? (signal ? 1 : 0));
});
