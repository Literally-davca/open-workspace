/*
 * OpenAutomate action executor: performs one step with the flow owner's
 * permissions, through the same services the modules themselves use
 * (sendEmail, the ep_tasks / ep_chat_* tables, drive_items + object storage,
 * calendar_events, Web Push). Every action re-checks that its module is on
 * and scopes rows to the owner, exactly like the module's own API routes and
 * the shared tool registry.
 *
 * Sending mail is the sensitive one: it happens only because the owner
 * explicitly enabled a flow containing a send_mail step (the Assistant itself
 * still never sends). Each send is written to the audit log and carries an
 * X-OpenAutomate-Chain header so a flow can never trigger itself — or a cycle
 * of flows each other — through its own outgoing mail.
 */

import { getDb } from "@/db";
import { newId } from "@/lib/ids";
import { createAuditLog } from "@/lib/mailboxes/audit";
import { sendEmail } from "@/lib/email/send";
import { applyFolderLabel } from "@/lib/labels/service";
import { sendPushContent } from "@/lib/push/server";
import { encryptDriveBytes, getDriveEncryptionPolicy, shouldEncryptDriveForUser } from "@/lib/drive/encryption";
import { getDriveStorageLimit, getDriveStorageUsed } from "@/lib/drive/storage";
import { driveObjectKey, normalizeDriveName } from "@/lib/drive/utils";
import { isWorkspaceModuleEnabled, type WorkspaceModuleId } from "@/lib/workspace/modules";
import { getUserModuleAccess, hasModuleAccess } from "@/lib/workspace/module-access";
import { createActivity, createEntity, updateEntity } from "@/lib/crm/service";
import { createTransfer, lookupByCode, recordMovement, warehouseAccess } from "@/lib/warehouse/service";
import { createRecord, listRecords, updateRecord } from "@/lib/tables/service";
import { createInvoiceDraft, hasAccountingAccess, saveTransaction } from "@/lib/accounting/service";
import { dashboardReportText } from "@/lib/dashboards/core";
import { exportDashboardData } from "@/lib/dashboards/service";
import { getSiteById, getSiteRole, publishSite } from "@/lib/sites/store";
import {
	STEP_MODULE_REQUIREMENT,
	escapeHtml,
	zonedParts,
	type AutomateContext,
	type AutomateStep,
} from "./definition";
import { runAiStep } from "./ai";
import { performGuardedFetch, runCodeStep } from "./code-step";
import { parseAllowedDomains } from "./definition";
import { recordArtifact } from "./store";

type Db = CloudflareEnv["DB"];

export type AutomateOwner = { id: string; name: string; email: string; role?: string | null; timeZone: string | null };

export type ActionRuntime = {
	env: CloudflareEnv;
	flow: { id: string; name: string };
	owner: AutomateOwner;
	/** Flow ids that led to this run, including this flow; the loop guard. */
	chain: string[];
};

export const AUTOMATE_CHAIN_HEADER = "X-OpenAutomate-Chain";

/**
 * Permission enforcement for every step that touches another module
 * (plan phase 4): the module must be enabled AND the flow owner must hold
 * at least `minLevel` in the central access matrix. Two modules carry a
 * native grant that predates the matrix and stays valid alongside it —
 * OpenAccounting's admin-selected user list and OpenWarehouse keeper/manager
 * membership — exactly as their own availability checks treat them.
 */
export async function ownerHasModuleAccess(
	env: CloudflareEnv,
	owner: AutomateOwner,
	moduleId: WorkspaceModuleId,
	minLevel: "read" | "write",
): Promise<boolean> {
	if (await hasModuleAccess(env.DB, owner, moduleId, minLevel)) return true;
	if (moduleId === "accounting") return hasAccountingAccess(env.DB, owner).catch(() => false);
	if (moduleId === "warehouse") {
		const access = await warehouseAccess(env.DB, owner).catch(() => "reader" as const);
		if (access === "keeper" || access === "manager" || access === "admin") return true;
		if (minLevel === "read") {
			// A plain "reader" is every signed-in user in the warehouse access
			// model; only an explicit member row counts as a native grant.
			const member = await env.DB
				.prepare("SELECT user_id FROM ep_warehouse_members WHERE user_id = ? LIMIT 1")
				.bind(owner.id)
				.first<{ user_id: string }>()
				.catch(() => null);
			return Boolean(member);
		}
		return false;
	}
	return false;
}

async function requireModule(env: CloudflareEnv, moduleId: WorkspaceModuleId, owner: AutomateOwner, minLevel: "read" | "write" = "write"): Promise<Db> {
	if (!(await isWorkspaceModuleEnabled(env.DB, moduleId))) throw new Error(`The ${moduleId} module is disabled`);
	if (!(await ownerHasModuleAccess(env, owner, moduleId, minLevel))) {
		throw new Error(`Flow owner lacks ${minLevel} access to ${moduleId}`);
	}
	return env.DB;
}

/** The owner's actual matrix level, for services that take an accessLevel. */
async function ownerAccessLevel(env: CloudflareEnv, owner: AutomateOwner, moduleId: WorkspaceModuleId) {
	const level = await getUserModuleAccess(env.DB, owner, moduleId);
	return level === "none" ? undefined : level;
}

