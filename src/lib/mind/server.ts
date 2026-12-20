import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { schemaDialect } from "@/db/dialect";
import { driveItems } from "@/db/schema";
import { orgAllowsModule } from "@/lib/admin/org";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import {
	decryptDriveBytes,
	encryptDriveBytes,
	getDriveEncryptionPolicy,
	isDriveEncryptionError,
	shouldEncryptDriveForUser,
} from "@/lib/drive/encryption";
import { getDriveStorageLimit, getDriveStorageUsed } from "@/lib/drive/storage";
import { canEditDrive, driveObjectKey, normalizeDriveName } from "@/lib/drive/utils";
import { recordDriveVersion } from "@/lib/drive/versions";
import { ensureOnce } from "@/lib/ensure-once";
import { newId } from "@/lib/ids";
import { isQuarantined } from "@/lib/scanning/store";
import { ensureTaskTables } from "@/lib/workspace/planner-server";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import {
	applyMindOp,
	blankMindDoc,
	isMindFile,
	mindBranchToDocHtml,
	mindBranchToTasks,
	mindDisplayName,
	mindFileName,
	mindOpsConflict,
	MIND_MIME,
	parseMindDoc,
	sanitizeMindDoc,
	serializeMindDoc,
	type MindDoc,
	type MindOp,
} from "./model";

/**
 * OpenMind server side.
 *
 * A map is a real Drive file (`.openmind`, JSON) so sharing, trash, quota,
 * encryption and version history are Drive's, exactly like .opendocs.
 * Realtime state lives in ep_mind_* tables: ep_mind_maps holds the
 * authoritative doc + monotonic seq (compare-and-swap on seq serializes
 * concurrent writers across processes), ep_mind_ops is the sequenced op log
 * clients catch up from, ep_mind_presence is heartbeat presence. Every
 * applied op is written back to the Drive file (version coalesced like the
 * other editors' autosave), so the file on disk is never more than one op
 * behind and stays the portable copy.
 *
 * Why not the collab hub (server/runtime/collab-hub.ts)? Its ops are text
 * OT / sheet cells / whole-state snapshots for Docs/Sheets/Slides; none of
 * those give per-node last-write-wins for a tree, and snapshot ops reject
 * concurrent edits outright. SSE over the op log does, with the same
 * fail-closed module + Drive-role gating on every request.
 */

export type MindUser = Awaited<ReturnType<typeof requireUser>>;

const PRESENCE_TTL_MS = 15_000;
const OPS_RETAINED = 500;
const MAX_MAP_BYTES = 4 * 1024 * 1024;

