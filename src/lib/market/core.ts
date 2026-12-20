/*
 * OpenMarket core: the pure rules of an add-on — manifest validation, the
 * scope allow-list and grant rules, and the token state machine.
 *
 * Security model (the whole point of the module): an add-on NEVER runs as
 * code inside this server. It is a manifest (name, description, declared
 * scopes, an https URL), an optional sandboxed iframe / plain link to that
 * URL with no access to the workspace session, and an API token whose
 * scopes are a subset of what the manifest declared and the admin granted.
 * Nothing here touches the database, so it is unit-tested directly
 * (tests/wave3-market.test.mjs); every check fails closed.
 *
 * Scopes: manifest scopes are human-facing names that translate onto the
 * token scopes Open Workspace already enforces for MCP API keys
 * (src/lib/mcp/auth.ts, src/app/api/agent/mcp-keys). The token itself is an
 * ordinary `api_keys` row (kind "mcp") minted with generateApiKey(), so
 * hashing, lookup, last-used tracking and revocation are the existing
 * system — OpenMarket does not invent a second token store. Deliberately
 * NOT grantable: "send"/"read"/"jmap" (raw mail access / app-password
 * sign-in), every admin scope (domains, accounts, mailboxes, storage,
 * plugins, backups) and "*". Mail can only be read/drafted/organised or
 * have a send *requested* for human approval — an add-on can never send
 * mail by itself.
 */

export type MarketScope =
	| "drive:read"
	| "drive:write"
	| "workspace:read"
	| "workspace:write"
	| "calendar:read"
	| "calendar:write"
	| "mail:read"
	| "mail:draft"
	| "mail:organize"
	| "mail:request-send";

export type MarketScopeDef = {
	scope: MarketScope;
	access: "read" | "write";
	/** The existing api_keys scope this translates to on the issued token. */
	tokenScope: string;
	/** True when the scope reaches mailboxes (token needs a mailbox list). */
	mail: boolean;
};

export const MARKET_SCOPES: readonly MarketScopeDef[] = [
	{ scope: "drive:read", access: "read", tokenScope: "mcp:drive-read", mail: false },
	{ scope: "drive:write", access: "write", tokenScope: "mcp:drive-write", mail: false },
	{ scope: "workspace:read", access: "read", tokenScope: "mcp:workspace-read", mail: false },
	{ scope: "workspace:write", access: "write", tokenScope: "mcp:workspace-write", mail: false },
	{ scope: "calendar:read", access: "read", tokenScope: "mcp:calendar-read", mail: false },
	{ scope: "calendar:write", access: "write", tokenScope: "mcp:calendar-write", mail: false },
	{ scope: "mail:read", access: "read", tokenScope: "mcp:read", mail: true },
	{ scope: "mail:draft", access: "write", tokenScope: "mcp:draft", mail: true },
	{ scope: "mail:organize", access: "write", tokenScope: "mcp:organize", mail: true },
	{ scope: "mail:request-send", access: "write", tokenScope: "mcp:request-send", mail: true },
] as const;

const SCOPE_DEFS = new Map<string, MarketScopeDef>(MARKET_SCOPES.map((def) => [def.scope, def]));

export function marketScopeDef(scope: string): MarketScopeDef | null {
	return SCOPE_DEFS.get(scope) ?? null;
}

export function isMarketScope(scope: unknown): scope is MarketScope {
	return typeof scope === "string" && SCOPE_DEFS.has(scope);
}

export function isWriteScope(scope: string): boolean {
	return SCOPE_DEFS.get(scope)?.access === "write";
}

/** Token scopes for a set of granted manifest scopes (unknown ones drop out). */
export function tokenScopesFor(granted: readonly string[]): string[] {
	const out: string[] = [];
	for (const scope of granted) {
		const def = SCOPE_DEFS.get(scope);
		if (def && !out.includes(def.tokenScope)) out.push(def.tokenScope);
	}
	return out;
}

