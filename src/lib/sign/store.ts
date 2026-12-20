/*
 * OpenSign persistence. Tables are created lazily with CREATE TABLE IF NOT
 * EXISTS like the other ep_* modules (ep_workspace_modules, ep_automate_*),
 * so no migration has to land before the module can be switched on; the
 * integration patch may add numbered migrations mirroring this DDL.
 * Raw SQL with ? placeholders runs on SQLite, PostgreSQL and MySQL through
 * the D1-shaped DB binding. Timestamps are epoch milliseconds.
 */

import { schemaDialect } from "@/db/dialect";
import { ensureOnce } from "@/lib/ensure-once";
import { newId } from "@/lib/ids";

type Db = CloudflareEnv["DB"];

export type SignRequestRow = {
	id: string;
	owner_id: string;
	title: string;
	message: string;
	mode: string;
	status: string;
	source_drive_item_id: string | null;
	source_name: string;
	source_key: string;
	source_sha256: string;
	page_count: number;
	signed_drive_item_id: string | null;
	certificate_drive_item_id: string | null;
	signed_sha256: string | null;
	origin: string;
	reminder_days: number;
	expires_at: number;
	created_at: number;
	updated_at: number;
	completed_at: number | null;
};

export type SignSignerRow = {
	id: string;
	request_id: string;
	sort_order: number;
	name: string;
	email: string;
	user_id: string | null;
	status: string;
	token_hash: string | null;
	token_revoked_at: number | null;
	code_hash: string | null;
	code_expires_at: number | null;
	code_attempts: number;
	invited_at: number | null;
	last_reminded_at: number | null;
	reminder_count: number;
	viewed_at: number | null;
	signed_at: number | null;
	declined_at: number | null;
	decline_reason: string | null;
	signed_ip: string | null;
	signed_ua: string | null;
	signature_kind: string | null;
};

export type SignFieldRow = {
	id: string;
	request_id: string;
	signer_id: string;
	type: string;
	page: number;
	x: number;
	y: number;
	w: number;
	h: number;
	required: number;
	label: string;
	value_json: string | null;
};

export type SignEventRow = {
	id: string;
	request_id: string;
	seq: number;
	kind: string;
	actor: string;
	detail: string;
	prev_hash: string;
	hash: string;
	created_at: number;
};