async function findUserByEmail(db: Db, email: string): Promise<{ id: string; name: string; email: string } | null> {
	const row = await db
		.prepare(`SELECT id, name, email FROM users WHERE lower(email) = lower(?) AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1`)
		.bind(email.trim())
		.first<{ id: string; name: string; email: string }>()
		.catch(() => null);
	return row ?? null;
}

export async function loadOwner(db: Db, userId: string): Promise<AutomateOwner | null> {
	const row = await db
		.prepare(`SELECT id, name, email, role, time_zone, disabled, deleted_at FROM users WHERE id = ? LIMIT 1`)
		.bind(userId)
		.first<{ id: string; name: string; email: string; role: string | null; time_zone: string | null; disabled: number | boolean; deleted_at: unknown }>()
		.catch(() => null);
	if (!row || row.disabled || row.deleted_at) return null;
	return { id: row.id, name: row.name, email: row.email, role: row.role, timeZone: row.time_zone };
}

/* -------------------------------------------------------------------- mail */

/** The owner's mailbox to send from: the named one, the trigger's, else their first personal mailbox. */
async function resolveMailbox(
	db: Db,
	ownerId: string,
	preferredId: string | undefined,
): Promise<{ id: string; address: string }> {
	const row = preferredId
		? await db
				.prepare(
					`SELECT m.id, m.local_part, d.hostname FROM mailboxes m JOIN domains d ON d.id = m.domain_id
					 WHERE m.id = ? AND m.user_id = ? AND m.disabled IS NOT TRUE LIMIT 1`,
				)
				.bind(preferredId, ownerId)
				.first<{ id: string; local_part: string; hostname: string }>()
		: await db
				.prepare(
					`SELECT m.id, m.local_part, d.hostname FROM mailboxes m JOIN domains d ON d.id = m.domain_id
					 WHERE m.user_id = ? AND m.disabled IS NOT TRUE ORDER BY m.type ASC, m.created_at ASC LIMIT 1`,
				)
				.bind(ownerId)
				.first<{ id: string; local_part: string; hostname: string }>();
	if (!row) throw new Error("No mailbox to send from");
	return { id: row.id, address: `${row.local_part}@${row.hostname}` };
}

async function sendMailAction(runtime: ActionRuntime, params: Record<string, string>, context: AutomateContext) {
	const db = await requireModule(runtime.env, "mail", runtime.owner);
	const triggerMailbox = typeof context.trigger.mailboxId === "string" ? context.trigger.mailboxId : undefined;
	const mailbox = await resolveMailbox(db, runtime.owner.id, params.mailboxId?.trim() || triggerMailbox);
	const bodyText = params.body ?? "";
	const html = bodyText
		.split(/\n{2,}/)
		.map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
		.join("");
	const sent = await sendEmail(runtime.env, {
		userId: runtime.owner.id,
		from: mailbox.address,
		to: params.to,
		subject: (params.subject ?? "").slice(0, 998),
		text: bodyText,
		html,
		mailboxId: mailbox.id,
		automatic: true,
		headers: { [AUTOMATE_CHAIN_HEADER]: runtime.chain.join(",") },
	});
	await createAuditLog(runtime.env, {
		actorUserId: runtime.owner.id,
		mailboxId: mailbox.id,
		messageId: sent.messageId,
		action: "automate.send_mail",
		metadata: { flowId: runtime.flow.id, flowName: runtime.flow.name, to: params.to },
	}).catch(() => undefined);
	return { messageId: sent.messageId, to: params.to };
}

async function moveMailAction(runtime: ActionRuntime, params: Record<string, string>, context: AutomateContext) {
	const db = await requireModule(runtime.env, "mail", runtime.owner);
	const messageId = params.messageId?.trim() || (typeof context.trigger.messageId === "string" ? context.trigger.messageId : "");
	if (!messageId) throw new Error("No message to move (the trigger carried no messageId)");
	// Only mail in a mailbox the owner owns may be moved by their flow.
	const message = await db
		.prepare(
			`SELECT m.id, m.mailbox_id, m.thread_id FROM messages m JOIN mailboxes mb ON mb.id = m.mailbox_id
			 WHERE m.id = ? AND mb.user_id = ? LIMIT 1`,
		)
		.bind(messageId, runtime.owner.id)
		.first<{ id: string; mailbox_id: string; thread_id: string | null }>();
	if (!message) throw new Error("Message not found in your mailboxes");

	const destination = params.destination?.trim();
	if (destination && ["archived", "trash", "spam", "received"].includes(destination)) {
		await db.prepare(`UPDATE messages SET status = ? WHERE id = ?`).bind(destination, messageId).run();
	}
	if (params.markRead === "1") await db.prepare(`UPDATE messages SET read = 1 WHERE id = ?`).bind(messageId).run();
	if (params.star === "1") await db.prepare(`UPDATE messages SET starred = 1 WHERE id = ?`).bind(messageId).run();

	let labelApplied: string | null = null;
	const labelName = params.labelName?.trim();
	if (labelName) {
		let label = await db
			.prepare(`SELECT id FROM folders WHERE mailbox_id = ? AND lower(name) = lower(?) LIMIT 1`)
			.bind(message.mailbox_id, labelName)
			.first<{ id: string }>();
		if (!label) {
			const labelId = newId("fld");
			await db
				.prepare(`INSERT INTO folders (id, user_id, mailbox_id, name, color, created_at) VALUES (?, ?, ?, ?, '#2563eb', ?)`)
				.bind(labelId, runtime.owner.id, message.mailbox_id, labelName.slice(0, 100), Math.floor(Date.now() / 1000))
				.run();
			label = { id: labelId };
		}
		await applyFolderLabel(getDb(runtime.env), message.mailbox_id, message.thread_id || messageId, label.id);
		labelApplied = labelName;
	}
	return { messageId, destination: destination || null, label: labelApplied };
}

