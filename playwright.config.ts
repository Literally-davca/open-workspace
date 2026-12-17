import { defineConfig, devices } from "@playwright/test";
import { BASE_URL, USE_EXTERNAL_INSTANCE } from "./tests/e2e/e2e-env";

/**
 * E2E suite (tests/e2e). By default Playwright starts the production build
 * (`npm run build` first) on a disposable data dir via scripts/e2e-server.mjs
 * and refuses to reuse an already-running server, so runs are deterministic
 * and never touch a real installation. Set PLAYWRIGHT_BASE_URL to target an
 * instance you started yourself (required for the dev-seed specs, see
 * tests/e2e/README.md).
 *
 * CI runs only the critical-flows spec (.github/workflows/e2e.yml); the
 * passkeys/message-undo specs need a dev instance with /api/seed enabled.
 */
export default defineConfig({
	testDir: "./tests/e2e",
	// The specs share one instance and seeded accounts; keep them serial.
	fullyParallel: false,
	workers: 1,
	forbidOnly: Boolean(process.env.CI),
	retries: process.env.CI ? 1 : 0,
	timeout: 120_000,
	expect: { timeout: 15_000 },
	outputDir: "test-results/e2e-artifacts",
	reporter: process.env.CI
		? [["list"], ["html", { open: "never" }], ["junit", { outputFile: "test-results/junit.xml" }]]
		: [["list"], ["html", { open: "never" }]],
	use: {
		baseURL: BASE_URL,
		locale: "en-US",
		timezoneId: "UTC",
		colorScheme: "light",
		reducedMotion: "reduce",
		// No service-worker caching between runs: always test the served build.
		serviceWorkers: "block",
		actionTimeout: 30_000,
		navigationTimeout: 30_000,
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
		video: "retain-on-failure",
	},
	projects: [
		{
			name: "chromium",
			use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
		},
	],
	webServer: USE_EXTERNAL_INSTANCE
		? undefined
		: {
				command: "node scripts/e2e-server.mjs",
				url: `${BASE_URL}/api/setup/status`,
				reuseExistingServer: false,
				timeout: 120_000,
				stdout: "pipe",
				stderr: "pipe",
			},
});
