import { recordAudit } from "@/lib/audit/audit-log";
import { newId } from "@/lib/ids";
import {
	ensureOrgTables,
	grantIsActive,
	scopeFlags,
	validateTempAdminWindow,
	type TempAdminGrant,
	type TempAdminScope,
} from "./org";

/**
 * Temporary admin grants. A grant elevates the account's real users.role (and
 * the can_manage_* flags its scope covers) so every existing admin check in
 * the app honours it without each route learning about grants. The prior
 * role/flags are stored on the grant and restored when the last active grant
 * for the user ends — by revoke or by the expiry sweep.
 *
 * Expiry is enforced two ways: grantIsActive() checks the clock on every
 * read, and sweepExpiredTempAdmins() (called from the admin APIs and the
 * organization page load) restores the account and writes the audit event.
 * A grant whose expiry passes while nobody touches Admin therefore stops
 * counting as active immediately, and the role itself is restored at the
 * next sweep.
 */

type GrantRow = {
	id: string;
	user_id: string;
	granted_by: string;
	scope: string;
	reason: string;
	starts_at: number;
	expires_at: number;
	revoked_at: number | null;
	revoked_by: string | null;
	prior_role: string;
	prior_can_manage_users: number;
	prior_can_manage_domains: number;
	prior_can_manage_mailboxes: number;
	created_at: number;
};

function toGrant(row: GrantRow): TempAdminGrant {
	return {
		id: row.id,
		userId: row.user_id,
		grantedBy: row.granted_by,
		scope: row.scope as TempAdminScope,
		reason: row.reason,
		startsAt: Number(row.starts_at),
		expiresAt: Number(row.expires_at),
		revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
		revokedBy: row.revoked_by,
		priorRole: row.prior_role,
		priorCanManageUsers: Boolean(row.prior_can_manage_users),
		priorCanManageDomains: Boolean(row.prior_can_manage_domains),
		priorCanManageMailboxes: Boolean(row.prior_can_manage_mailboxes),
		createdAt: Number(row.created_at),
	};
}

const GRANT_COLUMNS =
	"id, user_id, granted_by, scope, reason, starts_at, expires_at, revoked_at, revoked_by, prior_role, prior_can_manage_users, prior_can_manage_domains, prior_can_manage_mailboxes, created_at";

export async function listTempAdminGrants(db: D1Database, limit = 200): Promise<TempAdminGrant[]> {
	await ensureOrgTables(db);
	const { results } = await db
		.prepare(`SELECT ${GRANT_COLUMNS} FROM ep_temp_admin_grants ORDER BY created_at DESC LIMIT ?`)
		.bind(limit)
		.all<GrantRow>();
	return (results ?? []).map(toGrant);
}

export async function activeTempAdminGrant(
	db: D1Database,
	userId: string,
	now = Date.now(),
): Promise<TempAdminGrant | null> {
	await ensureOrgTables(db);
	const { results } = await db
		.prepare(
			`SELECT ${GRANT_COLUMNS} FROM ep_temp_admin_grants
			 WHERE user_id = ? AND revoked_at IS NULL AND starts_at <= ? AND expires_at > ?
			 ORDER BY expires_at DESC LIMIT 1`,
		)
		.bind(userId, now, now)
		.all<GrantRow>();
	return results?.[0] ? toGrant(results[0]) : null;
}

type UserRow = {
	id: string;
	role: string;
	is_primary_admin: number | boolean;
	disabled: number | boolean;
	deleted_at: unknown;
	can_manage_users: number | boolean;
	can_manage_domains: number | boolean;
	can_manage_mailboxes: number | boolean;
};

async function loadUser(db: D1Database, userId: string): Promise<UserRow | null> {
	return db
		.prepare(
			`SELECT id, role, is_primary_admin, disabled, deleted_at, can_manage_users, can_manage_domains, can_manage_mailboxes
			 FROM users WHERE id = ? LIMIT 1`,
		)
		.bind(userId)
		.first<UserRow>()
		.catch(() => null);
}

