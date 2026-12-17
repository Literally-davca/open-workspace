import { eq, inArray } from "drizzle-orm";
import { isUniqueConstraintError } from "@/lib/database-errors";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { domains, mailboxAliases, mailboxes, passwordResetTokens, users } from "@/db/schema";
import { hashPassword, PASSWORDLESS_PASSWORD_HASH } from "@/lib/auth/password";
import { hashSessionToken } from "@/lib/auth/session";
import { recordAudit } from "@/lib/audit/audit-log";
import { getBranding } from "@/lib/branding/service";
import { sendSystemEmail } from "@/lib/email/system-mail";
import { ensureBookingUsername } from "@/lib/booking/username";
import { rollbackEmailRoutingRuleChanges } from "@/lib/cloudflare-api";
import type { CfEmailRoutingRuleChange } from "@/lib/cloudflare-api.types";
import { normalizeRecipientLocalPart } from "@/lib/email/recipient-address";
import { newId } from "@/lib/ids";
import { isReportAddressReserved } from "@/lib/deliverability/report-address";
import { getAccountSeatError } from "@/lib/licenses/seats";
import { ensureMailboxDomainRouting } from "@/lib/mailboxes/domain-addresses";
import type { CreateUserAccountInput } from "./types";
import { accountListItemFromUser, domainOwnerIdsForAdmin, getDomainForAdmin } from "./utils";

type AccountAdminActor = {
	id: string;
	canManageMailboxes: boolean;
	createdByUserId: string | null;
};

/** How long an invite link stays valid; the invited user sets their own password through it. */
export const ACCOUNT_INVITE_DAYS = 7;

