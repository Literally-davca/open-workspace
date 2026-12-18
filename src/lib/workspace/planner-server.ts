import { schemaDialect } from "@/db/dialect";
import { ensureOnce } from "@/lib/ensure-once";
import { newId } from "@/lib/ids";
import { mailTaskSourceUrl, mailTaskTitle, mailThreadKey } from "./planner-utils";

/**
 * Server half of the Planner: table creation plus the flagged-mail task sync.
 *
 * Planner fields live in side tables (ep_task_planner and friends) instead of
 * new ep_tasks columns, so every statement is CREATE TABLE IF NOT EXISTS and
 * stays valid on SQLite, Postgres and MySQL alike — the lazy creation here and
 * the bundled migrations (0127 / 0051) can both run, in any order, without an
 * ALTER TABLE colliding with a column the other path already added.
 */

export const PLANNER_TABLE_DDL: string[] = [
	`CREATE TABLE IF NOT EXISTS ep_task_plans (
		id VARCHAR(191) PRIMARY KEY,
		name VARCHAR(120) NOT NULL,
		color VARCHAR(32) NOT NULL DEFAULT 'blue',
		icon VARCHAR(32) NOT NULL DEFAULT 'board',
		owner_id VARCHAR(191) NOT NULL,
		created_at BIGINT NOT NULL,
		updated_at BIGINT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS ep_task_plan_members (
		plan_id VARCHAR(191) NOT NULL,
		user_id VARCHAR(191) NOT NULL,
		role VARCHAR(16) NOT NULL DEFAULT 'member',
		added_at BIGINT NOT NULL,
		PRIMARY KEY (plan_id, user_id)
	)`,
	`CREATE TABLE IF NOT EXISTS ep_task_buckets (
		id VARCHAR(191) PRIMARY KEY,
		plan_id VARCHAR(191) NOT NULL,
		name VARCHAR(80) NOT NULL,
		position BIGINT NOT NULL DEFAULT 0,
		created_at BIGINT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS ep_task_labels (
		id VARCHAR(191) PRIMARY KEY,
		plan_id VARCHAR(191) NOT NULL,
		name VARCHAR(60) NOT NULL,
		color VARCHAR(32) NOT NULL DEFAULT 'blue',
		created_at BIGINT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS ep_task_planner (
		task_id VARCHAR(191) PRIMARY KEY,
		plan_id VARCHAR(191),
		bucket_id VARCHAR(191),
		priority VARCHAR(16) NOT NULL DEFAULT 'normal',
		label_ids TEXT,
		position BIGINT NOT NULL DEFAULT 0,
		mail_thread_key VARCHAR(255),
		mail_message_id VARCHAR(191),
		updated_at BIGINT NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS ep_task_my_day (
		user_id VARCHAR(191) NOT NULL,
		task_id VARCHAR(191) NOT NULL,
		day VARCHAR(10) NOT NULL,
		created_at BIGINT NOT NULL,
		PRIMARY KEY (user_id, task_id)
	)`,
	`CREATE TABLE IF NOT EXISTS ep_task_mail_links (
		user_id VARCHAR(191) NOT NULL,
		thread_key VARCHAR(255) NOT NULL,
		task_id VARCHAR(191) NOT NULL,
		message_id VARCHAR(191) NOT NULL,
		created_at BIGINT NOT NULL,
		PRIMARY KEY (user_id, thread_key)
	)`,
];

const PLANNER_INDEX_DDL: string[] = [
	`CREATE INDEX ep_task_plan_members_user_idx ON ep_task_plan_members (user_id)`,
	`CREATE INDEX ep_task_buckets_plan_idx ON ep_task_buckets (plan_id, position)`,
	`CREATE INDEX ep_task_labels_plan_idx ON ep_task_labels (plan_id)`,
	`CREATE INDEX ep_task_planner_plan_idx ON ep_task_planner (plan_id, bucket_id, position)`,
	`CREATE INDEX ep_task_mail_links_task_idx ON ep_task_mail_links (task_id)`,
];

export async function ensurePlannerTables(db: D1Database): Promise<void> {
	// 12 DDL statements; once per process is enough (see ensure-once.ts).
	await ensureOnce(db, "ep_task_planner_tables", async () => {
		for (const ddl of PLANNER_TABLE_DDL) {
			await db.prepare(ddl).run();
		}
		// Indexes are an optimisation, not correctness: creating one that already
		// exists errors on MySQL (no IF NOT EXISTS there), which is ignored.
		for (const ddl of PLANNER_INDEX_DDL) {
			await db.prepare(ddl).run().catch(() => undefined);
		}
	});
}

/** Classic OpenTasks tables plus the planner side tables. */
export async function ensureTaskTables(db: D1Database): Promise<void> {
	await ensureOnce(db, "ep_tasks_tables", () => createTaskTables(db));
}

