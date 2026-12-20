import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import {
	ensureLocationTables,
	isInsidePlace,
	shouldTrigger,
	validatePlaceInput,
	type LocationReminder,
	type NamedPlace,
} from "@/lib/workspace/location-reminders";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

const MAX_PLACES_PER_USER = 100;
const MAX_REMINDERS_PER_USER = 500;

type PlaceRow = {
	id: string;
	user_id: string;
	name: string;
	latitude: number;
	longitude: number;
	radius_m: number;
	created_at: number;
	updated_at: number;
};

type ReminderRow = {
	id: string;
	user_id: string;
	target_kind: string;
	target_id: string;
	place_id: string;
	trigger_kind: string;
	enabled: number;
	last_inside: number | null;
	last_triggered_at: number | null;
	created_at: number;
	updated_at: number;
};

const toPlace = (row: PlaceRow): NamedPlace => ({
	id: row.id,
	userId: row.user_id,
	name: row.name,
	latitude: Number(row.latitude),
	longitude: Number(row.longitude),
	radiusM: Number(row.radius_m),
	createdAt: Number(row.created_at),
	updatedAt: Number(row.updated_at),
});

const toReminder = (row: ReminderRow): LocationReminder => ({
	id: row.id,
	userId: row.user_id,
	targetKind: row.target_kind === "task" ? "task" : "keep",
	targetId: row.target_id,
	placeId: row.place_id,
	trigger: row.trigger_kind === "leave" ? "leave" : "arrive",
	enabled: Boolean(row.enabled),
	lastInside: row.last_inside === null ? null : Boolean(row.last_inside),
	lastTriggeredAt: row.last_triggered_at === null ? null : Number(row.last_triggered_at),
	createdAt: Number(row.created_at),
	updatedAt: Number(row.updated_at),
});

