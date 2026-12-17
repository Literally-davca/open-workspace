/**
 * Shared constants for the Playwright config and the e2e specs, so the server
 * the config starts and the instance the specs seed can never drift apart.
 *
 * By default the suite runs against a disposable production instance that
 * `scripts/e2e-server.mjs` starts on E2E_PORT with a fresh SQLite data dir.
 * Set PLAYWRIGHT_BASE_URL to point the specs at an instance you started
 * yourself instead (then no webServer is started and nothing is wiped).
 */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100) || 3100;
export const BASE_URL = (process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${E2E_PORT}`).replace(/\/+$/, "");
export const USE_EXTERNAL_INSTANCE = Boolean(process.env.PLAYWRIGHT_BASE_URL);
/** Must match the EP_SETUP_TOKEN scripts/e2e-server.mjs starts the server with. */
export const SETUP_TOKEN = process.env.E2E_SETUP_TOKEN ?? "e2e-setup-token";

export const ADMIN = {
	name: "E2E Admin",
	username: "e2e-admin",
	domain: "e2e.test",
	email: "e2e-admin@e2e.test",
	password: "E2e-admin-password-2026!",
};
export const PEER = {
	username: "e2e-peer",
	email: "e2e-peer@e2e.test",
	password: "E2e-peer-password-2026!",
};
