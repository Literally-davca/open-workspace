/*
 * OpenCRM service: the one place companies, contacts, deals, tickets and
 * activities are read and written. The session API, the API-key API and the
 * assistant tools all call these functions, so the gates cannot drift:
 *
 * - the module gate lives in http.ts / tools.ts (module off = no surface);
 * - the admin gate lives here as well as in the routes: CRM is for
 *   administrators (David, 2026-12-21 — his own clients/jobs first, usable
 *   by a small firm; there is no per-record sharing in this wave, every
 *   admin sees the whole CRM, owner/assignee are just responsibility
 *   markers and must themselves be admins).
 *
 * References are checked before they are stored: company/contact ids must
 * exist in the CRM, owner/assignee must be active admins, a linked
 * OpenContacts contact / mail message or thread / calendar event / task
 * must exist in its own module. Nothing is copied from those modules.
 */

import {
	ACTIVITY_FIELDS,
	csvToInputs,
	DEAL_STAGES,
	ENTITY_FIELDS,
	rowsToCsv,
	TICKET_PRIORITIES,
	TICKET_STATUSES,
	validateInput,
	type Activity,
	type Company,
	type CrmContact,
	type CrmEntity,
	type Deal,
	type Ticket,
} from "./core";
import { ensureCrmTables, type CrmDb } from "./store";
import { emitAutomateModuleEvent } from "@/lib/automate/events";

export class CrmError extends Error {
	status: number;
	constructor(message: string, status = 400) {
		super(message);
		this.status = status;
	}
}

export type CrmActor = { id: string; email: string; name: string; role?: string | null; accessLevel?: "read" | "write" | "manager" };

function requireAdmin(actor: CrmActor): void {
	if (actor.role === "admin") return;
	if (actor.accessLevel === "read" || actor.accessLevel === "write" || actor.accessLevel === "manager") return;
	throw new CrmError("OpenCRM is for administrators only unless granted access", 403);
}

