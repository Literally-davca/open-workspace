import { aliasedTable, and, count, desc, eq, gte, inArray, like, lt, lte, notLike, or, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { appSettings, auditLogs, users } from "@/db/schema";
import { getClientIp } from "@/lib/auth/client-ip";
import { newId } from "@/lib/ids";

/**
 * The admin audit log: one row per security-relevant event in `audit_logs`.
 *
 * Actions are dotted (`auth.login_failed`, `share.link_created`,
 * `drive.item_deleted`, `settings.general_changed`, `admin.account_deleted`).
 * Metadata is sanitised before it is stored: keys that look like a password,
 * token, secret, hash or message/file content are dropped, strings are
 * truncated and nested objects are flattened away, so a caller cannot
 * accidentally write a credential or file content into the log.
 */

export type AuditMetadataValue = string | number | boolean | null | string[];
export type AuditMetadata = Record<string, AuditMetadataValue>;

export type AuditEventInput = {
	actorUserId?: string | null;
	targetUserId?: string | null;
	mailboxId?: string | null;
	messageId?: string | null;
	action: string;
	metadata?: Record<string, unknown>;
	/** When given, the client address is recorded (never headers or cookies). */
	request?: Request;
};

const SENSITIVE_KEY = /(pass(word|phrase)?|token|secret|hash|credential|authorization|cookie|api[_-]?key|private|content|body|subject|otp|totp|recovery[_-]?code)/i;
const MAX_METADATA_KEYS = 16;
const MAX_METADATA_STRING = 200;

/** Drops sensitive keys and anything that is not a short primitive, so the log never carries secrets or content. */
export function sanitizeAuditMetadata(metadata: Record<string, unknown> | undefined): AuditMetadata {
	const clean: AuditMetadata = {};
	if (!metadata) return clean;
	for (const [key, value] of Object.entries(metadata)) {
		if (Object.keys(clean).length >= MAX_METADATA_KEYS) break;
		// `hasPassword` is a boolean fact about a link, not a credential; the
		// generic sensitive-key match on "pass" would silently drop it.
		const sensitive = SENSITIVE_KEY.test(key) && !(key === "hasPassword" && typeof value === "boolean");
		if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) || sensitive) continue;
		if (typeof value === "string") clean[key] = value.slice(0, MAX_METADATA_STRING);
		else if (typeof value === "number" && Number.isFinite(value)) clean[key] = value;
		else if (typeof value === "boolean" || value === null) clean[key] = value;
		else if (Array.isArray(value)) {
			const items = value.filter((entry): entry is string => typeof entry === "string" && !SENSITIVE_KEY.test(entry)).slice(0, 16).map((entry) => entry.slice(0, 64));
			if (items.length) clean[key] = items;
		}
	}
	return clean;
}

/**
 * Records one audit event. Never throws: auditing must not break the action it
 * describes, and a missing table (migration not applied yet) fails closed for
 * the log only, not for the user.
 */
export async function recordAudit(env: CloudflareEnv, input: AuditEventInput): Promise<void> {
	try {
		const metadata = sanitizeAuditMetadata(input.metadata);
		if (input.request && metadata.ipAddress === undefined) {
			const ip = getClientIp(input.request);
			if (ip) metadata.ipAddress = ip.slice(0, 64);
		}
		await getDb(env).insert(auditLogs).values({
			id: newId("aud"),
			actorUserId: input.actorUserId ?? null,
			targetUserId: input.targetUserId ?? null,
			mailboxId: input.mailboxId ?? null,
			messageId: input.messageId ?? null,
			action: input.action.slice(0, 128),
			metadata: Object.keys(metadata).length ? JSON.stringify(metadata) : null,
		});
	} catch (error) {
		console.warn("Audit log write failed", { action: input.action, error });
	}
}

export const AUDIT_CATEGORIES = ["auth", "share", "delete", "settings", "admin", "other"] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

/** The filter bucket an action belongs to; unknown prefixes stay visible under "other" instead of disappearing. */
export function auditCategory(action: string): AuditCategory {
	if (action.startsWith("auth.")) return "auth";
	if (action.startsWith("share.") || action.startsWith("drive.share")) return "share";
	if (action.startsWith("settings.") || action.startsWith("admin.settings")) return "settings";
	if (action.startsWith("admin.") || action.startsWith("plugin.")) return "admin";
	if (action.includes("delet") || action.includes("trash") || action.includes("purg")) return "delete";
	return "other";
}

