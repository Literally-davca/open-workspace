/*
 * OpenMarket service: installs, enable/disable and token issue/revoke on
 * top of the pure rules in core.ts.
 *
 * Token storage is NOT reinvented: a market token is an ordinary
 * `api_keys` row (kind "mcp", minted by generateApiKey(), scopes stored
 * with scopesToJson(), mailbox restriction in mcp_key_mailboxes) owned by
 * the installing admin. That means the existing MCP auth path enforces
 * the scopes, the key shows up in the admin's API-key settings, last-used
 * tracking works, and revocation is deleting the row — exactly like a
 * hand-made MCP key. OpenMarket only remembers which key belongs to
 * which install (ep_market_installs.api_key_id) plus the display prefix.
 * The plaintext token is returned once, at issue time, and never stored.
 */

import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { agentSendApprovals, apiKeys, mcpKeyMailboxes } from "@/db/schema";
import { generateApiKey, parseScopes, scopesToJson } from "@/lib/api-keys";
import { getSessionTokenFromRequestHeaders } from "@/lib/auth/session";
import type { SessionUser } from "@/lib/auth/types";
import { consumeStepUpGrant } from "@/lib/auth/webauthn/grants";
import { newId } from "@/lib/ids";
import { getMailboxAccessLevel } from "@/lib/mailboxes/access";
import { catalogEntry, MARKET_CATALOG, type MarketCatalogEntry, type MarketCatalogKind } from "./catalog";
import {
	grantedNeedsMailboxes,
	marketScopesForToken,
	tokenNeedsStepUp,
	tokenStatus,
	tokenScopesFor,
	validateGrantedScopes,
	validateManifest,
	type MarketManifest,
	type MarketScope,
} from "./core";
import {
	deleteInstall,
	deletePrivateAddon,
	getInstall,
	getInstallByAddon,
	getPrivateAddon,
	insertInstall,
	insertPrivateAddon,
	listInstalls,
	listPrivateAddons,
	updateInstall,
	type MarketInstallRow,
} from "./store";

export class MarketError extends Error {
	status: number;
	constructor(message: string, status = 400) {
		super(message);
		this.status = status;
	}
}

export type MarketAddonView = {
	id: string;
	source: "official" | "private";
	name: { en: string; cs: string };
	description: { en: string; cs: string };
	note: { en: string; cs: string } | null;
	category: string;
	kind: MarketCatalogKind;
	status: "available" | "coming-soon";
	version: string;
	vendor: string;
	homepage: string | null;
	iconUrl: string | null;
	/** External https UI (private add-ons); null for official entries. */
	ui: { mode: "link" | "iframe"; url: string } | null;
	/** Internal built-in surface (official available entries). */
	launchPath: string | null;
	scopes: MarketScope[];
};

export type MarketInstallView = {
	id: string;
	addonId: string;
	source: "official" | "private";
	enabled: boolean;
	grantedScopes: MarketScope[];
	mailboxIds: string[];
	tokenStatus: ReturnType<typeof tokenStatus>;
	tokenPrefix: string | null;
	tokenCreatedAt: number | null;
	createdAt: number;
	updatedAt: number;
};

type Admin = Pick<SessionUser, "id" | "email" | "role">;

function parseJsonList(value: string): string[] {
	try {
		const parsed = JSON.parse(value) as unknown;
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
	} catch {
		return [];
	}
}

function officialView(entry: MarketCatalogEntry): MarketAddonView {
	return {
		id: entry.id,
		source: "official",
		name: entry.name,
		description: entry.description,
		note: entry.note,
		category: entry.category,
		kind: entry.kind,
		status: entry.status,
		version: entry.version,
		vendor: entry.vendor,
		homepage: null,
		iconUrl: null,
		ui: null,
		launchPath: entry.launchPath,
		scopes: entry.scopes,
	};
}

function privateView(manifest: MarketManifest): MarketAddonView {
	return {
		id: manifest.id,
		source: "private",
		name: manifest.name,
		description: manifest.description,
		note: null,
		category: "private",
		kind: "external",
		status: "available",
		version: manifest.version,
		vendor: manifest.vendor,
		homepage: manifest.homepage,
		iconUrl: manifest.iconUrl,
		ui: manifest.ui,
		launchPath: null,
		scopes: manifest.scopes,
	};
}

/** A stored private manifest is re-validated on read; a bad row fails closed. */
function parseStoredManifest(json: string): MarketManifest | null {
	try {
		const validated = validateManifest(JSON.parse(json) as unknown);
		return validated.ok ? validated.value : null;
	} catch {
		return null;
	}
}