const newId = (prefix: string) =>
	`${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;

type Row = Record<string, unknown>;

const ENTITY_TABLE: Record<CrmEntity, string> = {
	companies: "ep_crm_companies",
	contacts: "ep_crm_contacts",
	deals: "ep_crm_deals",
	tickets: "ep_crm_tickets",
};
const ENTITY_PREFIX: Record<CrmEntity, string> = {
	companies: "co",
	contacts: "ct",
	deals: "dl",
	tickets: "tk",
};

/** camelCase input key -> column. `tags` is stored as tags_json. */
const COLUMN: Record<string, string> = {
	name: "name",
	domain: "domain",
	website: "website",
	industry: "industry",
	email: "email",
	phone: "phone",
	address: "address",
	notes: "notes",
	companyId: "company_id",
	title: "title",
	contactId: "contact_id",
	ownerId: "owner_id",
	stage: "stage",
	valueMinor: "value_minor",
	currency: "currency",
	probability: "probability",
	expectedCloseDate: "expected_close_date",
	assigneeId: "assignee_id",
	subject: "subject",
	description: "description",
	status: "status",
	priority: "priority",
	dueAt: "due_at",
};

const SEARCH_COLUMNS: Record<CrmEntity, string[]> = {
	companies: ["name", "domain", "industry", "email", "phone", "address", "notes"],
	contacts: ["name", "email", "phone", "title", "notes"],
	deals: ["title", "notes", "currency"],
	tickets: ["subject", "description"],
};

const parseTags = (raw: unknown): string[] => {
	try {
		const parsed = JSON.parse(typeof raw === "string" ? raw : "[]");
		return Array.isArray(parsed) ? parsed.filter((tag) => typeof tag === "string") : [];
	} catch {
		return [];
	};
};

const num = (value: unknown): number => (typeof value === "number" ? value : Number(value ?? 0));
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const strOrNull = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

function toCompany(row: Row): Company {
	return {
		id: str(row.id), name: str(row.name), domain: str(row.domain), website: str(row.website),
		industry: str(row.industry), email: str(row.email), phone: str(row.phone), address: str(row.address),
		notes: str(row.notes), tags: parseTags(row.tags_json), ownerId: strOrNull(row.owner_id),
		createdBy: str(row.created_by), createdAt: num(row.created_at), updatedAt: num(row.updated_at),
	};
}
function toContact(row: Row): CrmContact {
	return {
		id: str(row.id), companyId: strOrNull(row.company_id), companyName: strOrNull(row.company_name),
		name: str(row.name), email: str(row.email), phone: str(row.phone), title: str(row.title),
		notes: str(row.notes), tags: parseTags(row.tags_json), contactId: strOrNull(row.contact_id),
		ownerId: strOrNull(row.owner_id), createdBy: str(row.created_by),
		createdAt: num(row.created_at), updatedAt: num(row.updated_at),
	};
}
function toDeal(row: Row): Deal {
	return {
		id: str(row.id), companyId: strOrNull(row.company_id), companyName: strOrNull(row.company_name),
		contactId: strOrNull(row.contact_id), contactName: strOrNull(row.contact_name),
		title: str(row.title), stage: str(row.stage) as Deal["stage"], valueMinor: num(row.value_minor),
		currency: str(row.currency) || "CZK", probability: num(row.probability),
		expectedCloseDate: strOrNull(row.expected_close_date), ownerId: strOrNull(row.owner_id),
		assigneeId: strOrNull(row.assignee_id), notes: str(row.notes), tags: parseTags(row.tags_json),
		createdBy: str(row.created_by), createdAt: num(row.created_at), updatedAt: num(row.updated_at),
	};
}
function toTicket(row: Row): Ticket {
	return {
		id: str(row.id), companyId: strOrNull(row.company_id), companyName: strOrNull(row.company_name),
		contactId: strOrNull(row.contact_id), contactName: strOrNull(row.contact_name),
		subject: str(row.subject), description: str(row.description), status: str(row.status) as Ticket["status"],
		priority: str(row.priority) as Ticket["priority"], assigneeId: strOrNull(row.assignee_id),
		dueAt: numOrNull(row.due_at), resolvedAt: numOrNull(row.resolved_at), tags: parseTags(row.tags_json),
		createdBy: str(row.created_by), createdAt: num(row.created_at), updatedAt: num(row.updated_at),
	};
}
function toActivity(row: Row): Activity {
	return {
		id: str(row.id), entityType: str(row.entity_type) as Activity["entityType"], entityId: str(row.entity_id),
		kind: str(row.kind) as Activity["kind"], title: str(row.title), body: str(row.body),
		linkType: strOrNull(row.link_type) as Activity["linkType"], linkId: strOrNull(row.link_id),
		linkUrl: strOrNull(row.link_url), dueAt: numOrNull(row.due_at), doneAt: numOrNull(row.done_at),
		createdBy: str(row.created_by), createdAt: num(row.created_at), updatedAt: num(row.updated_at),
	};
}

const MAPPERS = { companies: toCompany, contacts: toContact, deals: toDeal, tickets: toTicket } as const;

/** SELECT with the company/contact display names joined in (no N+1). */
function selectSql(entity: CrmEntity): string {
	const table = ENTITY_TABLE[entity];
	if (entity === "companies") return `SELECT * FROM ${table}`;
	if (entity === "contacts") {
		return `SELECT t.*, co.name AS company_name FROM ${table} t LEFT JOIN ep_crm_companies co ON co.id = t.company_id`;
	}
	return `SELECT t.*, co.name AS company_name, ct.name AS contact_name FROM ${table} t
		LEFT JOIN ep_crm_companies co ON co.id = t.company_id
		LEFT JOIN ep_crm_contacts ct ON ct.id = t.contact_id`;
}
const alias = (entity: CrmEntity) => (entity === "companies" ? "" : "t.");

async function rowById(db: CrmDb, entity: CrmEntity, id: string): Promise<Row | null> {
	const row = await db
		.prepare(`${selectSql(entity)} WHERE ${alias(entity)}id = ? LIMIT 1`)
		.bind(id)
		.first<Row>();
	return row ?? null;
}

async function exists(db: CrmDb, sql: string, id: string): Promise<boolean> {
	try {
		const row = await db.prepare(sql).bind(id).first<Row>();
		return Boolean(row);
	} catch {
		// A lazily-created table (ep_tasks) may not exist yet: the link target
		// then does not exist either, so the reference is refused, not stored.
		return false;
	}
}

async function checkReferences(db: CrmDb, entity: CrmEntity, value: Record<string, unknown>): Promise<void> {
	if (typeof value.companyId === "string" && value.companyId) {
		if (!(await exists(db, "SELECT id FROM ep_crm_companies WHERE id = ? LIMIT 1", value.companyId))) {
			throw new CrmError("Company not found", 404);
		}
	}
	if (entity !== "contacts" && typeof value.contactId === "string" && value.contactId) {
		if (!(await exists(db, "SELECT id FROM ep_crm_contacts WHERE id = ? LIMIT 1", value.contactId))) {
			throw new CrmError("Contact not found", 404);
		}
	}
	if (entity === "contacts" && typeof value.contactId === "string" && value.contactId) {
		if (!(await exists(db, "SELECT id FROM contacts WHERE id = ? LIMIT 1", value.contactId))) {
			throw new CrmError("OpenContacts contact not found", 404);
		}
	}
	for (const key of ["ownerId", "assigneeId"]) {
		const userId = value[key];
		if (typeof userId === "string" && userId) {
			const admin = await exists(
				db,
				"SELECT id FROM users WHERE id = ? AND role = 'admin' AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1",
				userId,
			);
			if (!admin) throw new CrmError(`${key} must be an active administrator`, 400);
		}
	}
}

export type ListOptions = {
	q?: string;
	tag?: string;
	companyId?: string;
	contactId?: string;
	stage?: string;
	status?: string;
	priority?: string;
	assigneeId?: string;
	ownerId?: string;
	limit?: number;
	offset?: number;
};

const likePattern = (value: string) => `%${value.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_")}%`;

export async function listEntities<T = Company | CrmContact | Deal | Ticket>(
	db: CrmDb,
	actor: CrmActor,
	entity: CrmEntity,
	options: ListOptions = {},
): Promise<{ items: T[]; total: number }> {
	requireAdmin(actor);
	await ensureCrmTables(db);
	const prefix = alias(entity);
	const where: string[] = [];
	const params: unknown[] = [];
	if (options.q?.trim()) {
		const columns = SEARCH_COLUMNS[entity].map((column) => `${prefix}${column}`);
		// Deals/tickets/contacts also match through their company/contact name.
		if (entity !== "companies") columns.push("co.name");
		if (entity === "deals" || entity === "tickets") columns.push("ct.name");
		where.push(`(${columns.map((column) => `LOWER(${column}) LIKE LOWER(?) ESCAPE '!'`).join(" OR ")})`);
		for (let i = 0; i < columns.length; i += 1) params.push(likePattern(options.q.trim()));
	}
	if (options.tag?.trim()) {
		where.push(`${prefix}tags_json LIKE ? ESCAPE '!'`);
		params.push(`%"${options.tag.trim().toLowerCase().replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_")}"%`);
	}
	const applicable: Record<CrmEntity, (keyof ListOptions)[]> = {
		companies: ["ownerId"],
		contacts: ["companyId", "ownerId"],
		deals: ["companyId", "contactId", "stage", "assigneeId", "ownerId"],
		tickets: ["companyId", "contactId", "status", "priority", "assigneeId"],
	};
	const allFilters: [keyof ListOptions, string, (readonly string[])?][] = [
		["companyId", "company_id"],
		["contactId", "contact_id"],
		["stage", "stage", DEAL_STAGES],
		["status", "status", TICKET_STATUSES],
		["priority", "priority", TICKET_PRIORITIES],
		["assigneeId", "assignee_id"],
		["ownerId", "owner_id"],
	];
	const filters = allFilters.filter(([key]) => applicable[entity].includes(key));
	for (const [key, column, allowed] of filters) {
		const value = options[key];
		if (typeof value !== "string" || !value) continue;
		if (allowed && !allowed.includes(value)) throw new CrmError(`Invalid ${key}: ${value}`);
		// contacts.contact_id is the OpenContacts link, not a CRM contact filter.
		if (entity === "contacts" && key === "contactId") continue;
		where.push(`${prefix}${column} = ?`);
		params.push(value);
	}
	const whereSql = where.length ? ` WHERE ${where.join(" AND ")}` : "";
	const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? 100) || 100));
	const offset = Math.max(0, Math.trunc(options.offset ?? 0) || 0);
	const fromSql = entity === "companies"
		? ENTITY_TABLE[entity]
		: entity === "contacts"
			? `${ENTITY_TABLE[entity]} t LEFT JOIN ep_crm_companies co ON co.id = t.company_id`
			: `${ENTITY_TABLE[entity]} t LEFT JOIN ep_crm_companies co ON co.id = t.company_id LEFT JOIN ep_crm_contacts ct ON ct.id = t.contact_id`;
	const countRow = await db
		.prepare(`SELECT COUNT(*) AS n FROM ${fromSql}${whereSql}`)
		.bind(...params)
		.first<Row>();
	const { results } = await db
		.prepare(`${selectSql(entity)}${whereSql} ORDER BY ${prefix}updated_at DESC LIMIT ? OFFSET ?`)
		.bind(...params, limit, offset)
		.all<Row>();
	const mapper = MAPPERS[entity] as (row: Row) => T;
	return { items: (results ?? []).map(mapper), total: num(countRow?.n) };
}

