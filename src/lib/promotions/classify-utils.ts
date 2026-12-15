import { normalizeEmailAddress } from "@/lib/email/address";
import { getMailHeader, type BulkMailVerdict, type MailHeaders } from "@/lib/email/bulk-mail";

/** Inbox categories. `null` in the database means primary (or not classified yet). */
export type MailCategory = "primary" | "social" | "promotions" | "updates";
export type StoredMailCategory = Exclude<MailCategory, "primary">;

/** `mailboxes`-scoped sender key. MySQL indexes the column as varchar(191), so a longer address is `null`, never truncated. */
const MAX_SENDER_ADDRESS = 191;

/** Lower-cased bare address of a From header value, or null when empty or too long to index. */
export function toSenderAddress(from: string): string | null {
	const address = normalizeEmailAddress(from);
	return address && address.length <= MAX_SENDER_ADDRESS ? address : null;
}

/**
 * Domains whose mail is social-network notifications by construction. Matched on the
 * registrable domain or any subdomain (`notification@facebookmail.com`,
 * `notify@x.com`). Deliberately a short, well-known list: an unknown sender is never
 * guessed into Social from its local part alone.
 */
const SOCIAL_DOMAINS = [
	"facebook.com", "facebookmail.com", "instagram.com", "meta.com",
	"twitter.com", "x.com", "linkedin.com", "youtube.com", "tiktok.com",
	"snapchat.com", "pinterest.com", "reddit.com", "redditmail.com",
	"discord.com", "twitch.tv", "threads.net", "bsky.app", "mastodon.social",
];

function senderDomain(address: string | null): string {
	return address?.split("@")[1] ?? "";
}

export function isSocialSender(from: string): boolean {
	const domain = senderDomain(toSenderAddress(from));
	return SOCIAL_DOMAINS.some((social) => domain === social || domain.endsWith(`.${social}`));
}

/** Local parts that only automated notification systems send from. */
const NOTIFICATION_LOCAL_PART = /^(no-?reply|do-?not-?reply|notifications?|alerts?|updates?|billing|receipts?|orders?|shipping|delivery|statements?|invoices?|objednavky|fakturace|platby|upozorneni|notifikace|doruceni)([._+-].*)?$/;

/**
 * Subject words of transactional mail (confirmations, receipts, bills, deliveries),
 * English and Czech. Matched as whole words so "orderly" or "billingham" do not fire.
 */
const UPDATES_SUBJECT = /\b(receipt|invoice|statement|bill|billing|payment|order|shipped|shipping|delivery|delivered|confirmation|confirmed|booking|reservation|ticket|password reset|security alert|verify|verification|faktura|faktury|objednávka|objednávky|potvrzení|doručení|doručeno|platba|platby|výpis|účtenka|rezervace|vstupenka|ověření|bezpečnostní upozornění)\b/i;

/**
 * Transactional/notification mail ("Updates" in Gmail terms). Conservative: a subject
 * keyword alone is not enough — a person writing "Invoice attached" stays in Primary.
 * It takes an automated sender (notification local part or `Auto-Submitted`) plus a
 * transactional subject; a newsletter from a no-reply address stays Promotions.
 */
export function isUpdatesMail(input: { from: string; subject?: string | null; headers?: MailHeaders; bulk?: boolean }): boolean {
	const address = toSenderAddress(input.from);
	const localPart = address?.split("@")[0] ?? "";
	const notificationSender = NOTIFICATION_LOCAL_PART.test(localPart);
	const autoSubmitted = /^auto-(generated|replied)/i.test(getMailHeader(input.headers, "auto-submitted"));
	const transactionalSubject = UPDATES_SUBJECT.test(input.subject ?? getMailHeader(input.headers, "subject"));
	if (notificationSender && (transactionalSubject || autoSubmitted)) return true;
	return autoSubmitted && transactionalSubject;
}

/**
 * The user's per-sender override beats headers; people the user wrote to (manual or
 * outbound contacts) belong in Primary. Then, in order: social-network senders are
 * Social even when they send through bulk infrastructure; transactional mail is
 * Updates even when it carries `List-Unsubscribe` (receipts often do); remaining
 * marketing bulk is Promotions; discussion lists and plain mail are Primary.
 * Anything uncertain returns `null` (Primary).
 */
export function decideCategory(input: {
	verdict: BulkMailVerdict;
	override?: "inbox" | "promotions" | null;
	correspondent?: boolean;
	from?: string;
	subject?: string | null;
	headers?: MailHeaders;
}): StoredMailCategory | null {
	if (input.override) return input.override === "promotions" ? "promotions" : null;
	if (input.correspondent) return null;
	const from = input.from ?? "";
	if (from && isSocialSender(from)) return "social";
	if (from && isUpdatesMail({ from, subject: input.subject, headers: input.headers, bulk: input.verdict.bulk })) return "updates";
	return input.verdict.kind === "marketing" ? "promotions" : null;
}
