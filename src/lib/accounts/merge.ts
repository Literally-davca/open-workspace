import { isMissingTableError } from "@/lib/database-errors";
import { newId } from "@/lib/ids";
import { transferCalendarData, transferDriveData } from "./app-cleanup";

/**
 * Account merge ("hand this account's data to that account") in the same regime as deletion:
 * scheduling a merge only soft-deletes the source account. The data move runs when the restore
 * window ends — or immediately, when an admin explicitly completes it — so restoring the source
 * account inside the window also cancels the merge and nothing has moved yet.
 *
 * The move itself is plain ownership updates, category by category. A category whose table is
 * missing (app off, migration pending) or that fails is named in the report and never stops the
 * rest: the source account must stay deletable whatever one app does. Conflicts are resolved by
 * renaming (task lists, booking slugs) or skipping the duplicate (contacts, memberships, stars),
 * always counted in the report.
 *
 * Deliberately not merged: sign-in credentials (password, passkeys, MFA, sessions, API keys,
 * app passwords), the OIDC identity, agent conversations and AI memories (encrypted per user).
 * Those die with the source account at purge.
 */

export type AccountMergeReport = {
	/** Rows handed to the target account, by category. */
	moved: Record<string, number>;
	/** Source rows dropped because the target already had an equivalent one, by category. */
	skipped: Record<string, number>;
	/** Names that had to change to avoid a clash on the target account. */
	renamed: string[];
	/** Categories that could not run (missing table, failure) and other operator notes. */
	notes: string[];
};

export type PendingAccountMerge = {
	id: string;
	sourceUserId: string;
	targetUserId: string;
	createdBy: string | null;
	createdAt: number;
};

const TABLE_DDL = `CREATE TABLE IF NOT EXISTS ep_account_merges (id VARCHAR(191) PRIMARY KEY, source_user_id VARCHAR(191) NOT NULL, target_user_id VARCHAR(191) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'pending', report_json TEXT, created_by VARCHAR(191), created_at BIGINT NOT NULL, completed_at BIGINT)`;

/** The bundled migrations create the table; this keeps a database that has not run them yet working. */
export async function ensureAccountMergesTable(env: CloudflareEnv): Promise<void> {
	await env.DB.prepare(TABLE_DDL).run();
	for (const index of [
		"CREATE INDEX ep_account_merges_source_idx ON ep_account_merges (source_user_id, status)",
		"CREATE INDEX ep_account_merges_target_idx ON ep_account_merges (target_user_id, status)",
	]) {
		try {
			await env.DB.prepare(index).run();
		} catch {
			// Already there (the migration or an earlier call created it); MySQL has no IF NOT EXISTS for indexes.
		}
	}
}

async function run(env: CloudflareEnv, sql: string, binds: unknown[] = []): Promise<number> {
	const result = await env.DB.prepare(sql).bind(...binds).run();
	return result.meta?.changes ?? 0;
}

async function count(env: CloudflareEnv, sql: string, binds: unknown[] = []): Promise<number> {
	const row = await env.DB.prepare(sql).bind(...binds).first<{ n: number }>();
	return Number(row?.n ?? 0);
}

export async function scheduleAccountMerge(env: CloudflareEnv, sourceUserId: string, targetUserId: string, createdBy: string): Promise<string> {
	await ensureAccountMergesTable(env);
	const id = newId("mrg");
	await run(env, "INSERT INTO ep_account_merges (id, source_user_id, target_user_id, status, created_by, created_at) VALUES (?, ?, ?, 'pending', ?, ?)", [
		id,
		sourceUserId,
		targetUserId,
		createdBy,
		Date.now(),
	]);
	return id;
}

/** Restoring an account cancels its pending merge. Returns how many merges were cancelled. */
export async function cancelPendingAccountMerges(env: CloudflareEnv, sourceUserId: string): Promise<number> {
	try {
		await ensureAccountMergesTable(env);
		return await run(env, "UPDATE ep_account_merges SET status = 'cancelled', completed_at = ? WHERE source_user_id = ? AND status = 'pending'", [Date.now(), sourceUserId]);
	} catch (error) {
		console.error("Cancelling pending account merge failed", { sourceUserId, error });
		return 0;
	}
}

