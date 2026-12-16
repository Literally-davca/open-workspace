import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { calendarEvents, users } from "@mailflare/plugin-sdk/host/db/schema";
import { inviteEventId } from "@mailflare/plugin-sdk/host/lib/calendar/invite-store";
import { sendPushContent } from "@mailflare/plugin-sdk/host/lib/push/server";
import {
	internalInviteMarker,
	nextMirrorResponseStatus,
	normalizeAttendeeEmails,
	planInternalInvites,
	type InternalMember,
} from "./internal-invite-utils";

type Db = ReturnType<typeof getDb>;
export type OrganizerEventRow = typeof calendarEvents.$inferSelect;
export type Organizer = { id: string; name: string; email: string };

/** Workspace accounts (not disabled/deleted) whose address is in the list. */
async function membersForEmails(db: Db, emails: string[]): Promise<InternalMember[]> {
	if (!emails.length) return [];
	return db
		.select({ id: users.id, name: users.name, email: users.email })
		.from(users)
		.where(and(inArray(users.email, emails), eq(users.disabled, false), isNull(users.deletedAt)));
}

/** The fields a mirror copies from the organizer's event. */
function mirrorValues(event: OrganizerEventRow, organizer: Organizer, member: InternalMember) {
	return {
		userId: member.id,
		mailboxId: null,
		title: event.title,
		description: event.description,
		location: event.location,
		attendees: event.attendees,
		color: event.color,
		repeat: event.repeat,
		repeatDays: event.repeatDays,
		repeatAnchorDay: event.repeatAnchorDay,
		repeatUntil: event.repeatUntil,
		repeatInterval: event.repeatInterval,
		repeatWeekday: event.repeatWeekday,
		repeatWeek: event.repeatWeek,
		excludedOccurrences: event.excludedOccurrences,
		rrule: event.rrule,
		timeZone: event.timeZone,
		reminderMinutes: event.reminderMinutes,
		allDay: event.allDay,
		startsAt: event.startsAt,
		endsAt: event.endsAt,
		inviteMessageId: internalInviteMarker(event.id),
		inviteSender: organizer.email.trim().toLowerCase(),
		inviteSequence: event.eventSequence,
		updatedAt: new Date(),
	};
}

async function pushTo(env: Parameters<typeof sendPushContent>[0], userIds: string[], title: string, body: string, tag: string) {
	if (!userIds.length) return;
	await sendPushContent(env, userIds, { title, body, tag, url: "/calendar" }).catch(() => undefined);
}

/**
 * Bring the mirrors of one organizer event in line with its attendee list:
 * invite new workspace members (mirror + push), refresh kept ones (a moved
 * event asks again and pushes an update), remove dropped ones. External
 * addresses are untouched — they still get the emailed .ics where mail is on.
 * Best-effort by design: a mirror failure must never fail saving the event.
 */