export async function ensureSignTables(db: Db): Promise<void> {
	await ensureOnce(db, "ep_sign", async () => {
		// MySQL TEXT caps at 64 KB; signature PNGs live in value_json, so JSON
		// columns widen on MySQL only (same rule as ep_automate_*).
		const json = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
		const statements = [
			`CREATE TABLE IF NOT EXISTS ep_sign_requests (
				id VARCHAR(191) PRIMARY KEY,
				owner_id VARCHAR(191) NOT NULL,
				title TEXT NOT NULL,
				message TEXT NOT NULL DEFAULT '',
				mode VARCHAR(16) NOT NULL DEFAULT 'sequential',
				status VARCHAR(16) NOT NULL DEFAULT 'pending',
				source_drive_item_id VARCHAR(191),
				source_name TEXT NOT NULL DEFAULT '',
				source_key TEXT NOT NULL,
				source_sha256 VARCHAR(64) NOT NULL,
				page_count INTEGER NOT NULL DEFAULT 0,
				signed_drive_item_id VARCHAR(191),
				certificate_drive_item_id VARCHAR(191),
				signed_sha256 VARCHAR(64),
				origin TEXT NOT NULL DEFAULT '',
				reminder_days INTEGER NOT NULL DEFAULT 3,
				expires_at BIGINT NOT NULL,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL,
				completed_at BIGINT
			)`,
			`CREATE TABLE IF NOT EXISTS ep_sign_signers (
				id VARCHAR(191) PRIMARY KEY,
				request_id VARCHAR(191) NOT NULL,
				sort_order INTEGER NOT NULL DEFAULT 0,
				name TEXT NOT NULL,
				email VARCHAR(320) NOT NULL,
				user_id VARCHAR(191),
				status VARCHAR(16) NOT NULL DEFAULT 'pending',
				token_hash VARCHAR(64),
				token_revoked_at BIGINT,
				code_hash VARCHAR(64),
				code_expires_at BIGINT,
				code_attempts INTEGER NOT NULL DEFAULT 0,
				invited_at BIGINT,
				last_reminded_at BIGINT,
				reminder_count INTEGER NOT NULL DEFAULT 0,
				viewed_at BIGINT,
				signed_at BIGINT,
				declined_at BIGINT,
				decline_reason TEXT,
				signed_ip VARCHAR(64),
				signed_ua TEXT,
				signature_kind VARCHAR(16)
			)`,
			`CREATE TABLE IF NOT EXISTS ep_sign_fields (
				id VARCHAR(191) PRIMARY KEY,
				request_id VARCHAR(191) NOT NULL,
				signer_id VARCHAR(191) NOT NULL,
				type VARCHAR(16) NOT NULL,
				page INTEGER NOT NULL,
				x REAL NOT NULL,
				y REAL NOT NULL,
				w REAL NOT NULL,
				h REAL NOT NULL,
				required INTEGER NOT NULL DEFAULT 1,
				label TEXT NOT NULL DEFAULT '',
				value_json ${json}
			)`,
			`CREATE TABLE IF NOT EXISTS ep_sign_events (
				id VARCHAR(191) PRIMARY KEY,
				request_id VARCHAR(191) NOT NULL,
				seq INTEGER NOT NULL,
				kind VARCHAR(48) NOT NULL,
				actor VARCHAR(320) NOT NULL DEFAULT '',
				detail TEXT NOT NULL DEFAULT '',
				prev_hash VARCHAR(64) NOT NULL,
				hash VARCHAR(64) NOT NULL,
				created_at BIGINT NOT NULL,
				UNIQUE (request_id, seq)
			)`,
			`CREATE TABLE IF NOT EXISTS ep_sign_attempts (
				id VARCHAR(191) PRIMARY KEY,
				signer_id VARCHAR(191) NOT NULL,
				kind VARCHAR(32) NOT NULL,
				ip VARCHAR(64),
				created_at BIGINT NOT NULL
			)`,
		];
		for (const statement of statements) await db.prepare(statement).run();
		// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error on
		// later boots is expected there and ignored.
		for (const index of [
			"CREATE INDEX ep_sign_requests_owner_idx ON ep_sign_requests (owner_id, status, created_at)",
			"CREATE INDEX ep_sign_signers_request_idx ON ep_sign_signers (request_id, sort_order)",
			"CREATE INDEX ep_sign_signers_user_idx ON ep_sign_signers (user_id, status)",
			"CREATE INDEX ep_sign_signers_token_idx ON ep_sign_signers (token_hash)",
			"CREATE INDEX ep_sign_fields_request_idx ON ep_sign_fields (request_id, signer_id)",
			"CREATE INDEX ep_sign_attempts_signer_idx ON ep_sign_attempts (signer_id, kind, created_at)",
		]) {
			await db.prepare(index).run().catch(() => undefined);
		}
	});
}

/* ----------------------------------------------------------------- requests */

