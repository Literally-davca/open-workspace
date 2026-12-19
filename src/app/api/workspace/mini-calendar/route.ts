import { and, asc, eq, gte, lte } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { calendarEvents } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!(await isWorkspaceModuleEnabled(env.DB, "calendar"))) {
		return NextResponse.json({ error: "Calendar module is disabled" }, { status: 403 });
	}

	const start = new Date();
	start.setHours(0, 0, 0, 0);
	const end = new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);

	try {
		const db = getDb(env);
		const rows = await db
			.select({
				id: calendarEvents.id,
				title: calendarEvents.title,
				location: calendarEvents.location,
				color: calendarEvents.color,
				startsAt: calendarEvents.startsAt,
				endsAt: calendarEvents.endsAt,
			})
			.from(calendarEvents)
			.where(and(eq(calendarEvents.userId, user.id), gte(calendarEvents.startsAt, start), lte(calendarEvents.startsAt, end)))
			.orderBy(asc(calendarEvents.startsAt))
			.limit(25);

		return NextResponse.json(
			{
				events: rows.map((e) => ({
					id: e.id,
					title: e.title,
					location: e.location,
					color: e.color,
					startsAt: e.startsAt.toISOString(),
					endsAt: e.endsAt.toISOString(),
				})),
			},
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch {
		return NextResponse.json({ events: [] }, { headers: { "Cache-Control": "no-store" } });
	}
}