export async function syncInternalInvites(
	env: Parameters<typeof sendPushContent>[0],
	input: {
		organizer: Organizer;
		event: OrganizerEventRow;
		previousAttendees: readonly string[];
		/** False for a series split fork, whose guests were already told. */
		notify?: boolean;
	},
): Promise<{ invited: string[]; removed: string[] }> {
	const result = { invited: [] as string[], removed: [] as string[] };
	try {
		const db = getDb(env);
		const nextAttendees = normalizeAttendeeEmails(JSON.parse(input.event.attendees || "[]") as string[]);
		const previousAttendees = normalizeAttendeeEmails([...input.previousAttendees]);
		const members = await membersForEmails(db, [...new Set([...previousAttendees, ...nextAttendees])]);
		const plan = planInternalInvites({
			previousAttendees,
			nextAttendees,
			organizerId: input.organizer.id,
			organizerEmail: input.organizer.email,
			members,
		});
		const organizerLabel = input.organizer.name?.trim() || input.organizer.email;
		const updatedUserIds: string[] = [];

		for (const member of [...plan.invite, ...plan.keep]) {
			const mirrorId = await inviteEventId(member.id, input.event.id);
			const [existing] = await db.select().from(calendarEvents).where(eq(calendarEvents.id, mirrorId)).limit(1);
			const values = mirrorValues(input.event, input.organizer, member);
			if (!existing) {
				await db.insert(calendarEvents).values({
					id: mirrorId,
					...values,
					responseStatus: "needs-action",
					eventSequence: 0,
					createdAt: new Date(),
				});
				result.invited.push(member.id);
				continue;
			}
			// A mirror the member turned into their own event (marker cleared)
			// is theirs now; do not overwrite it.
			if (existing.userId !== member.id || existing.inviteMessageId !== internalInviteMarker(input.event.id)) continue;
			const timeChanged =
				existing.startsAt.getTime() !== input.event.startsAt.getTime() ||
				existing.endsAt.getTime() !== input.event.endsAt.getTime();
			const visibleChange =
				timeChanged || existing.title !== input.event.title || existing.location !== input.event.location;
			await db
				.update(calendarEvents)
				.set({
					...values,
					responseStatus: nextMirrorResponseStatus(existing.responseStatus, timeChanged),
					lastRemindedStart: timeChanged ? null : existing.lastRemindedStart,
				})
				.where(eq(calendarEvents.id, mirrorId));
			if (visibleChange && existing.responseStatus !== "declined") updatedUserIds.push(member.id);
		}

		for (const member of plan.remove) {
			const mirrorId = await inviteEventId(member.id, input.event.id);
			await db
				.delete(calendarEvents)
				.where(
					and(
						eq(calendarEvents.id, mirrorId),
						eq(calendarEvents.userId, member.id),
						eq(calendarEvents.inviteMessageId, internalInviteMarker(input.event.id)),
					),
				);
			result.removed.push(member.id);
		}

		if (input.notify !== false) {
			await pushTo(
				env,
				result.invited,
				`Invitation: ${input.event.title}`,
				`${organizerLabel} invited you${input.event.location ? ` · ${input.event.location}` : ""}`,
				`calendar-invite-${input.event.id}`,
			);
			await pushTo(
				env,
				updatedUserIds,
				`Updated invitation: ${input.event.title}`,
				`${organizerLabel} updated this event${input.event.location ? ` · ${input.event.location}` : ""}`,
				`calendar-invite-${input.event.id}`,
			);
		}
	} catch (error) {
		console.error("Syncing internal calendar invitations failed", error);
	}
	return result;
}

/** Remove every mirror of a deleted organizer event and tell the guests. */
export async function deleteInternalInvites(
	env: Parameters<typeof sendPushContent>[0],
	input: { organizer: Organizer; event: OrganizerEventRow },
): Promise<void> {
	try {
		const db = getDb(env);
		const attendees = normalizeAttendeeEmails(JSON.parse(input.event.attendees || "[]") as string[]);
		const members = await membersForEmails(db, attendees);
		const plan = planInternalInvites({
			previousAttendees: attendees,
			nextAttendees: attendees,
			organizerId: input.organizer.id,
			organizerEmail: input.organizer.email,
			members,
		});
		const notified: string[] = [];
		for (const member of plan.keep) {
			const mirrorId = await inviteEventId(member.id, input.event.id);
			const where = and(
				eq(calendarEvents.id, mirrorId),
				eq(calendarEvents.userId, member.id),
				eq(calendarEvents.inviteMessageId, internalInviteMarker(input.event.id)),
			);
			const [existing] = await db.select({ id: calendarEvents.id }).from(calendarEvents).where(where).limit(1);
			if (!existing) continue;
			await db.delete(calendarEvents).where(where);
			notified.push(member.id);
		}
		const organizerLabel = input.organizer.name?.trim() || input.organizer.email;
		await pushTo(
			env,
			notified,
			`Cancelled: ${input.event.title}`,
			`${organizerLabel} cancelled this event`,
			`calendar-invite-${input.event.id}`,
		);
	} catch (error) {
		console.error("Deleting internal calendar invitations failed", error);
	}
}