export async function getPendingAccountMerge(env: CloudflareEnv, sourceUserId: string): Promise<PendingAccountMerge | null> {
	try {
		await ensureAccountMergesTable(env);
		const row = await env.DB
			.prepare("SELECT id, source_user_id, target_user_id, created_by, created_at FROM ep_account_merges WHERE source_user_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1")
			.bind(sourceUserId)
			.first<{ id: string; source_user_id: string; target_user_id: string; created_by: string | null; created_at: number }>();
		return row ? { id: row.id, sourceUserId: row.source_user_id, targetUserId: row.target_user_id, createdBy: row.created_by, createdAt: Number(row.created_at) } : null;
	} catch (error) {
		console.error("Reading pending account merge failed", { sourceUserId, error });
		return null;
	}
}

/** Pending merges by source account, for the admin account list. */
export async function listPendingAccountMerges(env: CloudflareEnv): Promise<Map<string, { targetUserId: string; targetEmail: string }>> {
	const out = new Map<string, { targetUserId: string; targetEmail: string }>();
	try {
		await ensureAccountMergesTable(env);
		const { results } = await env.DB
			.prepare(
				"SELECT m.source_user_id AS source_id, m.target_user_id AS target_id, u.email AS target_email FROM ep_account_merges m JOIN users u ON u.id = m.target_user_id WHERE m.status = 'pending'",
			)
			.all<{ source_id: string; target_id: string; target_email: string }>();
		for (const row of results ?? []) out.set(row.source_id, { targetUserId: row.target_id, targetEmail: row.target_email });
	} catch (error) {
		console.error("Listing pending account merges failed", { error });
	}
	return out;
}

type MergeContext = {
	env: CloudflareEnv;
	sourceId: string;
	sourceName: string;
	sourceEmail: string;
	targetId: string;
	targetEmail: string;
	report: AccountMergeReport;
};

/** Runs one category; a missing table or a failure becomes a report note, never an abort. */
async function category(ctx: MergeContext, name: string, move: () => Promise<void>): Promise<void> {
	try {
		await move();
	} catch (error) {
		ctx.report.notes.push(isMissingTableError(error) ? `${name}: table missing, skipped` : `${name}: failed (${error instanceof Error ? error.message : "unknown error"})`);
		console.error("Account merge category failed", { category: name, sourceId: ctx.sourceId, error });
	}
}

/** Plain ownership hand-over: UPDATE table SET column = target WHERE column = source. */
function reassign(ctx: MergeContext, name: string, table: string, column: string): Promise<void> {
	return category(ctx, name, async () => {
		ctx.report.moved[name] = await run(ctx.env, `UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`, [ctx.targetId, ctx.sourceId]);
	});
}

/**
 * Membership-style rows with a (scope, user) primary key: source rows the target already has are
 * dropped (counted as skipped), the rest change owner.
 */
function reassignMembership(ctx: MergeContext, name: string, table: string, scopeColumn: string, userColumn = "user_id"): Promise<void> {
	return category(ctx, name, async () => {
		ctx.report.skipped[name] = await run(
			ctx.env,
			`DELETE FROM ${table} WHERE ${userColumn} = ? AND ${scopeColumn} IN (SELECT ${scopeColumn} FROM ${table} WHERE ${userColumn} = ?)`,
			[ctx.sourceId, ctx.targetId],
		);
		ctx.report.moved[name] = await run(ctx.env, `UPDATE ${table} SET ${userColumn} = ? WHERE ${userColumn} = ?`, [ctx.targetId, ctx.sourceId]);
	});
}