/** Reverse of tokenScopesFor, for showing what a live token actually holds. */
export function marketScopesForToken(tokenScopes: readonly string[]): MarketScope[] {
	return MARKET_SCOPES.filter((def) => tokenScopes.includes(def.tokenScope)).map((def) => def.scope);
}

/** Read-only scopes are the install default; write scopes start ungranted. */
export function defaultGrantedScopes(declared: readonly string[]): MarketScope[] {
	return MARKET_SCOPES.filter((def) => def.access === "read" && declared.includes(def.scope)).map((def) => def.scope);
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Validates what an admin grants at install / token-issue time: every
 * granted scope must be on the allow-list AND declared by the manifest
 * (an add-on can never receive more than it asked for), and any write
 * scope needs the admin's explicit write approval on top of ticking it.
 */
export function validateGrantedScopes(
	declared: readonly string[],
	granted: unknown,
	approveWrite: unknown,
): Result<MarketScope[]> {
	if (granted === undefined) return { ok: true, value: defaultGrantedScopes(declared) };
	if (!Array.isArray(granted)) return { ok: false, error: "Granted scopes must be a list" };
	const clean: MarketScope[] = [];
	for (const scope of granted) {
		if (!isMarketScope(scope)) return { ok: false, error: `Unknown scope: ${String(scope)}` };
		if (!declared.includes(scope)) {
			return { ok: false, error: `Scope ${scope} is not declared by this add-on` };
		}
		if (!clean.includes(scope)) clean.push(scope);
	}
	const write = clean.filter((scope) => isWriteScope(scope));
	if (write.length > 0 && approveWrite !== true) {
		return { ok: false, error: `Write access (${write.join(", ")}) needs explicit admin approval` };
	}
	return { ok: true, value: clean };
}

export function grantedNeedsMailboxes(granted: readonly string[]): boolean {
	return granted.some((scope) => SCOPE_DEFS.get(scope)?.mail === true);
}

/**
 * Mirrors the existing API-key rule (src/app/api/agent/mcp-keys): minting a
 * key that reaches beyond the calendar needs a fresh step-up confirmation.
 * A calendar-only (or empty) grant does not.
 */
export function tokenNeedsStepUp(granted: readonly string[]): boolean {
	return granted.some((scope) => !scope.startsWith("calendar:"));
}

export type MarketGrantBlocker = "no-scopes" | "write-approval" | "mailboxes";

/**
 * Why an install/token button is disabled, so the UI can say it next to the
 * button instead of leaving a dead button. Issuing a token always needs at
 * least one granted scope; installing without a token needs none, and then
 * no mailbox selection is required either.
 */
export function marketGrantBlockers(input: {
	granted: readonly string[];
	approveWrite: boolean;
	mailboxCount: number;
	/** A token will actually be minted by this action. */
	tokenWillBeIssued: boolean;
	/** The action is meaningless without a grant (token issue/rotate). */
	requireScopes: boolean;
}): MarketGrantBlocker[] {
	const blockers: MarketGrantBlocker[] = [];
	if (input.requireScopes && input.granted.length === 0) blockers.push("no-scopes");
	if (input.granted.some((scope) => isWriteScope(scope)) && !input.approveWrite) {
		blockers.push("write-approval");
	}
	if (input.tokenWillBeIssued && grantedNeedsMailboxes(input.granted) && input.mailboxCount === 0) {
		blockers.push("mailboxes");
	}
	return blockers;
}

/**
 * Keeps list order stable across reloads: items already on screen keep
 * their position, new items append in server order, removed items drop
 * out. Without this every reload could reshuffle the catalog/installs
 * (equal created_at rows have no inherent order) and the page flickered.
 */
export function mergeStableOrder<T extends { id: string }>(previous: readonly T[], next: readonly T[]): T[] {
	if (!previous.length) return [...next];
	const nextById = new Map(next.map((item) => [item.id, item]));
	const merged: T[] = [];
	for (const item of previous) {
		const fresh = nextById.get(item.id);
		if (fresh) {
			merged.push(fresh);
			nextById.delete(item.id);
		}
	}
	for (const item of next) {
		if (nextById.has(item.id)) merged.push(item);
	}
	return merged;
}

/* ------------------------------------------------------------------ manifest */

export type MarketUiMode = "link" | "iframe";

export type MarketManifest = {
	id: string;
	name: { en: string; cs: string };
	description: { en: string; cs: string };
	version: string;
	vendor: string;
	homepage: string | null;
	iconUrl: string | null;
	ui: { mode: MarketUiMode; url: string };
	scopes: MarketScope[];
};

export const MARKET_MANIFEST_MAX_BYTES = 16 * 1024;
const MANIFEST_KEYS = new Set(["id", "name", "description", "version", "vendor", "homepage", "iconUrl", "ui", "scopes"]);
const ADDON_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/**
 * An add-on URL must be https with a real host and no embedded credentials.
 * javascript:/data:/http: never pass — the URL ends up in an iframe src or
 * an href for every signed-in user, so it is validated once, strictly.
 */
export function validateAddonUrl(value: unknown): Result<string> {
	if (typeof value !== "string" || !value.trim()) return { ok: false, error: "URL is required" };
	let url: URL;
	try {
		url = new URL(value.trim());
	} catch {
		return { ok: false, error: "URL is not a valid URL" };
	}
	if (url.protocol !== "https:") return { ok: false, error: "URL must use https" };
	if (!url.hostname || !url.hostname.includes(".")) return { ok: false, error: "URL must have a public host name" };
	if (url.username || url.password) return { ok: false, error: "URL must not contain credentials" };
	if (url.href.length > 2048) return { ok: false, error: "URL is too long" };
	return { ok: true, value: url.href };
}

function localizedText(value: unknown, label: string, max: number, requireBoth: boolean): Result<{ en: string; cs: string }> {
	// A plain string is accepted for the name and used for both languages;
	// descriptions must be given in EN and CS (the two UI languages).
	if (typeof value === "string" && !requireBoth) {
		const text = value.trim();
		if (!text || text.length > max) return { ok: false, error: `${label} is required (at most ${max} characters)` };
		return { ok: true, value: { en: text, cs: text } };
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return { ok: false, error: `${label} must be an object with "en" and "cs" text` };
	}
	const record = value as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (key !== "en" && key !== "cs") return { ok: false, error: `${label} has an unknown language "${key}"` };
	}
	const en = typeof record.en === "string" ? record.en.trim() : "";
	const cs = typeof record.cs === "string" ? record.cs.trim() : "";
	if (!en || en.length > max) return { ok: false, error: `${label}.en is required (at most ${max} characters)` };
	if (requireBoth && (!cs || cs.length > max)) {
		return { ok: false, error: `${label}.cs is required (at most ${max} characters)` };
	}
	if (cs.length > max) return { ok: false, error: `${label}.cs is too long (at most ${max} characters)` };
	return { ok: true, value: { en, cs: cs || en } };
}

