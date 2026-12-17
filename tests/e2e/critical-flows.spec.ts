import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { ADMIN, BASE_URL, PEER, SETUP_TOKEN } from "./e2e-env";

/**
 * Critical user flows against a fresh production instance (see
 * playwright.config.ts / scripts/e2e-server.mjs): sign-in, creating a
 * document, typing + autosave in the editor, sharing with another user, and
 * uploading a file to Drive.
 *
 * Seeding goes through the public API only — the same setup flow a first
 * admin uses (prepare -> register with the setup token), module enablement,
 * and creating the second account as admin. No production data, no /api/seed
 * (that endpoint is dev-only). Tests run serially against the shared seeded
 * instance; unique names per run keep reruns against a reused instance
 * (PLAYWRIGHT_BASE_URL) from colliding with earlier leftovers.
 */

const RUN = Date.now().toString(36);

/** Cookie-authenticated mutations require a same-origin Origin header. */
const ORIGIN = { origin: BASE_URL };

/**
 * API calls get a generous timeout: Playwright's actionTimeout also applies
 * to apiRequestContext, and the first hit on a route of a cold production
 * server (CI) can take far longer than a UI action may.
 */
const API_TIMEOUT = 60_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- API JSON bodies are asserted at runtime below
async function expectOk(response: Awaited<ReturnType<APIRequestContext["post"]>>, what: string): Promise<any> {
	const body = await response.json().catch(() => null);
	expect(response.ok(), `${what} returned ${response.status()}: ${JSON.stringify(body)}`).toBe(true);
	return body;
}

async function apiLogin(request: APIRequestContext, email: string, password: string) {
	await expectOk(
		await request.post("/api/auth/login", { data: { email, password }, headers: ORIGIN, timeout: API_TIMEOUT }),
		`POST /api/auth/login (${email})`,
	);
}

async function seed(request: APIRequestContext) {
	const status = await expectOk(await request.get("/api/setup/status", { timeout: API_TIMEOUT }), "GET /api/setup/status");
	if (!status?.hasAdminAccount) {
		const tokenHeaders = { ...ORIGIN, "x-ep-setup-token": SETUP_TOKEN };
		await expectOk(
			await request.post("/api/setup/prepare", { data: {}, headers: tokenHeaders, timeout: API_TIMEOUT }),
			"POST /api/setup/prepare",
		);
		await expectOk(
			await request.post("/api/auth/register", {
				data: {
					name: ADMIN.name,
					domain: ADMIN.domain,
					username: ADMIN.username,
					password: ADMIN.password,
					resetEmail: ADMIN.email,
					skipDns: true,
				},
				headers: tokenHeaders,
				timeout: API_TIMEOUT,
			}),
			"POST /api/auth/register (first admin)",
		);
	}
	await apiLogin(request, ADMIN.email, ADMIN.password);

	// Only Drive is enabled by default; the document flows need Docs.
	for (const moduleId of ["drive", "docs"]) {
		await expectOk(
			await request.put("/api/admin/modules", { data: { moduleId, enabled: true }, headers: ORIGIN, timeout: API_TIMEOUT }),
			`PUT /api/admin/modules (${moduleId})`,
		);
	}

	// Second account, so sharing has a real recipient.
	const accounts = await expectOk(await request.get("/api/accounts", { timeout: API_TIMEOUT }), "GET /api/accounts");
	const peerExists = (accounts?.accounts ?? []).some(
		(account: { email?: string }) => account.email === PEER.email,
	);
	if (!peerExists) {
		const domains = await expectOk(await request.get("/api/domains", { timeout: API_TIMEOUT }), "GET /api/domains");
		const domainId = domains?.domains?.[0]?.id;
		expect(domainId, "admin must own at least one domain to create the peer account").toBeTruthy();
		await expectOk(
			await request.post("/api/accounts", {
				data: { username: PEER.username, domainId, password: PEER.password, role: "user" },
				headers: ORIGIN,
				timeout: API_TIMEOUT,
			}),
			"POST /api/accounts (peer)",
		);
	}
}

/** Create a doc through the API for tests whose subject is not creation itself. */
async function createDoc(request: APIRequestContext, name: string): Promise<{ id: string; url: string }> {
	const body = await expectOk(
		await request.post("/api/workspace/files", { data: { kind: "doc", name }, headers: ORIGIN, timeout: API_TIMEOUT }),
		"POST /api/workspace/files",
	);
	expect(body?.file?.id, "created doc must have an id").toBeTruthy();
	return { id: body.file.id, url: body.file.url ?? `/docs/${body.file.id}` };
}

