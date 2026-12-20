import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(root, "tests", ".tmp-wave3-")); // inside the repo so external packages resolve
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		definition: join(root, "src/lib/automate/definition.ts"),
		engine: join(root, "src/lib/automate/engine.ts"),
		"code-step": join(root, "src/lib/automate/code-step.ts"),
		"api-keys": join(root, "src/lib/api-keys.ts"),
	},
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm",
	tsconfig: join(root, "tsconfig.json"), packages: "external", logLevel: "silent",
});
const definition = await import(pathToFileURL(join(dir, "definition.mjs")).href);
const engine = await import(pathToFileURL(join(dir, "engine.mjs")).href);
const codeStep = await import(pathToFileURL(join(dir, "code-step.mjs")).href);
const apiKeys = await import(pathToFileURL(join(dir, "api-keys.mjs")).href);
const { validateDefinition, parseAllowedDomains, hostAllowedByDomains, emptyContext, STEP_CATALOG } = definition;
const { runCodeStep, isPrivateIp, assertFetchAllowed } = codeStep;

const base = {
	variables: { greeting: "hi" },
	trigger: { subject: "Invoice" },
	flow: { id: "flow1", name: "Test" },
	owner: { id: "u1", email: "owner@example.com", name: "Owner" },
};
const flowWith = (params) => ({
	version: 1, trigger: { type: "manual", params: {} },
	steps: [{ id: "script", type: "code", params }], variables: {},
});

/* ------------------------------------------------------------ definition */

test("code step is in the catalog with EN+CS labels", () => {
	const entry = STEP_CATALOG.find((item) => item.type === "code");
	assert.ok(entry);
	assert.ok(entry.en && entry.cs && entry.descriptionEn && entry.descriptionCs);
	assert.deepEqual(entry.fields.map((f) => f.key), ["code", "allowedDomains", "timeoutSeconds", "saveAs"]);
	for (const field of entry.fields) assert.ok(field.en && field.cs, field.key);
});

test("validateDefinition accepts a code step and rejects bad domains/timeout/size", () => {
	assert.equal(validateDefinition(flowWith({ code: "return 1;", allowedDomains: "api.example.com, *.example.org", timeoutSeconds: "10", saveAs: "out" })).ok, true);
	assert.equal(validateDefinition(flowWith({})).ok, false); // code required
	for (const bad of ["https://example.com", "example.com:8080", "localhost", "*.local", "10.0.0.1", "exa mple..com"]) {
		const result = validateDefinition(flowWith({ code: "return 1;", allowedDomains: bad }));
		assert.equal(result.ok, false, bad);
	}
	assert.equal(validateDefinition(flowWith({ code: "return 1;", timeoutSeconds: "31" })).ok, false);
	assert.equal(validateDefinition(flowWith({ code: "return 1;", timeoutSeconds: "0" })).ok, false);
	assert.equal(validateDefinition(flowWith({ code: "x".repeat(16_001) })).ok, false);
	assert.equal(validateDefinition(flowWith({ code: "return 1;", saveAs: "not a var" })).ok, false);
});

test("parseAllowedDomains / hostAllowedByDomains", () => {
	assert.deepEqual(parseAllowedDomains("API.Example.com, *.example.org api.example.com").domains, ["api.example.com", "*.example.org"]);
	assert.equal(hostAllowedByDomains("api.example.com", ["api.example.com"]), true);
	assert.equal(hostAllowedByDomains("sub.example.org", ["*.example.org"]), true);
	assert.equal(hostAllowedByDomains("example.org", ["*.example.org"]), false);
	assert.equal(hostAllowedByDomains("evil-example.org", ["*.example.org"]), false);
	assert.equal(hostAllowedByDomains("api.example.com.evil.com", ["api.example.com"]), false);
});

/* ---------------------------------------------------------------- engine */

test("engine never interpolates trigger data into code and applies output variables", async () => {
	const def = validateDefinition(flowWith({ code: "return '{{trigger.subject}}';", saveAs: "out" })).definition;
	const context = emptyContext({ id: "f", name: "F" }, "r", { subject: "INJECTED" }, {});
	let seenParams;
	const outcome = await engine.executeDefinition(def, context, async (step, params) => {
		seenParams = params;
		return runCodeStep({ ...base, code: params.code, variables: context.variables, trigger: context.trigger })
			.then((o) => ({ ...o, variables: { ...o.variables, extra: "yes" } }));
	});
	assert.equal(outcome.status, "succeeded");
	assert.equal(seenParams.code, "return '{{trigger.subject}}';"); // untouched
	assert.equal(context.variables.out, "{{trigger.subject}}"); // literal, not INJECTED
	assert.equal(context.variables.extra, "yes");
	assert.ok(!JSON.stringify(outcome.stepResults).includes("return '{{")); // code masked in history
});

