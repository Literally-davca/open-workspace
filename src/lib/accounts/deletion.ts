import { and, eq, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { getDb } from "@/db";
import { domains, sessions, users } from "@/db/schema";
import { EXTERNAL_ZONE_ID } from "@/lib/domains/external";
import { canManageUsers, isPrimaryAdmin } from "@/lib/auth/admin";
import type { SessionUser } from "@/lib/auth/types";
import { emitAccountEvent } from "@/lib/apps/registers";
import { recordAudit } from "@/lib/audit/audit-log";
import { getAccountSeatError } from "@/lib/licenses/seats";
import { avatarKeyFor } from "@/app/api/profile/avatar/utils";
import { getAccountPurgeCutoff, getAccountPurgeDate } from "./deletion-utils";
import {
	cancelPendingAccountMerges,
	completePendingAccountMerge,
	deleteAccountEpData,
	executeAccountMerge,
	getPendingAccountMerge,
	scheduleAccountMerge,
	type AccountMergeReport,
} from "./merge";
import type { DeleteAccountsInput, DeleteAccountsResult, PurgeAccountResult } from "./deletion-types";

export { listPendingAccountMerges } from "./merge";

const CHUNK = 50;

function chunks<T>(items: T[], size = CHUNK): T[][] {
	const out: T[][] = [];
	for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
	return out;
}

/**
 * Active admins that would remain if `removingIds` went away. The primary admin can never be
 * removed, so this is a second lock: no delete, merge or demotion may leave the installation
 * without an enabled admin, even if the primary-admin flag and the roles ever disagree.
 */
export async function countRemainingActiveAdmins(env: CloudflareEnv, removingIds: string[]): Promise<number> {
	const admins = await getDb(env)
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.role, "admin"), eq(users.disabled, false), isNull(users.deletedAt)));
	return admins.filter((admin) => !removingIds.includes(admin.id)).length;
}

/**
 * Soft-deletes accounts: they are disabled, signed out and stamped with `deletedAt`. They can be
 * restored for 30 days; after that the scheduled purge removes them with all their data. With
 * `transferToId` the account's data is merged into that account when the window ends (or when an
 * admin completes the deletion immediately) — restoring inside the window cancels the merge, so
 * nothing has moved yet.
 */
export async function deleteAccounts(env: CloudflareEnv, actor: SessionUser, input: DeleteAccountsInput): Promise<DeleteAccountsResult> {
	if (!canManageUsers(actor)) return { ok: false, status: 403, error: "You do not have permission to manage users" };
	const ids = [...new Set(input.ids)];
	if (!ids.length) return { ok: false, status: 400, error: "Select at least one account" };
	const db = getDb(env);
	const targets: (typeof users.$inferSelect)[] = [];
	for (const group of chunks(ids)) targets.push(...(await db.select().from(users).where(inArray(users.id, group))));
	if (targets.length !== ids.length) return { ok: false, status: 404, error: "Account not found" };
	for (const target of targets) {
		if (target.id === actor.id) return { ok: false, status: 400, error: "You cannot delete your own account" };
		if (target.isPrimaryAdmin) return { ok: false, status: 403, error: "The primary admin cannot be deleted" };
		if (!isPrimaryAdmin(actor) && target.role === "admin") return { ok: false, status: 403, error: "Only the primary admin can manage admin accounts" };
		if (target.deletedAt) return { ok: false, status: 409, error: `${target.email} is already deleted` };
	}
	if (targets.some((target) => target.role === "admin") && (await countRemainingActiveAdmins(env, ids)) < 1) {
		return { ok: false, status: 403, error: "The last active admin cannot be deleted" };
	}
	const transferToId = input.transferToId || null;
	let recipient: typeof users.$inferSelect | null = null;
	if (transferToId) {
		[recipient] = await db.select().from(users).where(eq(users.id, transferToId)).limit(1);
		if (!recipient || recipient.disabled || recipient.deletedAt || ids.includes(recipient.id)) {
			return { ok: false, status: 400, error: "Choose an active account to transfer data to" };
		}
		if (!isPrimaryAdmin(actor) && recipient.role === "admin" && recipient.id !== actor.id) {
			return { ok: false, status: 403, error: "Only the primary admin can transfer data to an admin account" };
		}
	}
	const now = new Date();
	for (const group of chunks(ids)) {
		await db.update(users).set({ deletedAt: now, disabled: true }).where(inArray(users.id, group));
		await db.delete(sessions).where(inArray(sessions.userId, group));
	}
	for (const target of targets) {
		if (recipient) await scheduleAccountMerge(env, target.id, recipient.id, actor.id);
		await recordAudit(env, {
			actorUserId: actor.id,
			targetUserId: target.id,
			action: recipient ? "admin.account_merge_scheduled" : "admin.account_deleted",
			metadata: {
				email: target.email,
				role: target.role,
				purgeAfter: getAccountPurgeDate(now).toISOString(),
				...(recipient ? { mergeTargetEmail: recipient.email } : {}),
			},
		});
	}
	return { ok: true, deleted: ids.length, mergeScheduled: !!recipient };
}