async function gotoLogin(page: Page) {
	// The form is a native POST until React hydrates; submitting before that
	// reloads /login instead of signing in. The OIDC-config fetch runs in an
	// effect, so its response proves hydration happened.
	const hydrated = page.waitForResponse((res) => res.url().includes("/api/auth/oidc/config"), { timeout: 60_000 });
	await page.goto("/login");
	await hydrated;
	await page.waitForLoadState("networkidle", { timeout: 60_000 });
}

async function loginViaUi(page: Page, email: string, password: string) {
	await gotoLogin(page);
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(password);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await expect
		.poll(() => new URL(page.url()).pathname, { timeout: 30_000 })
		.not.toBe("/login");
}

test.beforeAll(async ({ request }) => {
	await seed(request);
});


test.describe.serial("critical flows", () => {
	test("sign-in rejects a wrong password and accepts the right one", async ({ page }) => {
		await gotoLogin(page);
		await page.getByLabel("Email").fill(ADMIN.email);
		await page.getByLabel("Password").fill("definitely-the-wrong-password");
		await page.getByRole("button", { name: "Sign in", exact: true }).click();
		await expect(page.getByRole("alert")).toBeVisible();
		expect(new URL(page.url()).pathname).toBe("/login");

		await page.getByLabel("Password").fill(ADMIN.password);
		await page.getByRole("button", { name: "Sign in", exact: true }).click();
		await expect
			.poll(() => new URL(page.url()).pathname, { timeout: 30_000 })
			.not.toBe("/login");

		// The session really works: Drive (enabled by default) loads signed in.
		await page.goto("/drive");
		await expect(page.getByRole("button", { name: "New", exact: true }).filter({ visible: true }).first()).toBeVisible();
	});

	test("creating a blank document from the Docs hub opens the editor", async ({ page }) => {
		await apiLogin(page.request, ADMIN.email, ADMIN.password);
		await page.goto("/docs");
		await page.waitForLoadState("networkidle", { timeout: 60_000 });
		await page.getByRole("button", { name: /Blank document/ }).click();
		await page.waitForURL(/\/docs\/[^/]+$/, { timeout: 30_000 });
		await expect(page.locator(".ProseMirror")).toBeVisible();
	});

	test("typing in the editor autosaves and survives a reload", async ({ page }) => {
		await apiLogin(page.request, ADMIN.email, ADMIN.password);
		const doc = await createDoc(page.request, `E2E autosave ${RUN}`);
		const marker = `E2E autosave marker ${RUN}`;

		await page.goto(doc.url);
		const editor = page.locator(".ProseMirror");
		await expect(editor).toBeVisible();
		await editor.click();
		await page.keyboard.type(marker);
		await expect(editor).toContainText(marker);

		// The save-status swap keeps every label in the DOM; only the active
		// one is the current state.
		await expect(
			page.locator('.ep-text-swap > span[data-state="active"]').filter({ hasText: /^Saved$/ }),
		).toBeVisible({ timeout: 30_000 });

		await page.reload();
		await expect(page.locator(".ProseMirror")).toContainText(marker, { timeout: 30_000 });
	});

	test("sharing a document gives the other user access", async ({ page, browser }) => {
		await apiLogin(page.request, ADMIN.email, ADMIN.password);
		const doc = await createDoc(page.request, `E2E share ${RUN}`);

		await page.goto(doc.url);
		await expect(page.locator(".ProseMirror")).toBeVisible();
		await page.getByRole("button", { name: "Share", exact: true }).click();
		await page.getByPlaceholder("Add person by email…").fill(PEER.email);
		await page.getByRole("button", { name: "Add", exact: true }).click();
		await expect(page.getByText("Shared successfully.")).toBeVisible();
		await expect(page.getByText(PEER.email)).toBeVisible();

		// The recipient can actually open the document in their own session.
		const peerContext = await browser.newContext({ serviceWorkers: "block" });
		try {
			const peerPage = await peerContext.newPage();
			await loginViaUi(peerPage, PEER.email, PEER.password);
			await peerPage.goto(doc.url);
			await expect(peerPage.locator(".ProseMirror")).toBeVisible({ timeout: 30_000 });
		} finally {
			await peerContext.close();
		}
	});

	test("uploading a file to Drive lists it", async ({ page }) => {
		await apiLogin(page.request, ADMIN.email, ADMIN.password);
		const name = `e2e-upload-${RUN}.txt`;

		await page.goto("/drive");
		await page.waitForLoadState("networkidle", { timeout: 60_000 });
		await page.getByRole("button", { name: "New", exact: true }).filter({ visible: true }).first().click();
		const chooserPromise = page.waitForEvent("filechooser");
		await page.getByRole("menuitem", { name: "File upload" }).click();
		const chooser = await chooserPromise;
		await chooser.setFiles({
			name,
			mimeType: "text/plain",
			buffer: Buffer.from(`E2E upload ${RUN}\n`),
		});

		await expect(page.getByText(name, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
	});
});
