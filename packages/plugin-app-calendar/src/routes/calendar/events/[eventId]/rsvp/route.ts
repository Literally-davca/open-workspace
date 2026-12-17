import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { calendarEvents } from "@mailflare/plugin-sdk/host/db/schema";
import { getEnv } from "@mailflare/plugin-sdk/host/lib/cloudflare";
import { authorizeCalendarRequest } from "@mailflare/plugin-sdk/host/lib/calendar/api-auth";
import { readJsonObject } from "@mailflare/plugin-sdk/host/lib/http/request";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";
import { sendPushContent } from "@mailflare/plugin-sdk/host/lib/push/server";
import {
	isRsvpAnswer,
	mergeAttendeeResponse,
	parseInternalInviteMarker,
} from "../../../../../system/lib/calendar/internal-invite-utils";
import type { CalendarEventRouteParams } from "../types";

/**
 * Answer an invitation from another workspace member: set the answer on the
 * guest's mirrored event, record it on the organizer's event (the same
 * `attendee_responses` map emailed replies fill) and push the organizer.
 * Mailed invitations keep answering through the message invite endpoint.
 */
async function postHandler(request: Request, { params }: CalendarEventRouteParams) {
	const env = getEnv();
	const { user, error } = await authorizeCalendarRequest(env, request, "calendar:write");
	if (error) return error;
	const { eventId } = await params;
	const input = await readJsonObject<{ response?: unknown }>(request);
	if (!input || !isRsvpAnswer(input.response)) {
		return NextResponse.json({ error: "Choose accepted, tentative or declined" }, { status: 400 });
	}
	const db = getDb(env);
	const [mirror] = await db
		.select()
		.from(calendarEvents)
		.where(and(eq(calendarEvents.id, eventId), eq(calendarEvents.userId, user.id)))
		.limit(1);
	if (!mirror) return NextResponse.json({ error: "Event not found" }, { status: 404 });
	const organizerEventId = parseInternalInviteMarker(mirror.inviteMessageId);
	if (!organizerEventId) {
		return NextResponse.json({ error: "This event is not a workspace invitation" }, { status: 400 });
	}

	await db
		.update(calendarEvents)
		.set({ responseStatus: input.response, updatedAt: new Date() })
		.where(eq(calendarEvents.id, mirror.id));

	let organizerEvent: typeof calendarEvents.$inferSelect | undefined;
	let recorded = false;
	// Conditional update + retry: two guests answering at once must not
	// overwrite each other's entry in the shared responses map.
	for (let attempt = 0; attempt < 3 && !recorded; attempt += 1) {
		[organizerEvent] = await db
			.select()
			.from(calendarEvents)
			.where(eq(calendarEvents.id, organizerEventId))
			.limit(1);
		// Only the event the marker names, and only while this guest is still on
		// its attendee list, receives the answer.
		if (!organizerEvent || organizerEvent.userId === user.id) break;
		let attendees: string[] = [];
		try {
			attendees = JSON.parse(organizerEvent.attendees || "[]") as string[];
		} catch {
			attendees = [];
		}
		if (!attendees.some((email) => email.trim().toLowerCase() === user.email.trim().toLowerCase())) break;
		const previous = organizerEvent.attendeeResponses;
		const updated = await db
			.update(calendarEvents)
			.set({
				attendeeResponses: mergeAttendeeResponse(previous, user.email, input.response),
				updatedAt: new Date(),
			})
			.where(
				and(
					eq(calendarEvents.id, organizerEvent.id),
					previous === null
						? isNull(calendarEvents.attendeeResponses)
						: eq(calendarEvents.attendeeResponses, previous),
				),
			)
			.returning({ id: calendarEvents.id });
		recorded = updated.length > 0;
	}
	if (recorded && organizerEvent) {
		const guestLabel = user.name?.trim() || user.email;
		const verb =
			input.response === "accepted" ? "accepted" : input.response === "tentative" ? "might attend" : "declined";
		await sendPushContent(env, [organizerEvent.userId], {
			title: organizerEvent.title,
			body: `${guestLabel} ${verb}`,
			tag: `calendar-rsvp-${organizerEvent.id}`,
			url: "/calendar",
		}).catch(() => undefined);
	}
	return NextResponse.json({ ok: true, response: input.response });
}

export const POST = appGate("app-calendar", postHandler);