/** Per-user settings rows (user_id is the key): they move only when the target has none of its own. */
function reassignSettings(ctx: MergeContext, name: string, table: string): Promise<void> {
	return category(ctx, name, async () => {
		const targetHas = await count(ctx.env, `SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`, [ctx.targetId]);
		if (targetHas) {
			ctx.report.skipped[name] = await run(ctx.env, `DELETE FROM ${table} WHERE user_id = ?`, [ctx.sourceId]);
			ctx.report.moved[name] = 0;
		} else {
			ctx.report.moved[name] = await run(ctx.env, `UPDATE ${table} SET user_id = ? WHERE user_id = ?`, [ctx.targetId, ctx.sourceId]);
		}
	});
}

async function mergeDrive(ctx: MergeContext): Promise<void> {
	await category(ctx, "driveItems", async () => {
		const items = await count(ctx.env, "SELECT COUNT(*) AS n FROM drive_items WHERE owner_id = ?", [ctx.sourceId]);
		await transferDriveData(ctx.env, ctx.sourceId, ctx.sourceName, ctx.targetId);
		ctx.report.moved.driveItems = items;
	});
	await reassignMembership(ctx, "driveShares", "drive_shares", "item_id");
	// Share links follow the files; left on the source account they would be
	// cascade-deleted at purge (owner FK) and every public link would break.
	await reassign(ctx, "driveShareLinks", "ep_drive_share_links", "owner_id");
	await reassignMembership(ctx, "driveStars", "ep_drive_stars", "item_id");
	await reassign(ctx, "driveLabels", "ep_drive_labels", "owner_id");
	await reassign(ctx, "driveComments", "ep_drive_comments", "user_id");
	await reassign(ctx, "driveSuggestions", "ep_drive_suggestions", "user_id");
	await category(ctx, "sharedDrives", async () => {
		ctx.report.moved.sharedDrives = await run(ctx.env, "UPDATE ep_shared_drives SET created_by = ? WHERE created_by = ?", [ctx.targetId, ctx.sourceId]);
	});
	await reassignMembership(ctx, "sharedDriveMembers", "ep_shared_drive_members", "drive_id");
}

async function mergeMail(ctx: MergeContext): Promise<void> {
	// Mailboxes change owner and the mail inside follows them; aliases, folders and labels hang
	// off the mailbox. The source addresses keep receiving mail, now into the target account.
	// Domains first: a mailbox merged onto the target must not die with a source-owned domain
	// when the source account is purged (mailboxes cascade from domains).
	await reassign(ctx, "domains", "domains", "user_id");
	await reassign(ctx, "mailboxes", "mailboxes", "user_id");
	await reassign(ctx, "messages", "messages", "user_id");
	await reassign(ctx, "folders", "folders", "user_id");
	await reassign(ctx, "followUps", "follow_ups", "user_id");
	await reassign(ctx, "conversationNotes", "conversation_notes", "author_user_id");
	await reassign(ctx, "emailTemplates", "email_templates", "user_id");
	await reassign(ctx, "mailTemplates", "ep_mail_templates", "user_id");
	await reassign(ctx, "routingRules", "routing_rules", "user_id");
	await reassignMembership(ctx, "mailboxAccess", "mailbox_access", "mailbox_id");
	await category(ctx, "contacts", async () => {
		ctx.report.skipped.contacts = await run(
			ctx.env,
			"DELETE FROM contacts WHERE user_id = ? AND email IN (SELECT email FROM contacts WHERE user_id = ?)",
			[ctx.sourceId, ctx.targetId],
		);
		ctx.report.moved.contacts = await run(ctx.env, "UPDATE contacts SET user_id = ? WHERE user_id = ?", [ctx.targetId, ctx.sourceId]);
	});
	await category(ctx, "mailGroupMembers", async () => {
		ctx.report.skipped.mailGroupMembers = await run(
			ctx.env,
			"DELETE FROM ep_mail_group_members WHERE target_address = ? AND group_id IN (SELECT group_id FROM ep_mail_group_members WHERE target_address = ?)",
			[ctx.sourceEmail, ctx.targetEmail],
		);
		ctx.report.moved.mailGroupMembers = await run(ctx.env, "UPDATE ep_mail_group_members SET target_address = ? WHERE target_address = ?", [ctx.targetEmail, ctx.sourceEmail]);
	});
	await category(ctx, "threadAssignments", async () => {
		ctx.report.moved.threadAssignments = await run(ctx.env, "UPDATE ep_thread_assignments SET assignee_user_id = ? WHERE assignee_user_id = ?", [ctx.targetId, ctx.sourceId]);
	});
}