/**
 * Validates a private add-on manifest. Unknown keys are rejected so a typo
 * (e.g. "scope" for "scopes") cannot silently install with no scopes, and
 * anything that smells like executable content is simply not a field.
 */
export function validateManifest(input: unknown): Result<MarketManifest> {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		return { ok: false, error: "Manifest must be a JSON object" };
	}
	const body = input as Record<string, unknown>;
	for (const key of Object.keys(body)) {
		if (!MANIFEST_KEYS.has(key)) return { ok: false, error: `Unknown manifest field "${key}"` };
	}
	const id = typeof body.id === "string" ? body.id.trim() : "";
	if (!ADDON_ID_RE.test(id)) {
		return { ok: false, error: "Manifest id must be 2-64 characters of lowercase letters, digits and dashes" };
	}
	const name = localizedText(body.name, "name", 80, false);
	if (!name.ok) return name;
	const description = localizedText(body.description, "description", 600, true);
	if (!description.ok) return description;
	const version = typeof body.version === "string" ? body.version.trim() : "";
	if (!VERSION_RE.test(version)) return { ok: false, error: "Manifest version must look like 1.2.3" };
	const vendor = body.vendor === undefined ? "" : typeof body.vendor === "string" ? body.vendor.trim() : null;
	if (vendor === null || vendor.length > 80) return { ok: false, error: "Vendor must be text (at most 80 characters)" };

	let homepage: string | null = null;
	if (body.homepage !== undefined && body.homepage !== null && body.homepage !== "") {
		const checked = validateAddonUrl(body.homepage);
		if (!checked.ok) return { ok: false, error: `homepage: ${checked.error}` };
		homepage = checked.value;
	}
	let iconUrl: string | null = null;
	if (body.iconUrl !== undefined && body.iconUrl !== null && body.iconUrl !== "") {
		const checked = validateAddonUrl(body.iconUrl);
		if (!checked.ok) return { ok: false, error: `iconUrl: ${checked.error}` };
		iconUrl = checked.value;
	}

	if (!body.ui || typeof body.ui !== "object" || Array.isArray(body.ui)) {
		return { ok: false, error: 'Manifest needs a "ui" object with mode and url' };
	}
	const ui = body.ui as Record<string, unknown>;
	for (const key of Object.keys(ui)) {
		if (key !== "mode" && key !== "url") return { ok: false, error: `Unknown ui field "${key}"` };
	}
	if (ui.mode !== "link" && ui.mode !== "iframe") {
		return { ok: false, error: 'ui.mode must be "link" or "iframe"' };
	}
	const uiUrl = validateAddonUrl(ui.url);
	if (!uiUrl.ok) return { ok: false, error: `ui.url: ${uiUrl.error}` };

	if (body.scopes !== undefined && !Array.isArray(body.scopes)) {
		return { ok: false, error: "scopes must be a list" };
	}
	const scopes: MarketScope[] = [];
	for (const scope of (body.scopes as unknown[] | undefined) ?? []) {
		if (!isMarketScope(scope)) {
			return {
				ok: false,
				error: `Unknown scope "${String(scope)}". Allowed: ${MARKET_SCOPES.map((def) => def.scope).join(", ")}`,
			};
		}
		if (!scopes.includes(scope)) scopes.push(scope);
	}

	return {
		ok: true,
		value: {
			id,
			name: name.value,
			description: description.value,
			version,
			vendor,
			homepage,
			iconUrl,
			ui: { mode: ui.mode, url: uiUrl.value },
			scopes,
		},
	};
}

/* --------------------------------------------------------------- token state */

export type MarketInstallState = {
	enabled: boolean;
	/** api_keys row id of the live token, null when none was issued/revoked. */
	apiKeyId: string | null;
	tokenRevokedAt: number | null;
};

/**
 * Whether an install's token may be used right now. Disabling an install
 * revokes its token (the MCP auth path knows nothing about OpenMarket, so
 * suspension has to be real revocation), and a revoked token never comes
 * back — re-enabling means issuing a fresh one, shown once.
 */
export function tokenUsable(state: MarketInstallState, apiKeyExists: boolean): boolean {
	return state.enabled && state.apiKeyId !== null && state.tokenRevokedAt === null && apiKeyExists;
}

export type MarketTokenStatus = "none" | "active" | "revoked" | "missing";

export function tokenStatus(state: MarketInstallState, apiKeyExists: boolean): MarketTokenStatus {
	if (state.apiKeyId === null) return state.tokenRevokedAt !== null ? "revoked" : "none";
	if (!apiKeyExists) return "missing"; // deleted from the API-keys settings
	return "active";
}
