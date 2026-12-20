// The explicit extension lets the node:test suite load this file directly.
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { ensureOnce } from "../ensure-once.ts";

/**
 * Location-based reminders for Keep notes and Tasks — preparation only.
 *
 * The data model is complete: named places (a point + radius) and reminders
 * attaching a note/task to a place with an arrive/leave trigger. Evaluation
 * is a pure transition check the caller feeds coordinates into.
 *
 * What this deliberately does NOT do: track location in the background. A
 * web page cannot watch geolocation while closed, and this module never
 * promises otherwise. Today the check runs only when the user explicitly
 * asks ("check my location now", foreground) or a future native app reports
 * a position; the same endpoint then decides which reminders fired.
 */

export type NamedPlace = {
	id: string;
	userId: string;
	name: string;
	latitude: number;
	longitude: number;
	radiusM: number;
	createdAt: number;
	updatedAt: number;
};

export type LocationTrigger = "arrive" | "leave";
export type LocationTargetKind = "keep" | "task";

export type LocationReminder = {
	id: string;
	userId: string;
	targetKind: LocationTargetKind;
	targetId: string;
	placeId: string;
	trigger: LocationTrigger;
	enabled: boolean;
	/** Last known inside/outside state; null until the first position check. */
	lastInside: boolean | null;
	lastTriggeredAt: number | null;
	createdAt: number;
	updatedAt: number;
};

export const PLACE_RADIUS_MIN_M = 25;
export const PLACE_RADIUS_MAX_M = 50_000;

export function validatePlaceInput(input: {
	name: unknown;
	latitude: unknown;
	longitude: unknown;
	radiusM?: unknown;
}): { ok: true; value: { name: string; latitude: number; longitude: number; radiusM: number } } | { ok: false; error: string } {
	const name = typeof input.name === "string" ? input.name.trim() : "";
	if (!name || name.length > 120) return { ok: false, error: "Place name is required (max 120 characters)" };
	const latitude = Number(input.latitude);
	const longitude = Number(input.longitude);
	if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return { ok: false, error: "Latitude must be between -90 and 90" };
	if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return { ok: false, error: "Longitude must be between -180 and 180" };
	const radiusM = Math.floor(Number(input.radiusM) || 200);
	if (radiusM < PLACE_RADIUS_MIN_M || radiusM > PLACE_RADIUS_MAX_M) {
		return { ok: false, error: `Radius must be between ${PLACE_RADIUS_MIN_M} m and ${PLACE_RADIUS_MAX_M} m` };
	}
	return { ok: true, value: { name, latitude, longitude, radiusM } };
}

const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(
	a: { latitude: number; longitude: number },
	b: { latitude: number; longitude: number },
): number {
	const toRad = (deg: number) => (deg * Math.PI) / 180;
	const dLat = toRad(b.latitude - a.latitude);
	const dLng = toRad(b.longitude - a.longitude);
	const h =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
	return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function isInsidePlace(place: Pick<NamedPlace, "latitude" | "longitude" | "radiusM">, position: { latitude: number; longitude: number }): boolean {
	return haversineMeters(place, position) <= place.radiusM;
}

/**
 * A reminder fires only on a transition. The first-ever check (lastInside
 * null) just records the baseline — arriving is not claimed for a place the
 * user was already inside before the reminder existed.
 */
export function shouldTrigger(
	reminder: Pick<LocationReminder, "trigger" | "enabled" | "lastInside">,
	nowInside: boolean,
): boolean {
	if (!reminder.enabled || reminder.lastInside === null) return false;
	return reminder.trigger === "arrive"
		? !reminder.lastInside && nowInside
		: reminder.lastInside && !nowInside;
}

/* ------------------------------------------------------------------ DDL */

type LocationDb = Pick<D1Database, "prepare">;

export async function ensureLocationTables(db: LocationDb): Promise<void> {
	await ensureOnce(db, "ep_location_tables", async () => {
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_named_places (
					id TEXT PRIMARY KEY,
					user_id TEXT NOT NULL,
					name TEXT NOT NULL,
					latitude DOUBLE PRECISION NOT NULL,
					longitude DOUBLE PRECISION NOT NULL,
					radius_m BIGINT NOT NULL DEFAULT 200,
					created_at BIGINT NOT NULL,
					updated_at BIGINT NOT NULL
				)`,
			)
			.run()
			.catch(async () => {
				// SQLite/MySQL accept DOUBLE PRECISION too; this fallback only
				// guards a dialect that rejects it, retrying with REAL.
				await db
					.prepare(
						`CREATE TABLE IF NOT EXISTS ep_named_places (
							id TEXT PRIMARY KEY,
							user_id TEXT NOT NULL,
							name TEXT NOT NULL,
							latitude REAL NOT NULL,
							longitude REAL NOT NULL,
							radius_m BIGINT NOT NULL DEFAULT 200,
							created_at BIGINT NOT NULL,
							updated_at BIGINT NOT NULL
						)`,
					)
					.run();
			});
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_location_reminders (
					id TEXT PRIMARY KEY,
					user_id TEXT NOT NULL,
					target_kind TEXT NOT NULL,
					target_id TEXT NOT NULL,
					place_id TEXT NOT NULL,
					trigger_kind TEXT NOT NULL DEFAULT 'arrive',
					enabled INTEGER NOT NULL DEFAULT 1,
					last_inside INTEGER,
					last_triggered_at BIGINT,
					created_at BIGINT NOT NULL,
					updated_at BIGINT NOT NULL
				)`,
			)
			.run();
		for (const ddl of [
			`CREATE INDEX ep_named_places_user_idx ON ep_named_places (user_id)`,
			`CREATE INDEX ep_location_reminders_user_idx ON ep_location_reminders (user_id)`,
			`CREATE INDEX ep_location_reminders_target_idx ON ep_location_reminders (target_kind, target_id)`,
		]) {
			await db.prepare(ddl).run().catch(() => undefined);
		}
	});
}