/* ------------------------------------------------------------------- tasks */

async function createTaskAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "tasks", runtime.owner);
	await db.prepare(
		`CREATE TABLE IF NOT EXISTS ep_tasks (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, list_name TEXT NOT NULL DEFAULT 'My Tasks', title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', due_date TEXT, completed INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0, subtasks TEXT, source_url TEXT, assignee_id TEXT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL)`,
	).run().catch(() => undefined); // the migration owns this table; this only covers unmigrated installs
	const listName = params.listName?.trim().slice(0, 80) || "My Tasks";
	let dueDate: string | null = null;
	const dueInDays = Number(params.dueInDays);
	if (params.dueInDays && Number.isFinite(dueInDays)) {
		const due = new Date(Date.now() + Math.trunc(dueInDays) * 86_400_000);
		dueDate = zonedParts(due, runtime.owner.timeZone ?? undefined).dateKey;
	}
	const taskId = newId("task");
	const now = Date.now();
	await db
		.prepare(
			`INSERT INTO ep_tasks (id, user_id, list_name, title, notes, due_date, completed, starred, subtasks, source_url, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, 0, 0, NULL, '/automate', ?, ?)`,
		)
		.bind(taskId, runtime.owner.id, listName, (params.title ?? "").slice(0, 300), (params.notes ?? "").slice(0, 4_000), dueDate, now, now)
		.run();
	return { taskId, title: params.title, listName, dueDate };
}

/* ---------------------------------------------------------------- calendar */

async function createEventAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "calendar", runtime.owner);
	const startsAt = params.startsAt?.trim() ? new Date(params.startsAt.trim()) : new Date(Date.now() + 60 * 60_000);
	if (Number.isNaN(startsAt.getTime())) throw new Error("startsAt is not a valid date/time");
	const duration = Math.min(Math.max(Number(params.durationMinutes) || 60, 5), 7 * 24 * 60);
	const endsAt = new Date(startsAt.getTime() + duration * 60_000);
	const attendees = (params.attendees ?? "")
		.split(/[,;\s]+/)
		.map((item) => item.trim())
		.filter((item) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(item))
		.slice(0, 50);
	const eventId = newId("evt");
	const nowSeconds = Math.floor(Date.now() / 1000);
	// calendar_events timestamps are whole seconds in every dialect (see db/schema/kits.ts).
	await db
		.prepare(
			`INSERT INTO calendar_events (id, user_id, title, description, location, attendees, color, repeat, repeat_days, time_zone, starts_at, ends_at, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, '#2563eb', 'none', '[]', ?, ?, ?, ?, ?)`,
		)
		.bind(
			eventId,
			runtime.owner.id,
			(params.title ?? "").slice(0, 300),
			(params.description ?? "").slice(0, 10_000),
			(params.location ?? "").slice(0, 300),
			JSON.stringify(attendees),
			runtime.owner.timeZone,
			Math.floor(startsAt.getTime() / 1000),
			Math.floor(endsAt.getTime() / 1000),
			nowSeconds,
			nowSeconds,
		)
		.run();
	return { eventId, title: params.title, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() };
}

/* ------------------------------------------------------------------- drive */

async function ownFolder(db: Db, ownerId: string, folderId: string): Promise<{ id: string; owner_id: string }> {
	const row = await db
		.prepare(`SELECT id, owner_id, kind FROM drive_items WHERE id = ? AND trashed_at IS NULL LIMIT 1`)
		.bind(folderId)
		.first<{ id: string; owner_id: string; kind: string }>();
	if (!row || row.kind !== "folder") throw new Error("Folder not found");
	if (row.owner_id !== ownerId) {
		const share = await db
			.prepare(`SELECT role FROM drive_shares WHERE item_id = ? AND user_id = ? LIMIT 1`)
			.bind(folderId, ownerId)
			.first<{ role: string }>()
			.catch(() => null);
		if (!share || share.role === "view" || share.role === "comment") throw new Error("Folder not found or not editable");
	}
	return row;
}