/** Shared by dashboard and admin API/MCP account creation. */
export async function createAccountResponse(
	env: CloudflareEnv,
	actor: AccountAdminActor,
	input: CreateUserAccountInput,
	options: { origin?: string; request?: Request } = {},
) {
	const seatError = await getAccountSeatError(env);
	if (seatError) return NextResponse.json({ error: seatError }, { status: 403 });
	const db = getDb(env);
	const adminUserId = actor.id;
	const domainOwnerIds = domainOwnerIdsForAdmin(actor);
	const primaryDomain = await getDomainForAdmin(db, actor, input.domainId);
	if (!primaryDomain) return NextResponse.json({ error: "Domain not found" }, { status: 404 });
	const username = input.username.toLowerCase().trim();
	const email = `${username}@${primaryDomain.hostname}`;
	const requested = [{ domainId: primaryDomain.id, localPart: username }, ...input.aliases];
	const ownedDomains = await db.select().from(domains).where(inArray(domains.userId, domainOwnerIds));
	const byId = new Map(ownedDomains.map((domain) => [domain.id, domain]));
	const seen = new Set<string>();
	for (const [index, address] of requested.entries()) {
		const domain = byId.get(address.domainId);
		if (!domain || (index > 0 && domain.status !== "active")) {
			return NextResponse.json({ error: "Choose an active alias domain owned by this admin account" }, { status: 400 });
		}
		const localPart = normalizeRecipientLocalPart(address.localPart);
		if (!localPart) return NextResponse.json({ error: "Enter a valid address username" }, { status: 400 });
		if (await isReportAddressReserved(env, domain.id, localPart)) {
			return NextResponse.json({ error: "This address is reserved for DMARC reports" }, { status: 409 });
		}
		const key = `${localPart}@${domain.id}`;
		if (seen.has(key)) {
			return NextResponse.json({ error: "Each alias must be distinct from the primary address and other aliases" }, { status: 400 });
		}
		seen.add(key);
	}
	const [registered] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
	if (registered) return NextResponse.json({ error: "Email already registered" }, { status: 409 });
	// A subquery avoids one bound parameter per selected domain.
	const ownedDomainIds = db.select({ id: domains.id }).from(domains).where(inArray(domains.userId, domainOwnerIds));
	const [existingMailboxes, existingAliases] = await Promise.all([
		db.select({ domainId: mailboxes.domainId, localPart: mailboxes.localPart }).from(mailboxes).where(inArray(mailboxes.domainId, ownedDomainIds)),
		db.select({ domainId: mailboxAliases.domainId, localPart: mailboxAliases.localPart }).from(mailboxAliases).where(inArray(mailboxAliases.domainId, ownedDomainIds)),
	]);
	if ([...existingMailboxes, ...existingAliases].some((address) => seen.has(`${normalizeRecipientLocalPart(address.localPart)}@${address.domainId}`))) {
		return NextResponse.json({ error: "An email address is already assigned to a mailbox or alias" }, { status: 409 });
	}

	const userId = newId("usr");
	const mailboxId = newId("mbx");
	const mailbox = { id: mailboxId, userId, domainId: primaryDomain.id, localPart: username, displayName: username, useAllDomains: input.useAllDomains };
	const changes: CfEmailRoutingRuleChange[] = [];
	let inserted = false;
	try {
		const accountInsert = db.insert(users).values({
			id: userId, email,
			// An invited account has no password until the invite link sets one; the sentinel keeps
			// password sign-in impossible in the meantime (see password.ts).
			passwordHash: input.invite ? PASSWORDLESS_PASSWORD_HASH : hashPassword(input.password!),
			name: input.name?.trim() || username,
			resetEmail: input.inviteEmail?.trim().toLowerCase() || null,
			role: input.role, createdByUserId: adminUserId, remoteContentMode: "ask",
		}).returning();
		const mailboxInsert = db.insert(mailboxes).values(mailbox);
		// Seven bound columns per alias — the four fields below plus the
		// created_at, enabled and masked defaults: 14 rows fit D1's 100-parameter limit.
		const aliasInserts = Array.from({ length: Math.ceil(input.aliases.length / 14) }, (_, index) =>
			db.insert(mailboxAliases).values(input.aliases.slice(index * 14, (index + 1) * 14).map((alias) => ({
				id: newId("als"), mailboxId, domainId: alias.domainId, localPart: alias.localPart,
			}))),
		);
		// D1 batches are atomic: aliases and their owner either all exist or none do.
		const [accounts] = await db.batch([accountInsert, mailboxInsert, ...aliasInserts]);
		inserted = true;
		await ensureBookingUsername(env, userId, email);
		await ensureMailboxDomainRouting(env, db, mailbox, changes);
		if (input.quotaBytes !== undefined && input.quotaBytes !== null) {
			await env.DB
				.prepare("CREATE TABLE IF NOT EXISTS ep_user_quotas (user_id TEXT PRIMARY KEY, quota_bytes BIGINT, updated_at BIGINT NOT NULL)")
				.run();
			await env.DB
				.prepare("INSERT INTO ep_user_quotas (user_id, quota_bytes, updated_at) VALUES (?, ?, ?)")
				.bind(userId, input.quotaBytes, Date.now())
				.run();
		}
		let inviteLink: string | null = null;
		let inviteEmailed = false;
		if (input.invite) {
			const token = newId("prt");
			const expiresAt = new Date(Date.now() + ACCOUNT_INVITE_DAYS * 24 * 60 * 60_000);
			await db.insert(passwordResetTokens).values({ id: newId(), userId, tokenHash: await hashSessionToken(token), expiresAt });
			inviteLink = `${options.origin ?? ""}/reset-password?token=${token}`;
			if (input.inviteEmail) {
				const { appName } = await getBranding(env);
				inviteEmailed = await sendSystemEmail(env, {
					to: input.inviteEmail,
					subject: `Your ${appName} account ${email}`,
					text: `An account was created for you: ${email}\n\nSet your password here (valid for ${ACCOUNT_INVITE_DAYS} days):\n${inviteLink}\n`,
				}).catch(() => false);
			}
		}
		await recordAudit(env, {
			actorUserId: actor.id,
			targetUserId: userId,
			action: "admin.account_created",
			metadata: { email, role: input.role, invite: !!input.invite, inviteEmailed, quotaBytes: input.quotaBytes ?? null },
			request: options.request,
		});
		return NextResponse.json(
			{ account: accountListItemFromUser(accounts[0]), ...(inviteLink ? { inviteLink, inviteEmailed, inviteExpiresInDays: ACCOUNT_INVITE_DAYS } : {}) },
			{ status: 201, headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		const cleanup = await Promise.allSettled([
			rollbackEmailRoutingRuleChanges(env, changes),
			...(inserted ? [db.delete(users).where(eq(users.id, userId))] : []),
		]);
		if (cleanup.some((result) => result.status === "rejected")) {
			return NextResponse.json({ error: "Account creation failed and cleanup could not finish. Check the account and Cloudflare routing before retrying." }, { status: 502 });
		}
		if (isUniqueConstraintError(error)) {
			return NextResponse.json({ error: "An email address is already assigned" }, { status: 409 });
		}
		return NextResponse.json({ error: "Failed to create account mailbox routing. Please try again." }, { status: 502 });
	}
}
