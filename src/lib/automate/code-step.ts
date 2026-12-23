/*
 * App Script: the OpenAutomate "code" step runner.
 *
 * The owner's JavaScript runs in a dedicated worker thread (hard timeout via
 * terminate(), memory cap via resourceLimits, empty env) inside a node:vm
 * context with code generation from strings disabled (no eval/Function), so
 * `this.constructor.constructor("return process")()` and friends fail. The
 * only API is `ow`: variables/trigger/steps/flow/owner (JSON copies), log,
 * setVariable, sleep and fetch. The bridge to the parent is captured in a
 * closure inside the context and only ever exchanges JSON strings, so no
 * host-realm function or object (whose .constructor would escape) is
 * reachable from user code. There is no require/process/fs/env/timers.
 *
 * ow.fetch is performed by the parent: HTTPS only, host must match the step's
 * allowedDomains (empty = no internet), private/localhost/metadata addresses
 * are blocked literally and after DNS resolution, redirects are re-validated,
 * and size/time/count are capped.
 *
 * Honest limit: node:vm is NOT a hard security boundary (Node's own docs say
 * so) and the worker shares the server process. This is defence in depth for
 * code the flow owner wrote themselves — the same trust level as the flow's
 * other actions, which already run as the owner — not a sandbox for running
 * untrusted third-party code. A determined escape would still be confined to
 * a worker thread with no env, but could in principle reach the host process.
 * DNS is checked before connecting; a rebinding race between the check and
 * the connect is not fully excluded.
 */

import dns from "node:dns/promises";
import net from "node:net";
import {
	AUTOMATE_CODE_DEFAULT_TIMEOUT_SECONDS,
	AUTOMATE_CODE_MAX_CHARS,
	AUTOMATE_CODE_MAX_TIMEOUT_SECONDS,
	hostAllowedByDomains,
	parseAllowedDomains,
} from "./definition";

export const CODE_MAX_FETCH_CALLS = 10;
export const CODE_FETCH_TIMEOUT_MS = 10_000;
export const CODE_FETCH_MAX_RESPONSE_BYTES = 256 * 1024;
export const CODE_FETCH_MAX_REQUEST_BYTES = 64 * 1024;
export const CODE_MAX_RESULT_CHARS = 32_000;
export const CODE_MAX_TEXT_CHARS = 16_000;
export const CODE_MAX_LOG_LINES = 50;
export const CODE_WORKER_MEMORY_MB = 64;

export type CodeStepInput = {
	code: string;
	allowedDomains?: string;
	timeoutSeconds?: number | string;
	variables: Record<string, string>;
	trigger: Record<string, unknown>;
	steps?: Record<string, Record<string, unknown>>;
	flow: { id: string; name: string };
	owner: { id: string; email: string; name: string };
};

export type CodeStepOutput = {
	text: string;
	result: unknown;
	log: string[];
	variables: Record<string, string>;
};

type FetchImpl = (url: string, init: Record<string, unknown>) => Promise<{
	status: number;
	headers: { get(name: string): string | null; forEach?(cb: (value: string, key: string) => void): void };
	body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null;
	arrayBuffer(): Promise<ArrayBuffer>;
}>;

export type CodeStepDeps = {
	fetchImpl?: FetchImpl;
	resolveHost?: (hostname: string) => Promise<string[]>;
};

/* ------------------------------------------------------------------- SSRF */

/** True for loopback/private/link-local/reserved/documentation addresses. */
export function isPrivateIp(ip: string): boolean {
	const address = ip.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
	if (net.isIPv4(address)) {
		const [a, b] = address.split(".").map(Number);
		return (
			a === 0 || a === 10 || a === 127 ||
			(a === 169 && b === 254) || // link-local incl. cloud metadata 169.254.169.254
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			(a === 192 && b === 0) || (a === 192 && b === 88) ||
			(a === 198 && (b === 18 || b === 19 || b === 51)) ||
			(a === 203 && b === 0) || (a === 100 && b >= 64 && b <= 127) ||
			a >= 240
		);
	}
	if (net.isIPv6(address)) {
		if (address === "::1" || address === "::") return true;
		const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
		if (mapped) return isPrivateIp(mapped[1]);
		const head = address.split(":")[0];
		const first = Number.parseInt(head || "0", 16);
		if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
		if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
		if ((first & 0xff00) === 0xff00) return true; // multicast
		if (address.startsWith("2001:db8:") || address === "2001:db8::") return true; // documentation
		if (address.startsWith("64:ff9b:")) return true; // NAT64 well-known prefix
		return false;
	}
	return true; // not an IP at all: fail closed when used as one
}