/** TRUE/FALSE literals work on SQLite, Postgres and MySQL; bound 1/0 does not (Postgres booleans). */
const boolLit = (value: boolean) => (value ? "TRUE" : "FALSE");

async function applyElevation(db: D1Database, userId: string, scope: TempAdminScope): Promise<void> {
	const flags = scopeFlags(scope);
	const sets = ["role = 'admin'"];
	if (flags.users) sets.push(`can_manage_users = ${boolLit(true)}`);
	if (flags.domains) sets.push(`can_manage_domains = ${boolLit(true)}`);
	if (flags.mailboxes) sets.push(`can_manage_mailboxes = ${boolLit(true)}`);
	await db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).bind(userId).run();
}

/**
 * Restores role/flags from the earliest grant that elevated the user, unless
 * another grant is still active (then the union of active scopes stays) or
 * the account was made a permanent admin meanwhile (prior role "admin" on a
 * later grant with no active grant means a human promoted them — keep it).
 */
async function restoreAfterGrantEnds(env: CloudflareEnv, userId: string, now: number): Promise<void> {
	const db = env.DB;
	const { results } = await db
		.prepare(`SELECT ${GRANT_COLUMNS} FROM ep_temp_admin_grants WHERE user_id = ? ORDER BY created_at ASC`)
		.bind(userId)
		.all<GrantRow>();
	const grants = (results ?? []).map(toGrant);
	const active = grants.filter((grant) => grantIsActive(grant, now));
	const user = await loadUser(db, userId);
	if (!user || user.is_primary_admin) return;
	if (active.length > 0) {
		for (const grant of active) await applyElevation(db, userId, grant.scope);
		return;
	}
	const first = grants[0];
	if (!first) return;
	// Only restore when the current elevation still looks like ours: the
	// account is admin but every grant has ended. A permanent promotion made
	// after the last grant also looks like this — that ambiguity is why the
	// grant records the prior state and the audit log shows the restore; the
	// primary admin can re-promote in one click, while a silently permanent
	// temp admin would be the worse failure.
	await db
		.prepare(
			`UPDATE users SET role = ?, can_manage_users = ${boolLit(first.priorCanManageUsers)},
			        can_manage_domains = ${boolLit(first.priorCanManageDomains)},
			        can_manage_mailboxes = ${boolLit(first.priorCanManageMailboxes)}
			 WHERE id = ?`,
		)
		.bind(first.priorRole === "admin" ? "admin" : "user", userId)
		.run();
}

export async function createTempAdminGrant(
	env: CloudflareEnv,
	input: { userId: string; grantedBy: string; scope: TempAdminScope; reason: string; startsAt: number; expiresAt: number },
	request?: Request,
): Promise<{ grant: TempAdminGrant } | { error: string; status: number }> {
	const now = Date.now();
	const windowError = validateTempAdminWindow(input.startsAt, input.expiresAt, now);
	if (windowError) return { error: windowError, status: 400 };
	await ensureOrgTables(env.DB);
	const user = await loadUser(env.DB, input.userId);
	if (!user || user.deleted_at) return { error: "User not found", status: 404 };
	if (user.is_primary_admin) return { error: "The primary admin already has full access", status: 400 };
	if (user.disabled) return { error: "The account is disabled", status: 400 };
	const grant: TempAdminGrant = {
		id: newId("tadm"),
		userId: input.userId,
		grantedBy: input.grantedBy,
		scope: input.scope,
		reason: input.reason.slice(0, 500),
		startsAt: input.startsAt,
		expiresAt: input.expiresAt,
		revokedAt: null,
		revokedBy: null,
		priorRole: user.role,
		priorCanManageUsers: Boolean(user.can_manage_users),
		priorCanManageDomains: Boolean(user.can_manage_domains),
		priorCanManageMailboxes: Boolean(user.can_manage_mailboxes),
		createdAt: now,
	};
	await env.DB
		.prepare(
			`INSERT INTO ep_temp_admin_grants
			 (id, user_id, granted_by, scope, reason, starts_at, expires_at, revoked_at, revoked_by,
			  prior_role, prior_can_manage_users, prior_can_manage_domains, prior_can_manage_mailboxes, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)`,
		)
		.bind(
			grant.id,
			grant.userId,
			grant.grantedBy,
			grant.scope,
			grant.reason,
			grant.startsAt,
			grant.expiresAt,
			grant.priorRole,
			grant.priorCanManageUsers ? 1 : 0,
			grant.priorCanManageDomains ? 1 : 0,
			grant.priorCanManageMailboxes ? 1 : 0,
			grant.createdAt,
		)
		.run();
	if (grantIsActive(grant, now)) await applyElevation(env.DB, grant.userId, grant.scope);
	await recordAudit(env, {
		actorUserId: input.grantedBy,
		targetUserId: input.userId,
		action: "admin.temp_role_granted",
		metadata: { scope: grant.scope, expiresAt: grant.expiresAt, reason: grant.reason },
		request,
	});
	return { grant };
}

