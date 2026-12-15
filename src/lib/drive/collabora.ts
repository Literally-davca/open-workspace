import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type WopiTokenClaims = {
	fileId: string;
	filename: string;
	userId: string;
	userName: string;
	canWrite: boolean;
	exp: number;
};

function readEnv(env: CloudflareEnv | undefined, key: string): string {
	const raw = (env as unknown as Record<string, unknown> | undefined)?.[key] ?? process.env[key];
	return typeof raw === "string" ? raw.trim() : "";
}

export function getCollaboraUrl(env?: CloudflareEnv): string | null {
	const url = readEnv(env, "COLLABORA_URL").replace(/\/+$/, "");
	return url || null;
}

/** Known placeholder values that must never sign real tokens. */
const KNOWN_WEAK_WOPI_SECRETS = new Set([
	"ep-wopi-dev-secret",
	"openworkspace_wopi_secret_change_me",
	"change-me",
	"changeme",
	"secret",
]);

export const WOPI_MIN_SECRET_LENGTH = 32;
export const WOPI_TOKEN_TTL_MS = 60 * 60_000;
/** Upper bound for a PutFile body; also keeps the post-write scan (100 MB cap) able to cover it. */
export const WOPI_MAX_FILE_BYTES = 100 * 1024 * 1024;

/**
 * Fail closed: WOPI only works with an explicitly configured, strong WOPI_SECRET.
 * There is deliberately no fallback to other secrets or a built-in default, so a
 * deployment that never set one cannot have tokens forged from a public value.
 */
function wopiSecret(env?: CloudflareEnv): Buffer | null {
	const raw = readEnv(env, "WOPI_SECRET");
	if (raw.length < WOPI_MIN_SECRET_LENGTH || KNOWN_WEAK_WOPI_SECRETS.has(raw.toLowerCase())) return null;
	return crypto.createHash("sha256").update(`ep-wopi:${raw}`).digest();
}

export function isWopiConfigured(env?: CloudflareEnv): boolean {
	return wopiSecret(env) !== null;
}

function b64url(buf: Uint8Array): string {
	return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function createWopiToken(
	env: CloudflareEnv | undefined,
	claims: Omit<WopiTokenClaims, "exp">,
	ttlMs = WOPI_TOKEN_TTL_MS,
): { token: string; ttl: number } {
	const secret = wopiSecret(env);
	if (!secret) throw new Error("WOPI_SECRET is not configured");
	const exp = Date.now() + ttlMs;
	const full: WopiTokenClaims = { ...claims, exp };
	const payload = b64url(Buffer.from(JSON.stringify(full), "utf8"));
	const sig = b64url(crypto.createHmac("sha256", secret).update(payload).digest());
	return { token: `${payload}.${sig}`, ttl: exp };
}

export function verifyWopiToken(env: CloudflareEnv | undefined, token: string | null | undefined): WopiTokenClaims | null {
	const secret = wopiSecret(env);
	if (!secret || !token) return null;
	const [payload, sig] = token.split(".");
	if (!payload || !sig) return null;
	const expected = b64url(crypto.createHmac("sha256", secret).update(payload).digest());
	const a = Buffer.from(sig, "utf8");
	const b = Buffer.from(expected, "utf8");
	if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
	try {
		const claims = JSON.parse(Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as WopiTokenClaims;
		if (
			typeof claims.fileId !== "string" || !claims.fileId ||
			typeof claims.userId !== "string" || !claims.userId ||
			typeof claims.filename !== "string" ||
			typeof claims.userName !== "string" ||
			typeof claims.canWrite !== "boolean" ||
			typeof claims.exp !== "number" || !Number.isFinite(claims.exp) || claims.exp < Date.now()
		) return null;
		return claims;
	} catch {
		return null;
	}
}

export function sanitizeWopiFileId(fileId: string): string {
	const cleaned = fileId.replace(/[^a-zA-Z0-9._-]/g, "");
	if (!cleaned || cleaned.includes("..")) throw new Error("Invalid WOPI file id");
	return cleaned;
}

export function getWopiFilePath(fileId: string): string {
	const dataDir = path.resolve(process.env.DATA_DIR?.trim() || "./data");
	const dir = path.join(dataDir, "wopi");
	fs.mkdirSync(dir, { recursive: true });
	return path.join(dir, sanitizeWopiFileId(fileId));
}

/**
 * Fetches Collabora's `/hosting/discovery` XML and resolves the editor URL for a file extension
 * (e.g. `docx`, `xlsx`, `pptx`, `odt`, `ods`).
 */
export async function discoverCollaboraActionUrl(
	env: CloudflareEnv | undefined,
	extension: string,
	action: "edit" | "view" = "edit",
): Promise<string | null> {
	const base = getCollaboraUrl(env);
	if (!base) return null;
	const res = await fetch(`${base}/hosting/discovery`, { signal: AbortSignal.timeout(8000) });
	if (!res.ok) return null;
	const xml = await res.text();
	const ext = extension.toLowerCase().replace(/^\./, "");
	const regex = new RegExp(`<action[^>]+ext="${ext}"[^>]+name="${action}"[^>]+urlsrc="([^"]+)"`, "i");
	const match = regex.exec(xml);
	if (match?.[1]) return match[1];
	const fallback = new RegExp(`<action[^>]+name="${action}"[^>]+ext="${ext}"[^>]+urlsrc="([^"]+)"`, "i").exec(xml);
	return fallback?.[1] ?? null;
}