async function requireLocationUser(request: Request) {
	const env = getEnv();
	const keepOn = await isWorkspaceModuleEnabled(env.DB, "keep");
	const tasksOn = await isWorkspaceModuleEnabled(env.DB, "tasks");
	if (!keepOn && !tasksOn) {
		return { error: NextResponse.json({ error: "Keep and Tasks modules are disabled" }, { status: 403 }) };
	}
	try {
		const user = await requireUser(env, request);
		return { env, user };
	} catch {
		return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

export async function GET(request: Request) {
	const auth = await requireLocationUser(request);
	if (auth.error) return auth.error;
	const { env, user } = auth;
	await ensureLocationTables(env.DB);
	const places = await env.DB
		.prepare(`SELECT * FROM ep_named_places WHERE user_id = ? ORDER BY name ASC LIMIT ?`)
		.bind(user.id, MAX_PLACES_PER_USER)
		.all<PlaceRow>();
	const reminders = await env.DB
		.prepare(`SELECT * FROM ep_location_reminders WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
		.bind(user.id, MAX_REMINDERS_PER_USER)
		.all<ReminderRow>();
	return NextResponse.json(
		{
			places: (places.results ?? []).map(toPlace),
			reminders: (reminders.results ?? []).map(toReminder),
			// Honest capability flag for the UI: no background tracking on web.
			backgroundTracking: false,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

const bodySchema = z.discriminatedUnion("action", [
	z.object({
		action: z.literal("createPlace"),
		name: z.string().max(120),
		latitude: z.number(),
		longitude: z.number(),
		radiusM: z.number().optional(),
	}),
	z.object({ action: z.literal("deletePlace"), placeId: z.string().min(1).max(191) }),
	z.object({
		action: z.literal("upsertReminder"),
		targetKind: z.enum(["keep", "task"]),
		targetId: z.string().min(1).max(191),
		placeId: z.string().min(1).max(191),
		trigger: z.enum(["arrive", "leave"]),
		enabled: z.boolean().optional(),
	}),
	z.object({ action: z.literal("deleteReminder"), reminderId: z.string().min(1).max(191) }),
	z.object({
		action: z.literal("check"),
		latitude: z.number().min(-90).max(90),
		longitude: z.number().min(-180).max(180),
	}),
]);

/** The note/task must belong to the caller (tasks may also be assigned to them). */
async function targetBelongsToUser(
	db: D1Database,
	kind: "keep" | "task",
	targetId: string,
	userId: string,
): Promise<boolean> {
	if (kind === "keep") {
		const row = await db
			.prepare(`SELECT id FROM ep_keep_notes WHERE id = ? AND user_id = ? LIMIT 1`)
			.bind(targetId, userId)
			.first()
			.catch(() => null);
		return Boolean(row);
	}
	const row = await db
		.prepare(`SELECT id FROM ep_tasks WHERE id = ? AND (user_id = ? OR assignee_id = ?) LIMIT 1`)
		.bind(targetId, userId, userId)
		.first()
		.catch(() => null);
	return Boolean(row);
}

export async function POST(request: Request) {
	const auth = await requireLocationUser(request);
	if (auth.error) return auth.error;
	const { env, user } = auth;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = bodySchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
	await ensureLocationTables(env.DB);
	const now = Date.now();
	const body = parsed.data;

	if (body.action === "createPlace") {
		const validated = validatePlaceInput(body);
		if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: 400 });
		const count = await env.DB
			.prepare(`SELECT COUNT(*) AS total FROM ep_named_places WHERE user_id = ?`)
			.bind(user.id)
			.first<{ total: number }>();
		if (Number(count?.total ?? 0) >= MAX_PLACES_PER_USER) {
			return NextResponse.json({ error: "Too many places" }, { status: 400 });
		}
		const place: NamedPlace = { id: newId("place"), userId: user.id, ...validated.value, createdAt: now, updatedAt: now };
		await env.DB
			.prepare(
				`INSERT INTO ep_named_places (id, user_id, name, latitude, longitude, radius_m, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(place.id, user.id, place.name, place.latitude, place.longitude, place.radiusM, now, now)
			.run();
		return NextResponse.json({ place }, { status: 201 });
	}

	if (body.action === "deletePlace") {
		await env.DB
			.prepare(`DELETE FROM ep_location_reminders WHERE place_id = ? AND user_id = ?`)
			.bind(body.placeId, user.id)
			.run();
		const result = await env.DB
			.prepare(`DELETE FROM ep_named_places WHERE id = ? AND user_id = ?`)
			.bind(body.placeId, user.id)
			.run();
		if (!result.meta?.changes) return NextResponse.json({ error: "Place not found" }, { status: 404 });
		return NextResponse.json({ ok: true });
	}

	if (body.action === "upsertReminder") {
		const place = await env.DB
			.prepare(`SELECT id FROM ep_named_places WHERE id = ? AND user_id = ? LIMIT 1`)
			.bind(body.placeId, user.id)
			.first();
		if (!place) return NextResponse.json({ error: "Place not found" }, { status: 404 });
		if (!(await targetBelongsToUser(env.DB, body.targetKind, body.targetId, user.id))) {
			return NextResponse.json({ error: "Note/task not found" }, { status: 404 });
		}
		const existing = await env.DB
			.prepare(
				`SELECT id FROM ep_location_reminders
				 WHERE user_id = ? AND target_kind = ? AND target_id = ? AND place_id = ? AND trigger_kind = ? LIMIT 1`,
			)
			.bind(user.id, body.targetKind, body.targetId, body.placeId, body.trigger)
			.first<{ id: string }>();
		const enabled = body.enabled ?? true;
		if (existing) {
			await env.DB
				.prepare(`UPDATE ep_location_reminders SET enabled = ?, updated_at = ? WHERE id = ?`)
				.bind(enabled ? 1 : 0, now, existing.id)
				.run();
			return NextResponse.json({ ok: true, id: existing.id });
		}
		const id = newId("locrem");
		await env.DB
			.prepare(
				`INSERT INTO ep_location_reminders
				 (id, user_id, target_kind, target_id, place_id, trigger_kind, enabled, last_inside, last_triggered_at, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
			)
			.bind(id, user.id, body.targetKind, body.targetId, body.placeId, body.trigger, enabled ? 1 : 0, now, now)
			.run();
		return NextResponse.json({ ok: true, id }, { status: 201 });
	}

	if (body.action === "deleteReminder") {
		const result = await env.DB
			.prepare(`DELETE FROM ep_location_reminders WHERE id = ? AND user_id = ?`)
			.bind(body.reminderId, user.id)
			.run();
		if (!result.meta?.changes) return NextResponse.json({ error: "Reminder not found" }, { status: 404 });
		return NextResponse.json({ ok: true });
	}

	// Foreground position check (web "check now" today; a future native app
	// reports positions the same way). Transitions fire once and re-arm.
	const places = await env.DB
		.prepare(`SELECT * FROM ep_named_places WHERE user_id = ? LIMIT ?`)
		.bind(user.id, MAX_PLACES_PER_USER)
		.all<PlaceRow>();
	const placeById = new Map((places.results ?? []).map((row) => [row.id, toPlace(row)]));
	const reminders = await env.DB
		.prepare(`SELECT * FROM ep_location_reminders WHERE user_id = ? AND enabled = 1 LIMIT ?`)
		.bind(user.id, MAX_REMINDERS_PER_USER)
		.all<ReminderRow>();
	const triggered: { reminderId: string; targetKind: string; targetId: string; placeName: string; trigger: string }[] = [];
	for (const row of reminders.results ?? []) {
		const reminder = toReminder(row);
		const place = placeById.get(reminder.placeId);
		if (!place) continue;
		const inside = isInsidePlace(place, body);
		const fires = shouldTrigger(reminder, inside);
		await env.DB
			.prepare(
				`UPDATE ep_location_reminders SET last_inside = ?, last_triggered_at = ?, updated_at = ? WHERE id = ?`,
			)
			.bind(inside ? 1 : 0, fires ? now : reminder.lastTriggeredAt, now, reminder.id)
			.run();
		if (fires) {
			triggered.push({
				reminderId: reminder.id,
				targetKind: reminder.targetKind,
				targetId: reminder.targetId,
				placeName: place.name,
				trigger: reminder.trigger,
			});
		}
	}
	return NextResponse.json({ triggered, checkedAt: now, backgroundTracking: false });
}