async function createDriveFolderAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "drive", runtime.owner);
	const name = normalizeDriveName(params.name);
	if (!name) throw new Error("Enter a folder name");
	let ownerId = runtime.owner.id;
	const parentId = params.parentId?.trim() || null;
	if (parentId) ownerId = (await ownFolder(db, runtime.owner.id, parentId)).owner_id;
	const itemId = newId("drv");
	const nowSeconds = Math.floor(Date.now() / 1000);
	await db
		.prepare(
			`INSERT INTO drive_items (id, owner_id, parent_id, kind, name, size, content_type, revision, created_at, updated_at)
			 VALUES (?, ?, ?, 'folder', ?, 0, 'application/octet-stream', 0, ?, ?)`,
		)
		.bind(itemId, ownerId, parentId, name, nowSeconds, nowSeconds)
		.run();
	await recordArtifact(db, "drive_item", itemId, runtime.flow.id, runtime.chain);
	return { itemId, name };
}

async function createDriveFileAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "drive", runtime.owner);
	const name = normalizeDriveName(params.name);
	if (!name) throw new Error("Enter a file name");
	let ownerId = runtime.owner.id;
	const folderId = params.folderId?.trim() || null;
	if (folderId) ownerId = (await ownFolder(db, runtime.owner.id, folderId)).owner_id;
	const rawBytes = new TextEncoder().encode((params.content ?? "").slice(0, 1_000_000));
	const limit = await getDriveStorageLimit(runtime.env);
	if (limit !== null && (await getDriveStorageUsed(getDb(runtime.env), ownerId)) + rawBytes.byteLength > limit) {
		throw new Error("Not enough Drive storage left for this file");
	}
	const itemId = newId("drv");
	const key = driveObjectKey(ownerId, itemId);
	const contentType = name.toLowerCase().endsWith(".md") ? "text/markdown" : "text/plain";
	const policy = await getDriveEncryptionPolicy(db, { forWrite: true });
	const storedBytes = shouldEncryptDriveForUser(policy, ownerId) ? encryptDriveBytes(rawBytes, runtime.env) : rawBytes;
	await runtime.env.BUCKET.put(key, storedBytes, { httpMetadata: { contentType } });
	const nowSeconds = Math.floor(Date.now() / 1000);
	try {
		await db
			.prepare(
				`INSERT INTO drive_items (id, owner_id, parent_id, kind, name, r2_key, size, content_type, revision, created_at, updated_at)
				 VALUES (?, ?, ?, 'file', ?, ?, ?, ?, 0, ?, ?)`,
			)
			.bind(itemId, ownerId, folderId, name, key, rawBytes.byteLength, contentType, nowSeconds, nowSeconds)
			.run();
	} catch (error) {
		await runtime.env.BUCKET.delete(key).catch(() => undefined);
		throw error;
	}
	await recordArtifact(db, "drive_item", itemId, runtime.flow.id, runtime.chain);
	return { itemId, name, size: rawBytes.byteLength };
}

/* -------------------------------------------------------------------- chat */

async function sendChatAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "chat", runtime.owner);
	const roomId = params.roomId?.trim();
	const room = await db
		.prepare(`SELECT id, kind, name FROM ep_chat_rooms WHERE id = ? LIMIT 1`)
		.bind(roomId)
		.first<{ id: string; kind: string; name: string }>();
	if (!room) throw new Error("Chat room not found");
	if (room.kind !== "space") {
		const member = await db
			.prepare(`SELECT user_id FROM ep_chat_members WHERE room_id = ? AND user_id = ? LIMIT 1`)
			.bind(roomId, runtime.owner.id)
			.first<{ user_id: string }>();
		if (!member) throw new Error("Chat room not found");
	}
	const messageId = newId("cmsg");
	await db
		.prepare(
			`INSERT INTO ep_chat_messages (id, room_id, thread_id, user_id, author_name, body, attachment_url, created_at)
			 VALUES (?, ?, NULL, ?, ?, ?, NULL, ?)`,
		)
		.bind(messageId, roomId, runtime.owner.id, runtime.owner.name || runtime.owner.email, (params.body ?? "").slice(0, 8_000), Date.now())
		.run();
	return { messageId, roomId, roomName: room.name };
}

/* ------------------------------------------------------------------ notify */

async function notifyAction(runtime: ActionRuntime, params: Record<string, string>) {
	let targetId = runtime.owner.id;
	const email = params.userEmail?.trim();
	if (email) {
		const user = await findUserByEmail(runtime.env.DB, email);
		if (!user) throw new Error(`No workspace user with email ${email}`);
		targetId = user.id;
	}
	await sendPushContent(runtime.env, [targetId], {
		title: (params.title ?? runtime.flow.name).slice(0, 120),
		body: (params.body ?? "").slice(0, 500),
		tag: `automate-${runtime.flow.id}`,
		url: "/automate",
	});
	return { notifiedUserId: targetId };
}

/* --------------------------------------------------------------- day brief */

