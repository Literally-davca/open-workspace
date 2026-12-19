import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { calendarEvents } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { getEnv } from "@/lib/cloudflare";
import { escapeHtml } from "@/lib/email/shared-file-notice";
import { sendSystemEmail } from "@/lib/email/system-mail";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { generateRoomCode, sanitizeRoomCode } from "@/lib/workspace/livekit";
import { getMeetRoom, listUserMeetRooms, upsertMeetRoom } from "@/lib/workspace/meet-rooms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

const createRoomSchema = z.object({
	code: z.string().min(3).max(64).optional(),
	title: z.string().trim().min(1).max(160).optional(),
	allowGuests: z.boolean().optional(),
	lobbyEnabled: z.boolean().optional(),
	scheduledStart: z.string().datetime().optional(),
	scheduledEnd: z.string().datetime().optional(),
	description: z.string().max(4000).optional(),
	attendees: z.array(z.string().email()).max(50).optional(),
	sendInvites: z.boolean().optional(),
	addToCalendar: z.boolean().optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "meet"))) {
		return NextResponse.json({ error: "Meet module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const rooms = await listUserMeetRooms(env.DB, user.id, 30);
	const calendarEnabled = await isWorkspaceModuleEnabled(env.DB, "calendar");
	const mailEnabled = await isWorkspaceModuleEnabled(env.DB, "mail");
	return NextResponse.json(
		{ rooms, capabilities: { calendarEnabled, mailEnabled } },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "meet"))) {
		return NextResponse.json({ error: "Meet module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 32 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createRoomSchema.safeParse(raw);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid meeting parameters" }, { status: 400 });
	}

	let code: string;
	try {
		code = parsed.data.code ? sanitizeRoomCode(parsed.data.code) : generateRoomCode();
	} catch {
		return NextResponse.json({ error: "Invalid room code" }, { status: 400 });
	}

	// A client-supplied code must not take over someone else's room:
	// upsertMeetRoom would rewrite its title/guests/lobby/schedule and the
	// invites below would go out as if the caller hosted it. Same host
	// check as PATCH /rooms/[code]; checked before any calendar/invite
	// side effects.
	const existingRoom = await getMeetRoom(env.DB, code);
	if (existingRoom && existingRoom.hostUserId !== user.id && user.role !== "admin") {
		return NextResponse.json({ error: "A meeting with this code already exists and belongs to another host" }, { status: 403 });
	}

	const startDate = parsed.data.scheduledStart ? new Date(parsed.data.scheduledStart) : null;
	const endDate = parsed.data.scheduledEnd ? new Date(parsed.data.scheduledEnd) : startDate ? new Date(startDate.getTime() + 60 * 60 * 1000) : null;
	if (startDate && endDate && endDate <= startDate) {
		return NextResponse.json({ error: "End time must be after start time" }, { status: 400 });
	}

	const title = parsed.data.title?.trim() || code;
	const publicOrigin = getPublicOrigin(env, request);
	const joinUrl = publicOrigin ? `${publicOrigin}/meet/${code}` : `/meet/${code}`;
	const attendees = parsed.data.attendees ?? [];
	const description = parsed.data.description?.trim() ?? "";

	let calendarEventId: string | null = null;
	let calendarCreated = false;
	const wantsCalendar = parsed.data.addToCalendar !== false && Boolean(startDate && endDate);
	if (wantsCalendar && startDate && endDate) {
		const calendarEnabled = await isWorkspaceModuleEnabled(env.DB, "calendar");
		if (calendarEnabled) {
			try {
				const db = getDb(env);
				calendarEventId = newId("evt");
				const eventDesc = [description, `OpenMeet: ${joinUrl}`, `Kód schůzky: ${code}`].filter(Boolean).join("\n\n");
				await db.insert(calendarEvents).values({
					id: calendarEventId,
					userId: user.id,
					title,
					description: eventDesc,
					location: joinUrl,
					attendees: JSON.stringify(attendees),
					color: "emerald",
					startsAt: startDate,
					endsAt: endDate,
					createdAt: new Date(),
					updatedAt: new Date(),
				});
				calendarCreated = true;
			} catch (err) {
				console.error("Failed to create calendar event for OpenMeet:", err);
				calendarEventId = null;
			}
		}
	}

	const room = await upsertMeetRoom(env.DB, {
		code,
		title,
		hostUserId: user.id,
		allowGuests: parsed.data.allowGuests ?? true,
		lobbyEnabled: parsed.data.lobbyEnabled ?? false,
		scheduledStart: startDate ? startDate.getTime() : null,
		scheduledEnd: endDate ? endDate.getTime() : null,
		calendarEventId,
	});

	let emailsSent = 0;
	let emailsSkippedReason: string | null = null;
	const wantsEmail = parsed.data.sendInvites !== false && attendees.length > 0;
	if (wantsEmail) {
		const mailEnabled = await isWorkspaceModuleEnabled(env.DB, "mail");
		if (!mailEnabled) {
			emailsSkippedReason = "mail_disabled";
		} else {
			const hostname = publicOrigin ? new URL(publicOrigin).hostname : undefined;
			const timeLabel = startDate
				? `${startDate.toLocaleString("cs-CZ", { dateStyle: "medium", timeStyle: "short" })}${endDate ? ` – ${endDate.toLocaleTimeString("cs-CZ", { timeStyle: "short" })}` : ""}`
				: "Okamžitá schůzka";
			const subject = `Pozvánka na schůzku: ${title}`;
			const text = [
				`${user.name || user.email} vás zve na schůzku "${title}".`,
				`Čas: ${timeLabel}`,
				`Připojit se: ${joinUrl}`,
				`Kód schůzky: ${code}`,
				description ? `\nPoznámka:\n${description}` : "",
			]
				.filter(Boolean)
				.join("\n");
			const html = `
				<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;line-height:1.5;color:#171717">
					<h2 style="margin:0 0 8px">${escapeHtml(title)}</h2>
					<p style="margin:0 0 12px;color:#525252">${escapeHtml(user.name || user.email)} vás zve na video schůzku OpenMeet.</p>
					<p style="margin:0 0 12px"><strong>Čas:</strong> ${escapeHtml(timeLabel)}<br><strong>Kód:</strong> <code>${escapeHtml(code)}</code></p>
					${description ? `<p style="margin:0 0 16px;white-space:pre-line">${escapeHtml(description)}</p>` : ""}
					<p><a href="${escapeHtml(joinUrl)}" style="display:inline-block;background:#059669;color:#ffffff;padding:10px 20px;border-radius:999px;text-decoration:none;font-weight:600">Připojit se ke schůzce</a></p>
				</div>`;
			for (const recipient of attendees) {
				try {
					const sent = await sendSystemEmail(env, { to: recipient, subject, text, html, hostname });
					if (sent) emailsSent += 1;
				} catch (err) {
					console.error("Failed to send OpenMeet invite email:", recipient, err);
				}
			}
			if (emailsSent === 0) emailsSkippedReason = "no_outbound_sender";
		}
	}

	return NextResponse.json(
		{ room, joinUrl, calendarCreated, emailsSent, emailsSkippedReason },
		{ status: 201, headers: { "Cache-Control": "no-store" } },
	);
}
