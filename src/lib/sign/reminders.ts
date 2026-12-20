/*
 * OpenSign scheduler sweep (registered in src/lib/scheduled/jobs.ts):
 * expires overdue requests, sends automatic reminders to signers whose turn
 * it is, retries finalisation for fully-signed requests whose Drive save
 * failed, and prunes rate-limit attempts. Runs only while the module is on.
 * Nothing here may import next/server — the self-hosted scheduler is a plain
 * Node bundle.
 */

import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { activeSignerIds, reminderDue, type SignMode } from "./core";
import { expireSignRequestIfDue, finalizeSignRequest, getSignOwner, inviteSignSigner } from "./service";
import { ensureSignTables, listPendingSignRequests, listSignSigners, pruneSignAttempts } from "./store";

export async function runSignSweep(env: CloudflareEnv, now = new Date()): Promise<void> {
	if (!(await isWorkspaceModuleEnabled(env.DB, "sign"))) return;
	await ensureSignTables(env.DB);
	const nowMs = now.getTime();
	const pending = await listPendingSignRequests(env.DB, 200);
	for (const request of pending) {
		try {
			const fresh = await expireSignRequestIfDue(env, request, nowMs);
			if (fresh.status !== "pending") continue;
			const signers = await listSignSigners(env.DB, fresh.id);
			if (signers.length && signers.every((signer) => signer.status === "signed")) {
				await finalizeSignRequest(env, fresh, await getSignOwner(env, fresh.owner_id));
				continue;
			}
			const active = activeSignerIds(
				signers.map((signer) => ({ id: signer.id, sortOrder: signer.sort_order, status: signer.status })),
				fresh.mode as SignMode,
			);
			const owner = await getSignOwner(env, fresh.owner_id);
			for (const signer of signers) {
				const due = reminderDue(
					{
						requestStatus: fresh.status,
						signerStatus: signer.status,
						active: active.includes(signer.id),
						invitedAt: signer.invited_at,
						lastRemindedAt: signer.last_reminded_at,
						reminderCount: signer.reminder_count,
						reminderDays: fresh.reminder_days,
						expiresAt: fresh.expires_at,
					},
					nowMs,
				);
				if (due) await inviteSignSigner(env, fresh, signer, owner, "reminder", nowMs);
			}
		} catch (error) {
			console.error("OpenSign sweep failed for a request", { requestId: request.id, error });
		}
	}
	await pruneSignAttempts(env.DB, nowMs - 86_400_000);
}