async function defaultResolve(hostname: string): Promise<string[]> {
	const rows = await dns.lookup(hostname, { all: true, verbatim: true });
	return rows.map((row) => row.address);
}

/**
 * Validates one fetch target against the allowlist and SSRF rules. Throws
 * with a user-facing message; returns the parsed URL when allowed.
 */
export async function assertFetchAllowed(
	rawUrl: string,
	domains: string[] | null,
	resolveHost: (hostname: string) => Promise<string[]> = defaultResolve,
	label = "ow.fetch",
): Promise<URL> {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		throw new Error(`${label}: invalid URL`);
	}
	if (url.protocol !== "https:") throw new Error(`${label}: only https:// URLs are allowed`);
	if (url.username || url.password) throw new Error(`${label}: URLs with credentials are not allowed`);
	if (url.port && url.port !== "443") throw new Error(`${label}: only the default HTTPS port (443) is allowed`);
	// URL keeps IPv6 brackets in hostname ("[::1]"); strip them or net.isIP
	// misses the literal and the address slips past the private-IP check.
	const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
	// `domains: null` skips only the allowlist (the http_request step names
	// its exact URL in the approved flow definition); every SSRF rule below
	// — local names, private IPs literally and after DNS — always applies.
	if (domains !== null) {
		if (!domains.length) throw new Error(`${label}: no domains are allowed for this step (set Allowed fetch domains)`);
		if (!hostAllowedByDomains(host, domains)) throw new Error(`${label}: domain "${host}" is not in this step's allowed domains`);
	}
	if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
		throw new Error(`${label}: local addresses are blocked`);
	}
	if (net.isIP(host)) {
		if (isPrivateIp(host)) throw new Error(`${label}: private addresses are blocked`);
		return url;
	}
	let addresses: string[];
	try {
		addresses = await resolveHost(host);
	} catch {
		throw new Error(`${label}: could not resolve "${host}"`);
	}
	if (!addresses.length || addresses.some((address) => isPrivateIp(address))) {
		throw new Error(`${label}: "${host}" resolves to a private/local address and is blocked`);
	}
	return url;
}

type FetchRequest = { url: string; method?: string; headers?: Record<string, string>; body?: string };

export type GuardedFetchOptions = {
	/** Domain allowlist, or null to skip only the allowlist (SSRF rules stay). */
	domains: string[] | null;
	timeoutMs: number;
	maxResponseBytes: number;
	maxRequestBytes: number;
	label?: string;
	deps?: CodeStepDeps;
};

/**
 * The one guarded outbound fetch for OpenAutomate (App Script ow.fetch and
 * the http_request step): SSRF validation before every hop, manual
 * redirects re-validated, hard time/size caps, hop-by-hop headers dropped.
 * Honest limit (shared with ow.fetch): DNS is checked before connecting, so
 * a rebinding race between check and connect is narrowed, not eliminated.
 */