export async function listAddonViews(env: CloudflareEnv): Promise<MarketAddonView[]> {
	const views = MARKET_CATALOG.map(officialView);
	for (const row of await listPrivateAddons(env.DB)) {
		const manifest = parseStoredManifest(row.manifest_json);
		if (manifest) views.push(privateView(manifest));
	}
	return views;
}

export async function resolveAddon(env: CloudflareEnv, addonId: string): Promise<MarketAddonView | null> {
	const official = catalogEntry(addonId);
	if (official) return officialView(official);
	const row = await getPrivateAddon(env.DB, addonId);
	if (!row) return null;
	const manifest = parseStoredManifest(row.manifest_json);
	return manifest ? privateView(manifest) : null;
}

/** Live api_keys rows for installs, keyed by key id (existence + scopes). */
async function liveKeys(env: CloudflareEnv, installs: MarketInstallRow[]) {
	const ids = installs.map((row) => row.api_key_id).filter((id): id is string => id !== null);
	if (ids.length === 0) return new Map<string, { id: string; prefix: string; scopes: string }>();
	const rows = await getDb(env)
		.select({ id: apiKeys.id, prefix: apiKeys.prefix, scopes: apiKeys.scopes })
		.from(apiKeys)
		.where(inArray(apiKeys.id, ids));
	return new Map(rows.map((row) => [row.id, row]));
}

