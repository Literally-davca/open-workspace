import crypto from "node:crypto";

/**
 * Per-user Drive labels (tags). A label belongs to the user who created it and
 * can be attached to any item that user can open — including items shared
 * with them — mirroring how stars work. Labels never grant access.
 */

type LabelDb = Pick<D1Database, "prepare">;

export type DriveLabelDto = { id: string; name: string; color: string; itemCount: number; createdAt: number };

export const DRIVE_LABEL_COLORS = ["gray", "red", "orange", "amber", "green", "teal", "blue", "violet", "pink"] as const;
export type DriveLabelColor = (typeof DRIVE_LABEL_COLORS)[number];
export const MAX_DRIVE_LABELS_PER_USER = 100;
export const MAX_DRIVE_LABEL_NAME = 60;

export function normalizeLabelName(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const name = value.replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_DRIVE_LABEL_NAME);
	return name || null;
}

export function normalizeLabelColor(value: unknown): DriveLabelColor {
	return (DRIVE_LABEL_COLORS as readonly string[]).includes(value as string) ? (value as DriveLabelColor) : "gray";
}

const ensuredDbs = new WeakSet<object>();

export async function ensureDriveLabelsTables(db: LabelDb): Promise<void> {
	if (ensuredDbs.has(db as object)) return;
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_labels (
				id VARCHAR(191) PRIMARY KEY,
				owner_id VARCHAR(191) NOT NULL,
				name TEXT NOT NULL,
				color VARCHAR(191) NOT NULL DEFAULT 'gray',
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_label_items (
				label_id VARCHAR(191) NOT NULL,
				item_id VARCHAR(191) NOT NULL,
				created_at BIGINT NOT NULL,
				PRIMARY KEY (label_id, item_id)
			)`,
		)
		.run();
	ensuredDbs.add(db as object);
}

export async function listDriveLabels(db: LabelDb, ownerId: string): Promise<DriveLabelDto[]> {
	await ensureDriveLabelsTables(db);
	const { results } = await db
		.prepare(
			`SELECT l.id, l.name, l.color, l.created_at, COUNT(i.item_id) AS item_count
			 FROM ep_drive_labels l
			 LEFT JOIN ep_drive_label_items i ON i.label_id = l.id
			 WHERE l.owner_id = ?
			 GROUP BY l.id, l.name, l.color, l.created_at
			 ORDER BY l.name`,
		)
		.bind(ownerId)
		.all<{ id: string; name: string; color: string; created_at: number; item_count: number }>();
	return (results ?? []).map((row) => ({
		id: row.id,
		name: row.name,
		color: normalizeLabelColor(row.color),
		itemCount: Number(row.item_count) || 0,
		createdAt: Number(row.created_at),
	}));
}

export async function createDriveLabel(
	db: LabelDb,
	ownerId: string,
	name: string,
	color: DriveLabelColor,
): Promise<DriveLabelDto | "duplicate" | "limit"> {
	await ensureDriveLabelsTables(db);
	const existing = await listDriveLabels(db, ownerId);
	if (existing.some((label) => label.name.toLowerCase() === name.toLowerCase())) return "duplicate";
	if (existing.length >= MAX_DRIVE_LABELS_PER_USER) return "limit";
	const id = `lbl_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
	const now = Date.now();
	await db
		.prepare("INSERT INTO ep_drive_labels (id, owner_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)")
		.bind(id, ownerId, name, color, now)
		.run();
	return { id, name, color, itemCount: 0, createdAt: now };
}

export async function updateDriveLabel(
	db: LabelDb,
	ownerId: string,
	labelId: string,
	patch: { name?: string; color?: DriveLabelColor },
): Promise<DriveLabelDto | "duplicate" | null> {
	await ensureDriveLabelsTables(db);
	const labels = await listDriveLabels(db, ownerId);
	const current = labels.find((label) => label.id === labelId);
	if (!current) return null;
	const name = patch.name ?? current.name;
	if (labels.some((label) => label.id !== labelId && label.name.toLowerCase() === name.toLowerCase())) return "duplicate";
	const color = patch.color ?? normalizeLabelColor(current.color);
	await db
		.prepare("UPDATE ep_drive_labels SET name = ?, color = ? WHERE id = ? AND owner_id = ?")
		.bind(name, color, labelId, ownerId)
		.run();
	return { ...current, name, color };
}

export async function deleteDriveLabel(db: LabelDb, ownerId: string, labelId: string): Promise<boolean> {
	await ensureDriveLabelsTables(db);
	const labels = await listDriveLabels(db, ownerId);
	if (!labels.some((label) => label.id === labelId)) return false;
	await db.prepare("DELETE FROM ep_drive_label_items WHERE label_id = ?").bind(labelId).run();
	await db.prepare("DELETE FROM ep_drive_labels WHERE id = ? AND owner_id = ?").bind(labelId, ownerId).run();
	return true;
}

/** True when the label exists and belongs to this user; callers fail closed otherwise. */
export async function ownsDriveLabel(db: LabelDb, ownerId: string, labelId: string): Promise<boolean> {
	await ensureDriveLabelsTables(db);
	const row = await db
		.prepare("SELECT id FROM ep_drive_labels WHERE id = ? AND owner_id = ? LIMIT 1")
		.bind(labelId, ownerId)
		.first<{ id?: string }>()
		.catch(() => null);
	return !!row?.id;
}

export async function setDriveLabelOnItem(
	db: LabelDb,
	labelId: string,
	itemId: string,
	attach: boolean,
): Promise<void> {
	await ensureDriveLabelsTables(db);
	if (!attach) {
		await db.prepare("DELETE FROM ep_drive_label_items WHERE label_id = ? AND item_id = ?").bind(labelId, itemId).run();
		return;
	}
	const existing = await db
		.prepare("SELECT item_id FROM ep_drive_label_items WHERE label_id = ? AND item_id = ? LIMIT 1")
		.bind(labelId, itemId)
		.first<{ item_id?: string }>()
		.catch(() => null);
	if (!existing?.item_id) {
		await db
			.prepare("INSERT INTO ep_drive_label_items (label_id, item_id, created_at) VALUES (?, ?, ?)")
			.bind(labelId, itemId, Date.now())
			.run();
	}
}

/** Labels of one user attached to the given items, keyed by item id (for listing DTOs). */
export async function driveLabelsForItems(
	db: LabelDb,
	ownerId: string,
	itemIds: string[],
): Promise<Map<string, { id: string; name: string; color: string }[]>> {
	const byItem = new Map<string, { id: string; name: string; color: string }[]>();
	if (!itemIds.length) return byItem;
	try {
		await ensureDriveLabelsTables(db);
		// Chunks run in parallel: sequentially they added a round trip per
		// 50 items to every Drive listing.
		const slices: string[][] = [];
		for (let index = 0; index < itemIds.length; index += 50) slices.push(itemIds.slice(index, index + 50));
		const chunkResults = await Promise.all(
			slices.map((slice) =>
				db
					.prepare(
						`SELECT i.item_id, l.id, l.name, l.color
						 FROM ep_drive_label_items i
						 INNER JOIN ep_drive_labels l ON l.id = i.label_id
						 WHERE l.owner_id = ? AND i.item_id IN (${slice.map(() => "?").join(", ")})
						 ORDER BY l.name`,
					)
					.bind(ownerId, ...slice)
					.all<{ item_id: string; id: string; name: string; color: string }>(),
			),
		);
		for (const { results } of chunkResults) {
			for (const row of results ?? []) {
				byItem.set(row.item_id, [...(byItem.get(row.item_id) ?? []), { id: row.id, name: row.name, color: normalizeLabelColor(row.color) }]);
			}
		}
	} catch {
		// Labels are decoration on the listing; a missing table must not break Drive.
		return new Map();
	}
	return byItem;
}