async function dayBriefAction(runtime: ActionRuntime) {
	const db = runtime.env.DB;
	// The brief aggregates personal modules; a section is included only when
	// that module is enabled and the owner still has read access to it, so
	// revoking access also revokes it from scheduled briefs.
	const [mailOn, calendarOn, tasksOn] = await Promise.all([
		isWorkspaceModuleEnabled(db, "mail").catch(() => false),
		isWorkspaceModuleEnabled(db, "calendar").catch(() => false),
		isWorkspaceModuleEnabled(db, "tasks").catch(() => false),
	]);
	const [mailOk, calendarOk, tasksOk] = await Promise.all([
		mailOn ? ownerHasModuleAccess(runtime.env, runtime.owner, "mail", "read") : false,
		calendarOn ? ownerHasModuleAccess(runtime.env, runtime.owner, "calendar", "read") : false,
		tasksOn ? ownerHasModuleAccess(runtime.env, runtime.owner, "tasks", "read") : false,
	]);
	const timeZone = runtime.owner.timeZone ?? undefined;
	const today = zonedParts(new Date(), timeZone);
	const dayStartSeconds = Math.floor(Date.UTC(today.year, today.month - 1, today.day) / 1000) - 14 * 3600;
	const dayEndSeconds = dayStartSeconds + 2 * 86_400;

	const unread = !mailOk ? null : await db
		.prepare(
			`SELECT COUNT(*) AS total FROM messages m JOIN mailboxes mb ON mb.id = m.mailbox_id
			 WHERE mb.user_id = ? AND m.status = 'received' AND m.read = 0`,
		)
		.bind(runtime.owner.id)
		.first<{ total: number }>()
		.catch(() => null);
	const { results: events } = !calendarOk ? { results: [] as { title: string; location: string; starts_at: number }[] } : await db
		.prepare(
			`SELECT title, location, starts_at FROM calendar_events
			 WHERE user_id = ? AND starts_at >= ? AND starts_at < ? ORDER BY starts_at ASC LIMIT 50`,
		)
		.bind(runtime.owner.id, dayStartSeconds, dayEndSeconds)
		.all<{ title: string; location: string; starts_at: number }>()
		.catch(() => ({ results: [] as { title: string; location: string; starts_at: number }[] }));
	const todaysEvents = (events ?? []).filter(
		(event) => zonedParts(new Date(Number(event.starts_at) * 1000), timeZone).dateKey === today.dateKey,
	);
	const { results: tasks } = !tasksOk ? { results: [] as { title: string; due_date: string }[] } : await db
		.prepare(
			`SELECT title, due_date FROM ep_tasks WHERE user_id = ? AND completed = 0 AND due_date IS NOT NULL AND due_date <= ?
			 ORDER BY due_date ASC LIMIT 50`,
		)
		.bind(runtime.owner.id, today.dateKey)
		.all<{ title: string; due_date: string }>()
		.catch(() => ({ results: [] as { title: string; due_date: string }[] }));

	const lines = [
		`Date: ${today.dateKey}`,
		`Unread email: ${Number(unread?.total ?? 0)}`,
		`Events today (${todaysEvents.length}):`,
		...todaysEvents.map((event) => {
			const parts = zonedParts(new Date(Number(event.starts_at) * 1000), timeZone);
			const time = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
			return `- ${time} ${event.title}${event.location ? ` (${event.location})` : ""}`;
		}),
		`Tasks due or overdue (${(tasks ?? []).length}):`,
		...(tasks ?? []).map((task) => `- ${task.title} (due ${task.due_date})`),
	];
	return {
		text: lines.join("\n"),
		unreadCount: Number(unread?.total ?? 0),
		eventCount: todaysEvents.length,
		taskCount: (tasks ?? []).length,
	};
}

function parseJsonObject(raw: string | undefined, label: string): Record<string, unknown> {
	try {
		const parsed = JSON.parse(raw || "{}");
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
		return parsed as Record<string, unknown>;
	} catch {
		throw new Error(`${label} must be a valid JSON object`);
	}
}

async function crmActor(runtime: ActionRuntime) {
	return {
		id: runtime.owner.id,
		email: runtime.owner.email,
		name: runtime.owner.name,
		role: runtime.owner.role,
		accessLevel: await ownerAccessLevel(runtime.env, runtime.owner, "crm"),
	};
}

async function crmCreateActivityAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "crm", runtime.owner, "write");
	// The CRM activity field is `title` (required) + `body`; older flows only
	// carry `summary`, which becomes the title (first line) and body.
	const summary = (params.summary ?? "").trim();
	const title = (params.title ?? "").trim() || summary.split("\n")[0]?.slice(0, 300) || "";
	if (!title) throw new Error("OpenCRM activity needs a title");
	const body = params.body ?? (params.title?.trim() ? summary : summary.split("\n").slice(1).join("\n").trim());
	const activity = await createActivity(db, await crmActor(runtime), {
		entityType: params.entityType,
		entityId: params.entityId,
		kind: params.kind || "note",
		title,
		body,
	});
	return { activityId: activity.id, title: activity.title };
}

async function crmCreateDealAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "crm", runtime.owner, "write");
	const deal = await createEntity(db, await crmActor(runtime), "deals", {
		title: params.title,
		companyId: params.companyId || undefined,
		contactId: params.contactId || undefined,
		stage: params.stage || undefined,
		valueMinor: params.valueMinor ? Number(params.valueMinor) : undefined,
		currency: params.currency || undefined,
		notes: params.notes || undefined,
	}) as { id: string; title: string; stage: string };
	await recordArtifact(db, "crm_deal", deal.id, runtime.flow.id, runtime.chain);
	return { dealId: deal.id, title: deal.title, stage: deal.stage };
}

