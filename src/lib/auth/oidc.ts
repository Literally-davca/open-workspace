import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { PASSWORDLESS_PASSWORD_HASH } from "@/lib/auth/password";
import { mapOidcGroupsToRole, toStoredUserRole, type WorkspaceRole } from "@/lib/auth/roles";
import { newId } from "@/lib/ids";

export const OIDC_TX_COOKIE = "ep_oidc_tx";

export type OidcConfig = {
	enabled: boolean;
	providerName: string;
	issuer: string;
	clientId: string;
	clientSecret: string;
	scopes: string;
	adminGroup: string;
	managerGroup: string;
	guestGroup: string;
	autoProvision: boolean;
	disableLocalLogin: boolean;
	allowUnverifiedEmailLink: boolean;
};

export type OidcDiscovery = {
	issuer: string;
	authorization_endpoint: string;
	token_endpoint: string;
	userinfo_endpoint?: string;
	jwks_uri: string;
	end_session_endpoint?: string;
};

export type OidcTxPayload = {
	state: string;
	nonce: string;
	codeVerifier: string;
	returnTo: string;
	createdAt: number;
};

const discoveryCache = new Map<string, { value: OidcDiscovery; expiresAt: number }>();

function readEnv(env: CloudflareEnv | undefined, key: string): string {
	const raw = (env as unknown as Record<string, unknown> | undefined)?.[key] ?? process.env[key];
	return typeof raw === "string" ? raw.trim() : "";
}

export function getOidcConfig(env?: CloudflareEnv): OidcConfig {
	const enabled = ["1", "true", "yes"].includes(readEnv(env, "OIDC_ENABLED").toLowerCase());
	const issuer = readEnv(env, "OIDC_ISSUER").replace(/\/+$/, "");
	const clientId = readEnv(env, "OIDC_CLIENT_ID");
	const clientSecret = readEnv(env, "OIDC_CLIENT_SECRET");
	return {
		enabled: enabled && Boolean(issuer && clientId && clientSecret),
		providerName: readEnv(env, "OIDC_PROVIDER_NAME") || "Authentik",
		issuer,
		clientId,
		clientSecret,
		scopes: readEnv(env, "OIDC_SCOPES") || "openid email profile groups",
		adminGroup: readEnv(env, "OIDC_ADMIN_GROUP") || "ep-admins",
		managerGroup: readEnv(env, "OIDC_MANAGER_GROUP") || "ep-managers",
		guestGroup: readEnv(env, "OIDC_GUEST_GROUP") || "ep-guests",
		autoProvision: readEnv(env, "OIDC_AUTO_PROVISION").toLowerCase() !== "false",
		disableLocalLogin: ["1", "true", "yes"].includes(readEnv(env, "OIDC_DISABLE_LOCAL_LOGIN").toLowerCase()),
		allowUnverifiedEmailLink: readEnv(env, "OIDC_ALLOW_UNVERIFIED_EMAIL_LINK").toLowerCase() !== "false",
	};
}

export function getPublicOrigin(env: CloudflareEnv | undefined, request: Request): string {
	const appUrl = readEnv(env, "APP_URL").replace(/\/+$/, "");
	if (appUrl) return appUrl;
	const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
	const host =
		request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
		request.headers.get("host")?.trim();
	if (host && !host.startsWith("0.0.0.0")) {
		return `${proto}://${host}`;
	}
	return new URL(request.url).origin;
}

export function getOidcRedirectUri(env: CloudflareEnv | undefined, request: Request): string {
	return `${getPublicOrigin(env, request)}/api/auth/oidc/callback`;
}