export async function revokeTempAdminGrant(
	env: CloudflareEnv,
	grantId: string,
	revokedBy: string,
	request?: Request,
): Promise<boolean> {
	await ensureOrgTables(env.DB);
	const row = await env.DB
		.prepare(`SELECT ${GRANT_COLUMNS} FROM ep_temp_admin_grants WHERE id = ? LIMIT 1`)
		.bind(grantId)
		.first<GrantRow>();
	if (!row || row.revoked_at !== null) return false;
	const now = Date.now();
	await env.DB
		.prepare(`UPDATE ep_temp_admin_grants SET revoked_at = ?, revoked_by = ? WHERE id = ?`)
		.bind(now, revokedBy, grantId)
		.run();
	await restoreAfterGrantEnds(env, row.user_id, now);
	await recordAudit(env, {
		actorUserId: revokedBy,
		targetUserId: row.user_id,
		action: "admin.temp_role_revoked",
		metadata: { scope: row.scope, grantId },
		request,
	});
	return true;
}

/**
 * Automatic removal: every grant past its expiry is marked revoked (by
 * "system"), the account is restored and the expiry is audited. Safe to call
 * on any admin request; a no-op when nothing expired.
 */
export async function sweepExpiredTempAdmins(env: CloudflareEnv, now = Date.now()): Promise<number> {
	try {
		await ensureOrgTables(env.DB);
		const { results } = await env.DB
			.prepare(
				`SELECT ${GRANT_COLUMNS} FROM ep_temp_admin_grants
				 WHERE revoked_at IS NULL AND expires_at <= ? ORDER BY expires_at ASC LIMIT 100`,
			)
			.bind(now)
			.all<GrantRow>();
		const expired = (results ?? []).map(toGrant);
		for (const grant of expired) {
			await env.DB
				.prepare(`UPDATE ep_temp_admin_grants SET revoked_at = ?, revoked_by = 'system' WHERE id = ? AND revoked_at IS NULL`)
				.bind(now, grant.id)
				.run();
			await restoreAfterGrantEnds(env, grant.userId, now);
			await recordAudit(env, {
				actorUserId: null,
				targetUserId: grant.userId,
				action: "admin.temp_role_expired",
				metadata: { scope: grant.scope, grantId: grant.id, expiresAt: grant.expiresAt },
			});
		}
		// Grants that started since the last sweep elevate now.
		const { results: starting } = await env.DB
			.prepare(
				`SELECT ${GRANT_COLUMNS} FROM ep_temp_admin_grants
				 WHERE revoked_at IS NULL AND starts_at <= ? AND expires_at > ? LIMIT 100`,
			)
			.bind(now, now)
			.all<GrantRow>();
		for (const row of starting ?? []) {
			// Idempotent: also unions flags when a second scope starts while
			// the account is already admin from an earlier grant.
			await applyElevation(env.DB, row.user_id, row.scope as TempAdminScope);
		}
		return expired.length;
	} catch (error) {
		console.warn("Temp admin sweep failed", error);
		return 0;
	}
}