async function createTaskTables(db: D1Database): Promise<void> {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_tasks (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				list_name TEXT NOT NULL DEFAULT 'My Tasks',
				title TEXT NOT NULL,
				notes TEXT NOT NULL DEFAULT '',
				due_date TEXT,
				completed INTEGER NOT NULL DEFAULT 0,
				starred INTEGER NOT NULL DEFAULT 0,
				subtasks TEXT,
				source_url TEXT,
				assignee_id TEXT,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
	// Lists live in their own table so an empty list survives a reload; tasks
	// still carry list_name, so lists that only exist on tasks keep working.
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_task_lists (
				id VARCHAR(64) PRIMARY KEY,
				user_id VARCHAR(191) NOT NULL,
				name VARCHAR(80) NOT NULL,
				created_at BIGINT NOT NULL,
				UNIQUE (user_id, name)
			)`,
		)
		.run();
	// Safe additive migrations for existing installations (same pattern as
	// ep_keep_notes): adding a column that already exists errors, which is
	// expected and ignored. `subtasks` is nullable JSON text without a
	// default so the DDL stays valid on SQLite, Postgres and MySQL alike.
	for (const ddl of [
		`ALTER TABLE ep_tasks ADD COLUMN starred INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE ep_tasks ADD COLUMN subtasks TEXT`,
		// Who the task is assigned to (a workspace user id); null = unassigned.
		// No FK, like the rest of ep_tasks: a deleted account just stops matching.
		`ALTER TABLE ep_tasks ADD COLUMN assignee_id TEXT`,
	]) {
		await db.prepare(ddl).run().catch(() => undefined);
	}
	await ensurePlannerTables(db);
}

export type PlannerRow = {
	task_id: string;
	plan_id: string | null;
	bucket_id: string | null;
	priority: string | null;
	label_ids: string | null;
	position: number | null;
	mail_thread_key: string | null;
	mail_message_id: string | null;
};

/** Insert-or-update the planner side row for a task (portable: no ON CONFLICT). */
export async function upsertPlannerRow(
	db: D1Database,
	taskId: string,
	fields: {
		planId: string | null;
		bucketId: string | null;
		priority: string;
		labelIds: string[];
		position: number;
		mailThreadKey?: string | null;
		mailMessageId?: string | null;
	},
): Promise<void> {
	const now = Date.now();
	const existing = await db
		.prepare(`SELECT task_id, mail_thread_key, mail_message_id FROM ep_task_planner WHERE task_id = ? LIMIT 1`)
		.bind(taskId)
		.first<{ task_id: string; mail_thread_key: string | null; mail_message_id: string | null }>();
	const mailThreadKeyValue = fields.mailThreadKey !== undefined ? fields.mailThreadKey : (existing?.mail_thread_key ?? null);
	const mailMessageId = fields.mailMessageId !== undefined ? fields.mailMessageId : (existing?.mail_message_id ?? null);
	if (existing) {
		await db
			.prepare(
				`UPDATE ep_task_planner SET plan_id = ?, bucket_id = ?, priority = ?, label_ids = ?, position = ?,
				 mail_thread_key = ?, mail_message_id = ?, updated_at = ? WHERE task_id = ?`,
			)
			.bind(
				fields.planId,
				fields.bucketId,
				fields.priority,
				JSON.stringify(fields.labelIds),
				fields.position,
				mailThreadKeyValue,
				mailMessageId,
				now,
				taskId,
			)
			.run();
	} else {
		await db
			.prepare(
				`INSERT INTO ep_task_planner (task_id, plan_id, bucket_id, priority, label_ids, position, mail_thread_key, mail_message_id, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				taskId,
				fields.planId,
				fields.bucketId,
				fields.priority,
				JSON.stringify(fields.labelIds),
				fields.position,
				mailThreadKeyValue,
				mailMessageId,
				now,
			)
			.run();
	}
}

export type MailTaskMessage = {
	id: string;
	subject: string | null;
	threadId: string | null;
	fromAddr?: string | null;
};

/** Title used when a flagged mail has no subject (the API localizes via i18n). */
export const MAIL_TASK_FALLBACK_TITLE = "Flagged email";

/**
 * Creates (or reuses) the task for a flagged mail thread. Idempotent: the
 * (user_id, thread_key) primary key of ep_task_mail_links is the guard, so
 * flagging the same thread again — or two requests racing — yields one task.
 * A link whose task was deleted is re-pointed at a fresh task.
 */