export async function performGuardedFetch(
	request: FetchRequest,
	options: GuardedFetchOptions,
): Promise<{ status: number; ok: boolean; headers: Record<string, string>; text: string }> {
	const deps = options.deps ?? {};
	const label = options.label ?? "ow.fetch";
	const deadline = Date.now() + options.timeoutMs;
	const fetchImpl = deps.fetchImpl ?? ((url: string, init: Record<string, unknown>) => fetch(url, init as RequestInit) as never);
	const method = (request.method ?? "GET").toUpperCase();
	if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) throw new Error(`${label}: method ${method} is not allowed`);
	if (request.body !== undefined && new TextEncoder().encode(request.body).byteLength > options.maxRequestBytes) {
		throw new Error(`${label}: request body is too large`);
	}
	const headers: Record<string, string> = {};
	for (const [key, value] of Object.entries(request.headers ?? {}).slice(0, 20)) {
		const name = key.toLowerCase();
		if (["host", "content-length", "connection", "cookie", "transfer-encoding"].includes(name)) continue;
		headers[name] = String(value).slice(0, 2_000);
	}
	let current = request.url;
	for (let redirect = 0; redirect <= 3; redirect += 1) {
		const url = await assertFetchAllowed(current, options.domains, deps.resolveHost, label);
		const remaining = deadline - Date.now();
		if (remaining <= 0) throw new Error(`${label}: timed out`);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), Math.min(options.timeoutMs, remaining));
		let response: Awaited<ReturnType<FetchImpl>>;
		try {
			response = await fetchImpl(url.toString(), {
				method: redirect === 0 ? method : "GET",
				headers,
				body: redirect === 0 && method !== "GET" && method !== "HEAD" ? request.body : undefined,
				redirect: "manual",
				signal: controller.signal,
			});
		} catch (error) {
			throw new Error(`${label}: request failed (${error instanceof Error ? error.message : String(error)})`.slice(0, 300));
		} finally {
			clearTimeout(timer);
		}
		if ([301, 302, 303, 307, 308].includes(response.status)) {
			const location = response.headers.get("location");
			if (!location) throw new Error(`${label}: redirect without a location`);
			if (redirect === 3) throw new Error(`${label}: too many redirects`);
			current = new URL(location, url).toString(); // re-validated at the top of the loop
			continue;
		}
		let bytes: Uint8Array;
		if (response.body?.getReader) {
			const reader = response.body.getReader();
			const chunks: Uint8Array[] = [];
			let total = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				if (value) {
					total += value.byteLength;
					if (total > options.maxResponseBytes) {
						await reader.cancel().catch(() => undefined);
						throw new Error(`${label}: response is too large`);
					}
					chunks.push(value);
				}
			}
			bytes = new Uint8Array(total);
			let offset = 0;
			for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
		} else {
			bytes = new Uint8Array(await response.arrayBuffer());
			if (bytes.byteLength > options.maxResponseBytes) throw new Error(`${label}: response is too large`);
		}
		const outHeaders: Record<string, string> = {};
		response.headers.forEach?.((value, key) => { outHeaders[key.toLowerCase()] = value.slice(0, 500); });
		return {
			status: response.status,
			ok: response.status >= 200 && response.status < 300,
			headers: outHeaders,
			text: new TextDecoder().decode(bytes),
		};
	}
	throw new Error(`${label}: too many redirects`);
}

async function performFetch(
	request: FetchRequest,
	domains: string[],
	deps: CodeStepDeps,
	deadline: number,
): Promise<{ status: number; ok: boolean; headers: Record<string, string>; text: string }> {
	return performGuardedFetch(request, {
		domains,
		timeoutMs: Math.max(1, Math.min(CODE_FETCH_TIMEOUT_MS, deadline - Date.now())),
		maxResponseBytes: CODE_FETCH_MAX_RESPONSE_BYTES,
		maxRequestBytes: CODE_FETCH_MAX_REQUEST_BYTES,
		deps,
	});
}

/* ----------------------------------------------------------------- worker */