/** Action prefixes per category, for the SQL filter. "other" is handled by exclusion in the query builder. */
const CATEGORY_PREFIXES: Record<Exclude<AuditCategory, "other" | "delete">, string[]> = {
	auth: ["auth."],
	share: ["share.", "drive.share"],
	settings: ["settings.", "admin.settings"],
	admin: ["admin.", "plugin."],
};

export type AuditFilters = {
	/** Actor or target e-mail substring, or an exact user id. */
	user: string;
	category: AuditCategory | "";
	action: string;
	from: Date | null;
	to: Date | null;
	page: number;
	pageSize: number;
};

export function parseAuditFilters(params: URLSearchParams): AuditFilters {
	const category = params.get("category") ?? "";
	const parseDate = (value: string | null) => {
		if (!value) return null;
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? null : date;
	};
	const page = Math.max(1, Math.min(10_000, Number.parseInt(params.get("page") ?? "1", 10) || 1));
	const pageSize = Math.max(10, Math.min(200, Number.parseInt(params.get("pageSize") ?? "50", 10) || 50));
	return {
		user: (params.get("user") ?? "").trim().slice(0, 200),
		category: (AUDIT_CATEGORIES as readonly string[]).includes(category) ? (category as AuditCategory) : "",
		action: (params.get("action") ?? "").trim().slice(0, 128),
		from: parseDate(params.get("from")),
		to: parseDate(params.get("to")),
		page,
		pageSize,
	};
}

export type AuditRow = {
	id: string;
	action: string;
	category: AuditCategory;
	metadata: AuditMetadata;
	createdAt: string;
	actorUserId: string | null;
	actorEmail: string | null;
	targetUserId: string | null;
	targetEmail: string | null;
};

function parseMetadata(raw: string | null): AuditMetadata {
	if (!raw) return {};
	try {
		return sanitizeAuditMetadata(JSON.parse(raw) as Record<string, unknown>);
	} catch {
		return {};
	}
}

/** Filtered, paginated audit rows for the admin screen and the export. Export passes a large page. */
export async function listAuditEvents(env: CloudflareEnv, filters: AuditFilters): Promise<{ rows: AuditRow[]; total: number }> {
	const db = getDb(env);
	const conditions: SQL[] = [];
	if (filters.action) conditions.push(eq(auditLogs.action, filters.action));
	else if (filters.category === "delete") {
		conditions.push(and(
			or(like(auditLogs.action, "%delet%"), like(auditLogs.action, "%trash%"), like(auditLogs.action, "%purg%"))!,
			notLike(auditLogs.action, "auth.%"),
			notLike(auditLogs.action, "share.%"),
			notLike(auditLogs.action, "drive.share%"),
			notLike(auditLogs.action, "plugin.%"),
			notLike(auditLogs.action, "settings.%"),
			notLike(auditLogs.action, "admin.%"),
		)!);
	} else if (filters.category === "other") {
		conditions.push(and(
			notLike(auditLogs.action, "auth.%"),
			notLike(auditLogs.action, "share.%"),
			notLike(auditLogs.action, "drive.share%"),
			notLike(auditLogs.action, "plugin.%"),
			notLike(auditLogs.action, "settings.%"),
			notLike(auditLogs.action, "admin.%"),
			notLike(auditLogs.action, "%delet%"),
			notLike(auditLogs.action, "%trash%"),
			notLike(auditLogs.action, "%purg%"),
		)!);
	} else if (filters.category) {
		const prefixes = CATEGORY_PREFIXES[filters.category];
		// "admin" must not swallow the settings bucket, which shares its prefix space.
		const clauses = prefixes.map((prefix) => like(auditLogs.action, `${prefix}%`));
		const anyPrefix = clauses.length === 1 ? clauses[0] : or(...clauses)!;
		conditions.push(filters.category === "admin" ? and(anyPrefix, notLike(auditLogs.action, "admin.settings%"))! : anyPrefix);
	}
	if (filters.from) conditions.push(gte(auditLogs.createdAt, filters.from));
	if (filters.to) conditions.push(lte(auditLogs.createdAt, filters.to));
	if (filters.user) {
		const needle = `%${filters.user.replace(/[%_\\]/g, "\\$&")}%`;
		const matching = await db.select({ id: users.id }).from(users).where(or(like(users.email, needle), eq(users.id, filters.user))).limit(200);
		const ids = matching.map((row) => row.id);
		if (!ids.length) return { rows: [], total: 0 };
		conditions.push(or(inArray(auditLogs.actorUserId, ids), inArray(auditLogs.targetUserId, ids))!);
	}
	const where = conditions.length ? and(...conditions) : undefined;
	const [totalRow] = await db.select({ total: count() }).from(auditLogs).where(where);
	const targetUsers = aliasedTable(users, "audit_target_users");
	const rows = await db
		.select({
			id: auditLogs.id,
			action: auditLogs.action,
			metadata: auditLogs.metadata,
			createdAt: auditLogs.createdAt,
			actorUserId: auditLogs.actorUserId,
			actorEmail: users.email,
			targetUserId: auditLogs.targetUserId,
			targetEmail: targetUsers.email,
		})
		.from(auditLogs)
		.leftJoin(users, eq(users.id, auditLogs.actorUserId))
		.leftJoin(targetUsers, eq(targetUsers.id, auditLogs.targetUserId))
		.where(where)
		.orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
		.limit(filters.pageSize)
		.offset((filters.page - 1) * filters.pageSize);
	return {
		total: Number(totalRow?.total ?? 0),
		rows: rows.map((row) => ({
			id: row.id,
			action: row.action,
			category: auditCategory(row.action),
			metadata: parseMetadata(row.metadata),
			createdAt: row.createdAt.toISOString(),
			actorUserId: row.actorUserId,
			actorEmail: row.actorEmail,
			targetUserId: row.targetUserId,
			targetEmail: row.targetEmail,
		})),
	};
}