export async function getEntity(db: CrmDb, actor: CrmActor, entity: CrmEntity, id: string) {
	requireAdmin(actor);
	await ensureCrmTables(db);
	const row = await rowById(db, entity, id);
	if (!row) throw new CrmError("Not found", 404);
	return MAPPERS[entity](row);
}

function columnValues(value: Record<string, unknown>): [string[], unknown[]] {
	const columns: string[] = [];
	const params: unknown[] = [];
	for (const [key, raw] of Object.entries(value)) {
		if (key === "tags") {
			columns.push("tags_json");
			params.push(JSON.stringify(raw ?? []));
		} else if (COLUMN[key]) {
			columns.push(COLUMN[key]);
			params.push(raw ?? null);
		}
	}
	return [columns, params];
}

export async function createEntity(db: CrmDb, actor: CrmActor, entity: CrmEntity, input: unknown) {
	requireAdmin(actor);
	await ensureCrmTables(db);
	const checked = validateInput(ENTITY_FIELDS[entity], input);
	if (!checked.ok) throw new CrmError(checked.error);
	await checkReferences(db, entity, checked.value);
	const now = Date.now();
	const id = newId(ENTITY_PREFIX[entity]);
	const [columns, params] = columnValues(checked.value);
	const extra = entity === "tickets" ? ["resolved_at"] : [];
	const extraParams = entity === "tickets"
		? [checked.value.status === "resolved" || checked.value.status === "closed" ? now : null]
		: [];
	await db
		.prepare(
			`INSERT INTO ${ENTITY_TABLE[entity]} (id, ${[...columns, ...extra].join(", ")}, created_by, created_at, updated_at)
			 VALUES (${["?", ...columns.map(() => "?"), ...extra.map(() => "?"), "?", "?", "?"].join(", ")})`,
		)
		.bind(id, ...params, ...extraParams, actor.id, now, now)
		.run();
	const created = await getEntity(db, actor, entity, id);
	// OpenAutomate hook: a new deal/ticket may start flows (outbox, best-effort).
	if (entity === "deals" || entity === "tickets") {
		const record = created as Deal | Ticket;
		await emitAutomateModuleEvent(db, {
			triggerType: "crm_event",
			event: entity === "deals" ? "deal_created" : "ticket_created",
			dedupeKey: `crm:${entity === "deals" ? "deal_created" : "ticket_created"}:${id}`,
			payload: {
				event: entity === "deals" ? "deal_created" : "ticket_created",
				entityType: ENTITY_TYPE[entity],
				entityId: id,
				title: "title" in record ? record.title : record.subject,
				stage: "stage" in record ? record.stage : "",
				status: "status" in record ? record.status : "",
				priority: "priority" in record ? record.priority : "",
			},
			artifactKind: entity === "deals" ? "crm_deal" : "crm_ticket",
			artifactRefId: id,
		});
	}
	return created;
}