function installView(
	row: MarketInstallRow,
	keys: Map<string, { id: string; prefix: string; scopes: string }>,
): MarketInstallView {
	const key = row.api_key_id ? keys.get(row.api_key_id) : undefined;
	return {
		id: row.id,
		addonId: row.addon_id,
		source: row.source === "official" ? "official" : "private",
		enabled: row.enabled === 1,
		// What the token actually holds wins over the recorded grant, so a
		// key edited elsewhere can never be misreported here.
		grantedScopes: key ? marketScopesForToken(parseScopes(key.scopes)) : (parseJsonList(row.granted_scopes) as MarketScope[]),
		mailboxIds: parseJsonList(row.mailbox_ids),
		tokenStatus: tokenStatus(
			{ enabled: row.enabled === 1, apiKeyId: row.api_key_id, tokenRevokedAt: row.token_revoked_at },
			key !== undefined,
		),
		tokenPrefix: key?.prefix ?? row.token_prefix,
		tokenCreatedAt: row.token_created_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export async function listInstallViews(env: CloudflareEnv): Promise<MarketInstallView[]> {
	const installs = await listInstalls(env.DB);
	const keys = await liveKeys(env, installs);
	return installs.map((row) => installView(row, keys));
}

/* ------------------------------------------------------------- private add-ons */

export async function registerPrivateAddon(
	env: CloudflareEnv,
	admin: Admin,
	input: unknown,
): Promise<MarketAddonView> {
	const validated = validateManifest(input);
	if (!validated.ok) throw new MarketError(validated.error, 400);
	const manifest = validated.value;
	if (catalogEntry(manifest.id)) {
		throw new MarketError(`"${manifest.id}" is an official catalog id and cannot be reused`, 409);
	}
	if (await getPrivateAddon(env.DB, manifest.id)) {
		throw new MarketError(`A private add-on with id "${manifest.id}" already exists`, 409);
	}
	await insertPrivateAddon(env.DB, manifest, admin.id, Date.now());
	return privateView(manifest);
}

export async function removePrivateAddon(env: CloudflareEnv, addonId: string): Promise<void> {
	const row = await getPrivateAddon(env.DB, addonId);
	if (!row) throw new MarketError("Private add-on not found", 404);
	if (await getInstallByAddon(env.DB, addonId)) {
		throw new MarketError("Uninstall the add-on before removing it", 409);
	}
	await deletePrivateAddon(env.DB, addonId);
}

/* --------------------------------------------------------------------- tokens */

async function requireStepUpIfNeeded(
	env: CloudflareEnv,
	admin: Admin,
	request: Request,
	granted: readonly string[],
	stepUpToken: unknown,
): Promise<void> {
	if (!tokenNeedsStepUp(granted)) return;
	const sessionToken = getSessionTokenFromRequestHeaders(request);
	if (typeof stepUpToken !== "string" || !stepUpToken || !sessionToken) {
		throw new MarketError("verification_required", 400);
	}
	const ok = await consumeStepUpGrant(env, {
		token: stepUpToken,
		userId: admin.id,
		sessionToken,
		action: "api_key.create",
	});
	if (!ok) throw new MarketError("verification_required", 401);
}

async function validateMailboxes(
	env: CloudflareEnv,
	admin: Admin,
	granted: readonly string[],
	mailboxIdsInput: unknown,
): Promise<string[]> {
	if (!grantedNeedsMailboxes(granted)) return [];
	if (!Array.isArray(mailboxIdsInput) || mailboxIdsInput.length === 0) {
		throw new MarketError("Choose at least one mailbox for the mail permissions", 400);
	}
	const mailboxIds = [...new Set(mailboxIdsInput.filter((id): id is string => typeof id === "string" && id.length > 0))];
	if (mailboxIds.length === 0 || mailboxIds.length > 30) {
		throw new MarketError("Choose 1 to 30 mailboxes for the mail permissions", 400);
	}
	const db = getDb(env);
	for (const mailboxId of mailboxIds) {
		if (!(await getMailboxAccessLevel(db, admin, mailboxId))?.canRead) {
			throw new MarketError("Mailbox not found", 403);
		}
	}
	return mailboxIds;
}

/** Mints the api_keys row for an install. Returns the one-time plaintext. */
async function mintToken(
	env: CloudflareEnv,
	admin: Admin,
	addon: MarketAddonView,
	granted: MarketScope[],
	mailboxIds: string[],
): Promise<{ keyId: string; prefix: string; token: string }> {
	const { fullKey, prefix, hash, sha256 } = await generateApiKey();
	const keyId = newId("key");
	const db = getDb(env);
	await db.insert(apiKeys).values({
		id: keyId,
		kind: "mcp",
		userId: admin.id,
		name: `OpenMarket: ${addon.name.en}`.slice(0, 100),
		prefix,
		keyHash: hash,
		keySha256: sha256,
		scopes: scopesToJson(tokenScopesFor(granted)),
		mailboxScopeEnabled: true,
		canApproveOwnSends: false,
	});
	if (mailboxIds.length > 0) {
		await db.insert(mcpKeyMailboxes).values(mailboxIds.map((mailboxId) => ({ keyId, mailboxId })));
	}
	return { keyId, prefix, token: fullKey };
}

/** Revocation is deleting the api_keys row, like every other key type. */
async function revokeTokenRow(env: CloudflareEnv, keyId: string | null): Promise<void> {
	if (!keyId) return;
	const db = getDb(env);
	await db
		.update(agentSendApprovals)
		.set({ status: "cancelled" })
		.where(and(eq(agentSendApprovals.requestKeyId, keyId), eq(agentSendApprovals.status, "pending")));
	await db.delete(apiKeys).where(eq(apiKeys.id, keyId));
}

/* -------------------------------------------------------------------- installs */

export type InstallInput = {
	addonId?: unknown;
	grantedScopes?: unknown;
	approveWrite?: unknown;
	mailboxIds?: unknown;
	issueToken?: unknown;
	stepUpToken?: unknown;
};

export async function installAddon(
	env: CloudflareEnv,
	admin: Admin,
	request: Request,
	input: InstallInput,
): Promise<{ install: MarketInstallView; token: string | null }> {
	const addonId = typeof input.addonId === "string" ? input.addonId : "";
	const addon = await resolveAddon(env, addonId);
	if (!addon) throw new MarketError("Add-on not found", 404);
	if (addon.status !== "available") {
		throw new MarketError("This add-on is not available yet and cannot be installed", 409);
	}
	if (await getInstallByAddon(env.DB, addon.id)) {
		throw new MarketError("This add-on is already installed", 409);
	}
	const grantedResult = validateGrantedScopes(addon.scopes, input.grantedScopes, input.approveWrite);
	if (!grantedResult.ok) throw new MarketError(grantedResult.error, 400);
	const granted = grantedResult.value;
	const wantToken = input.issueToken !== false && granted.length > 0;
	const mailboxIds = wantToken ? await validateMailboxes(env, admin, granted, input.mailboxIds) : [];
	if (wantToken) await requireStepUpIfNeeded(env, admin, request, granted, input.stepUpToken);

	const now = Date.now();
	const minted = wantToken ? await mintToken(env, admin, addon, granted, mailboxIds) : null;
	const row: MarketInstallRow = {
		id: newId("market"),
		addon_id: addon.id,
		source: addon.source,
		enabled: 1,
		granted_scopes: JSON.stringify(granted),
		mailbox_ids: JSON.stringify(mailboxIds),
		api_key_id: minted?.keyId ?? null,
		token_prefix: minted?.prefix ?? null,
		token_created_at: minted ? now : null,
		token_revoked_at: null,
		installed_by: admin.id,
		created_at: now,
		updated_at: now,
	};
	try {
		await insertInstall(env.DB, row);
	} catch (error) {
		// Never leave an orphaned live token behind a failed install.
		if (minted) await revokeTokenRow(env, minted.keyId).catch(() => undefined);
		throw error;
	}
	const keys = await liveKeys(env, [row]);
	return { install: installView(row, keys), token: minted?.token ?? null };
}

async function loadInstall(env: CloudflareEnv, installId: unknown): Promise<MarketInstallRow> {
	const id = typeof installId === "string" ? installId : "";
	const row = id ? await getInstall(env.DB, id) : null;
	if (!row) throw new MarketError("Install not found", 404);
	return row;
}

/**
 * Enable/disable per instance. Disabling revokes the token immediately —
 * the MCP auth path knows nothing about OpenMarket, so a "suspended" flag
 * alone would leave the token fully usable. Re-enabling does not resurrect
 * it; the admin issues a fresh token (shown once) when ready.
 */
export async function setInstallEnabled(
	env: CloudflareEnv,
	installId: unknown,
	enabled: boolean,
): Promise<MarketInstallView> {
	const row = await loadInstall(env, installId);
	const now = Date.now();
	if (!enabled && row.api_key_id) {
		await revokeTokenRow(env, row.api_key_id);
		await updateInstall(
			env.DB,
			row.id,
			{ enabled: 0, api_key_id: null, token_revoked_at: now },
			now,
		);
		row.enabled = 0;
		row.api_key_id = null;
		row.token_revoked_at = now;
	} else {
		await updateInstall(env.DB, row.id, { enabled: enabled ? 1 : 0 }, now);
		row.enabled = enabled ? 1 : 0;
	}
	row.updated_at = now;
	return installView(row, await liveKeys(env, [row]));
}

export async function uninstallAddon(env: CloudflareEnv, installId: unknown): Promise<void> {
	const row = await loadInstall(env, installId);
	await revokeTokenRow(env, row.api_key_id);
	await deleteInstall(env.DB, row.id);
}

/** Issue (or rotate) the token for an enabled install. Plaintext once. */
export async function issueInstallToken(
	env: CloudflareEnv,
	admin: Admin,
	request: Request,
	input: InstallInput & { installId?: unknown },
): Promise<{ install: MarketInstallView; token: string }> {
	const row = await loadInstall(env, input.installId);
	if (row.enabled !== 1) throw new MarketError("Enable the add-on before issuing a token", 409);
	const addon = await resolveAddon(env, row.addon_id);
	if (!addon) throw new MarketError("Add-on not found", 404);
	const grantedResult = validateGrantedScopes(
		addon.scopes,
		input.grantedScopes ?? parseJsonList(row.granted_scopes),
		input.approveWrite,
	);
	if (!grantedResult.ok) throw new MarketError(grantedResult.error, 400);
	const granted = grantedResult.value;
	if (granted.length === 0) throw new MarketError("Grant at least one permission for a token", 400);
	const mailboxIds = await validateMailboxes(
		env,
		admin,
		granted,
		input.mailboxIds ?? parseJsonList(row.mailbox_ids),
	);
	await requireStepUpIfNeeded(env, admin, request, granted, input.stepUpToken);

	const minted = await mintToken(env, admin, addon, granted, mailboxIds);
	const previousKeyId = row.api_key_id;
	const now = Date.now();
	try {
		await updateInstall(
			env.DB,
			row.id,
			{
				granted_scopes: JSON.stringify(granted),
				mailbox_ids: JSON.stringify(mailboxIds),
				api_key_id: minted.keyId,
				token_prefix: minted.prefix,
				token_created_at: now,
				token_revoked_at: null,
			},
			now,
		);
	} catch (error) {
		await revokeTokenRow(env, minted.keyId).catch(() => undefined);
		throw error;
	}
	// Rotation: the old token dies only once the new one is recorded.
	if (previousKeyId && previousKeyId !== minted.keyId) await revokeTokenRow(env, previousKeyId);
	row.granted_scopes = JSON.stringify(granted);
	row.mailbox_ids = JSON.stringify(mailboxIds);
	row.api_key_id = minted.keyId;
	row.token_prefix = minted.prefix;
	row.token_created_at = now;
	row.token_revoked_at = null;
	row.updated_at = now;
	return { install: installView(row, await liveKeys(env, [row])), token: minted.token };
}

export async function revokeInstallToken(env: CloudflareEnv, installId: unknown): Promise<MarketInstallView> {
	const row = await loadInstall(env, installId);
	const now = Date.now();
	await revokeTokenRow(env, row.api_key_id);
	await updateInstall(env.DB, row.id, { api_key_id: null, token_revoked_at: now }, now);
	row.api_key_id = null;
	row.token_revoked_at = now;
	row.updated_at = now;
	return installView(row, await liveKeys(env, [row]));
}