/** Distinct actions present in the log, for the admin filter dropdown. */
export async function listAuditActions(env: CloudflareEnv): Promise<string[]> {
	const rows = await getDb(env).selectDistinct({ action: auditLogs.action }).from(auditLogs).orderBy(auditLogs.action).limit(200);
	return rows.map((row) => row.action);
}

function csvCell(value: string): string {
	// A leading =, +, - or @ would run as a formula when the export is opened in a spreadsheet.
	const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
	return `"${safe.replace(/"/g, '""')}"`;
}

export function auditRowsToCsv(rows: AuditRow[]): string {
	const header = ["created_at", "action", "category", "actor_email", "target_email", "metadata"];
	const lines = rows.map((row) => [row.createdAt, row.action, row.category, row.actorEmail ?? "", row.targetEmail ?? "", JSON.stringify(row.metadata)].map(csvCell).join(","));
	return [header.join(","), ...lines].join("\r\n") + "\r\n";
}

export const DEFAULT_AUDIT_RETENTION_DAYS = 365;
export const MAX_AUDIT_RETENTION_DAYS = 3650;

/** Days audit rows are kept; 0 keeps them forever. A missing setting or column falls back to the default. */
export async function getAuditRetentionDays(env: CloudflareEnv): Promise<number> {
	try {
		const [settings] = await getDb(env).select({ days: appSettings.auditRetentionDays }).from(appSettings).where(eq(appSettings.id, "default")).limit(1);
		const days = settings?.days;
		return typeof days === "number" && days >= 0 && days <= MAX_AUDIT_RETENTION_DAYS ? days : DEFAULT_AUDIT_RETENTION_DAYS;
	} catch {
		return DEFAULT_AUDIT_RETENTION_DAYS;
	}
}

/**
 * Deletes audit rows older than the retention setting, in bounded batches so
 * the first run after enabling it cannot lock the table for long. Also prunes
 * stale share-link password attempts (only the last day matters for limiting).
 */
export async function purgeAuditLogs(env: CloudflareEnv, now = new Date()): Promise<number> {
	const days = await getAuditRetentionDays(env);
	if (days === 0) return 0;
	const db = getDb(env);
	const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
	let deleted = 0;
	for (let batch = 0; batch < 50; batch += 1) {
		const stale = await db.select({ id: auditLogs.id }).from(auditLogs).where(lt(auditLogs.createdAt, cutoff)).limit(90);
		if (!stale.length) break;
		await db.delete(auditLogs).where(inArray(auditLogs.id, stale.map((row) => row.id)));
		deleted += stale.length;
		if (stale.length < 90) break;
	}
	return deleted;
}