async function crmCreateTicketAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "crm", runtime.owner, "write");
	const ticket = await createEntity(db, await crmActor(runtime), "tickets", {
		subject: params.subject,
		description: params.description || undefined,
		companyId: params.companyId || undefined,
		contactId: params.contactId || undefined,
		priority: params.priority || undefined,
	}) as { id: string; subject: string; status: string };
	await recordArtifact(db, "crm_ticket", ticket.id, runtime.flow.id, runtime.chain);
	return { ticketId: ticket.id, subject: ticket.subject, status: ticket.status };
}

async function crmUpdateRecordAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "crm", runtime.owner, "write");
	const entity = params.entity as "companies" | "contacts" | "deals" | "tickets";
	if (!["companies", "contacts", "deals", "tickets"].includes(entity)) throw new Error("Unknown CRM record type");
	const fields = parseJsonObject(params.fieldsJson, "fieldsJson");
	const updated = await updateEntity(db, await crmActor(runtime), entity, params.entityId, fields) as {
		id: string; stage?: string; status?: string;
	};
	// Refresh the artifact chain so the stage-change event this update emits
	// cannot re-trigger this flow (or a cycle containing it).
	await recordArtifact(db, entity === "deals" ? "crm_deal" : entity === "tickets" ? "crm_ticket" : "crm_record", updated.id, runtime.flow.id, runtime.chain);
	return { entityId: updated.id, stage: updated.stage ?? "", status: updated.status ?? "" };
}

async function warehouseMovementAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "warehouse", runtime.owner, "write");
	const movement = await recordMovement(
		db,
		{ id: runtime.owner.id, email: runtime.owner.email, name: runtime.owner.name, role: runtime.owner.role },
		{
			itemId: params.itemId,
			warehouseId: params.warehouseId,
			locationId: params.locationId || undefined,
			batch: params.batch || undefined,
			expiryDate: params.expiryDate || undefined,
			kind: params.kind,
			qty: params.qty,
			reason: params.reason || `OpenAutomate: ${runtime.flow.name}`,
		},
	);
	await recordArtifact(db, "warehouse_movement", movement.movementId, runtime.flow.id, runtime.chain);
	if (movement.lowStock) await recordArtifact(db, "warehouse_item", params.itemId, runtime.flow.id, runtime.chain);
	return { movementId: movement.movementId, qtyAfter: movement.qtyAfterMilli, lowStock: movement.lowStock };
}

async function warehouseCreateTransferAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "warehouse", runtime.owner, "write");
	const transfer = await createTransfer(
		db,
		{ id: runtime.owner.id, email: runtime.owner.email, name: runtime.owner.name, role: runtime.owner.role },
		{
			fromWarehouseId: params.fromWarehouseId,
			toWarehouseId: params.toWarehouseId,
			fromLocationId: params.fromLocationId || undefined,
			toLocationId: params.toLocationId || undefined,
			note: params.note || `OpenAutomate: ${runtime.flow.name}`,
			lines: [{ itemId: params.itemId, qty: params.qty, batch: params.batch || undefined }],
		},
	);
	return { transferId: transfer.id, status: transfer.status };
}

async function warehouseFindItemAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "warehouse", runtime.owner, "read");
	const found = await lookupByCode(db, params.code ?? "");
	if (!found) return { found: false, itemId: "", sku: "", itemName: "", totalMilli: 0, text: `No warehouse item matches "${params.code ?? ""}"` };
	const { item, stock } = found;
	const text = `${item.sku} ${item.name}: ${(item.totalMilli / 1000).toString()} ${item.unit} in stock` +
		(stock.length ? ` (${stock.map((row) => `${row.warehouseCode}: ${row.qtyMilli / 1000}`).join(", ")})` : "");
	return { found: true, itemId: item.id, sku: item.sku, itemName: item.name, totalMilli: item.totalMilli, text };
}

async function tablesAddRecordAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "tables", runtime.owner, "write");
	const values = parseJsonObject(params.valuesJson, "valuesJson");
	const record = await createRecord(
		db,
		{ id: runtime.owner.id, email: runtime.owner.email, name: runtime.owner.name },
		params.tableId,
		values,
	);
	await recordArtifact(db, "tables_record", record.id, runtime.flow.id, runtime.chain);
	return { recordId: record.id };
}

async function tablesUpdateRecordAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "tables", runtime.owner, "write");
	const values = parseJsonObject(params.valuesJson, "valuesJson");
	const record = await updateRecord(
		db,
		{ id: runtime.owner.id, email: runtime.owner.email, name: runtime.owner.name },
		params.tableId,
		params.recordId,
		values,
	);
	await recordArtifact(db, "tables_record", record.id, runtime.flow.id, runtime.chain);
	return { recordId: record.id };
}

async function tablesQueryRecordsAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "tables", runtime.owner, "read");
	const limit = Math.min(Math.max(Math.trunc(Number(params.limit)) || 20, 1), 100);
	const result = await listRecords(
		db,
		{ id: runtime.owner.id, email: runtime.owner.email, name: runtime.owner.name },
		params.tableId,
		{ search: params.search || undefined, limit },
	);
	const records = result.records.slice(0, limit).map((record) => ({ id: record.id, values: record.values }));
	const recordsJson = JSON.stringify(records).slice(0, 16_000);
	return { count: records.length, recordsJson, text: recordsJson };
}

