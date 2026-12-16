/**
 * Pure planning for invitations between workspace members.
 *
 * An attendee whose address belongs to a workspace account gets a mirrored
 * event row in their own calendar (the same shape an emailed invitation
 * creates: `responseStatus: "needs-action"`), so it shows up, can be answered
 * with RSVP and works without the Email app. The mirror points back at the
 * organizer's event through `inviteMessageId`, which holds
 * `internal:<organizerEventId>` instead of a message id — every existing
 * reader only checks that the field is set (pending-invite styling, never
 * re-announcing an inbound invite), and the RSVP dialog/endpoint branch on
 * the prefix.
 */

export const INTERNAL_INVITE_PREFIX = "internal:";

export function internalInviteMarker(organizerEventId: string): string {
	return `${INTERNAL_INVITE_PREFIX}${organizerEventId}`;
}

/** The organizer's event id for an internal invitation, or null for a mailed one. */
export function parseInternalInviteMarker(inviteMessageId: string | null | undefined): string | null {
	if (!inviteMessageId?.startsWith(INTERNAL_INVITE_PREFIX)) return null;
	const eventId = inviteMessageId.slice(INTERNAL_INVITE_PREFIX.length).trim();
	return eventId || null;
}

const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;

/**
 * Attendee addresses as stored: trimmed, lower-cased (workspace account
 * addresses are stored lower-cased, so matching is exact), de-duplicated and
 * capped so one event cannot fan out without bound.
 */
export function normalizeAttendeeEmails(input: readonly string[] | null | undefined, cap = 50): string[] {
	const seen = new Set<string>();
	const emails: string[] = [];
	for (const raw of input ?? []) {
		const email = String(raw).trim().toLowerCase();
		if (!EMAIL_PATTERN.test(email) || seen.has(email)) continue;
		seen.add(email);
		emails.push(email);
		if (emails.length >= cap) break;
	}
	return emails;
}

export type InternalMember = { id: string; name: string; email: string };

export type InternalInvitePlan = {
	/** Members newly invited: create their mirror and notify them. */
	invite: InternalMember[];
	/** Members invited before and still invited: refresh their mirror. */
	keep: InternalMember[];
	/** Members invited before but no longer: remove their mirror. */
	remove: InternalMember[];
};

/**
 * Diff the previous and next attendee lists against the workspace accounts
 * they match. The organizer never invites themselves, even when their own
 * address is in the list.
 */
export function planInternalInvites(input: {
	previousAttendees: readonly string[];
	nextAttendees: readonly string[];
	organizerId: string;
	organizerEmail: string;
	members: readonly InternalMember[];
}): InternalInvitePlan {
	const byEmail = new Map<string, InternalMember>();
	for (const member of input.members) {
		const email = member.email.trim().toLowerCase();
		if (member.id === input.organizerId || email === input.organizerEmail.trim().toLowerCase()) continue;
		if (!byEmail.has(email)) byEmail.set(email, { ...member, email });
	}
	const previous = new Set(normalizeAttendeeEmails([...input.previousAttendees]));
	const next = new Set(normalizeAttendeeEmails([...input.nextAttendees]));
	const plan: InternalInvitePlan = { invite: [], keep: [], remove: [] };
	for (const email of next) {
		const member = byEmail.get(email);
		if (!member) continue;
		(previous.has(email) ? plan.keep : plan.invite).push(member);
	}
	for (const email of previous) {
		if (next.has(email)) continue;
		const member = byEmail.get(email);
		if (member) plan.remove.push(member);
	}
	return plan;
}

/**
 * The mirror's answer after the organizer edits the event: a moved event is
 * asked again, anything else keeps the answer already given.
 */
export function nextMirrorResponseStatus(
	existing: string | null | undefined,
	timeChanged: boolean,
): string {
	if (!existing || timeChanged) return "needs-action";
	return existing;
}

export type RsvpAnswer = "accepted" | "tentative" | "declined";

export function isRsvpAnswer(value: unknown): value is RsvpAnswer {
	return value === "accepted" || value === "tentative" || value === "declined";
}

/** Merge one guest's answer into the organizer event's `attendee_responses` JSON map. */
export function mergeAttendeeResponse(
	existingJson: string | null | undefined,
	email: string,
	answer: RsvpAnswer,
): string {
	let responses: Record<string, string> = {};
	try {
		const parsed: unknown = JSON.parse(existingJson || "{}");
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			responses = Object.fromEntries(
				Object.entries(parsed as Record<string, unknown>).filter(
					(entry): entry is [string, string] => typeof entry[1] === "string",
				),
			);
		}
	} catch {
		responses = {};
	}
	responses[email.trim().toLowerCase()] = answer;
	return JSON.stringify(responses);
}