async function mergeCalendar(ctx: MergeContext): Promise<void> {
	await category(ctx, "calendarEvents", async () => {
		const events = await count(ctx.env, "SELECT COUNT(*) AS n FROM calendar_events WHERE user_id = ?", [ctx.sourceId]);
		await transferCalendarData(ctx.env, ctx.sourceId, ctx.targetId);
		ctx.report.moved.calendarEvents = events;
	});
	await reassign(ctx, "teamCalendars", "ep_team_calendars", "owner_id");
	await reassignMembership(ctx, "teamCalendarMembers", "ep_team_calendar_members", "calendar_id");
	await category(ctx, "bookingEvents", async () => {
		// Booking slugs are unique per user: rename the source ones that clash on the target.
		const { results } = await ctx.env.DB
			.prepare("SELECT id, slug FROM booking_events WHERE user_id = ? AND slug <> '' AND slug IN (SELECT slug FROM booking_events WHERE user_id = ?)")
			.bind(ctx.sourceId, ctx.targetId)
			.all<{ id: string; slug: string }>();
		for (const row of results ?? []) {
			// "-merged" itself may be taken on the target (or by an earlier
			// rename in this loop); keep suffixing until the slug is free,
			// otherwise the ownership update below fails on the unique index
			// and the whole category is lost.
			let renamed = "";
			for (let attempt = 1; ; attempt += 1) {
				const suffix = attempt === 1 ? "-merged" : `-merged-${attempt}`;
				renamed = `${row.slug.slice(0, 120 - suffix.length)}${suffix}`;
				const taken = await count(ctx.env, "SELECT COUNT(*) AS n FROM booking_events WHERE user_id IN (?, ?) AND slug = ? AND id <> ?", [ctx.targetId, ctx.sourceId, renamed, row.id]);
				if (!taken) break;
			}
			await run(ctx.env, "UPDATE booking_events SET slug = ? WHERE id = ?", [renamed, row.id]);
			ctx.report.renamed.push(`booking slug ${row.slug} -> ${renamed}`);
		}
		ctx.report.moved.bookingEvents = await run(ctx.env, "UPDATE booking_events SET user_id = ? WHERE user_id = ?", [ctx.targetId, ctx.sourceId]);
	});
}

async function mergeTasks(ctx: MergeContext): Promise<void> {
	await category(ctx, "taskLists", async () => {
		// List names are unique per user; a clashing source list is renamed and its tasks follow.
		const { results } = await ctx.env.DB
			.prepare("SELECT id, name FROM ep_task_lists WHERE user_id = ? AND name IN (SELECT name FROM ep_task_lists WHERE user_id = ?)")
			.bind(ctx.sourceId, ctx.targetId)
			.all<{ id: string; name: string }>();
		for (const row of results ?? []) {
			// The "(from …)" name may itself clash on the target; suffix until free.
			let renamed = "";
			for (let attempt = 1; ; attempt += 1) {
				const suffix = attempt === 1 ? ` (from ${ctx.sourceName})` : ` (from ${ctx.sourceName}) ${attempt}`;
				renamed = `${row.name.slice(0, Math.max(0, 80 - suffix.length))}${suffix}`.slice(0, 80);
				const taken = await count(ctx.env, "SELECT COUNT(*) AS n FROM ep_task_lists WHERE user_id IN (?, ?) AND name = ? AND id <> ?", [ctx.targetId, ctx.sourceId, renamed, row.id]);
				if (!taken) break;
			}
			await run(ctx.env, "UPDATE ep_tasks SET list_name = ? WHERE user_id = ? AND list_name = ?", [renamed, ctx.sourceId, row.name]);
			await run(ctx.env, "UPDATE ep_task_lists SET name = ? WHERE id = ?", [renamed, row.id]);
			ctx.report.renamed.push(`task list ${row.name} -> ${renamed}`);
		}
		ctx.report.moved.taskLists = await run(ctx.env, "UPDATE ep_task_lists SET user_id = ? WHERE user_id = ?", [ctx.targetId, ctx.sourceId]);
	});
	await reassign(ctx, "tasks", "ep_tasks", "user_id");
	await reassign(ctx, "taskPlans", "ep_task_plans", "owner_id");
	await reassignMembership(ctx, "taskPlanMembers", "ep_task_plan_members", "plan_id");
	await reassignMembership(ctx, "taskMyDay", "ep_task_my_day", "task_id");
	await reassignMembership(ctx, "taskMailLinks", "ep_task_mail_links", "thread_key");
}