async function accountingDraftExpenseAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "accounting", runtime.owner, "write");
	// Through the accounting service, so the real columns
	// (kind/date/description/category/amount_minor/partner_name), the
	// expenses-scope switch and validation all apply. There is no currency
	// column on transactions; the accounting settings currency governs.
	const amountMinor = Math.round(Number(params.amountMinor ?? 0));
	if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new Error("Expense amount must be a positive amount in minor units");
	const transaction = await saveTransaction(
		db,
		{ id: runtime.owner.id, email: runtime.owner.email, name: runtime.owner.name, role: runtime.owner.role },
		{
			kind: "expense",
			date: params.date?.trim() || new Date().toISOString().slice(0, 10),
			description: (params.description || runtime.flow.name).slice(0, 300),
			category: (params.category || "automate").slice(0, 80),
			amountMinor,
			partnerName: params.partnerName || "",
			attachmentDriveId: "",
		},
	);
	return { transactionId: transaction.id, amountMinor: transaction.amountMinor };
}

async function accountingCreateDraftInvoiceAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "accounting", runtime.owner, "write");
	const quantity = Number(params.quantity || "1");
	if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("Quantity must be positive");
	const unitPriceMinor = Math.round(Number(params.amountMinor ?? 0));
	if (!Number.isInteger(unitPriceMinor) || unitPriceMinor < 0) throw new Error("Unit price must be a non-negative amount in minor units");
	// Draft only: issuing/paying/sending stay user actions with no flow path.
	const invoice = await createInvoiceDraft(
		db,
		{ id: runtime.owner.id, email: runtime.owner.email, name: runtime.owner.name, role: runtime.owner.role },
		{
			direction: params.direction === "received" ? "received" : "issued",
			partner: { name: params.partnerName },
			items: [{
				description: params.itemDescription,
				quantityMilli: Math.round(quantity * 1000),
				unit: "ks",
				unitPriceMinor,
				vatRateBps: params.vatRateBps ? Math.round(Number(params.vatRateBps)) : 0,
			}],
			note: params.note || `OpenAutomate: ${runtime.flow.name}`,
		},
		"assistant",
	);
	await recordArtifact(db, "accounting_invoice", invoice.id, runtime.flow.id, runtime.chain);
	return { invoiceId: invoice.id, status: invoice.status, totalMinor: invoice.totalMinor };
}

async function dashboardsReportAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "dashboards", runtime.owner, "read");
	const exported = await exportDashboardData(
		db,
		{ id: runtime.owner.id, email: runtime.owner.email, name: runtime.owner.name, role: runtime.owner.role ?? "user" },
		params.dashboardId,
	);
	const text = dashboardReportText(exported.dashboard.name, exported.widgets, exported.data).slice(0, 16_000);
	return { dashboardName: exported.dashboard.name, text };
}

async function sitePublishAction(runtime: ActionRuntime, params: Record<string, string>) {
	const db = await requireModule(runtime.env, "sites", runtime.owner, "write");
	const site = await getSiteById(db, params.siteId);
	const role = site ? await getSiteRole(db, site, runtime.owner.id) : null;
	if (!site || (role !== "owner" && role !== "editor")) throw new Error("Site not found or not editable by flow owner");
	const version = await publishSite(db, site, runtime.owner.id);
	return { versionNo: version.versionNo, publicPath: `/s/${site.slug}` };
}

/**
 * External HTTP step, hardened to the same bar as the App Script ow.fetch:
 * HTTPS on port 443 only, no credentials in the URL, private/loopback/
 * link-local/metadata hosts blocked literally AND after DNS resolution
 * (rebinding), redirects re-validated hop by hop, and hard caps on time,
 * request size and response size. The one difference from ow.fetch is the
 * domain allowlist: an http_request step names its exact URL in the flow
 * definition the owner approved, so the SSRF guard is the boundary.
 */
export const HTTP_STEP_TIMEOUT_MS = 15_000;
export const HTTP_STEP_MAX_RESPONSE_BYTES = 256 * 1024;
export const HTTP_STEP_MAX_REQUEST_BYTES = 64 * 1024;

