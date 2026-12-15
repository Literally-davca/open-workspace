#!/usr/bin/env node
/**
 * Fresh-install + integration verification for Open Workspace.
 *
 * Runs the same checks in CI (against the Docker Compose stack) and locally
 * against any running instance:
 *
 *   node scripts/verify-fresh-install.mjs --base http://localhost:3000 \
 *     --setup-token "$EP_SETUP_TOKEN"
 *
 * On a fresh instance it creates the first admin through the setup flow
 * (this is the N-01 regression test: with FEATURE_REGISTRATION_LOCKED=1 the
 * setup page must not redirect-loop and the first admin must be creatable,
 * while registration stays locked afterwards). On an instance that already
 * has an admin it logs in with --admin-email/--admin-password instead.
 *
 * Optional integration checks: --integrations pdf,collabora,clamav,livekit
 * Exit code 0 = all checks passed, 1 = at least one failed.
 */

const args = process.argv.slice(2);
function arg(name, fallback = "") {
	const i = args.indexOf(`--${name}`);
	return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
if (args.includes("--help") || args.includes("-h")) {
	console.log(`Usage: node scripts/verify-fresh-install.mjs [options]

  --base URL            Instance base URL (default http://localhost:3000)
  --setup-token TOKEN   EP_SETUP_TOKEN of the instance (fresh install)
  --domain DOMAIN       Domain for the first admin (default test.local)
  --admin-email EMAIL   Admin email (default admin@<domain>)
  --admin-password PW   Admin password (default: generated CI password)
  --integrations LIST   Comma list: pdf,collabora,clamav,livekit
  --timeout SECONDS     Wait for the instance to become reachable (default 120)
`);
	process.exit(0);
}

const BASE = arg("base", process.env.VERIFY_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const SETUP_TOKEN = arg("setup-token", process.env.EP_SETUP_TOKEN || "");
const DOMAIN = arg("domain", "test.local");
const ADMIN_EMAIL = arg("admin-email", `admin@${DOMAIN}`);
const ADMIN_PASSWORD = arg("admin-password", process.env.VERIFY_ADMIN_PASSWORD || "Ci-verify-password-2026!");
const INTEGRATIONS = new Set(arg("integrations", "").split(",").map((s) => s.trim()).filter(Boolean));
const TIMEOUT_S = Number(arg("timeout", "120")) || 120;

let passed = 0;
let failed = 0;
function pass(name, detail = "") {
	passed++;
	console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(name, detail = "") {
	failed++;
	console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}
function check(name, ok, detail = "") {
	if (ok) pass(name, detail);
	else fail(name, detail);
	return ok;
}

// Minimal cookie jar (session cookie set by login/register).
const cookies = new Map();
function storeCookies(res) {
	for (const line of res.headers.getSetCookie?.() ?? []) {
		const [pair] = line.split(";");
		const eq = pair.indexOf("=");
		if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
	}
}
async function req(path, { method = "GET", body, headers = {}, redirect = "manual" } = {}) {
	const res = await fetch(`${BASE}${path}`, {
		method,
		redirect,
		headers: {
			...(body !== undefined && !(body instanceof Uint8Array) ? { "content-type": "application/json" } : {}),
			...(cookies.size ? { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
			origin: BASE,
			...headers,
		},
		body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
	});
	storeCookies(res);
	return res;
}
async function json(res) {
	return res.json().catch(() => ({}));
}
/** Follow redirects manually; returns { status, location chain } and detects loops. */
async function follow(path, maxHops = 6) {
	const chain = [];
	let current = path;
	for (let hop = 0; hop <= maxHops; hop++) {
		const res = await req(current);
		chain.push(`${current} -> ${res.status}`);
		if (res.status < 300 || res.status >= 400) return { status: res.status, chain, res };
		const location = res.headers.get("location");
		if (!location) return { status: res.status, chain, res };
		current = new URL(location, BASE).pathname + new URL(location, BASE).search;
	}
	return { status: 0, chain, res: null };
}

async function waitReachable() {
	const deadline = Date.now() + TIMEOUT_S * 1000;
	let lastError = "";
	while (Date.now() < deadline) {
		try {
			const res = await req("/api/setup/status");
			if (res.status === 200) return json(res);
			lastError = `HTTP ${res.status}`;
		} catch (error) {
			lastError = error.cause?.code || error.message;
		}
		await new Promise((r) => setTimeout(r, 3000));
	}
	throw new Error(`instance not reachable at ${BASE} within ${TIMEOUT_S}s (${lastError})`);
}

async function uploadToDrive(name, bytes, contentType = "text/plain") {
	const start = await req("/api/drive/upload", {
		method: "POST",
		body: { name, size: bytes.length, contentType },
	});
	const started = await json(start);
	if (!start.ok || !started.id) throw new Error(`upload start HTTP ${start.status}: ${JSON.stringify(started)}`);
	const part = await req(`/api/drive/upload/${started.id}?part=1`, {
		method: "PUT",
		body: bytes,
		headers: { "content-type": contentType, "content-length": String(bytes.length) },
	});
	if (!part.ok) throw new Error(`upload part HTTP ${part.status}: ${await part.text()}`);
	const done = await req(`/api/drive/upload/${started.id}`, { method: "POST", body: {} });
	const doneBody = await json(done);
	if (!done.ok) throw new Error(`upload complete HTTP ${done.status}: ${JSON.stringify(doneBody)}`);
	return started.id;
}

async function main() {
	console.log(`Verifying ${BASE} (integrations: ${[...INTEGRATIONS].join(", ") || "none"})`);
	const status = await waitReachable();
	pass("instance reachable", `/api/setup/status hasAdminAccount=${status.hasAdminAccount}`);

	// N-01: /setup must render, not redirect-loop, on a fresh locked install.
	const setup = await follow("/setup");
	check("GET /setup does not redirect-loop", setup.status === 200, setup.chain.join(" | "));

	if (!status.hasAdminAccount) {
		const tokenHeaders = SETUP_TOKEN ? { "x-ep-setup-token": SETUP_TOKEN } : {};
		const prepare = await req("/api/setup/prepare", { method: "POST", body: {}, headers: tokenHeaders });
		check("POST /api/setup/prepare", prepare.ok, `HTTP ${prepare.status}`);
		const username = ADMIN_EMAIL.split("@")[0];
		const register = await req("/api/auth/register", {
			method: "POST",
			headers: tokenHeaders,
			body: {
				name: "CI Admin",
				domain: DOMAIN,
				username,
				password: ADMIN_PASSWORD,
				resetEmail: ADMIN_EMAIL,
				skipDns: true,
			},
		});
		const registerBody = await json(register);
		if (!check("create first admin via setup", register.ok, `HTTP ${register.status} ${registerBody.error ?? ""}`)) {
			throw new Error("cannot continue without an admin account");
		}
	} else {
		console.log("INFO  admin already exists, skipping first-admin creation");
	}

	const login = await req("/api/auth/login", {
		method: "POST",
		body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
	});
	check("admin login", login.ok, `HTTP ${login.status}`);

	// Registration must be locked once the admin exists (N-01 second half).
	const registerPage = await follow("/register");
	// Logged-in admin is bounced /register -> /login -> /launch; the point is
	// that /register itself never renders after setup.
	check("GET /register redirects to /login after setup", registerPage.chain.some((hop) => hop.startsWith("/login")), registerPage.chain.join(" | "));
	const secondRegister = await req("/api/auth/register", {
		method: "POST",
		body: { name: "Nope", domain: DOMAIN, username: "nope", password: ADMIN_PASSWORD, resetEmail: `nope@${DOMAIN}`, skipDns: true },
	});
	check("POST /api/auth/register is locked (403)", secondRegister.status === 403, `HTTP ${secondRegister.status}`);

	const launch = await follow("/launch");
	check("GET /launch after login", launch.status === 200, launch.chain.join(" | "));

	for (const moduleId of ["docs", "meet"]) {
		const res = await req("/api/admin/modules", { method: "PUT", body: { moduleId, enabled: true } });
		check(`enable module ${moduleId}`, res.ok, `HTTP ${res.status}`);
	}

	// Drive upload/download round-trip.
	const marker = `ci-verify-${Date.now()}`;
	const fileId = await uploadToDrive("ci-verify.txt", new TextEncoder().encode(marker));
	const download = await req(`/api/drive/items/${fileId}/content`);
	const downloaded = await download.text();
	check("drive upload/download round-trip", download.ok && downloaded === marker, `HTTP ${download.status}`);

	// Docs creation.
	const doc = await req("/api/workspace/files", { method: "POST", body: { kind: "doc", name: "CI verify doc" } });
	const docBody = await json(doc);
	const docId = docBody.id || docBody.file?.id;
	check("create doc", doc.ok && Boolean(docId), `HTTP ${doc.status}`);

	if (INTEGRATIONS.has("pdf")) {
		const res = await req("/api/drive/convert", {
			method: "POST",
			body: { html: "<html><body><h1>CI verify</h1><p>Export PDF check.</p></body></html>", filename: "ci-verify" },
		});
		const bytes = new Uint8Array(await res.arrayBuffer());
		const header = new TextDecoder().decode(bytes.slice(0, 5));
		check("Gotenberg export PDF", res.ok && header === "%PDF-", `HTTP ${res.status}, header=${header}, ${bytes.length} bytes`);
	}

	if (INTEGRATIONS.has("collabora")) {
		const discovery = await req("/hosting/discovery");
		const xml = await discovery.text();
		check("Collabora WOPI discovery via same-origin proxy", discovery.ok && xml.includes("wopi-discovery"), `HTTP ${discovery.status}`);
		if (docId) {
			const fileResponse = await json(await req(`/api/workspace/files/${docId}`));
			const file = fileResponse.file;
			check("collaboraUrl is same-origin", Boolean(file?.collaboraUrl) && file.collaboraUrl.startsWith(BASE), file?.collaboraUrl ? "present" : "missing");
			if (file?.collaboraUrl) {
				const cool = await fetch(file.collaboraUrl, { redirect: "manual" });
				check("cool.html reachable through proxy", cool.status < 400, `HTTP ${cool.status}`);
			}
		}
	}

	if (INTEGRATIONS.has("clamav")) {
		const put = await req("/api/admin/scanning", {
			method: "PUT",
			body: { level: "medium", action: "quarantine", malwareBazaar: false, hashBlocklist: "" },
		});
		check("set scanning level medium", put.ok, `HTTP ${put.status}`);
		const statusRes = await json(await req("/api/admin/scanning"));
		check("ClamAV reachable", statusRes.clamav?.available === true, JSON.stringify(statusRes.clamav ?? {}));
		// Standard EICAR antivirus test string (harmless).
		const eicar = new TextEncoder().encode("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*");
		const eicarId = await uploadToDrive("eicar.txt", eicar);
		const blocked = await req(`/api/drive/items/${eicarId}/content`);
		check("EICAR upload is quarantined (download 403)", blocked.status === 403, `HTTP ${blocked.status}`);
	}

	if (INTEGRATIONS.has("livekit")) {
		const res = await req("/api/workspace/meet/token", { method: "POST", body: { room: "ci-verify" } });
		const body = await json(res);
		check("LiveKit token issued", res.ok && body.enabled === true && Boolean(body.token), `HTTP ${res.status} enabled=${body.enabled}`);
		if (body.url && body.token) {
			const wsUrl = `${body.url.replace(/\/+$/, "")}/rtc?access_token=${encodeURIComponent(body.token)}&auto_subscribe=1`;
			const opened = await new Promise((resolve) => {
				const ws = new WebSocket(wsUrl);
				const timer = setTimeout(() => resolve(false), 10000);
				ws.onopen = () => { clearTimeout(timer); ws.close(); resolve(true); };
				ws.onerror = () => { clearTimeout(timer); resolve(false); };
			});
			check("LiveKit signaling WebSocket connects", opened, body.url);
		}
	}

	console.log(`\n${passed} passed, ${failed} failed`);
	process.exit(failed ? 1 : 0);
}

main().catch((error) => {
	console.error(`FAIL  ${error.message}`);
	process.exit(1);
});