export async function updateEntity(db: CrmDb, actor: CrmActor, entity: CrmEntity, id: string, input: unknown) {
	requireAdmin(actor);
	await ensureCrmTables(db);
	const checked = validateInput(ENTITY_FIELDS[entity], input, { partial: true });
	if (!checked.ok) throw new CrmError(checked.error);
	if (Object.keys(checked.value).length === 0) throw new CrmError("Nothing to update");
	const existing = await rowById(db, entity, id);
	if (!existing) throw new CrmError("Not found", 404);
	await checkReferences(db, entity, checked.value);
	const now = Date.now();
	const [columns, params] = columnValues(checked.value);
	const sets = columns.map((column) => `${column} = ?`);
	if (entity === "tickets" && typeof checked.value.status === "string") {
		sets.push("resolved_at = ?");
		params.push(
			checked.value.status === "resolved" || checked.value.status === "closed"
				? (numOrNull(existing.resolved_at) ?? now)
				: null,
		);
	}
	sets.push("updated_at = ?");
	params.push(now, id);
	await db.prepare(`UPDATE ${ENTITY_TABLE[entity]} SET ${sets.join(", ")} WHERE id = ?`).bind(...params).run();
	const updated = await getEntity(db, actor, entity, id);
	// OpenAutomate hook: a deal stage transition may start flows. The dedupe
	// key carries the transition and the update time, so moving a deal back
	// and forth fires each time but a redelivered event never fires twice.
	if (entity === "deals" && typeof checked.value.stage === "string" && checked.value.stage !== str(existing.stage)) {
		const deal = updated as Deal;
		await emitAutomateModuleEvent(db, {
			triggerType: "crm_event",
			event: "deal_stage_changed",
			dedupeKey: `crm:deal_stage_changed:${id}:${str(existing.stage)}->${deal.stage}:${now}`,
			payload: {
				event: "deal_stage_changed",
				entityType: "deal",
				entityId: id,
				title: deal.title,
				stage: deal.stage,
				previousStage: str(existing.stage),
				status: "",
				priority: "",
			},
			artifactKind: "crm_deal",
			artifactRefId: id,
		});
	}
	return updated;
}