export async function insertSignRequest(db: Db, row: SignRequestRow): Promise<void> {
	await db
		.prepare(
			`INSERT INTO ep_sign_requests (id, owner_id, title, message, mode, status, source_drive_item_id, source_name,
				source_key, source_sha256, page_count, signed_drive_item_id, certificate_drive_item_id, signed_sha256,
				origin, reminder_days, expires_at, created_at, updated_at, completed_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			row.id, row.owner_id, row.title, row.message, row.mode, row.status, row.source_drive_item_id, row.source_name,
			row.source_key, row.source_sha256, row.page_count, row.signed_drive_item_id, row.certificate_drive_item_id,
			row.signed_sha256, row.origin, row.reminder_days, row.expires_at, row.created_at, row.updated_at, row.completed_at,
		)
		.run();
}

export async function getSignRequest(db: Db, id: string): Promise<SignRequestRow | null> {
	return db.prepare("SELECT * FROM ep_sign_requests WHERE id = ? LIMIT 1").bind(id).first<SignRequestRow>();
}

export async function listSentSignRequests(db: Db, ownerId: string): Promise<SignRequestRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM ep_sign_requests WHERE owner_id = ? ORDER BY created_at DESC LIMIT 200")
		.bind(ownerId)
		.all<SignRequestRow>();
	return results ?? [];
}

/** Requests where the user is an internal signer (any status, newest first). */
export async function listReceivedSignRequests(db: Db, userId: string): Promise<(SignRequestRow & { signer_status: string; signer_id: string })[]> {
	const { results } = await db
		.prepare(
			`SELECT r.*, s.status AS signer_status, s.id AS signer_id
			 FROM ep_sign_requests r JOIN ep_sign_signers s ON s.request_id = r.id
			 WHERE s.user_id = ? ORDER BY r.created_at DESC LIMIT 200`,
		)
		.bind(userId)
		.all<SignRequestRow & { signer_status: string; signer_id: string }>();
	return results ?? [];
}

export async function updateSignRequestStatus(
	db: Db,
	id: string,
	fromStatus: string,
	toStatus: string,
	now: number,
	extra: { completedAt?: number | null; signedDriveItemId?: string; certificateDriveItemId?: string; signedSha256?: string } = {},
): Promise<boolean> {
	// Conditional on the expected current status: two racing actions (sign vs
	// cancel) cannot both win.
	const result = await db
		.prepare(
			`UPDATE ep_sign_requests SET status = ?, updated_at = ?,
				completed_at = COALESCE(?, completed_at),
				signed_drive_item_id = COALESCE(?, signed_drive_item_id),
				certificate_drive_item_id = COALESCE(?, certificate_drive_item_id),
				signed_sha256 = COALESCE(?, signed_sha256)
			 WHERE id = ? AND status = ?`,
		)
		.bind(toStatus, now, extra.completedAt ?? null, extra.signedDriveItemId ?? null, extra.certificateDriveItemId ?? null, extra.signedSha256 ?? null, id, fromStatus)
		.run();
	return Number((result as { meta?: { changes?: number } }).meta?.changes ?? 0) > 0;
}

export async function listPendingSignRequests(db: Db, limit = 200): Promise<SignRequestRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM ep_sign_requests WHERE status = 'pending' ORDER BY expires_at ASC LIMIT ?")
		.bind(limit)
		.all<SignRequestRow>();
	return results ?? [];
}

/* ------------------------------------------------------------------ signers */

export async function insertSignSigner(db: Db, row: SignSignerRow): Promise<void> {
	await db
		.prepare(
			`INSERT INTO ep_sign_signers (id, request_id, sort_order, name, email, user_id, status, token_hash,
				token_revoked_at, code_hash, code_expires_at, code_attempts, invited_at, last_reminded_at, reminder_count,
				viewed_at, signed_at, declined_at, decline_reason, signed_ip, signed_ua, signature_kind)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			row.id, row.request_id, row.sort_order, row.name, row.email, row.user_id, row.status, row.token_hash,
			row.token_revoked_at, row.code_hash, row.code_expires_at, row.code_attempts, row.invited_at, row.last_reminded_at,
			row.reminder_count, row.viewed_at, row.signed_at, row.declined_at, row.decline_reason, row.signed_ip,
			row.signed_ua, row.signature_kind,
		)
		.run();
}

export async function listSignSigners(db: Db, requestId: string): Promise<SignSignerRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM ep_sign_signers WHERE request_id = ? ORDER BY sort_order ASC")
		.bind(requestId)
		.all<SignSignerRow>();
	return results ?? [];
}

export async function getSignSigner(db: Db, id: string): Promise<SignSignerRow | null> {
	return db.prepare("SELECT * FROM ep_sign_signers WHERE id = ? LIMIT 1").bind(id).first<SignSignerRow>();
}

export async function getSignSignerByTokenHash(db: Db, tokenHash: string): Promise<SignSignerRow | null> {
	return db.prepare("SELECT * FROM ep_sign_signers WHERE token_hash = ? LIMIT 1").bind(tokenHash).first<SignSignerRow>();
}