// Self-contained worker source (eval worker, no file to bundle). It only ever
// exchanges JSON strings with both the parent and the vm context.
const WORKER_SOURCE = `
const vm = require("node:vm");
const { parentPort, workerData } = require("node:worker_threads");
let bridgeSeq = 0;
const pending = new Map();
parentPort.on("message", (msg) => {
  if (!msg || msg.type !== "bridge-result") return;
  const entry = pending.get(msg.id);
  if (!entry) return;
  pending.delete(msg.id);
  if (msg.ok) entry.resolve(msg.value);
  else entry.reject(new Error(msg.error || "bridge failed"));
});
function bridge(kind, payloadJson) {
  return new Promise((resolve, reject) => {
    const id = ++bridgeSeq;
    pending.set(id, { resolve, reject });
    parentPort.postMessage({ type: "bridge", id, kind, payloadJson });
  });
}
const BOOTSTRAP = \`
(() => {
  const bridge = globalThis.__bridge;
  const input = JSON.parse(globalThis.__inputJson);
  delete globalThis.__bridge;
  delete globalThis.__inputJson;
  const variables = Object.assign({}, input.variables);
  const setVars = {};
  const logs = [];
  const log = (...args) => {
    if (logs.length >= ${CODE_MAX_LOG_LINES}) return;
    logs.push(args.map((a) => typeof a === "string" ? a : (JSON.stringify(a) ?? String(a))).join(" ").slice(0, 500));
  };
  const ow = {
    variables,
    trigger: input.trigger,
    steps: input.steps,
    flow: input.flow,
    owner: input.owner,
    log,
    setVariable(name, value) {
      const key = String(name);
      const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
      setVars[key] = text;
      variables[key] = text;
    },
    async sleep(ms) {
      await bridge("sleep", JSON.stringify({ ms: Math.min(Math.max(Number(ms) || 0, 0), 10000) }));
    },
    async fetch(url, options) {
      const opts = options || {};
      const raw = await bridge("fetch", JSON.stringify({
        url: String(url),
        method: opts.method ? String(opts.method) : undefined,
        headers: opts.headers || undefined,
        body: opts.body === undefined || opts.body === null ? undefined : String(opts.body),
      }));
      const r = JSON.parse(raw);
      return { status: r.status, ok: r.ok, headers: r.headers, text: r.text, json: () => JSON.parse(r.text) };
    },
  };
  Object.freeze(ow);
  globalThis.ow = ow;
  globalThis.console = { log, info: log, warn: log, error: log };
  globalThis.__collect = () => JSON.stringify({ logs, variables: setVars });
})();
\`;
let sandboxRef = null;
(async () => {
  try {
    const sandbox = Object.create(null);
    sandboxRef = sandbox;
    sandbox.__bridge = bridge;
    sandbox.__inputJson = workerData.inputJson;
    const context = vm.createContext(sandbox, {
      name: "openautomate-code",
      codeGeneration: { strings: false, wasm: false },
    });
    new vm.Script(BOOTSTRAP).runInContext(context, { timeout: 1000 });
    const script = new vm.Script("(async () => {\\n" + workerData.code + "\\n})()", { filename: "app-script.js" });
    const promise = script.runInContext(context, { timeout: workerData.timeoutMs });
    const result = await promise;
    sandbox.__result = result === undefined ? null : result;
    const resultJson = new vm.Script("JSON.stringify(globalThis.__result ?? null)").runInContext(context, { timeout: 1000 });
    const collected = sandbox.__collect();
    parentPort.postMessage({ type: "done", ok: true, resultJson: String(resultJson ?? "null"), collected });
  } catch (error) {
    let collected = null;
    try { collected = sandboxRef && sandboxRef.__collect ? sandboxRef.__collect() : null; } catch {}
    parentPort.postMessage({ type: "done", ok: false, error: String(error && error.message ? error.message : error).slice(0, 1000), collected });
  }
})();
`;

function boundVariables(raw: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	if (!raw || typeof raw !== "object") return out;
	for (const [name, value] of Object.entries(raw as Record<string, unknown>).slice(0, 20)) {
		if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) && typeof value === "string") out[name] = value.slice(0, 20_000);
	}
	return out;
}

/**
 * Runs one code step as the flow owner. Throws with a user-facing message on
 * validation, sandbox, fetch-policy or timeout failure.
 */