const ENTITY_TYPE: Record<CrmEntity, string> = {
	companies: "company",
	contacts: "contact",
	deals: "deal",
	tickets: "ticket",
};

export async function deleteEntity(db: CrmDb, actor: CrmActor, entity: CrmEntity, id: string): Promise<void> {
	requireAdmin(actor);
	await ensureCrmTables(db);
	const existing = await rowById(db, entity, id);
	if (!existing) throw new CrmError("Not found", 404);
	// Relations are nulled, not cascaded: deleting a company must not delete
	// its deals/tickets history. Its own activities go with it.
	if (entity === "companies") {
		for (const table of ["ep_crm_contacts", "ep_crm_deals", "ep_crm_tickets"]) {
			await db.prepare(`UPDATE ${table} SET company_id = NULL WHERE company_id = ?`).bind(id).run();
		}
	}
	if (entity === "contacts") {
		for (const table of ["ep_crm_deals", "ep_crm_tickets"]) {
			await db.prepare(`UPDATE ${table} SET contact_id = NULL WHERE contact_id = ?`).bind(id).run();
		}
	}
	// Warehouse link seam rows pointing at this record go with it (the table
	// is warehouse-owned and may not exist when that module never ran).
	await db
		.prepare("DELETE FROM ep_warehouse_crm_links WHERE crm_entity_type = ? AND crm_entity_id = ?")
		.bind(ENTITY_TYPE[entity], id)
		.run()
		.catch(() => undefined);
	await db
		.prepare("DELETE FROM ep_crm_activities WHERE entity_type = ? AND entity_id = ?")
		.bind(ENTITY_TYPE[entity], id)
		.run();
	await db.prepare(`DELETE FROM ${ENTITY_TABLE[entity]} WHERE id = ?`).bind(id).run();
}

/* ---------------------------------------------------------------- activities */

async function checkActivityLink(
	db: CrmDb,
	value: Record<string, unknown>,
): Promise<{ linkUrl: string | null }> {
	const linkType = typeof value.linkType === "string" ? value.linkType : null;
	const linkId = typeof value.linkId === "string" && value.linkId ? value.linkId : null;
	const givenUrl = typeof value.linkUrl === "string" && value.linkUrl ? value.linkUrl : null;
	if (!linkType && !linkId) return { linkUrl: givenUrl };
	if (!linkType || !linkId) throw new CrmError("linkType and linkId must be given together");
	switch (linkType) {
		case "contact":
			if (!(await exists(db, "SELECT id FROM contacts WHERE id = ? LIMIT 1", linkId))) {
				throw new CrmError("OpenContacts contact not found", 404);
			}
			return { linkUrl: givenUrl ?? "/contacts" };
		case "calendar_event":
			if (!(await exists(db, "SELECT id FROM calendar_events WHERE id = ? LIMIT 1", linkId))) {
				throw new CrmError("Calendar event not found", 404);
			}
			return { linkUrl: givenUrl ?? `/calendar?event=${encodeURIComponent(linkId)}` };
		case "task":
			if (!(await exists(db, "SELECT id FROM ep_tasks WHERE id = ? LIMIT 1", linkId))) {
				throw new CrmError("Task not found", 404);
			}
			return { linkUrl: givenUrl ?? "/tasks" };
		case "mail_thread": {
			// Accept a message id (the /inbox/<id> anchor) or a thread id.
			const byMessage = await db
				.prepare("SELECT id FROM messages WHERE id = ? LIMIT 1")
				.bind(linkId)
				.first<Row>()
				.catch(() => null);
			if (byMessage) return { linkUrl: givenUrl ?? `/inbox/${encodeURIComponent(linkId)}` };
			const byThread = await db
				.prepare("SELECT id FROM messages WHERE thread_id = ? ORDER BY created_at ASC LIMIT 1")
				.bind(linkId)
				.first<Row>()
				.catch(() => null);
			if (byThread) return { linkUrl: givenUrl ?? `/inbox/${encodeURIComponent(str(byThread.id))}` };
			throw new CrmError("Mail message/thread not found", 404);
		}
		default:
			throw new CrmError(`Invalid linkType: ${linkType}`);
	}
}

