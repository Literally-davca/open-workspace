import bcrypt from "bcryptjs";
import { customAlphabet } from "nanoid";
import { newId } from "@/lib/ids";

const KEY_PREFIX = "ep_";
const encoder = new TextEncoder();

export type IssuedApiKey = { fullKey: string; prefix: string; hash: string; sha256: string };

/** Lowercase hex SHA-256 of an API key or app password. */
export async function hashApiKey(fullKey: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(fullKey));
	let hex = "";
	for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, "0");
	return hex;
}

/**
 * Constant-time compare for equal-length hashes. A length mismatch fails
 * closed; the hashes this stores are fixed width.
 */
export function timingSafeEqualText(left: string, right: string): boolean {
	const a = encoder.encode(left);
	const b = encoder.encode(right);
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let index = 0; index < a.length; index += 1) diff |= a[index]! ^ b[index]!;
	return diff === 0;
}

async function issueApiKey(fullKey: string, prefix: string): Promise<IssuedApiKey> {
	const sha256 = await hashApiKey(fullKey);
	// These secrets are high-entropy. SHA-256 is the verifier, and `key_hash`
	// repeats it so the NOT NULL column stays a hash of the secret. bcrypt here
	// would blow the Workers free-tier CPU limit on the request that creates the key.
	return { fullKey, prefix, hash: sha256, sha256 };
}

export async function generateApiKey(): Promise<IssuedApiKey> {
	const fullKey = `${KEY_PREFIX}${newId()}`;
	return issueApiKey(fullKey, fullKey.slice(0, 12));
}

const APP_PASSWORD_LENGTH = 16;
const APP_PASSWORD_PREFIX_LENGTH = 6;
const generateAppPasswordSecret = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", APP_PASSWORD_LENGTH);

/** Stored lookup prefix for a presented key: short app passwords keep fewer plaintext characters. */
export function apiKeyLookupPrefix(key: string): string {
	return key.slice(0, key.length <= APP_PASSWORD_LENGTH ? APP_PASSWORD_PREFIX_LENGTH : 12);
}

/** 16-character password for mail apps. Older, longer `ep_` keys keep working. */
export async function generateAppPassword(): Promise<IssuedApiKey> {
	const fullKey = generateAppPasswordSecret();
	return issueApiKey(fullKey, apiKeyLookupPrefix(fullKey));
}

/**
 * bcrypt check for API keys issued before `key_sha256` existed. Human passwords
 * go through `verifyPassword` and are not handled here. Non-bcrypt values return
 * false without calling into bcrypt.
 */
export function verifyApiKey(fullKey: string, hash: string): boolean {
	if (!hash.startsWith("$2")) return false;
	return bcrypt.compareSync(fullKey, hash);
}

export function parseScopes(scopesJson: string): string[] {
	try {
		const parsed = JSON.parse(scopesJson) as unknown;
		return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
	} catch {
		return [];
	}
}

export function scopesToJson(scopes: string[]): string {
	return JSON.stringify(scopes);
}

/* ------------------------------------------------ public API / MCP scopes */

/**
 * Public REST API (`/api/v1/documents|spreadsheets|presentations`, see
 * docs/api-mcp.md). Read-only by default: a key needs `api:read` to read and
 * the separate `api:write` to create/comment; `api:write` implies read.
 * Revocation is deleting the key (Settings -> API keys), which already exists.
 */
export const PUBLIC_API_SCOPES = ["api:read", "api:write"] as const;
export type PublicApiScope = (typeof PUBLIC_API_SCOPES)[number];

/**
 * MCP scopes grouped by module. Existing mail/calendar/drive/workspace scopes
 * keep their meaning; `mcp:tasks-*` and `mcp:editors-*` are new in wave 3.
 * Write scopes are always separate from read scopes — a read key can never
 * write. Tools are additionally gated by the module being enabled.
 */
export const MCP_MODULE_SCOPES = {
	mail: { read: ["mcp:read"], write: ["mcp:draft", "mcp:organize", "mcp:request-send"] },
	calendar: { read: ["mcp:calendar-read"], write: ["mcp:calendar-write"] },
	drive: { read: ["mcp:drive-read"], write: ["mcp:drive-write"] },
	tasks: { read: ["mcp:tasks-read"], write: ["mcp:tasks-write"] },
	workspace: { read: ["mcp:workspace-read"], write: ["mcp:workspace-write"] },
	editors: { read: ["mcp:editors-read"], write: ["mcp:editors-write"] },
} as const;

export type McpModuleId = keyof typeof MCP_MODULE_SCOPES;

export const MCP_SCOPES: string[] = Object.values(MCP_MODULE_SCOPES).flatMap((group) => [...group.read, ...group.write]);

/** True when the key may use the public REST API; `write` requires api:write. */
export function hasPublicApiScope(scopes: string[], write: boolean): boolean {
	if (write) return scopes.includes("api:write") || scopes.includes("mcp:editors-write");
	return scopes.includes("api:read") || scopes.includes("api:write") || scopes.includes("mcp:editors-read") || scopes.includes("mcp:editors-write");
}

/** True when the key holds a read (or, with `write`, a write) scope for a module. */
export function hasMcpModuleScope(scopes: string[], moduleId: McpModuleId, write = false): boolean {
	const group = MCP_MODULE_SCOPES[moduleId];
	return (write ? group.write : [...group.read, ...group.write]).some((scope) => scopes.includes(scope));
}
