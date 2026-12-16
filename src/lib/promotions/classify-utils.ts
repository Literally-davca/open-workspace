import { normalizeEmailAddress } from "@/lib/email/address";
import { getMailHeader, type BulkMailVerdict, type MailHeaders } from "@/lib/email/bulk-mail";

/**
 * Inbox categories. `null` in the database means primary (or not classified yet).
 * `newsletters` is not an inbox tab: it backs the standalone Newsletters folder and
 * is stored in the same plain-text `category` column, so it needs no migration.
 */
export type MailCategory = "primary" | "social" | "promotions" | "updates" | "newsletters";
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
 * Editorial subject words of a newsletter (a periodical the user subscribed to),
 * English and Czech. Whole words only, so "weekly" in a sale banner is the only
 * soft signal here and promo words below still win over it.
 */
const NEWSLETTER_SUBJECT = /\b(newsletter|digest|roundup|round-up|weekly|monthly|issue|edition|bulletin|zpravodaj|newsletteru|prehled tydne|tydenni prehled|mesicni prehled|vyber tydne|novinky tydne|vydani)\b/i;

/** Sender local parts publishers send periodicals from (`newsletter@`, `digest@`, ...). */
const NEWSLETTER_LOCAL_PART = /^(newsletters?|digest|bulletin|zpravodaj|novinky)([._+-].*)?$/;

/**
 * Subject words of an offer, English and Czech. A bulk message that is selling
 * something is a promotion even when it also calls itself a newsletter
 * ("Newsletter: 50 % sleva jen dnes"), so these beat the editorial cues.
 */
const PROMO_SUBJECT = /(\d+\s?%|\bsale\b|\bdiscount\b|\bcoupon\b|\bvoucher\b|\bdeal\b|\boffer\b|\bshop now\b|\bfree shipping\b|\bsleva\b|\bslevovy\b|\bakce\b|\bvyprodej\b|\bkupon\b|\bdoprava zdarma\b|\bnakupujte\b|\bobjednejte\b)/i;

/**
 * Whether bulk mail is a newsletter rather than a promotion. A newsletter is a
 * periodical/list the user subscribed to; a promotion is an offer. Signals, in
 * order: a discussion list (`List-Post`, or `List-Id` with `Precedence: list`) is
 * list mail, never an offer; a `List-Id` without campaign tags is a named list
 * (Substack, Mailman, ...); an editorial subject or a publisher local part
 * (`newsletter@`) on bulk mail with an unsubscribe path is a periodical.
 * Campaign tags (`X-Campaign*`) and offer words in the subject mark marketing
 * and win over the soft editorial cues. Bare `List-Unsubscribe` alone stays a
 * promotion, exactly as before: receipts and offers carry it too.
 */
export function isNewsletterMail(input: {
	verdict: BulkMailVerdict;
	from?: string;
	subject?: string | null;
	headers?: MailHeaders;
}): boolean {
	if (!input.verdict.bulk) return false;
	if (input.verdict.kind === "list") return true;
	// Diacritic-folded so "Týdenní přehled" and "tydenni prehled" match alike.
	const subject = (input.subject ?? getMailHeader(input.headers, "subject")).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
	if (PROMO_SUBJECT.test(subject)) return false;
	const campaign = input.verdict.signals.some((signal) => signal.startsWith("x-campaign"));
	if (getMailHeader(input.headers, "list-id") && !campaign) return true;
	if (campaign) return false;
	if (NEWSLETTER_SUBJECT.test(subject)) return true;
	const localPart = toSenderAddress(input.from ?? "")?.split("@")[0] ?? "";
	return NEWSLETTER_LOCAL_PART.test(localPart) && !!getMailHeader(input.headers, "list-unsubscribe");
}

/**
 * The user's per-sender override beats headers; people the user wrote to (manual or
 * outbound contacts) belong in Primary. Then, in order: social-network senders are
 * Social even when they send through bulk infrastructure; transactional mail is
 * Updates even when it carries `List-Unsubscribe` (receipts often do); bulk
 * periodicals and discussion lists are Newsletters; remaining marketing bulk is
 * Promotions; plain mail is Primary. Anything uncertain returns `null` (Primary).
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
	if (isNewsletterMail({ verdict: input.verdict, from, subject: input.subject, headers: input.headers })) return "newsletters";
	return input.verdict.kind === "marketing" ? "promotions" : null;
}