export async function listActivities(
	db: CrmDb,
	actor: CrmActor,
	options: { entityType?: string; entityId?: string; limit?: number; offset?: number } = {},
): Promise<Activity[]> {
	requireAdmin(actor);
	await ensureCrmTables(db);
	const where: string[] = [];
	const params: unknown[] = [];
	if (options.entityType) {
		where.push("entity_type = ?");
		params.push(options.entityType);
	}
	if (options.entityId) {
		where.push("entity_id = ?");
		params.push(options.entityId);
	}
	const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? 100) || 100));
	const offset = Math.max(0, Math.trunc(options.offset ?? 0) || 0);
	const { results } = await db
		.prepare(
			`SELECT * FROM ep_crm_activities${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
			 ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
		)
		.bind(...params, limit, offset)
		.all<Row>();
	return (results ?? []).map(toActivity);
}

export async function createActivity(db: CrmDb, actor: CrmActor, input: unknown): Promise<Activity> {
	requireAdmin(actor);
	await ensureCrmTables(db);
	const checked = validateInput(ACTIVITY_FIELDS, input);
	if (!checked.ok) throw new CrmError(checked.error);
	const value = checked.value;
	const entity = ({ company: "companies", contact: "contacts", deal: "deals", ticket: "tickets" } as const)[
		value.entityType as "company" | "contact" | "deal" | "ticket"
	];
	if (!(await rowById(db, entity, str(value.entityId)))) throw new CrmError("CRM record not found", 404);
	const { linkUrl } = await checkActivityLink(db, value);
	const now = Date.now();
	const id = newId("ac");
	await db
		.prepare(
			`INSERT INTO ep_crm_activities
			 (id, entity_type, entity_id, kind, title, body, link_type, link_id, link_url, due_at, done_at, created_by, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			id, value.entityType, value.entityId, value.kind, value.title, value.body,
			value.linkType ?? null, value.linkId ?? null, linkUrl, value.dueAt ?? null, value.doneAt ?? null,
			actor.id, now, now,
		)
		.run();
	const row = await db.prepare("SELECT * FROM ep_crm_activities WHERE id = ? LIMIT 1").bind(id).first<Row>();
	return toActivity(row as Row);
}

export async function updateActivity(db: CrmDb, actor: CrmActor, id: string, input: unknown): Promise<Activity> {
	requireAdmin(actor);
	await ensureCrmTables(db);
	// The record an activity belongs to is immutable; everything else edits.
	const fields = ACTIVITY_FIELDS.filter((field) => field.key !== "entityType" && field.key !== "entityId");
	const checked = validateInput(fields, input, { partial: true });
	if (!checked.ok) throw new CrmError(checked.error);
	if (Object.keys(checked.value).length === 0) throw new CrmError("Nothing to update");
	const existing = await db.prepare("SELECT * FROM ep_crm_activities WHERE id = ? LIMIT 1").bind(id).first<Row>();
	if (!existing) throw new CrmError("Not found", 404);
	const merged = {
		linkType: "linkType" in checked.value ? checked.value.linkType : existing.link_type,
		linkId: "linkId" in checked.value ? checked.value.linkId : existing.link_id,
		linkUrl: "linkUrl" in checked.value ? checked.value.linkUrl : existing.link_url,
	};
	const { linkUrl } = await checkActivityLink(db, merged);
	const columnOf: Record<string, string> = {
		kind: "kind", title: "title", body: "body", linkType: "link_type", linkId: "link_id",
		dueAt: "due_at", doneAt: "done_at",
	};
	const sets: string[] = [];
	const params: unknown[] = [];
	for (const [key, raw] of Object.entries(checked.value)) {
		if (key === "linkUrl") continue;
		sets.push(`${columnOf[key]} = ?`);
		params.push(raw ?? null);
	}
	sets.push("link_url = ?", "updated_at = ?");
	params.push(linkUrl, Date.now(), id);
	await db.prepare(`UPDATE ep_crm_activities SET ${sets.join(", ")} WHERE id = ?`).bind(...params).run();
	const row = await db.prepare("SELECT * FROM ep_crm_activities WHERE id = ? LIMIT 1").bind(id).first<Row>();
	return toActivity(row as Row);
}

export async function deleteActivity(db: CrmDb, actor: CrmActor, id: string): Promise<void> {
	requireAdmin(actor);
	await ensureCrmTables(db);
	const existing = await db.prepare("SELECT id FROM ep_crm_activities WHERE id = ? LIMIT 1").bind(id).first<Row>();
	if (!existing) throw new CrmError("Not found", 404);
	await db.prepare("DELETE FROM ep_crm_activities WHERE id = ?").bind(id).run();
}

