import { and, gte, inArray, lte } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { calendarEvents, users } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";

const freeBusySchema = z.object({
	emails: z.array(z.string().email()).min(1).max(20),
	start: z.string().datetime(),
	end: z.string().datetime(),
});

export async function POST(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = freeBusySchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid free/busy query" }, { status: 400 });

	const start = new Date(parsed.data.start);
	const end = new Date(parsed.data.end);
	const normalizedEmails = parsed.data.emails.map((e) => e.toLowerCase());

	const db = getDb(env);
	const matchedUsers = await db
		.select({ id: users.id, email: users.email, name: users.name })
		.from(users)
		.where(inArray(users.email, normalizedEmails));

	const userIds = matchedUsers.map((u) => u.id);
	const busyByEmail: Record<string, { name: string; busy: { start: string; end: string }[] }> = {};
	for (const u of matchedUsers) {
		busyByEmail[u.email] = { name: u.name, busy: [] };
	}

	if (userIds.length > 0) {
		const events = await db
			.select({
				userId: calendarEvents.userId,
				startsAt: calendarEvents.startsAt,
				endsAt: calendarEvents.endsAt,
			})
			.from(calendarEvents)
			.where(and(inArray(calendarEvents.userId, userIds), lte(calendarEvents.startsAt, end), gte(calendarEvents.endsAt, start)));

		const idToEmail = new Map(matchedUsers.map((u) => [u.id, u.email]));
		for (const ev of events) {
			const email = idToEmail.get(ev.userId);
			if (!email) continue;
			// Privacy-preserving Find a Time: expose only busy intervals, never private titles.
			busyByEmail[email]?.busy.push({
				start: ev.startsAt.toISOString(),
				end: ev.endsAt.toISOString(),
			});
		}
	}

	return NextResponse.json({ calendars: busyByEmail }, { headers: { "Cache-Control": "no-store" } });
}
