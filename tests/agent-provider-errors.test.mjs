import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-agent-errors-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `export { agentProviderError, agentProviderErrorMessage } from "./src/lib/agent/errors.ts";`,
		resolveDir: root,
		sourcefile: "agent-errors-test-entry.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	alias: { "@": join(root, "src") },
	external: ["node:*"],
});
const { agentProviderError, agentProviderErrorMessage } = await import(pathToFileURL(join(directory, "entry.mjs")).href);

const providerError = (statusCode, message) => Object.assign(new Error(message), {
	statusCode,
	responseBody: JSON.stringify({ error: { code: statusCode, message } }),
});

test("OpenRouter key limit 403 becomes an actionable Czech message, raw text only in detail", () => {
	const raw = "Key limit exceeded (total limit). $0.00 of $0.00 used; does not reset. Limit: Per-API key limit.";
	const result = agentProviderError(providerError(403, raw), "cs");
	assert.equal(result.code, "key_limit");
	assert.equal(result.status, 403);
	assert.match(result.message, /limitu útraty/);
	assert.match(result.message, /openrouter\.ai/);
	assert.doesNotMatch(result.message, /AI provider error 403/);
	assert.equal(result.detail, raw);
});

test("401, 402, 429 and 5xx map to their own guidance in both locales", () => {
	assert.equal(agentProviderError(providerError(401, "Invalid API key"), "en").code, "invalid_key");
	assert.match(agentProviderError(providerError(401, "Invalid API key"), "cs").message, /neplatný/);
	assert.equal(agentProviderError(providerError(402, "Insufficient credits"), "en").code, "insufficient_credit");
	assert.match(agentProviderError(providerError(402, "Insufficient credits"), "cs").message, /kredit/);
	assert.equal(agentProviderError(providerError(429, "Provider returned error"), "en").code, "rate_limited");
	assert.equal(agentProviderError(providerError(503, "upstream down"), "en").code, "provider_unavailable");
	assert.match(agentProviderError(providerError(503, "upstream down"), "cs").message, /nedostupný/);
});

test("unknown failures stay generic and never leak the raw message as headline", () => {
	const result = agentProviderError(new Error("boom at /srv/secret/path"), "cs");
	assert.equal(result.code, "unknown");
	assert.doesNotMatch(result.message, /boom|secret/);
	assert.equal(agentProviderErrorMessage(null, "en"), "The assistant could not finish this request. Please try again.");
});