async function ensureOidcSettingsTable(db: D1Database): Promise<void> {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_oidc_settings (
				id TEXT PRIMARY KEY,
				enabled INTEGER NOT NULL DEFAULT 0,
				provider_name TEXT NOT NULL DEFAULT 'Authentik',
				issuer TEXT NOT NULL DEFAULT '',
				client_id TEXT NOT NULL DEFAULT '',
				client_secret TEXT NOT NULL DEFAULT '',
				scopes TEXT NOT NULL DEFAULT 'openid email profile groups',
				admin_group TEXT NOT NULL DEFAULT 'ep-admins',
				manager_group TEXT NOT NULL DEFAULT 'ep-managers',
				guest_group TEXT NOT NULL DEFAULT 'ep-guests',
				auto_provision INTEGER NOT NULL DEFAULT 1,
				disable_local_login INTEGER NOT NULL DEFAULT 0,
				allow_unverified_email_link INTEGER NOT NULL DEFAULT 1,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
	try {
		await db.prepare(`ALTER TABLE ep_oidc_settings ADD COLUMN allow_unverified_email_link INTEGER NOT NULL DEFAULT 1`).run();
	} catch {
		// Column already exists.
	}
}

export async function getEffectiveOidcConfig(env?: CloudflareEnv): Promise<OidcConfig> {
	const envCfg = getOidcConfig(env);
	if (!env?.DB) return envCfg;
	try {
		await ensureOidcSettingsTable(env.DB);
		const row = await env.DB
			.prepare(`SELECT * FROM ep_oidc_settings WHERE id = 'default' LIMIT 1`)
			.first<{
				enabled: number;
				provider_name: string;
				issuer: string;
				client_id: string;
				client_secret: string;
				scopes: string;
				admin_group: string;
				manager_group: string;
				guest_group: string;
				auto_provision: number;
				disable_local_login: number;
				allow_unverified_email_link: number | null;
			}>();
		if (!row) return envCfg;
		const issuer = (row.issuer || envCfg.issuer).replace(/\/+$/, "");
		const clientId = row.client_id || envCfg.clientId;
		const clientSecret = row.client_secret || envCfg.clientSecret;
		return {
			enabled: Boolean(row.enabled) && Boolean(issuer && clientId && clientSecret),
			providerName: row.provider_name || envCfg.providerName,
			issuer,
			clientId,
			clientSecret,
			scopes: row.scopes || envCfg.scopes,
			adminGroup: row.admin_group || envCfg.adminGroup,
			managerGroup: row.manager_group || envCfg.managerGroup,
			guestGroup: row.guest_group || envCfg.guestGroup,
			autoProvision: Boolean(row.auto_provision),
			disableLocalLogin: Boolean(row.disable_local_login),
			allowUnverifiedEmailLink:
				row.allow_unverified_email_link === null || row.allow_unverified_email_link === undefined
					? envCfg.allowUnverifiedEmailLink
					: Boolean(row.allow_unverified_email_link),
		};
	} catch {
		return envCfg;
	}
}

export async function saveOidcSettings(
	env: CloudflareEnv,
	input: Partial<OidcConfig>,
): Promise<OidcConfig> {
	await ensureOidcSettingsTable(env.DB);
	const current = await getEffectiveOidcConfig(env);
	const merged: OidcConfig = {
		enabled: input.enabled ?? current.enabled,
		providerName: (input.providerName ?? current.providerName).trim() || "Authentik",
		issuer: (input.issuer ?? current.issuer).trim().replace(/\/+$/, ""),
		clientId: (input.clientId ?? current.clientId).trim(),
		clientSecret: input.clientSecret && input.clientSecret.trim() ? input.clientSecret.trim() : current.clientSecret,
		scopes: (input.scopes ?? current.scopes).trim() || "openid email profile groups",
		adminGroup: (input.adminGroup ?? current.adminGroup).trim() || "ep-admins",
		managerGroup: (input.managerGroup ?? current.managerGroup).trim() || "ep-managers",
		guestGroup: (input.guestGroup ?? current.guestGroup).trim() || "ep-guests",
		autoProvision: input.autoProvision ?? current.autoProvision,
		disableLocalLogin: input.disableLocalLogin ?? current.disableLocalLogin,
		allowUnverifiedEmailLink: input.allowUnverifiedEmailLink ?? current.allowUnverifiedEmailLink,
	};
	const now = Date.now();
	const existing = await env.DB
		.prepare(`SELECT id FROM ep_oidc_settings WHERE id = 'default' LIMIT 1`)
		.first<{ id: string }>();

	if (existing) {
		await env.DB
			.prepare(
				`UPDATE ep_oidc_settings
				 SET enabled = ?, provider_name = ?, issuer = ?, client_id = ?, client_secret = ?,
				     scopes = ?, admin_group = ?, manager_group = ?, guest_group = ?,
				     auto_provision = ?, disable_local_login = ?, allow_unverified_email_link = ?, updated_at = ?
				 WHERE id = 'default'`,
			)
			.bind(
				merged.enabled ? 1 : 0,
				merged.providerName,
				merged.issuer,
				merged.clientId,
				merged.clientSecret,
				merged.scopes,
				merged.adminGroup,
				merged.managerGroup,
				merged.guestGroup,
				merged.autoProvision ? 1 : 0,
				merged.disableLocalLogin ? 1 : 0,
				merged.allowUnverifiedEmailLink ? 1 : 0,
				now,
			)
			.run();
	} else {
		await env.DB
			.prepare(
				`INSERT INTO ep_oidc_settings
				 (id, enabled, provider_name, issuer, client_id, client_secret, scopes, admin_group, manager_group, guest_group, auto_provision, disable_local_login, allow_unverified_email_link, updated_at)
				 VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				merged.enabled ? 1 : 0,
				merged.providerName,
				merged.issuer,
				merged.clientId,
				merged.clientSecret,
				merged.scopes,
				merged.adminGroup,
				merged.managerGroup,
				merged.guestGroup,
				merged.autoProvision ? 1 : 0,
				merged.disableLocalLogin ? 1 : 0,
				merged.allowUnverifiedEmailLink ? 1 : 0,
				now,
			)
			.run();
	}

	return getEffectiveOidcConfig(env);
}

export async function discoverOidc(issuer: string): Promise<OidcDiscovery> {
	const normalized = issuer.replace(/\/+$/, "");
	const cached = discoveryCache.get(normalized);
	if (cached && cached.expiresAt > Date.now()) return cached.value;

	const url = `${normalized}/.well-known/openid-configuration`;
	const res = await fetch(url, {
		headers: { Accept: "application/json" },
		signal: AbortSignal.timeout(8000),
	});
	if (!res.ok) {
		throw new Error(`OIDC discovery failed at ${url} (HTTP ${res.status})`);
	}
	const doc = (await res.json()) as Partial<OidcDiscovery>;
	if (!doc.issuer || !doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
		throw new Error("OIDC discovery document is missing required endpoints (issuer, authorization_endpoint, token_endpoint, jwks_uri)");
	}
	const value = doc as OidcDiscovery;
	discoveryCache.set(normalized, { value, expiresAt: Date.now() + 5 * 60_000 });
	return value;
}

export async function verifyOidcProvider(issuer: string): Promise<{
	ok: boolean;
	issuer?: string;
	authorizationEndpoint?: string;
	tokenEndpoint?: string;
	jwksReachable?: boolean;
	error?: string;
}> {
	try {
		const doc = await discoverOidc(issuer);
		const jwksRes = await fetch(doc.jwks_uri, { signal: AbortSignal.timeout(6000) });
		if (!jwksRes.ok) {
			return {
				ok: false,
				issuer: doc.issuer,
				authorizationEndpoint: doc.authorization_endpoint,
				tokenEndpoint: doc.token_endpoint,
				jwksReachable: false,
				error: `JWKS endpoint returned HTTP ${jwksRes.status}`,
			};
		}
		return {
			ok: true,
			issuer: doc.issuer,
			authorizationEndpoint: doc.authorization_endpoint,
			tokenEndpoint: doc.token_endpoint,
			jwksReachable: true,
		};
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

function base64UrlEncode(buf: Uint8Array): string {
	return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
	const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
	const digest = crypto.createHash("sha256").update(codeVerifier).digest();
	return { codeVerifier, codeChallenge: base64UrlEncode(digest) };
}

export function createOidcTransaction(returnTo = "/"): { tx: OidcTxPayload; codeChallenge: string } {
	const { codeVerifier, codeChallenge } = createPkcePair();
	const safeReturn = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
	return {
		tx: {
			state: base64UrlEncode(crypto.randomBytes(24)),
			nonce: base64UrlEncode(crypto.randomBytes(24)),
			codeVerifier,
			returnTo: safeReturn,
			createdAt: Date.now(),
		},
		codeChallenge,
	};
}

function txSecret(config: OidcConfig): Buffer {
	return crypto.createHash("sha256").update(`ep-oidc-tx:${config.clientSecret}`).digest();
}

export function sealOidcTransaction(tx: OidcTxPayload, config: OidcConfig): string {
	const payload = base64UrlEncode(Buffer.from(JSON.stringify(tx), "utf8"));
	const sig = base64UrlEncode(crypto.createHmac("sha256", txSecret(config)).update(payload).digest());
	return `${payload}.${sig}`;
}

export function unsealOidcTransaction(token: string | undefined, config: OidcConfig): OidcTxPayload | null {
	if (!token) return null;
	const [payload, sig] = token.split(".");
	if (!payload || !sig) return null;
	const expected = base64UrlEncode(crypto.createHmac("sha256", txSecret(config)).update(payload).digest());
	const a = Buffer.from(sig, "utf8");
	const b = Buffer.from(expected, "utf8");
	if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
	try {
		const decoded = JSON.parse(Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as OidcTxPayload;
		// Transaction expires after 10 minutes.
		if (!decoded.state || !decoded.codeVerifier || Date.now() - decoded.createdAt > 10 * 60_000) return null;
		return decoded;
	} catch {
		return null;
	}
}

export function decodeJwtPayload(jwt: string): Record<string, unknown> {
	const parts = jwt.split(".");
	if (parts.length !== 3) throw new Error("Invalid JWT format");
	const json = Buffer.from(parts[1]!.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
	return JSON.parse(json) as Record<string, unknown>;
}

async function ensureOidcIdentitiesTable(db: D1Database): Promise<void> {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_oidc_identities (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				provider TEXT NOT NULL,
				subject TEXT NOT NULL,
				email TEXT,
				workspace_role TEXT NOT NULL DEFAULT 'user',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL,
				UNIQUE(provider, subject)
			)`,
		)
		.run();
}

export async function resolveOrProvisionOidcUser(
	env: CloudflareEnv,
	config: OidcConfig,
	claims: {
		sub: string;
		email?: string;
		emailVerified?: boolean;
		name?: string;
		groups?: string[];
	},
): Promise<{ userId: string; workspaceRole: WorkspaceRole }> {
	await ensureOidcIdentitiesTable(env.DB);
	const db = getDb(env);
	const provider = config.issuer;
	const mappedRole = mapOidcGroupsToRole(claims.groups ?? [], {
		adminGroup: config.adminGroup,
		managerGroup: config.managerGroup,
		guestGroup: config.guestGroup,
	});
	const storedRole = toStoredUserRole(mappedRole);
	const now = Date.now();

	const existingLink = await env.DB
		.prepare(`SELECT user_id FROM ep_oidc_identities WHERE provider = ? AND subject = ? LIMIT 1`)
		.bind(provider, claims.sub)
		.first<{ user_id: string }>();

	if (existingLink?.user_id) {
		const [user] = await db.select().from(users).where(eq(users.id, existingLink.user_id)).limit(1);
		if (!user || user.disabled || user.deletedAt) {
			throw new Error("Account is disabled or deleted");
		}
		if (!user.isPrimaryAdmin && user.role !== storedRole) {
			await db.update(users).set({ role: storedRole }).where(eq(users.id, user.id));
		}
		await env.DB
			.prepare(`UPDATE ep_oidc_identities SET email = ?, workspace_role = ?, updated_at = ? WHERE provider = ? AND subject = ?`)
			.bind(claims.email ?? null, user.isPrimaryAdmin ? "primary_admin" : mappedRole, now, provider, claims.sub)
			.run();
		return { userId: user.id, workspaceRole: user.isPrimaryAdmin ? "primary_admin" : mappedRole };
	}

	const normalizedEmail = claims.email?.trim().toLowerCase();
	if (!normalizedEmail) {
		throw new Error("OIDC provider did not return an email claim");
	}

	const [matchedByEmail] = await db.select().from(users).where(eq(users.email, normalizedEmail)).limit(1);
	if (matchedByEmail) {
		if (claims.emailVerified === false && !config.allowUnverifiedEmailLink) {
			throw new Error("Cannot link existing account because OIDC email is explicitly unverified");
		}
		if (matchedByEmail.disabled || matchedByEmail.deletedAt) {
			throw new Error("Account is disabled or deleted");
		}
		await env.DB
			.prepare(
				`INSERT INTO ep_oidc_identities (id, user_id, provider, subject, email, workspace_role, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				newId("oid"),
				matchedByEmail.id,
				provider,
				claims.sub,
				normalizedEmail,
				matchedByEmail.isPrimaryAdmin ? "primary_admin" : mappedRole,
				now,
				now,
			)
			.run();
		return {
			userId: matchedByEmail.id,
			workspaceRole: matchedByEmail.isPrimaryAdmin ? "primary_admin" : mappedRole,
		};
	}

	if (!config.autoProvision) {
		throw new Error("No workspace account exists for this email and auto-provisioning is disabled");
	}

	const userId = newId("usr");
	await db.insert(users).values({
		id: userId,
		email: normalizedEmail,
		name: claims.name?.trim() || normalizedEmail.split("@")[0] || "User",
		passwordHash: PASSWORDLESS_PASSWORD_HASH,
		role: storedRole,
		isPrimaryAdmin: false,
		remoteContentMode: "ask",
	});

	await env.DB
		.prepare(
			`INSERT INTO ep_oidc_identities (id, user_id, provider, subject, email, workspace_role, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(newId("oid"), userId, provider, claims.sub, normalizedEmail, mappedRole, now, now)
		.run();

	return { userId, workspaceRole: mappedRole };
}