export async function restoreAccount(env: CloudflareEnv, actor: SessionUser, id: string): Promise<DeleteAccountsResult> {
	if (!canManageUsers(actor)) return { ok: false, status: 403, error: "You do not have permission to manage users" };
	const db = getDb(env);
	const [target] = await db.select().from(users).where(eq(users.id, id)).limit(1);
	if (!target) return { ok: false, status: 404, error: "Account not found" };
	if (!target.deletedAt) return { ok: false, status: 409, error: "Account is not deleted" };
	if (!isPrimaryAdmin(actor) && target.role === "admin") return { ok: false, status: 403, error: "Only the primary admin can manage admin accounts" };
	const seatError = await getAccountSeatError(env);
	if (seatError) return { ok: false, status: 403, error: seatError };
	const mergesCancelled = await cancelPendingAccountMerges(env, id);
	await db.update(users).set({ deletedAt: null, disabled: false }).where(eq(users.id, id));
	await recordAudit(env, {
		actorUserId: actor.id,
		targetUserId: id,
		action: "admin.account_restored",
		metadata: { email: target.email, mergeCancelled: mergesCancelled > 0 },
	});
	return { ok: true, deleted: 0 };
}

function reportTotals(report: AccountMergeReport): { moved: number; skipped: number } {
	const sum = (values: Record<string, number>) => Object.values(values).reduce((total, value) => total + value, 0);
	return { moved: sum(report.moved), skipped: sum(report.skipped) };
}

/**
 * Permanently removes one soft-deleted account with its data. A pending merge runs first, while
 * the source rows still exist; if its target is gone or itself deleted, the merge is skipped and
 * noted in the audit log instead of blocking the purge forever.
 */
async function purgeAccount(env: CloudflareEnv, account: typeof users.$inferSelect, actorId: string | null, immediate: boolean): Promise<AccountMergeReport | null> {
	const db = getDb(env);
	let report: AccountMergeReport | null = null;
	const pending = await getPendingAccountMerge(env, account.id);
	if (pending) {
		const [target] = await db.select().from(users).where(eq(users.id, pending.targetUserId)).limit(1);
		if (target && !target.deletedAt && !target.disabled) {
			report = await executeAccountMerge(env, { id: account.id, name: account.name, email: account.email }, { id: target.id, email: target.email });
			await completePendingAccountMerge(env, pending.id, report);
			const totals = reportTotals(report);
			await recordAudit(env, {
				actorUserId: actorId,
				targetUserId: account.id,
				action: "admin.account_merge_completed",
				metadata: {
					email: account.email,
					mergeTargetEmail: target.email,
					movedRows: totals.moved,
					skippedRows: totals.skipped,
					renamed: report.renamed.length,
					notes: report.notes.length,
					immediate,
				},
			});
		} else {
			await recordAudit(env, {
				actorUserId: actorId,
				targetUserId: account.id,
				action: "admin.account_merge_skipped",
				metadata: { email: account.email, reason: target ? "target account is deleted or disabled" : "target account no longer exists", immediate },
			});
		}
	}
	// Each app cleans up what only it owns, before the rows it looks them up by go away. A failure is recorded and
	// never stops the purge: the account must stay deletable whatever one app does.
	await emitAccountEvent(env, "user.deleted", { userId: account.id });
	await deleteAccountEpData(env, account.id);
	await env.BUCKET.delete(account.avatarKey ?? avatarKeyFor(account.id));
	// The placeholder domain of an outside address (gmail.com) is shared: deleting its creator must not take
	// everyone else's accounts along.
	const [primary] = await db.select({ id: users.id }).from(users).where(eq(users.isPrimaryAdmin, true)).limit(1);
	if (primary) await db.update(domains).set({ userId: primary.id }).where(and(eq(domains.userId, account.id), eq(domains.zoneId, EXTERNAL_ZONE_ID)));
	await db.delete(users).where(eq(users.id, account.id));
	await recordAudit(env, {
		actorUserId: actorId,
		action: "admin.account_purged",
		metadata: { email: account.email, role: account.role, immediate, merged: !!report },
	});
	return report;
}

/**
 * Completes a pending deletion (and its merge, if any) right away instead of waiting out the
 * 30 days. The admin must type the account's e-mail or name, so a stray click cannot do this.
 */
export async function purgeAccountNow(env: CloudflareEnv, actor: SessionUser, id: string, confirmation: string): Promise<PurgeAccountResult> {
	if (!canManageUsers(actor)) return { ok: false, status: 403, error: "You do not have permission to manage users" };
	const db = getDb(env);
	const [target] = await db.select().from(users).where(eq(users.id, id)).limit(1);
	if (!target) return { ok: false, status: 404, error: "Account not found" };
	if (target.id === actor.id) return { ok: false, status: 400, error: "You cannot delete your own account" };
	if (target.isPrimaryAdmin) return { ok: false, status: 403, error: "The primary admin cannot be deleted" };
	if (!isPrimaryAdmin(actor) && target.role === "admin") return { ok: false, status: 403, error: "Only the primary admin can manage admin accounts" };
	if (!target.deletedAt) return { ok: false, status: 409, error: "Delete the account first; permanent removal completes a pending deletion" };
	const typed = confirmation.trim().toLowerCase();
	if (!typed || (typed !== target.email.toLowerCase() && typed !== target.name.trim().toLowerCase())) {
		return { ok: false, status: 400, error: "Type the account's email or name to confirm permanent deletion" };
	}
	await db.delete(sessions).where(eq(sessions.userId, id));
	const report = await purgeAccount(env, target, actor.id, true);
	return { ok: true, report };
}

/** Removes accounts whose restore window has ended, with their data. Runs from the daily scheduled handler. */
export async function runAccountRetention(env: CloudflareEnv, now = new Date()): Promise<number> {
	const db = getDb(env);
	const expired = await db.select().from(users).where(and(isNotNull(users.deletedAt), lte(users.deletedAt, getAccountPurgeCutoff(now)))).limit(20);
	let removed = 0;
	for (const account of expired) {
		try {
			await purgeAccount(env, account, null, false);
			removed += 1;
		} catch (error) {
			console.error("Account purge failed", { userId: account.id, error });
		}
	}
	return removed;
}