const SIGNER_COLUMNS = new Set([
	"status", "token_hash", "token_revoked_at", "code_hash", "code_expires_at", "code_attempts",
	"invited_at", "last_reminded_at", "reminder_count", "viewed_at", "signed_at", "declined_at",
	"decline_reason", "signed_ip", "signed_ua", "signature_kind",
]);

/** Updates whitelisted signer columns; optionally only from a given status. */
export async function updateSignSigner(
	db: Db,
	id: string,
	patch: Partial<SignSignerRow>,
	fromStatus?: string,
): Promise<boolean> {
	const entries = Object.entries(patch).filter(([key]) => SIGNER_COLUMNS.has(key));
	if (!entries.length) return false;
	const assignments = entries.map(([key]) => `${key} = ?`).join(", ");
	const sql = `UPDATE ep_sign_signers SET ${assignments} WHERE id = ?${fromStatus ? " AND status = ?" : ""}`;
	const binds: unknown[] = [...entries.map(([, value]) => value), id];
	if (fromStatus) binds.push(fromStatus);
	const result = await db.prepare(sql).bind(...binds).run();
	return Number((result as { meta?: { changes?: number } }).meta?.changes ?? 0) > 0;
}

/* ------------------------------------------------------------------- fields */

export async function insertSignField(db: Db, row: SignFieldRow): Promise<void> {
	await db
		.prepare(
			`INSERT INTO ep_sign_fields (id, request_id, signer_id, type, page, x, y, w, h, required, label, value_json)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(row.id, row.request_id, row.signer_id, row.type, row.page, row.x, row.y, row.w, row.h, row.required, row.label, row.value_json)
		.run();
}

export async function listSignFields(db: Db, requestId: string): Promise<SignFieldRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM ep_sign_fields WHERE request_id = ? ORDER BY page ASC, y ASC, x ASC")
		.bind(requestId)
		.all<SignFieldRow>();
	return results ?? [];
}

export async function setSignFieldValue(db: Db, fieldId: string, valueJson: string): Promise<void> {
	await db.prepare("UPDATE ep_sign_fields SET value_json = ? WHERE id = ?").bind(valueJson, fieldId).run();
}

/* ------------------------------------------------------------------- events */

export async function lastSignEvent(db: Db, requestId: string): Promise<SignEventRow | null> {
	return db
		.prepare("SELECT * FROM ep_sign_events WHERE request_id = ? ORDER BY seq DESC LIMIT 1")
		.bind(requestId)
		.first<SignEventRow>();
}

export async function insertSignEvent(db: Db, row: SignEventRow): Promise<void> {
	await db
		.prepare(
			`INSERT INTO ep_sign_events (id, request_id, seq, kind, actor, detail, prev_hash, hash, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(row.id, row.request_id, row.seq, row.kind, row.actor, row.detail, row.prev_hash, row.hash, row.created_at)
		.run();
}

export async function listSignEvents(db: Db, requestId: string): Promise<SignEventRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM ep_sign_events WHERE request_id = ? ORDER BY seq ASC LIMIT 500")
		.bind(requestId)
		.all<SignEventRow>();
	return results ?? [];
}

/* ----------------------------------------------------------------- attempts */

export async function recordSignAttempt(db: Db, signerId: string, kind: string, ip: string | null, now: number): Promise<void> {
	await db
		.prepare("INSERT INTO ep_sign_attempts (id, signer_id, kind, ip, created_at) VALUES (?, ?, ?, ?, ?)")
		.bind(newId("sgna"), signerId, kind, ip, now)
		.run();
}

export async function listSignAttemptTimes(db: Db, signerId: string, kind: string, since: number): Promise<number[]> {
	const { results } = await db
		.prepare("SELECT created_at FROM ep_sign_attempts WHERE signer_id = ? AND kind = ? AND created_at > ? ORDER BY created_at ASC LIMIT 100")
		.bind(signerId, kind, since)
		.all<{ created_at: number }>();
	return (results ?? []).map((row) => Number(row.created_at));
}

export async function pruneSignAttempts(db: Db, before: number): Promise<void> {
	await db.prepare("DELETE FROM ep_sign_attempts WHERE created_at < ?").bind(before).run().catch(() => undefined);
}