export async function ensureMindTables(db: D1Database): Promise<void> {
	await ensureOnce(db, "ep_mind_tables", async () => {
		const json = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_mind_maps (
					file_id VARCHAR(191) PRIMARY KEY,
					seq BIGINT NOT NULL DEFAULT 0,
					doc ${json} NOT NULL,
					drive_revision BIGINT NOT NULL DEFAULT -1,
					file_synced_seq BIGINT NOT NULL DEFAULT -1,
					updated_at BIGINT NOT NULL,
					updated_by VARCHAR(191)
				)`,
			)
			.run();
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_mind_ops (
					file_id VARCHAR(191) NOT NULL,
					seq BIGINT NOT NULL,
					op_id VARCHAR(191) NOT NULL,
					user_id VARCHAR(191) NOT NULL,
					op ${json} NOT NULL,
					created_at BIGINT NOT NULL,
					PRIMARY KEY (file_id, seq),
					UNIQUE (file_id, op_id)
				)`,
			)
			.run();
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_mind_presence (
					file_id VARCHAR(191) NOT NULL,
					user_id VARCHAR(191) NOT NULL,
					client_id VARCHAR(191) NOT NULL,
					name TEXT NOT NULL DEFAULT '',
					selected_node_id VARCHAR(191),
					updated_at BIGINT NOT NULL,
					PRIMARY KEY (file_id, user_id, client_id)
				)`,
			)
			.run();
	});
}

/** Module gate + session + org gate, in the order every workspace route uses. */
export async function requireMindUser(
	env: CloudflareEnv,
	request: Request,
): Promise<{ user: MindUser } | { error: NextResponse }> {
	if (!(await isWorkspaceModuleEnabled(env.DB, "mind"))) {
		return { error: NextResponse.json({ error: "OpenMind module is disabled" }, { status: 403 }) };
	}
	let user: MindUser;
	try {
		user = await requireUser(env, request);
	} catch {
		return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
	if (!(await orgAllowsModule(env.DB, user.id, "mind"))) {
		return {
			error: NextResponse.json(
				{ error: "OpenMind is disabled for your organization unit" },
				{ status: 403 },
			),
		};
	}
	return { user };
}

export function requireMindMutationOrigin(request: Request): NextResponse | null {
	return hasValidSessionMutationOrigin(request)
		? null
		: NextResponse.json({ error: "Invalid origin" }, { status: 403 });
}

type DriveItemRow = NonNullable<Awaited<ReturnType<typeof getDriveItem>>>;

export type MindMapState = {
	item: DriveItemRow;
	role: string;
	canWrite: boolean;
	doc: MindDoc;
	seq: number;
};

type MindMapRow = {
	file_id: string;
	seq: number;
	doc: string;
	drive_revision: number;
	file_synced_seq: number;
	updated_at: number;
};

async function readMapRow(db: D1Database, fileId: string): Promise<MindMapRow | null> {
	const row = await db
		.prepare(
			`SELECT file_id, seq, doc, drive_revision, file_synced_seq, updated_at
			 FROM ep_mind_maps WHERE file_id = ? LIMIT 1`,
		)
		.bind(fileId)
		.first<MindMapRow>();
	if (!row) return null;
	return {
		...row,
		seq: Number(row.seq),
		drive_revision: Number(row.drive_revision),
		file_synced_seq: Number(row.file_synced_seq),
		updated_at: Number(row.updated_at),
	};
}

async function readDriveDoc(env: CloudflareEnv, item: DriveItemRow): Promise<MindDoc> {
	const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
	const obj = await env.BUCKET.get(key).catch(() => null);
	if (obj && obj.size <= MAX_MAP_BYTES) {
		const stored = new Uint8Array(await obj.arrayBuffer());
		try {
			const plain = decryptDriveBytes(stored, env);
			const parsed = parseMindDoc(new TextDecoder().decode(plain));
			if (parsed) return parsed;
		} catch (error) {
			if (isDriveEncryptionError(error)) throw error;
		}
	}
	// Unreadable/foreign content (e.g. an empty .openmind uploaded by hand):
	// start from a blank map named after the file instead of failing to open.
	return blankMindDoc(mindDisplayName(item.name));
}

/**
 * Write the authoritative doc back to the Drive file: bucket bytes
 * (encrypted per policy), item size/revision, coalesced version row.
 * Best-effort — the ep_mind_maps row stays authoritative and the next
 * load/op retries while file_synced_seq lags seq.
 */
async function persistMindFile(
	env: CloudflareEnv,
	item: DriveItemRow,
	doc: MindDoc,
	seq: number,
	userId: string,
): Promise<void> {
	const rawBytes = new TextEncoder().encode(serializeMindDoc(doc));
	const encPolicy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
	const storedBytes = shouldEncryptDriveForUser(encPolicy, item.ownerId)
		? encryptDriveBytes(rawBytes, env)
		: rawBytes;
	const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
	await env.BUCKET.put(key, storedBytes, { httpMetadata: { contentType: MIND_MIME } });
	const db = getDb(env);
	const now = new Date();
	const claimed = await db
		.update(driveItems)
		.set({
			size: rawBytes.byteLength,
			contentType: MIND_MIME,
			updatedAt: now,
			revision: sql`${driveItems.revision} + 1`,
		})
		.where(eq(driveItems.id, item.id))
		.returning({ revision: driveItems.revision });
	const revision = claimed[0]?.revision ?? item.revision;
	await env.DB
		.prepare(
			`UPDATE ep_mind_maps SET drive_revision = ?, file_synced_seq = ?, updated_at = ?
			 WHERE file_id = ? AND seq = ?`,
		)
		.bind(revision, seq, now.getTime(), item.id, seq)
		.run()
		.catch(() => undefined);
	await recordDriveVersion(env.DB, env.BUCKET, {
		itemId: item.id,
		bytes: storedBytes,
		contentType: MIND_MIME,
		createdBy: userId,
		ownerId: item.ownerId,
		message: "Edited in OpenMind",
		coalesceWindowMs: 10 * 60_000,
	}).catch(() => undefined);
}

/**
 * Load a map the user may access, initializing/re-importing the realtime
 * row from the Drive file when needed. Returns null for missing, trashed,
 * non-mind or unshared files alike (no existence leak).
 */
export async function loadMindMap(
	env: CloudflareEnv,
	user: MindUser,
	fileId: string,
): Promise<MindMapState | null> {
	const db = getDb(env);
	const item = await getDriveItem(db, fileId);
	if (!item || item.kind !== "file" || item.trashedAt || item.uploadId) return null;
	if (!isMindFile(item.name, item.contentType)) return null;
	const role = await getDriveRole(db, user.id, item);
	if (!role) return null;
	if (await isQuarantined(env, item.id)) return null;

	await ensureMindTables(env.DB);
	let row = await readMapRow(env.DB, item.id);
	if (!row) {
		const doc = await readDriveDoc(env, item);
		const now = Date.now();
		await env.DB
			.prepare(
				`INSERT INTO ep_mind_maps (file_id, seq, doc, drive_revision, file_synced_seq, updated_at, updated_by)
				 VALUES (?, 0, ?, ?, 0, ?, ?)`,
			)
			.bind(item.id, serializeMindDoc(doc), item.revision, now, user.id)
			.run()
			.catch(() => undefined); // a peer initialized it first; re-read below
		row = await readMapRow(env.DB, item.id);
		if (!row) return null;
	}

	// The Drive file changed outside OpenMind (upload replace, WebDAV,
	// version restore): re-import it as a snapshot op so connected peers
	// converge on it instead of silently overwriting it with the next op.
	// Our own persists record drive_revision + updated_at, so they never
	// look external; a failed persist leaves item.updatedAt older than the
	// map row and is retried below rather than re-imported.
	if (
		row.drive_revision !== item.revision &&
		item.updatedAt.getTime() > row.updated_at &&
		row.file_synced_seq >= row.seq
	) {
		const doc = await readDriveDoc(env, item);
		const applied = await appendMindOps(env, item, user, [
			{ opId: newId("mop"), op: { type: "snapshot", doc } },
		], row.seq, { skipPersist: true });
		if (applied) {
			await env.DB
				.prepare(
					`UPDATE ep_mind_maps SET drive_revision = ?, file_synced_seq = ? WHERE file_id = ? AND seq = ?`,
				)
				.bind(item.revision, applied.seq, item.id, applied.seq)
				.run()
				.catch(() => undefined);
			row = (await readMapRow(env.DB, item.id)) ?? row;
		}
	}

	const doc = parseMindDoc(row.doc) ?? blankMindDoc(mindDisplayName(item.name));
	if (row.file_synced_seq < row.seq && canEditDrive(role)) {
		// A previous persist failed; retry so the Drive copy catches up.
		await persistMindFile(env, item, doc, row.seq, user.id).catch(() => undefined);
	}
	return { item, role, canWrite: canEditDrive(role), doc, seq: row.seq };
}

export type MindOpEnvelope = { opId: string; op: MindOp; baseSeq?: number };

export type AppendResult = {
	seq: number;
	applied: { opId: string; seq: number; applied: boolean; reason?: string }[];
	/** Op ids that overwrote a peer's same-node edit sequenced after baseSeq. */
	conflicts: string[];
	doc: MindDoc;
};

/**
 * Sequence ops onto a map: CAS on ep_mind_maps.seq is the serialization
 * point, so concurrent writers retry against the fresh doc instead of
 * losing each other's edits. Already-seen opIds are acked, not re-applied
 * (client resend after reconnect).
 */
export async function appendMindOps(
	env: CloudflareEnv,
	item: DriveItemRow,
	user: MindUser,
	envelopes: MindOpEnvelope[],
	_knownSeq?: number,
	options: { skipPersist?: boolean } = {},
): Promise<AppendResult | null> {
	await ensureMindTables(env.DB);
	for (let attempt = 0; attempt < 8; attempt += 1) {
		const row = await readMapRow(env.DB, item.id);
		if (!row) return null;
		let doc = parseMindDoc(row.doc) ?? blankMindDoc(mindDisplayName(item.name));

		// Idempotency + conflict detection against ops sequenced after the
		// sender's baseSeq.
		const minBase = Math.min(...envelopes.map((e) => e.baseSeq ?? row.seq));
		const { results: recent } = await env.DB
			.prepare(
				`SELECT seq, op_id, user_id, op FROM ep_mind_ops
				 WHERE file_id = ? AND seq > ? ORDER BY seq ASC LIMIT 1000`,
			)
			.bind(item.id, Math.max(0, minBase))
			.all<{ seq: number; op_id: string; user_id: string; op: string }>();
		const seen = new Map((recent ?? []).map((r) => [r.op_id, Number(r.seq)]));
		// Ops older than the retained window: check the exact ids too.
		for (const envelope of envelopes) {
			if (seen.has(envelope.opId)) continue;
			const existing = await env.DB
				.prepare(`SELECT seq FROM ep_mind_ops WHERE file_id = ? AND op_id = ? LIMIT 1`)
				.bind(item.id, envelope.opId)
				.first<{ seq: number }>();
			if (existing) seen.set(envelope.opId, Number(existing.seq));
		}

		const applied: AppendResult["applied"] = [];
		const conflicts: string[] = [];
		const toInsert: { seq: number; envelope: MindOpEnvelope }[] = [];
		let seq = row.seq;
		for (const envelope of envelopes) {
			const seenSeq = seen.get(envelope.opId);
			if (seenSeq !== undefined) {
				applied.push({ opId: envelope.opId, seq: seenSeq, applied: true, reason: "duplicate" });
				continue;
			}
			const peerOps = (recent ?? [])
				.filter((r) => r.user_id !== user.id && Number(r.seq) > (envelope.baseSeq ?? row.seq))
				.map((r) => {
					try {
						return JSON.parse(r.op) as MindOp;
					} catch {
						return null;
					}
				})
				.filter((op): op is MindOp => op !== null);
			if (peerOps.some((peer) => mindOpsConflict(peer, envelope.op))) {
				conflicts.push(envelope.opId);
			}
			const result = applyMindOp(doc, envelope.op);
			doc = result.doc;
			seq += 1;
			toInsert.push({ seq, envelope });
			applied.push({
				opId: envelope.opId,
				seq,
				applied: result.applied,
				...(result.reason ? { reason: result.reason } : {}),
			});
		}
		if (toInsert.length === 0) {
			return { seq: row.seq, applied, conflicts, doc };
		}

		const now = Date.now();
		const claim = await env.DB
			.prepare(
				`UPDATE ep_mind_maps SET seq = ?, doc = ?, updated_at = ?, updated_by = ?
				 WHERE file_id = ? AND seq = ?`,
			)
			.bind(seq, serializeMindDoc(doc), now, user.id, item.id, row.seq)
			.run();
		if (!claim.meta?.changes) continue; // a peer sequenced first; retry on fresh doc

		for (const { seq: opSeq, envelope } of toInsert) {
			await env.DB
				.prepare(
					`INSERT INTO ep_mind_ops (file_id, seq, op_id, user_id, op, created_at)
					 VALUES (?, ?, ?, ?, ?, ?)`,
				)
				.bind(item.id, opSeq, envelope.opId, user.id, JSON.stringify(envelope.op), now)
				.run()
				.catch(() => undefined);
		}
		// Retain a bounded catch-up window; older clients resync from the doc.
		await env.DB
			.prepare(`DELETE FROM ep_mind_ops WHERE file_id = ? AND seq <= ?`)
			.bind(item.id, seq - OPS_RETAINED)
			.run()
			.catch(() => undefined);

		if (!options.skipPersist) {
			await persistMindFile(env, item, doc, seq, user.id).catch(() => undefined);
		}
		return { seq, applied, conflicts, doc };
	}
	return null;
}

export type MindOpRecord = { seq: number; opId: string; userId: string; op: MindOp };

/** Ops after `since`, or null when the gap is older than the retained window (resync). */
export async function listMindOpsSince(
	env: CloudflareEnv,
	fileId: string,
	since: number,
	currentSeq: number,
): Promise<MindOpRecord[] | null> {
	if (since >= currentSeq) return [];
	const { results } = await env.DB
		.prepare(
			`SELECT seq, op_id, user_id, op FROM ep_mind_ops
			 WHERE file_id = ? AND seq > ? ORDER BY seq ASC LIMIT 1000`,
		)
		.bind(fileId, since)
		.all<{ seq: number; op_id: string; user_id: string; op: string }>();
	const rows = results ?? [];
	if (rows.length === 0 || Number(rows[0]!.seq) !== since + 1) return null;
	return rows.flatMap((row) => {
		try {
			return [
				{
					seq: Number(row.seq),
					opId: row.op_id,
					userId: row.user_id,
					op: JSON.parse(row.op) as MindOp,
				},
			];
		} catch {
			return [];
		}
	});
}

/* -------------------------------------------------------------- presence */

export type MindPresence = {
	userId: string;
	clientId: string;
	name: string;
	selectedNodeId: string | null;
	updatedAt: number;
};

export async function heartbeatMindPresence(
	env: CloudflareEnv,
	fileId: string,
	user: MindUser,
	clientId: string,
	selectedNodeId: string | null,
): Promise<void> {
	await ensureMindTables(env.DB);
	const now = Date.now();
	const updated = await env.DB
		.prepare(
			`UPDATE ep_mind_presence SET name = ?, selected_node_id = ?, updated_at = ?
			 WHERE file_id = ? AND user_id = ? AND client_id = ?`,
		)
		.bind(user.name || user.email, selectedNodeId, now, fileId, user.id, clientId)
		.run();
	if (!updated.meta?.changes) {
		await env.DB
			.prepare(
				`INSERT INTO ep_mind_presence (file_id, user_id, client_id, name, selected_node_id, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?)`,
			)
			.bind(fileId, user.id, clientId, user.name || user.email, selectedNodeId, now)
			.run()
			.catch(() => undefined);
	}
	await env.DB
		.prepare(`DELETE FROM ep_mind_presence WHERE file_id = ? AND updated_at < ?`)
		.bind(fileId, now - PRESENCE_TTL_MS * 4)
		.run()
		.catch(() => undefined);
}

export async function listMindPresence(env: CloudflareEnv, fileId: string): Promise<MindPresence[]> {
	await ensureMindTables(env.DB);
	const { results } = await env.DB
		.prepare(
			`SELECT user_id, client_id, name, selected_node_id, updated_at
			 FROM ep_mind_presence WHERE file_id = ? AND updated_at >= ?
			 ORDER BY name ASC LIMIT 100`,
		)
		.bind(fileId, Date.now() - PRESENCE_TTL_MS)
		.all<{
			user_id: string;
			client_id: string;
			name: string;
			selected_node_id: string | null;
			updated_at: number;
		}>();
	return (results ?? []).map((row) => ({
		userId: row.user_id,
		clientId: row.client_id,
		name: row.name,
		selectedNodeId: row.selected_node_id ?? null,
		updatedAt: Number(row.updated_at),
	}));
}

/* --------------------------------------------------------------- create */

export async function createMindFile(
	env: CloudflareEnv,
	user: MindUser,
	doc: MindDoc,
	parentId: string | null,
): Promise<{ id: string; name: string } | { error: NextResponse }> {
	const db = getDb(env);
	let ownerId = user.id;
	if (parentId) {
		const parent = await getDriveItem(db, parentId);
		if (!parent || parent.kind !== "folder" || parent.uploadId) {
			return { error: NextResponse.json({ error: "Target folder not found" }, { status: 404 }) };
		}
		const role = await getDriveRole(db, user.id, parent);
		if (!canEditDrive(role)) {
			return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
		}
		ownerId = parent.ownerId;
	}
	const clean = sanitizeMindDoc(doc) ?? blankMindDoc(doc.title);
	const name = normalizeDriveName(mindFileName(clean.title)) ?? mindFileName("Untitled mind map");
	const rawBytes = new TextEncoder().encode(serializeMindDoc(clean));
	const limit = await getDriveStorageLimit(env);
	if (limit !== null && (await getDriveStorageUsed(db, ownerId)) + rawBytes.byteLength > limit) {
		return {
			error: NextResponse.json(
				{ error: "Not enough Drive storage left for this file" },
				{ status: 413 },
			),
		};
	}
	let storedBytes: Uint8Array;
	try {
		const encPolicy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
		storedBytes = shouldEncryptDriveForUser(encPolicy, ownerId)
			? encryptDriveBytes(rawBytes, env)
			: rawBytes;
	} catch (error) {
		if (isDriveEncryptionError(error)) {
			return { error: NextResponse.json({ error: error.message }, { status: 503 }) };
		}
		throw error;
	}
	const id = newId("drv");
	const key = driveObjectKey(ownerId, id);
	await env.BUCKET.put(key, storedBytes, { httpMetadata: { contentType: MIND_MIME } });
	const now = new Date();
	await db.insert(driveItems).values({
		id,
		ownerId,
		parentId,
		kind: "file",
		name,
		r2Key: key,
		size: rawBytes.byteLength,
		contentType: MIND_MIME,
		createdAt: now,
		updatedAt: now,
	});
	await ensureMindTables(env.DB);
	await env.DB
		.prepare(
			`INSERT INTO ep_mind_maps (file_id, seq, doc, drive_revision, file_synced_seq, updated_at, updated_by)
			 VALUES (?, 0, ?, 0, 0, ?, ?)`,
		)
		.bind(id, serializeMindDoc(clean), now.getTime(), user.id)
		.run()
		.catch(() => undefined);
	await recordDriveVersion(env.DB, env.BUCKET, {
		itemId: id,
		bytes: storedBytes,
		contentType: MIND_MIME,
		createdBy: user.id,
		ownerId,
		message: "Created",
	}).catch(() => undefined);
	return { id, name };
}

/* -------------------------------------------------------------- convert */

export async function convertBranchToTasks(
	env: CloudflareEnv,
	user: MindUser,
	state: MindMapState,
	nodeId: string,
): Promise<{ list: string; count: number } | { error: NextResponse }> {
	if (!(await isWorkspaceModuleEnabled(env.DB, "tasks"))) {
		return { error: NextResponse.json({ error: "OpenTasks module is disabled" }, { status: 403 }) };
	}
	if (!(await orgAllowsModule(env.DB, user.id, "tasks"))) {
		return {
			error: NextResponse.json(
				{ error: "OpenTasks is disabled for your organization unit" },
				{ status: 403 },
			),
		};
	}
	const drafts = mindBranchToTasks(state.doc, nodeId);
	if (!drafts) return { error: NextResponse.json({ error: "Node not found" }, { status: 404 }) };
	await ensureTaskTables(env.DB);
	const list = state.doc.title.slice(0, 80) || "OpenMind";
	const now = Date.now();
	const existingList = await env.DB
		.prepare(`SELECT id FROM ep_task_lists WHERE user_id = ? AND name = ? LIMIT 1`)
		.bind(user.id, list)
		.first<{ id: string }>()
		.catch(() => null);
	if (!existingList) {
		await env.DB
			.prepare(`INSERT INTO ep_task_lists (id, user_id, name, created_at) VALUES (?, ?, ?, ?)`)
			.bind(newId("tlst"), user.id, list, now)
			.run()
			.catch(() => undefined);
	}
	for (const draft of drafts) {
		await env.DB
			.prepare(
				`INSERT INTO ep_tasks (id, user_id, list_name, title, notes, due_date, completed, starred, subtasks, source_url, assignee_id, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, NULL, 0, 0, ?, ?, NULL, ?, ?)`,
			)
			.bind(
				newId("tsk"),
				user.id,
				list,
				draft.title,
				draft.notes,
				JSON.stringify(draft.subtasks),
				`/mind/${state.item.id}`,
				now,
				now,
			)
			.run();
	}
	return { list, count: drafts.length };
}

export async function convertBranchToDoc(
	env: CloudflareEnv,
	user: MindUser,
	state: MindMapState,
	nodeId: string,
): Promise<{ id: string; name: string; url: string } | { error: NextResponse }> {
	if (!(await isWorkspaceModuleEnabled(env.DB, "docs"))) {
		return { error: NextResponse.json({ error: "OpenDocs module is disabled" }, { status: 403 }) };
	}
	if (!(await orgAllowsModule(env.DB, user.id, "docs"))) {
		return {
			error: NextResponse.json(
				{ error: "OpenDocs is disabled for your organization unit" },
				{ status: 403 },
			),
		};
	}
	const converted = mindBranchToDocHtml(state.doc, nodeId);
	if (!converted) return { error: NextResponse.json({ error: "Node not found" }, { status: 404 }) };
	// Same creation path as POST /api/workspace/files (kind=doc), inlined so
	// the new document lands next to the map with the map owner's quota.
	const db = getDb(env);
	const ownerId = state.item.ownerId;
	const name =
		normalizeDriveName(`${converted.title}.opendocs`) ?? "Untitled document.opendocs";
	const rawBytes = new TextEncoder().encode(converted.html);
	const limit = await getDriveStorageLimit(env);
	if (limit !== null && (await getDriveStorageUsed(db, ownerId)) + rawBytes.byteLength > limit) {
		return {
			error: NextResponse.json(
				{ error: "Not enough Drive storage left for this file" },
				{ status: 413 },
			),
		};
	}
	let storedBytes: Uint8Array;
	try {
		const encPolicy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
		storedBytes = shouldEncryptDriveForUser(encPolicy, ownerId)
			? encryptDriveBytes(rawBytes, env)
			: rawBytes;
	} catch (error) {
		if (isDriveEncryptionError(error)) {
			return { error: NextResponse.json({ error: error.message }, { status: 503 }) };
		}
		throw error;
	}
	const id = newId("drv");
	const key = driveObjectKey(ownerId, id);
	const contentType = "application/vnd.open-workspace.docs+html";
	await env.BUCKET.put(key, storedBytes, { httpMetadata: { contentType } });
	const now = new Date();
	await db.insert(driveItems).values({
		id,
		ownerId,
		parentId: state.item.parentId,
		kind: "file",
		name,
		r2Key: key,
		size: rawBytes.byteLength,
		contentType,
		createdAt: now,
		updatedAt: now,
	});
	await recordDriveVersion(env.DB, env.BUCKET, {
		itemId: id,
		bytes: storedBytes,
		contentType,
		createdBy: user.id,
		ownerId,
		message: "Created from OpenMind",
	}).catch(() => undefined);
	return { id, name, url: `/docs/${id}` };
}

