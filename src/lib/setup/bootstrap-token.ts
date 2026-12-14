import crypto from "node:crypto";

const SETUP_TOKEN_HEADER = "x-ep-setup-token";

declare global {
	var __mailflareBootstrapSetupToken: string | undefined;
}

function configuredToken(env?: CloudflareEnv): string | null {
	const fromEnv = (env as unknown as Record<string, unknown> | undefined)?.EP_SETUP_TOKEN;
	if (typeof fromEnv === "string" && fromEnv.trim()) return fromEnv.trim();
	const fromProcess = process.env.EP_SETUP_TOKEN?.trim();
	return fromProcess || null;
}

function isNodeProduction(env?: CloudflareEnv): boolean {
	const runtime = (env as unknown as Record<string, unknown> | undefined)?.MAILFLARE_RUNTIME ?? process.env.MAILFLARE_RUNTIME;
	return runtime === "node" && process.env.NODE_ENV === "production";
}

/**
 * Returns the active one-time setup token required to claim `/setup`.
 * - If `EP_SETUP_TOKEN` is configured, that exact token is required.
 * - On self-hosted Node production without `EP_SETUP_TOKEN`, generates a random
 *   32-byte hex token once per boot and prints it to container logs.
 * - Returns `null` in local dev/test when no token is configured.
 */
export function getEffectiveSetupToken(env?: CloudflareEnv): string | null {
	const explicit = configuredToken(env);
	if (explicit) return explicit;
	if (!isNodeProduction(env)) return null;

	if (!globalThis.__mailflareBootstrapSetupToken) {
		const generated = Array.from(crypto.randomBytes(32), (byte) => byte.toString(16).padStart(2, "0")).join("");
		globalThis.__mailflareBootstrapSetupToken = generated;
		console.log(
			[
				"====================================================================",
				`[EP-SETUP] One-time setup token: ${generated}`,
				"Paste this token into /setup to claim initial administrator setup.",
				"====================================================================",
			].join("\n"),
		);
	}
	return globalThis.__mailflareBootstrapSetupToken;
}

export function isSetupTokenRequired(env?: CloudflareEnv): boolean {
	return getEffectiveSetupToken(env) !== null;
}

export function verifySetupToken(env: CloudflareEnv | undefined, request: Request): { ok: true } | { ok: false; error: string } {
	const expected = getEffectiveSetupToken(env);
	if (!expected) return { ok: true };

	const provided = request.headers.get(SETUP_TOKEN_HEADER)?.trim() ?? "";
	if (!provided) {
		return { ok: false, error: "Setup token is required. Check EP_SETUP_TOKEN or container startup logs." };
	}

	const a = Buffer.from(expected, "utf8");
	const b = Buffer.from(provided, "utf8");
	if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
		return { ok: false, error: "Invalid setup token." };
	}
	return { ok: true };
}

export function clearGeneratedSetupToken(): void {
	globalThis.__mailflareBootstrapSetupToken = undefined;
}