async function mergeWorkspace(ctx: MergeContext): Promise<void> {
	await reassign(ctx, "notes", "ep_keep_notes", "user_id");
	await reassign(ctx, "forms", "ep_forms", "owner_id");
	await reassign(ctx, "templates", "ep_workspace_templates", "owner_id");
	await reassign(ctx, "automateFlows", "ep_automate_flows", "owner_id");
	await reassignMembership(ctx, "automateFlowShares", "ep_automate_flow_shares", "flow_id");
	await category(ctx, "chatRooms", async () => {
		ctx.report.moved.chatRooms = await run(ctx.env, "UPDATE ep_chat_rooms SET created_by = ? WHERE created_by = ?", [ctx.targetId, ctx.sourceId]);
	});
	await reassignMembership(ctx, "chatMembers", "ep_chat_members", "room_id");
	await reassign(ctx, "chatMessages", "ep_chat_messages", "user_id");
	await category(ctx, "chatReactions", async () => {
		// The primary key is (message, user, emoji), so a reaction both
		// accounts made cannot move: move row by row and drop the clashes.
		const { results } = await ctx.env.DB
			.prepare("SELECT message_id, emoji FROM ep_chat_reactions WHERE user_id = ?")
			.bind(ctx.sourceId)
			.all<{ message_id: string; emoji: string }>();
		let moved = 0;
		for (const row of results ?? []) {
			try {
				moved += await run(ctx.env, "UPDATE ep_chat_reactions SET user_id = ? WHERE user_id = ? AND message_id = ? AND emoji = ?", [ctx.targetId, ctx.sourceId, row.message_id, row.emoji]);
			} catch {
				await run(ctx.env, "DELETE FROM ep_chat_reactions WHERE user_id = ? AND message_id = ? AND emoji = ?", [ctx.sourceId, row.message_id, row.emoji]);
				ctx.report.skipped.chatReactions = (ctx.report.skipped.chatReactions ?? 0) + 1;
			}
		}
		ctx.report.moved.chatReactions = moved;
	});
	await reassignSettings(ctx, "mailPreferences", "ep_mail_preferences");
	await reassignSettings(ctx, "composePreferences", "user_compose_preferences");
	await reassignSettings(ctx, "themePreferences", "ep_user_theme_preferences");
	await reassignSettings(ctx, "assistantPreferences", "ep_ai_assistant_preferences");
	await reassignSettings(ctx, "quota", "ep_user_quotas");
}

/**
 * Moves the source account's data to the target account and returns the report. The caller
 * purges the source account afterwards; whatever was not moved (credentials, AI data) goes
 * with it.
 */
export async function executeAccountMerge(
	env: CloudflareEnv,
	source: { id: string; name: string; email: string },
	target: { id: string; email: string },
): Promise<AccountMergeReport> {
	const ctx: MergeContext = {
		env,
		sourceId: source.id,
		sourceName: source.name || source.email,
		sourceEmail: source.email,
		targetId: target.id,
		targetEmail: target.email,
		report: { moved: {}, skipped: {}, renamed: [], notes: [] },
	};
	await mergeDrive(ctx);
	await mergeMail(ctx);
	await mergeCalendar(ctx);
	await mergeTasks(ctx);
	await mergeWorkspace(ctx);
	ctx.report.notes.push("Not merged: sign-in credentials, sessions, API keys, OIDC identity, agent conversations and AI memories.");
	return ctx.report;
}