export async function runCodeStep(input: CodeStepInput, deps: CodeStepDeps = {}): Promise<CodeStepOutput> {
	const code = input.code ?? "";
	if (!code.trim()) throw new Error("Code step has no code");
	if (code.length > AUTOMATE_CODE_MAX_CHARS) throw new Error(`Code is longer than ${AUTOMATE_CODE_MAX_CHARS} characters`);
	const { domains, errors } = parseAllowedDomains(input.allowedDomains);
	if (errors.length) throw new Error(errors[0]);
	const timeoutSeconds = Math.min(
		Math.max(Math.trunc(Number(input.timeoutSeconds) || AUTOMATE_CODE_DEFAULT_TIMEOUT_SECONDS), 1),
		AUTOMATE_CODE_MAX_TIMEOUT_SECONDS,
	);
	const timeoutMs = timeoutSeconds * 1000;
	const deadline = Date.now() + timeoutMs;

	let WorkerCtor: typeof import("node:worker_threads").Worker;
	try {
		({ Worker: WorkerCtor } = await import("node:worker_threads"));
	} catch {
		throw new Error("Code steps require the Node runtime (not available on this deployment)");
	}

	// Bound the context payload without breaking JSON: shrink trigger/steps
	// string values first, then drop steps, rather than slicing the string.
	const shrink = (value: unknown, depth = 0): unknown => {
		if (typeof value === "string") return value.slice(0, 8_000);
		if (depth > 4 || !value || typeof value !== "object") return value;
		if (Array.isArray(value)) return value.slice(0, 50).map((item) => shrink(item, depth + 1));
		return Object.fromEntries(Object.entries(value as Record<string, unknown>).slice(0, 50).map(([k, v]) => [k, shrink(v, depth + 1)]));
	};
	let inputJson = JSON.stringify({
		variables: input.variables ?? {},
		trigger: shrink(input.trigger ?? {}),
		steps: shrink(input.steps ?? {}),
		flow: input.flow,
		owner: input.owner,
	});
	if (inputJson.length > 256_000) {
		inputJson = JSON.stringify({ variables: input.variables ?? {}, trigger: shrink(input.trigger ?? {}), steps: {}, flow: input.flow, owner: input.owner });
	}

	return await new Promise<CodeStepOutput>((resolve, reject) => {
		const worker = new WorkerCtor(WORKER_SOURCE, {
			eval: true,
			workerData: { code, inputJson, timeoutMs },
			env: {},
			execArgv: [],
			resourceLimits: { maxOldGenerationSizeMb: CODE_WORKER_MEMORY_MB, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
		});
		let settled = false;
		let fetchCalls = 0;
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			void worker.terminate().catch(() => undefined);
			fn();
		};
		const timer = setTimeout(() => {
			finish(() => reject(new Error(`Code step timed out after ${timeoutSeconds}s`)));
		}, timeoutMs + 500);
		worker.on("error", (error) => finish(() => reject(new Error(`Code step failed: ${error.message}`.slice(0, 500)))));
		worker.on("exit", (exitCode) => {
			if (!settled) finish(() => reject(new Error(`Code step worker exited (${exitCode})`)));
		});
		worker.on("message", (msg: { type?: string; id?: number; kind?: string; payloadJson?: string; ok?: boolean; error?: string; resultJson?: string; collected?: string | null }) => {
			if (msg?.type === "bridge" && typeof msg.id === "number") {
				void (async () => {
					try {
						const payload = JSON.parse(msg.payloadJson ?? "{}") as Record<string, unknown>;
						let value: string;
						if (msg.kind === "sleep") {
							const ms = Math.min(Math.max(Number(payload.ms) || 0, 0), 10_000);
							await new Promise((r) => setTimeout(r, ms));
							value = "null";
						} else if (msg.kind === "fetch") {
							fetchCalls += 1;
							if (fetchCalls > CODE_MAX_FETCH_CALLS) throw new Error(`ow.fetch: at most ${CODE_MAX_FETCH_CALLS} calls per run`);
							value = JSON.stringify(await performFetch(payload as FetchRequest, domains, deps, deadline));
						} else {
							throw new Error("Unknown sandbox bridge call");
						}
						worker.postMessage({ type: "bridge-result", id: msg.id, ok: true, value });
					} catch (error) {
						worker.postMessage({
							type: "bridge-result", id: msg.id, ok: false,
							error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
						});
					}
				})();
				return;
			}
			if (msg?.type !== "done") return;
			finish(() => {
				let collected: { logs?: unknown; variables?: unknown } = {};
				try { collected = JSON.parse(msg.collected ?? "{}") as typeof collected; } catch { /* keep empty */ }
				const log = Array.isArray(collected.logs)
					? collected.logs.filter((line): line is string => typeof line === "string").slice(0, CODE_MAX_LOG_LINES)
					: [];
				if (!msg.ok) {
					reject(new Error((msg.error || "Code step failed").slice(0, 1_000)));
					return;
				}
				const resultJson = (msg.resultJson ?? "null").slice(0, CODE_MAX_RESULT_CHARS);
				let result: unknown = null;
				try { result = JSON.parse(resultJson); } catch { result = null; }
				const variables = boundVariables(collected.variables);
				if (result && typeof result === "object" && !Array.isArray(result)) {
					Object.assign(variables, boundVariables((result as Record<string, unknown>).variables));
				}
				const text = typeof result === "string"
					? result.slice(0, CODE_MAX_TEXT_CHARS)
					: result === null ? "" : resultJson.slice(0, CODE_MAX_TEXT_CHARS);
				resolve({ text, result, log, variables });
			});
		});
	});
}