/* --------------------------------------------------------------- sandbox */

test("sandbox runs owner code with ow API, log and setVariable", async () => {
	const out = await runCodeStep({
		...base,
		code: "ow.log('subject', ow.trigger.subject); ow.setVariable('upper', ow.trigger.subject.toUpperCase()); return ow.variables.greeting + ' ' + ow.owner.email;",
	});
	assert.equal(out.text, "hi owner@example.com");
	assert.deepEqual(out.log, ["subject Invoice"]);
	assert.equal(out.variables.upper, "INVOICE");
	const obj = await runCodeStep({ ...base, code: "return { total: 3, variables: { total: '3' } };" });
	assert.equal(obj.result.total, 3);
	assert.equal(obj.variables.total, "3");
});

test("sandbox escapes via process/require/constructor/eval all fail", async () => {
	const escapes = [
		"return process.env",
		"return require('node:fs')",
		"return this.constructor.constructor('return process')()",
		"return ({}).constructor.constructor('return process')()",
		"return ow.log.constructor('return process')()",
		"return ow.fetch.constructor('return process')()",
		"return eval('process')",
		"return Function('return process')()",
		"return import('node:fs')",
		"return globalThis.process.mainModule",
	];
	for (const code of escapes) {
		await assert.rejects(runCodeStep({ ...base, code, timeoutSeconds: 2 }), undefined, code);
	}
	// No host globals leak as values either.
	const probe = await runCodeStep({ ...base, code: "return [typeof process, typeof require, typeof fetch, typeof setTimeout, typeof Buffer].join(',');" });
	assert.equal(probe.text, "undefined,undefined,undefined,undefined,undefined");
});

test("sandbox timeouts: sync loop, async loop, sleep", async () => {
	await assert.rejects(runCodeStep({ ...base, code: "while (true) {}", timeoutSeconds: 1 }), /timed out/);
	await assert.rejects(runCodeStep({ ...base, code: "while (true) { await ow.sleep(1); }", timeoutSeconds: 1 }), /timed out/);
	const out = await runCodeStep({ ...base, code: "await ow.sleep(10); return 'awake';" });
	assert.equal(out.text, "awake");
});

test("sandbox output and log are bounded", async () => {
	const out = await runCodeStep({ ...base, code: "for (let i = 0; i < 200; i++) ow.log('x'.repeat(1000)); return 'y'.repeat(100000);" });
	assert.ok(out.log.length <= 50);
	assert.ok(out.text.length <= 16_000);
});

/* ----------------------------------------------------------------- fetch */

const publicResolver = async () => ["93.184.216.34"];
const okFetch = async () => ({
	status: 200,
	headers: { get: () => null, forEach: (cb) => cb("application/json", "content-type") },
	body: null,
	arrayBuffer: async () => new TextEncoder().encode('{"ok":true}').buffer,
});

test("ow.fetch: no domains = no internet; unlisted domain fails", async () => {
	await assert.rejects(
		runCodeStep({ ...base, code: "return (await ow.fetch('https://api.example.com/x')).text;" }, { fetchImpl: okFetch, resolveHost: publicResolver }),
		/no domains are allowed/,
	);
	await assert.rejects(
		runCodeStep({ ...base, code: "return (await ow.fetch('https://other.example.com/x')).text;", allowedDomains: "api.example.com" }, { fetchImpl: okFetch, resolveHost: publicResolver }),
		/not in this step's allowed domains/,
	);
});

test("ow.fetch: allowed HTTPS domain works and returns parsed json", async () => {
	const out = await runCodeStep(
		{ ...base, code: "const r = await ow.fetch('https://api.example.com/x'); return r.status + ':' + r.json().ok;", allowedDomains: "api.example.com" },
		{ fetchImpl: okFetch, resolveHost: publicResolver },
	);
	assert.equal(out.text, "200:true");
});

test("SSRF guard: scheme, port, credentials, private DNS, redirects", async () => {
	const domains = ["api.example.com"];
	await assert.rejects(assertFetchAllowed("http://api.example.com/", domains, publicResolver), /only https/);
	await assert.rejects(assertFetchAllowed("https://api.example.com:8443/", domains, publicResolver), /port/);
	await assert.rejects(assertFetchAllowed("https://user:pass@api.example.com/", domains, publicResolver), /credentials/);
	await assert.rejects(assertFetchAllowed("https://api.example.com/", domains, async () => ["10.0.0.5"]), /private\/local/);
	await assert.rejects(assertFetchAllowed("https://api.example.com/", domains, async () => ["169.254.169.254"]), /private\/local/);
	await assert.rejects(assertFetchAllowed("https://api.example.com/", domains, async () => ["::1"]), /private\/local/);
	// Redirect to a non-allowed host is re-validated and blocked.
	const redirectFetch = async () => ({
		status: 302, headers: { get: (n) => (n === "location" ? "https://169.254.169.254/latest/meta-data" : null), forEach: () => {} },
		body: null, arrayBuffer: async () => new ArrayBuffer(0),
	});
	await assert.rejects(
		runCodeStep({ ...base, code: "return (await ow.fetch('https://api.example.com/x')).text;", allowedDomains: "api.example.com" }, { fetchImpl: redirectFetch, resolveHost: publicResolver }),
		/not in this step's allowed domains/,
	);
});