/** Marks a pending merge completed and stores its report on the row. */
export async function completePendingAccountMerge(env: CloudflareEnv, mergeId: string, report: AccountMergeReport): Promise<void> {
	try {
		await run(env, "UPDATE ep_account_merges SET status = 'completed', report_json = ?, completed_at = ? WHERE id = ?", [JSON.stringify(report), Date.now(), mergeId]);
	} catch (error) {
		console.error("Recording completed account merge failed", { mergeId, error });
	}
}

/**
 * Removes the per-user rows in ep_* tables that have no foreign key to cascade from. Runs at
 * purge, after any merge: whatever still belongs to the source account (AI memories, RAG data,
 * OIDC identity, skipped duplicates, settings the target already had) is deleted with it, so
 * "delete account with all data" does not leave orphaned rows behind.
 */
const EP_USER_ROWS: [table: string, column: string][] = [
	["ep_keep_notes", "user_id"],
	["ep_tasks", "user_id"],
	["ep_task_lists", "user_id"],
	["ep_task_my_day", "user_id"],
	["ep_task_mail_links", "user_id"],
	["ep_task_plans", "owner_id"],
	["ep_task_plan_members", "user_id"],
	["ep_forms", "owner_id"],
	["ep_workspace_templates", "owner_id"],
	["ep_automate_flows", "owner_id"],
	["ep_automate_flow_shares", "user_id"],
	["ep_automate_runs", "owner_id"],
	["ep_chat_members", "user_id"],
	["ep_chat_messages", "user_id"],
	["ep_chat_reactions", "user_id"],
	["ep_drive_stars", "user_id"],
	["ep_drive_labels", "owner_id"],
	["ep_drive_share_links", "owner_id"],
	["ep_drive_version_user_settings", "user_id"],
	["ep_drive_comments", "user_id"],
	["ep_drive_suggestions", "user_id"],
	["ep_drive_activity", "user_id"],
	["ep_shared_drive_members", "user_id"],
	["ep_team_calendars", "owner_id"],
	["ep_team_calendar_members", "user_id"],
	["ep_mail_templates", "user_id"],
	["ep_mail_preferences", "user_id"],
	["ep_user_theme_preferences", "user_id"],
	["ep_user_quotas", "user_id"],
	["ep_ai_memories", "user_id"],
	["ep_ai_assistant_preferences", "user_id"],
	["ep_ai_memory_consents", "user_id"],
	["ep_ai_memory_audit", "user_id"],
	["ep_ai_memory_extraction_state", "user_id"],
	["ep_ai_memory_extraction_seen", "user_id"],
	["ep_rag_consents", "user_id"],
	["ep_rag_sources", "user_id"],
	["ep_rag_documents", "user_id"],
	["ep_rag_chunks", "user_id"],
	["ep_agent_writing_profiles", "user_id"],
	["ep_agent_recipient_rules", "user_id"],
	["ep_agent_choices", "user_id"],
	["ep_agent_choice_audit", "user_id"],
	["ep_oidc_identities", "user_id"],
	["ep_scan_results", "owner_id"],
	["ep_thread_assignments", "assignee_user_id"],
];

export async function deleteAccountEpData(env: CloudflareEnv, userId: string): Promise<void> {
	// Label attachments hang off the label, not the user; remove them before
	// the labels themselves so no orphan rows survive the purge.
	try {
		await run(env, "DELETE FROM ep_drive_label_items WHERE label_id IN (SELECT id FROM ep_drive_labels WHERE owner_id = ?)", [userId]);
	} catch (error) {
		if (!isMissingTableError(error)) console.error("Account purge: label items cleanup failed", { userId, error });
	}
	for (const [table, column] of EP_USER_ROWS) {
		try {
			await run(env, `DELETE FROM ${table} WHERE ${column} = ?`, [userId]);
		} catch (error) {
			if (!isMissingTableError(error)) console.error("Account purge: ep data cleanup failed", { table, userId, error });
		}
	}
}
