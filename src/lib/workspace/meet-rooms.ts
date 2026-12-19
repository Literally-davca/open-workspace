import { schemaDialect } from "@/db/dialect";
import { newId } from "@/lib/ids";

export type MeetRoomRecord = {
	code: string;
	title: string;
	hostUserId: string;
	allowGuests: boolean;
	lobbyEnabled: boolean;
	scheduledStart: number | null;
	scheduledEnd: number | null;
	calendarEventId: string | null;
	createdAt: number;
	updatedAt: number;
};

export type MeetLobbyRecord = {
	id: string;
	roomCode: string;
	guestId: string;
	guestName: string;
	status: "pending" | "approved" | "denied";
	createdAt: number;
	decidedAt: number | null;
};

const ensuredDbs = new WeakSet<object>();

export async function ensureMeetTables(db: D1Database): Promise<void> {
	if (ensuredDbs.has(db)) return;
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_meet_rooms (
				code TEXT PRIMARY KEY,
				title TEXT NOT NULL,
				host_user_id TEXT NOT NULL,
				allow_guests INTEGER NOT NULL DEFAULT 1,
				lobby_enabled INTEGER NOT NULL DEFAULT 0,
				scheduled_start BIGINT,
				scheduled_end BIGINT,
				calendar_event_id TEXT,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_meet_lobby (
				id TEXT PRIMARY KEY,
				room_code TEXT NOT NULL,
				guest_id TEXT NOT NULL,
				guest_name TEXT NOT NULL,
				status TEXT NOT NULL DEFAULT 'pending',
				created_at BIGINT NOT NULL,
				decided_at BIGINT
			)`,
		)
		.run();
	await db
		.prepare(`CREATE INDEX IF NOT EXISTS ep_meet_lobby_room_idx ON ep_meet_lobby(room_code, status)`)
		.run()
		.catch(() => undefined);
	// Millisecond timestamps overflow a 32-bit INTEGER on PostgreSQL/MySQL
	// (SQLite's INTEGER is 64-bit, which hid this). The first Wave 2 release
	// created these tables with INTEGER columns, so widen tables that already
	// exist; fresh tables are created as BIGINT above. Best-effort per column.
	const dialect = schemaDialect();
	if (dialect !== "sqlite") {
		const widen: Array<[string, string, boolean]> = [
			["ep_meet_rooms", "scheduled_start", false],
			["ep_meet_rooms", "scheduled_end", false],
			["ep_meet_rooms", "created_at", true],
			["ep_meet_rooms", "updated_at", true],
			["ep_meet_lobby", "created_at", true],
			["ep_meet_lobby", "decided_at", false],
		];
		for (const [table, column, notNull] of widen) {
			const ddl =
				dialect === "postgres"
					? `ALTER TABLE ${table} ALTER COLUMN ${column} TYPE BIGINT`
					: `ALTER TABLE ${table} MODIFY ${column} BIGINT${notNull ? " NOT NULL" : ""}`;
			await db.prepare(ddl).run().catch(() => undefined);
		}
	}
	ensuredDbs.add(db);
}

type RawRoomRow = {
	code: string;
	title: string;
	host_user_id: string;
	allow_guests: number | boolean;
	lobby_enabled: number | boolean;
	scheduled_start: number | null;
	scheduled_end: number | null;
	calendar_event_id: string | null;
	created_at: number;
	updated_at: number;
};

function mapRoom(row: RawRoomRow): MeetRoomRecord {
	return {
		code: row.code,
		title: row.title,
		hostUserId: row.host_user_id,
		allowGuests: Boolean(row.allow_guests),
		lobbyEnabled: Boolean(row.lobby_enabled),
		scheduledStart: row.scheduled_start != null ? Number(row.scheduled_start) : null,
		scheduledEnd: row.scheduled_end != null ? Number(row.scheduled_end) : null,
		calendarEventId: row.calendar_event_id ?? null,
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	};
}

export async function getMeetRoom(db: D1Database, code: string): Promise<MeetRoomRecord | null> {
	await ensureMeetTables(db);
	const row = await db.prepare(`SELECT * FROM ep_meet_rooms WHERE code = ? LIMIT 1`).bind(code).first<RawRoomRow>();
	return row ? mapRoom(row) : null;
}

export async function listUserMeetRooms(db: D1Database, userId: string, limit = 30): Promise<MeetRoomRecord[]> {
	await ensureMeetTables(db);
	const res = await db
		.prepare(`SELECT * FROM ep_meet_rooms WHERE host_user_id = ? ORDER BY COALESCE(scheduled_start, updated_at) DESC LIMIT ?`)
		.bind(userId, limit)
		.all<RawRoomRow>();
	return (res.results ?? []).map(mapRoom);
}

export async function upsertMeetRoom(
	db: D1Database,
	input: {
		code: string;
		title: string;
		hostUserId: string;
		allowGuests?: boolean;
		lobbyEnabled?: boolean;
		scheduledStart?: number | null;
		scheduledEnd?: number | null;
		calendarEventId?: string | null;
	},
): Promise<MeetRoomRecord> {
	await ensureMeetTables(db);
	const existing = await getMeetRoom(db, input.code);
	const now = Date.now();
	if (existing) {
		const title = input.title.trim() || existing.title;
		const allowGuests = input.allowGuests ?? existing.allowGuests;
		const lobbyEnabled = input.lobbyEnabled ?? existing.lobbyEnabled;
		const scheduledStart = input.scheduledStart !== undefined ? input.scheduledStart : existing.scheduledStart;
		const scheduledEnd = input.scheduledEnd !== undefined ? input.scheduledEnd : existing.scheduledEnd;
		const calendarEventId = input.calendarEventId !== undefined ? input.calendarEventId : existing.calendarEventId;
		await db
			.prepare(
				`UPDATE ep_meet_rooms
				 SET title = ?, allow_guests = ?, lobby_enabled = ?, scheduled_start = ?, scheduled_end = ?, calendar_event_id = ?, updated_at = ?
				 WHERE code = ?`,
			)
			.bind(title, allowGuests ? 1 : 0, lobbyEnabled ? 1 : 0, scheduledStart, scheduledEnd, calendarEventId, now, input.code)
			.run();
		return {
			...existing,
			title,
			allowGuests,
			lobbyEnabled,
			scheduledStart,
			scheduledEnd,
			calendarEventId,
			updatedAt: now,
		};
	}
	const title = input.title.trim() || input.code;
	const allowGuests = input.allowGuests ?? true;
	const lobbyEnabled = input.lobbyEnabled ?? false;
	const scheduledStart = input.scheduledStart ?? null;
	const scheduledEnd = input.scheduledEnd ?? null;
	const calendarEventId = input.calendarEventId ?? null;
	await db
		.prepare(
			`INSERT INTO ep_meet_rooms (code, title, host_user_id, allow_guests, lobby_enabled, scheduled_start, scheduled_end, calendar_event_id, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(input.code, title, input.hostUserId, allowGuests ? 1 : 0, lobbyEnabled ? 1 : 0, scheduledStart, scheduledEnd, calendarEventId, now, now)
		.run();
	return {
		code: input.code,
		title,
		hostUserId: input.hostUserId,
		allowGuests,
		lobbyEnabled,
		scheduledStart,
		scheduledEnd,
		calendarEventId,
		createdAt: now,
		updatedAt: now,
	};
}

export async function updateMeetRoom(
	db: D1Database,
	code: string,
	patch: { title?: string; allowGuests?: boolean; lobbyEnabled?: boolean },
): Promise<MeetRoomRecord | null> {
	const existing = await getMeetRoom(db, code);
	if (!existing) return null;
	return upsertMeetRoom(db, {
		code,
		title: patch.title !== undefined ? patch.title : existing.title,
		hostUserId: existing.hostUserId,
		allowGuests: patch.allowGuests !== undefined ? patch.allowGuests : existing.allowGuests,
		lobbyEnabled: patch.lobbyEnabled !== undefined ? patch.lobbyEnabled : existing.lobbyEnabled,
	});
}

export async function deleteMeetRoom(db: D1Database, code: string): Promise<boolean> {
	await ensureMeetTables(db);
	const existing = await getMeetRoom(db, code);
	if (!existing) return false;
	await db.prepare(`DELETE FROM ep_meet_rooms WHERE code = ?`).bind(code).run();
	return true;
}

type RawLobbyRow = {
	id: string;
	room_code: string;
	guest_id: string;
	guest_name: string;
	status: "pending" | "approved" | "denied";
	created_at: number;
	decided_at: number | null;
};

function mapLobby(row: RawLobbyRow): MeetLobbyRecord {
	return {
		id: row.id,
		roomCode: row.room_code,
		guestId: row.guest_id,
		guestName: row.guest_name,
		status: row.status,
		createdAt: Number(row.created_at),
		decidedAt: row.decided_at != null ? Number(row.decided_at) : null,
	};
}

export async function getLobbyEntry(db: D1Database, roomCode: string, guestId: string): Promise<MeetLobbyRecord | null> {
	await ensureMeetTables(db);
	const row = await db
		.prepare(`SELECT * FROM ep_meet_lobby WHERE room_code = ? AND guest_id = ? LIMIT 1`)
		.bind(roomCode, guestId)
		.first<RawLobbyRow>();
	return row ? mapLobby(row) : null;
}

export async function requestLobbyEntry(
	db: D1Database,
	roomCode: string,
	guestId: string,
	guestName: string,
): Promise<MeetLobbyRecord> {
	await ensureMeetTables(db);
	const existing = await getLobbyEntry(db, roomCode, guestId);
	if (existing) {
		if (existing.guestName !== guestName) {
			await db
				.prepare(`UPDATE ep_meet_lobby SET guest_name = ? WHERE id = ?`)
				.bind(guestName, existing.id)
				.run();
			return { ...existing, guestName };
		}
		return existing;
	}
	const id = newId("ml");
	const now = Date.now();
	await db
		.prepare(
			`INSERT INTO ep_meet_lobby (id, room_code, guest_id, guest_name, status, created_at, decided_at)
			 VALUES (?, ?, ?, ?, 'pending', ?, NULL)`,
		)
		.bind(id, roomCode, guestId, guestName, now)
		.run();
	return { id, roomCode, guestId, guestName, status: "pending", createdAt: now, decidedAt: null };
}

export async function listPendingLobbyEntries(db: D1Database, roomCode: string): Promise<MeetLobbyRecord[]> {
	await ensureMeetTables(db);
	const res = await db
		.prepare(`SELECT * FROM ep_meet_lobby WHERE room_code = ? AND status = 'pending' ORDER BY created_at ASC LIMIT 50`)
		.bind(roomCode)
		.all<RawLobbyRow>();
	return (res.results ?? []).map(mapLobby);
}

export async function decideLobbyEntry(
	db: D1Database,
	roomCode: string,
	guestId: string,
	status: "approved" | "denied",
): Promise<boolean> {
	await ensureMeetTables(db);
	const existing = await getLobbyEntry(db, roomCode, guestId);
	if (!existing) return false;
	await db
		.prepare(`UPDATE ep_meet_lobby SET status = ?, decided_at = ? WHERE id = ?`)
		.bind(status, Date.now(), existing.id)
		.run();
	return true;
}

const guestBuckets = new Map<string, { count: number; resetAt: number }>();

/** Simple per-IP sliding window rate limiter for unauthenticated guest token requests. */
export function checkGuestMeetRateLimit(ip: string, limit = 25, windowMs = 60_000): boolean {
	const now = Date.now();
	const key = ip || "unknown";
	const current = guestBuckets.get(key);
	if (!current || current.resetAt <= now) {
		guestBuckets.set(key, { count: 1, resetAt: now + windowMs });
		if (guestBuckets.size > 1000) {
			for (const [k, v] of guestBuckets) {
				if (v.resetAt <= now) guestBuckets.delete(k);
			}
		}
		return true;
	}
	if (current.count >= limit) return false;
	current.count += 1;
	return true;
}