export async function createTaskFromMail(
	db: D1Database,
	userId: string,
	message: MailTaskMessage,
	fallbackTitle: string = MAIL_TASK_FALLBACK_TITLE,
): Promise<{ taskId: string; created: boolean }> {
	await ensureTaskTables(db);
	const threadKey = mailThreadKey(message.threadId, message.id);

	const existingLink = await db
		.prepare(`SELECT task_id FROM ep_task_mail_links WHERE user_id = ? AND thread_key = ? LIMIT 1`)
		.bind(userId, threadKey)
		.first<{ task_id: string }>();
	if (existingLink) {
		const task = await db
			.prepare(`SELECT id FROM ep_tasks WHERE id = ? LIMIT 1`)
			.bind(existingLink.task_id)
			.first<{ id: string }>();
		if (task) return { taskId: task.id, created: false };
		// The task is gone; drop the stale link and fall through to recreate.
		await db
			.prepare(`DELETE FROM ep_task_mail_links WHERE user_id = ? AND thread_key = ?`)
			.bind(userId, threadKey)
			.run();
	}

	const taskId = newId("tsk");
	const now = Date.now();
	const title = mailTaskTitle(message.subject, fallbackTitle);
	const notes = message.fromAddr ? message.fromAddr.slice(0, 500) : "";
	await db
		.prepare(
			`INSERT INTO ep_tasks (id, user_id, list_name, title, notes, due_date, completed, starred, subtasks, source_url, assignee_id, created_at, updated_at)
			 VALUES (?, ?, 'My Tasks', ?, ?, NULL, 0, 1, '[]', ?, NULL, ?, ?)`,
		)
		.bind(taskId, userId, title, notes, mailTaskSourceUrl(message.id), now, now)
		.run();
	await upsertPlannerRow(db, taskId, {
		planId: null,
		bucketId: null,
		priority: "normal",
		labelIds: [],
		position: 0,
		mailThreadKey: threadKey,
		mailMessageId: message.id,
	});
	try {
		await db
			.prepare(
				`INSERT INTO ep_task_mail_links (user_id, thread_key, task_id, message_id, created_at) VALUES (?, ?, ?, ?, ?)`,
			)
			.bind(userId, threadKey, taskId, message.id, now)
			.run();
	} catch {
		// Lost a race against a concurrent flag of the same thread: keep the
		// winner's task and remove the duplicate we just made.
		const winner = await db
			.prepare(`SELECT task_id FROM ep_task_mail_links WHERE user_id = ? AND thread_key = ? LIMIT 1`)
			.bind(userId, threadKey)
			.first<{ task_id: string }>();
		await db.prepare(`DELETE FROM ep_task_planner WHERE task_id = ?`).bind(taskId).run().catch(() => undefined);
		await db.prepare(`DELETE FROM ep_tasks WHERE id = ?`).bind(taskId).run().catch(() => undefined);
		if (winner) return { taskId: winner.task_id, created: false };
		throw new Error("Could not link the flagged mail to a task");
	}
	return { taskId, created: true };
}

/** Upper bound of tasks one bulk flag action may create, so a select-all star stays cheap. */
export const MAX_MAIL_TASKS_PER_FLAG = 200;

/**
 * Flag hook: after messages were starred, make sure each thread has a task.
 * Access was already checked by the caller (the message action service), so
 * this only reads subject/thread of the ids it is handed. Best-effort: the
 * caller ignores failures, a missing task must never fail the star itself.
 */
export async function createTasksFromStarredMessages(
	db: D1Database,
	userId: string,
	messageIds: readonly string[],
): Promise<{ created: number; reused: number }> {
	const ids = [...new Set(messageIds)].slice(0, MAX_MAIL_TASKS_PER_FLAG);
	if (ids.length === 0) return { created: 0, reused: 0 };
	await ensureTaskTables(db);

	let created = 0;
	let reused = 0;
	const seenThreads = new Set<string>();
	for (let start = 0; start < ids.length; start += 90) {
		const chunk = ids.slice(start, start + 90);
		const placeholders = chunk.map(() => "?").join(", ");
		const { results } = await db
			.prepare(`SELECT id, subject, thread_id, from_addr FROM messages WHERE id IN (${placeholders})`)
			.bind(...chunk)
			.all<{ id: string; subject: string | null; thread_id: string | null; from_addr: string | null }>();
		for (const row of results ?? []) {
			const key = mailThreadKey(row.thread_id, row.id);
			if (seenThreads.has(key)) {
				reused += 1;
				continue;
			}
			seenThreads.add(key);
			const result = await createTaskFromMail(db, userId, {
				id: row.id,
				subject: row.subject,
				threadId: row.thread_id,
				fromAddr: row.from_addr,
			});
			if (result.created) created += 1;
			else reused += 1;
		}
	}
	return { created, reused };
}

/**
 * Completing a flagged-mail task takes the flag off the thread again (every
 * message of the thread, not just the one that was flagged). Returns whether
 * the task was linked to a mail at all. Best-effort for the caller.
 */
export async function unstarMailForCompletedTask(db: D1Database, taskId: string): Promise<boolean> {
	await ensurePlannerTables(db);
	const link = await db
		.prepare(`SELECT thread_key, message_id FROM ep_task_mail_links WHERE task_id = ? LIMIT 1`)
		.bind(taskId)
		.first<{ thread_key: string; message_id: string }>()
		.catch(() => null);
	if (!link) return false;
	// Postgres booleans reject integer 0; SQLite/MySQL store them as integers.
	const unstarred = schemaDialect() === "postgres" ? false : 0;
	if (link.thread_key.startsWith("thread:")) {
		const threadId = link.thread_key.slice("thread:".length);
		await db
			.prepare(`UPDATE messages SET starred = ? WHERE thread_id = ? OR id = ?`)
			.bind(unstarred, threadId, link.message_id)
			.run();
	} else {
		await db.prepare(`UPDATE messages SET starred = ? WHERE id = ?`).bind(unstarred, link.message_id).run();
	}
	return true;
}