async function httpRequestAction(runtime: ActionRuntime, params: Record<string, string>) {
	const method = (params.method || "GET").toUpperCase();
	if (!["GET", "POST", "PATCH"].includes(method)) throw new Error("Unsupported HTTP method");
	const headers: Record<string, string> = { "User-Agent": "OpenWorkspace-Automate/1.0" };
	if (params.headersJson?.trim()) {
		const parsed = parseJsonObject(params.headersJson, "headersJson");
		for (const [key, value] of Object.entries(parsed).slice(0, 20)) {
			if (typeof value === "string") headers[key] = value.slice(0, 2_000);
		}
	}
	const body = method === "GET" ? undefined : params.body || undefined;
	if (body !== undefined && new TextEncoder().encode(body).byteLength > HTTP_STEP_MAX_REQUEST_BYTES) {
		throw new Error(`HTTP request body is larger than ${HTTP_STEP_MAX_REQUEST_BYTES} bytes`);
	}
	const result = await performGuardedFetch(
		{ url: (params.url || "").trim(), method, headers, body },
		{
			// No allowlist (see above); every other SSRF rule still applies.
			domains: null,
			timeoutMs: HTTP_STEP_TIMEOUT_MS,
			maxResponseBytes: HTTP_STEP_MAX_RESPONSE_BYTES,
			maxRequestBytes: HTTP_STEP_MAX_REQUEST_BYTES,
			label: "HTTP request",
		},
	);
	const text = result.text.slice(0, 64 * 1024);
	let json: unknown = null;
	try {
		json = JSON.parse(text);
	} catch {
		json = null;
	}
	await createAuditLog(runtime.env, {
		actorUserId: runtime.owner.id,
		action: "automate.http_request",
		metadata: { flowId: runtime.flow.id, flowName: runtime.flow.name, method, host: safeHost(params.url), status: result.status },
	}).catch(() => undefined);
	return { status: result.status, ok: result.ok, text, json };
}

function safeHost(rawUrl: string | undefined): string {
	try {
		return new URL(rawUrl ?? "").hostname;
	} catch {
		return "";
	}
}

/* --------------------------------------------------------------- executor */

export function createStepExecutor(runtime: ActionRuntime) {
	return async (step: AutomateStep, params: Record<string, string>, context: AutomateContext): Promise<Record<string, unknown>> => {
		// Central enforcement (plan phase 4): every step that touches another
		// module re-checks module-enabled + owner access before it runs, so a
		// grant revoked after the flow was created stops the flow, and a new
		// step type cannot forget the check. The per-action requireModule
		// calls stay as defence in depth.
		const requirement = STEP_MODULE_REQUIREMENT[step.type];
		if (requirement) {
			await requireModule(runtime.env, requirement.moduleId as WorkspaceModuleId, runtime.owner, requirement.level);
		}
		switch (step.type) {
			case "ai":
				return runAiStep(runtime.env, {
					mode: params.mode ?? "summarize",
					input: params.input ?? "",
					instructions: params.instructions,
					categories: params.categories,
				});
			case "set_variable":
				return { value: params.value ?? "" };
			case "code": {
				// App Script runs as the flow owner in the sandbox (see
				// code-step.ts for the honest isolation limits). params.code
				// and allowedDomains arrive un-rendered from the engine.
				const output = await runCodeStep({
					code: params.code ?? "",
					allowedDomains: params.allowedDomains,
					timeoutSeconds: params.timeoutSeconds,
					variables: context.variables,
					trigger: context.trigger,
					steps: context.steps,
					flow: runtime.flow,
					owner: { id: runtime.owner.id, email: runtime.owner.email, name: runtime.owner.name },
				});
				await createAuditLog(runtime.env, {
					actorUserId: runtime.owner.id,
					action: "automate.code",
					metadata: {
						flowId: runtime.flow.id,
						flowName: runtime.flow.name,
						allowedDomains: parseAllowedDomains(params.allowedDomains).domains,
						logLines: output.log.length,
					},
				}).catch(() => undefined);
				return { text: output.text, result: output.result, log: output.log, variables: output.variables };
			}
			case "day_brief":
				return dayBriefAction(runtime);
			case "send_mail":
				return sendMailAction(runtime, params, context);
			case "create_task":
				return createTaskAction(runtime, params);
			case "create_event":
				return createEventAction(runtime, params);
			case "create_drive_file":
				return createDriveFileAction(runtime, params);
			case "create_drive_folder":
				return createDriveFolderAction(runtime, params);
			case "send_chat":
				return sendChatAction(runtime, params);
			case "notify":
				return notifyAction(runtime, params);
			case "move_mail":
				return moveMailAction(runtime, params, context);
			case "crm_create_activity":
				return crmCreateActivityAction(runtime, params);
			case "crm_create_deal":
				return crmCreateDealAction(runtime, params);
			case "crm_create_ticket":
				return crmCreateTicketAction(runtime, params);
			case "crm_update_record":
				return crmUpdateRecordAction(runtime, params);
			case "warehouse_movement":
				return warehouseMovementAction(runtime, params);
			case "warehouse_create_transfer":
				return warehouseCreateTransferAction(runtime, params);
			case "warehouse_find_item":
				return warehouseFindItemAction(runtime, params);
			case "tables_add_record":
				return tablesAddRecordAction(runtime, params);
			case "tables_update_record":
				return tablesUpdateRecordAction(runtime, params);
			case "tables_query_records":
				return tablesQueryRecordsAction(runtime, params);
			case "accounting_draft_expense":
				return accountingDraftExpenseAction(runtime, params);
			case "accounting_create_draft_invoice":
				return accountingCreateDraftInvoiceAction(runtime, params);
			case "dashboards_report":
				return dashboardsReportAction(runtime, params);
			case "site_publish":
				return sitePublishAction(runtime, params);
			case "http_request":
				return httpRequestAction(runtime, params);
			default:
				throw new Error(`Step type "${step.type}" cannot be executed directly`);
		}
	};
}