test("isPrivateIp covers v4/v6 private, metadata and mapped ranges", () => {
	for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1"]) {
		assert.equal(isPrivateIp(ip), true, ip);
	}
	for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111"]) assert.equal(isPrivateIp(ip), false, ip);
});

/* ---------------------------------------------------------------- scopes */

test("public API scopes are read-only by default, write is separate", () => {
	assert.equal(apiKeys.hasPublicApiScope([], false), false);
	assert.equal(apiKeys.hasPublicApiScope(["api:read"], false), true);
	assert.equal(apiKeys.hasPublicApiScope(["api:read"], true), false);
	assert.equal(apiKeys.hasPublicApiScope(["api:write"], false), true);
	assert.equal(apiKeys.hasPublicApiScope(["api:write"], true), true);
	assert.equal(apiKeys.hasPublicApiScope(["mcp:editors-read"], true), false);
	assert.equal(apiKeys.hasPublicApiScope(["read", "send"], false), false); // mail scopes don't leak into editors API
});

test("MCP module scopes: per-module read/write separation", () => {
	assert.equal(apiKeys.hasMcpModuleScope(["mcp:drive-read"], "drive"), true);
	assert.equal(apiKeys.hasMcpModuleScope(["mcp:drive-read"], "drive", true), false);
	assert.equal(apiKeys.hasMcpModuleScope(["mcp:drive-write"], "drive", true), true);
	assert.equal(apiKeys.hasMcpModuleScope(["mcp:tasks-read"], "workspace"), false);
	assert.equal(apiKeys.hasMcpModuleScope(["mcp:read"], "mail"), true);
	assert.equal(apiKeys.hasMcpModuleScope(["mcp:read"], "mail", true), false);
	assert.ok(apiKeys.MCP_SCOPES.includes("mcp:tasks-write"));
	assert.ok(apiKeys.MCP_SCOPES.includes("mcp:editors-read"));
});

/* ------------------------------------------------------- wiring (source) */

test("REST routes, MCP tools and key creation are wired to the new scopes", () => {
	for (const resource of ["documents", "spreadsheets", "presentations"]) {
		for (const suffix of ["route.ts", "[id]/route.ts", "[id]/export/route.ts", "[id]/comments/route.ts"]) {
			assert.ok(readFileSync(join(root, "src/app/api/v1", resource, suffix), "utf8").includes("@/lib/mcp/api-v1"), `${resource}/${suffix}`);
		}
	}
	const apiV1 = readFileSync(join(root, "src/lib/mcp/api-v1.ts"), "utf8");
	assert.match(apiV1, /hasPublicApiScope/);
	assert.match(apiV1, /createAuditLog/); // writes audited
	const moduleTools = readFileSync(join(root, "src/lib/mcp/module-tools.ts"), "utf8");
	for (const tool of ["workspace_info", "drive_list_files", "tasks_list", "tasks_create", "editor_list", "editor_get", "editor_create", "editor_add_comment"]) {
		assert.ok(moduleTools.includes(`"${tool}"`), tool);
	}
	assert.match(readFileSync(join(root, "src/lib/mcp/server.ts"), "utf8"), /registerModuleMcpTools/);
	assert.match(readFileSync(join(root, "src/app/api/agent/mcp-keys/route.ts"), "utf8"), /mcp:editors-write/);
	assert.match(readFileSync(join(root, "src/app/api/api-keys/route.ts"), "utf8"), /"api:write"/);
	const editors = readFileSync(join(root, "src/lib/mcp/editors.ts"), "utf8");
	assert.match(editors, /getDriveRole/); // sharing respected
	assert.match(editors, /requireEditorModule/); // module gating
});

test("CLI requires OW_API_TOKEN from env and lists resources in usage", () => {
	assert.throws(
		() => execFileSync("node", [join(root, "scripts/ow-cli.mjs"), "list", "documents"], { env: { ...process.env, OW_API_TOKEN: "" }, encoding: "utf8", stdio: "pipe" }),
		(error) => String(error.stderr).includes("OW_API_TOKEN is not set"),
	);
	const cli = readFileSync(join(root, "scripts/ow-cli.mjs"), "utf8");
	assert.ok(!cli.includes("writeFileSync") || cli.includes("export")); // token never persisted
	assert.match(cli, /process\.env\.OW_API_TOKEN/);
});