/* ------------------------------------------------------- overview / search */

export async function crmOverview(db: CrmDb, actor: CrmActor) {
	requireAdmin(actor);
	await ensureCrmTables(db);
	const counts: Record<string, number> = {};
	for (const entity of Object.keys(ENTITY_TABLE) as CrmEntity[]) {
		const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${ENTITY_TABLE[entity]}`).first<Row>();
		counts[entity] = num(row?.n);
	}
	const pipeline = await db
		.prepare(
			`SELECT stage, currency, COUNT(*) AS n, COALESCE(SUM(value_minor), 0) AS total
			 FROM ep_crm_deals GROUP BY stage, currency ORDER BY stage, currency`,
		)
		.all<Row>();
	const openTickets = await db
		.prepare(
			`SELECT priority, COUNT(*) AS n FROM ep_crm_tickets
			 WHERE status IN ('open', 'pending') GROUP BY priority`,
		)
		.all<Row>();
	const recent = await listActivities(db, actor, { limit: 20 });
	const dueRows = await db
		.prepare(
			`SELECT t.*, co.name AS company_name, ct.name AS contact_name FROM ep_crm_tickets t
			 LEFT JOIN ep_crm_companies co ON co.id = t.company_id
			 LEFT JOIN ep_crm_contacts ct ON ct.id = t.contact_id
			 WHERE t.status IN ('open', 'pending') AND t.due_at IS NOT NULL
			 ORDER BY t.due_at ASC LIMIT 10`,
		)
		.all<Row>();
	return {
		counts,
		pipeline: (pipeline.results ?? []).map((row) => ({
			stage: str(row.stage), currency: str(row.currency), count: num(row.n), totalMinor: num(row.total),
		})),
		openTickets: (openTickets.results ?? []).map((row) => ({ priority: str(row.priority), count: num(row.n) })),
		recentActivities: recent,
		dueTickets: (dueRows.results ?? []).map(toTicket),
	};
}

export async function searchCrm(db: CrmDb, actor: CrmActor, q: string, tag?: string) {
	requireAdmin(actor);
	const query = q.trim();
	if (!query && !tag?.trim()) throw new CrmError("Give a search query or a tag");
	const [companies, contacts, deals, tickets] = await Promise.all([
		listEntities(db, actor, "companies", { q: query, tag, limit: 50 }),
		listEntities(db, actor, "contacts", { q: query, tag, limit: 50 }),
		listEntities(db, actor, "deals", { q: query, tag, limit: 50 }),
		listEntities(db, actor, "tickets", { q: query, tag, limit: 50 }),
	]);
	return { companies: companies.items, contacts: contacts.items, deals: deals.items, tickets: tickets.items };
}

/** Admins that can own/be assigned CRM records (the assignee picker).
 * `disabled IS NOT TRUE`, not `disabled IS NOT TRUE`: users.disabled is BOOLEAN on
 * PostgreSQL (integer on SQLite/MySQL), and `boolean = integer` errors
 * there — that 500'd /api/crm/members and, via the page's Promise.all,
 * every CRM tab on Postgres installs. IS NOT TRUE reads the same on all
 * three dialects (false/0/NULL pass, true/1 do not). */
export async function listCrmMembers(db: CrmDb, actor: CrmActor) {
	requireAdmin(actor);
	const { results } = await db
		.prepare(
			`SELECT id, name, email FROM users
			 WHERE role = 'admin' AND disabled IS NOT TRUE AND deleted_at IS NULL
			 ORDER BY name ASC LIMIT 200`,
		)
		.all<Row>();
	return (results ?? []).map((row) => ({ id: str(row.id), name: str(row.name), email: str(row.email) }));
}

/**
 * Link targets for the activity form: matching OpenContacts contacts,
 * calendar events, tasks and mail messages. Each source is best-effort (a
 * lazily-created table may not exist yet) and capped; ids only, the data
 * stays in its module.
 */
export async function listLinkOptions(db: CrmDb, actor: CrmActor, q: string) {
	requireAdmin(actor);
	const pattern = likePattern(q.trim());
	const safe = async (sql: string, params: unknown[]): Promise<Row[]> => {
		try {
			const { results } = await db.prepare(sql).bind(...params).all<Row>();
			return results ?? [];
		} catch {
			return [];
		}
	};
	const [contacts, events, tasks, mail] = await Promise.all([
		safe(
			`SELECT id, COALESCE(display_name, '') AS label, email AS detail FROM contacts
			 WHERE LOWER(email) LIKE LOWER(?) ESCAPE '!' OR LOWER(COALESCE(display_name, '')) LIKE LOWER(?) ESCAPE '!'
			 ORDER BY email ASC LIMIT 20`,
			[pattern, pattern],
		),
		safe(
			`SELECT id, title AS label, '' AS detail FROM calendar_events
			 WHERE LOWER(title) LIKE LOWER(?) ESCAPE '!' ORDER BY starts_at DESC LIMIT 20`,
			[pattern],
		),
		safe(
			`SELECT id, title AS label, list_name AS detail FROM ep_tasks
			 WHERE LOWER(title) LIKE LOWER(?) ESCAPE '!' ORDER BY updated_at DESC LIMIT 20`,
			[pattern],
		),
		safe(
			`SELECT id, COALESCE(subject, '') AS label, from_addr AS detail FROM messages
			 WHERE LOWER(COALESCE(subject, '')) LIKE LOWER(?) ESCAPE '!' OR LOWER(from_addr) LIKE LOWER(?) ESCAPE '!'
			 ORDER BY created_at DESC LIMIT 20`,
			[pattern, pattern],
		),
	]);
	const shape = (rows: Row[], linkType: string) =>
		rows.map((row) => ({ linkType, linkId: str(row.id), label: str(row.label) || str(row.detail), detail: str(row.detail) }));
	return [
		...shape(contacts, "contact"),
		...shape(events, "calendar_event"),
		...shape(tasks, "task"),
		...shape(mail, "mail_thread"),
	];
}

/* ------------------------------------------------- warehouse link seam */

/**
 * Warehouse items linked to a CRM company/deal (see ep_warehouse_crm_links,
 * owned by OpenWarehouse). Best-effort: with the warehouse module never
 * enabled its tables do not exist and the answer is simply "no links" —
 * CRM must not depend on the warehouse being on.
 */
export async function listWarehouseLinksForCrm(
	db: CrmDb,
	actor: CrmActor,
	entityType: string,
	entityId: string,
): Promise<{ linkId: string; itemId: string; sku: string; name: string; unit: string; totalMilli: number }[]> {
	requireAdmin(actor);
	if (entityType !== "company" && entityType !== "deal") throw new CrmError('entityType must be "company" or "deal"');
	if (!entityId) throw new CrmError("entityId is required");
	try {
		const { results } = await db
			.prepare(
				`SELECT l.id AS link_id, i.id AS item_id, i.sku, i.name, i.unit,
					COALESCE((SELECT SUM(qty_milli) FROM ep_warehouse_stock st WHERE st.item_id = i.id), 0) AS total_milli
				 FROM ep_warehouse_crm_links l
				 JOIN ep_warehouse_items i ON i.id = l.item_id
				 WHERE l.crm_entity_type = ? AND l.crm_entity_id = ?
				 ORDER BY i.sku ASC LIMIT 100`,
			)
			.bind(entityType, entityId)
			.all<Row>();
		return (results ?? []).map((row) => ({
			linkId: str(row.link_id), itemId: str(row.item_id), sku: str(row.sku),
			name: str(row.name), unit: str(row.unit), totalMilli: num(row.total_milli),
		}));
	} catch {
		return [];
	}
}

/* ---------------------------------------------------------------------- CSV */

export async function exportEntityCsv(db: CrmDb, actor: CrmActor, entity: CrmEntity) {
	requireAdmin(actor);
	await ensureCrmTables(db);
	const { results } = await db
		.prepare(`${selectSql(entity)} ORDER BY ${alias(entity)}created_at ASC LIMIT 5000`)
		.all<Row>();
	const mapper = MAPPERS[entity] as (row: Row) => Record<string, unknown>;
	return { filename: `opencrm-${entity}.csv`, csv: rowsToCsv(entity, (results ?? []).map(mapper)) };
}

export async function importEntityCsv(db: CrmDb, actor: CrmActor, entity: CrmEntity, csv: string) {
	requireAdmin(actor);
	await ensureCrmTables(db);
	if (csv.length > 2_000_000) throw new CrmError("CSV is too large (max 2 MB)");
	const parsed = csvToInputs(entity, csv);
	if (!parsed.ok) throw new CrmError(parsed.error);
	if (parsed.value.inputs.length > 5000) throw new CrmError("CSV has too many rows (max 5000)");
	let imported = 0;
	const errors = [...parsed.value.errors];
	for (const input of parsed.value.inputs) {
		try {
			await createEntity(db, actor, entity, input);
			imported += 1;
		} catch (error) {
			errors.push({ row: 0, error: error instanceof Error ? error.message : "Import failed" });
		}
	}
	return { imported, errors, ignoredColumns: parsed.value.ignoredColumns };
}
