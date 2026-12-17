// Drive listing benchmark: same seeded SQLite DB, old queries/indexes vs new.
// Run from repo root: node /tmp/drive-bench.mjs
import Database from "better-sqlite3";

const db = new Database(":memory:");
db.exec(`
CREATE TABLE drive_items (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, parent_id TEXT, kind TEXT NOT NULL,
 name TEXT NOT NULL, r2_key TEXT, size INTEGER NOT NULL DEFAULT 0, content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
 upload_id TEXT, upload_part_size INTEGER, upload_fingerprint TEXT, link_token TEXT, revision INTEGER NOT NULL DEFAULT 0,
 trashed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX drive_items_owner_parent_idx ON drive_items (owner_id, parent_id);
CREATE UNIQUE INDEX drive_items_link_token_idx ON drive_items (link_token);
CREATE TABLE drive_shares (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'view', created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX drive_shares_item_user_idx ON drive_shares (item_id, user_id);
CREATE INDEX drive_shares_user_idx ON drive_shares (user_id);
CREATE TABLE ep_drive_stars (user_id TEXT NOT NULL, item_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, item_id));
CREATE TABLE ep_shared_drives (id TEXT PRIMARY KEY, name TEXT NOT NULL);
`);
const ins = db.prepare(`INSERT INTO drive_items VALUES (?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL,0,?,?,?)`);
const now = 1_700_000_000;
let seq = 0;
const add = (owner, parent, kind, name, updated, trashed = null) => {
	const id = `drv_${seq++}`;
	ins.run(id, owner, parent, kind, name, kind === "file" ? `obj/${id}` : null, 1024 + (seq % 5000), "application/pdf", trashed, now - 86400 * 365, updated);
	return id;
};
db.exec("BEGIN");
// Owner: 300 folders in a tree (depth ~4), 10000 files; one big folder holds 2000.
const folders = [];
for (let i = 0; i < 300; i++) folders.push(add("me", i < 10 ? null : folders[Math.floor((i - 10) / 3)], "folder", `Folder ${i}`, now - i * 100));
const big = folders[0];
for (let i = 0; i < 2000; i++) add("me", big, "file", `big-${i}.pdf`, now - i * 60);
for (let i = 0; i < 8000; i++) add("me", folders[10 + (i % 290)], "file", i % 997 === 0 ? `invoice-2026-${i}.pdf` : `doc-${i}.pdf`, now - i * 37);
for (let i = 0; i < 500; i++) add("me", null, "file", `trashed-${i}.pdf`, now - i * 50, now - i * 50);
// Other users: 5000 files (noise for parent/search scans), 1000 shared with me, 300 starred by me.
const otherFolders = [];
for (let i = 0; i < 50; i++) otherFolders.push(add("other", null, "folder", `Other ${i}`, now - i));
const sharedIds = [];
for (let i = 0; i < 5000; i++) { const id = add("other", otherFolders[i % 50], "file", `shared-doc-${i}.pdf`, now - i * 41); if (i < 1000) sharedIds.push(id); }
const share = db.prepare(`INSERT INTO drive_shares VALUES (?,?, 'me', 'view', ?)`);
sharedIds.forEach((id, i) => share.run(`shr_${i}`, id, now - i * 10));
const star = db.prepare(`INSERT INTO ep_drive_stars VALUES ('me', ?, ?)`);
for (let i = 0; i < 300; i++) star.run(`drv_${300 + i * 20}`, now - i * 10);
for (let i = 0; i < 200; i++) db.prepare(`INSERT INTO ep_shared_drives VALUES (?, ?)`).run(`sd_${i}`, `Shared ${i}`);
db.exec("COMMIT");
console.log(`rows: drive_items=${db.prepare("SELECT count(*) c FROM drive_items").get().c}`);

function median(fn, runs = 25) {
	fn(); // warm
	const times = [];
	let out;
	for (let i = 0; i < runs; i++) { const t = performance.now(); out = fn(); times.push(performance.now() - t); }
	times.sort((a, b) => a - b);
	return { ms: times[Math.floor(times.length / 2)], rows: Array.isArray(out) ? out.length : out };
}
const COLS = "id, kind, name, size, content_type, parent_id, owner_id, link_token, trashed_at, created_at, updated_at";
let queries = 0;
const one = (sql, ...args) => { queries++; return db.prepare(sql).get(...args); };

// --- OLD behaviour (current code paths) ---
function oldWithoutTrashed(rows) { // sequential per-ancestor getDriveItem, memoised per folder
	const memo = new Map();
	return rows.filter((row) => {
		let cur = row.parent_id, hidden = false; const path = [];
		while (cur) { if (memo.has(cur)) { hidden = memo.get(cur); break; } const f = one("SELECT * FROM drive_items WHERE id = ?", cur); path.push(cur); if (!f) break; if (f.trashed_at) { hidden = true; break; } cur = f.parent_id; }
		for (const id of path) memo.set(id, hidden);
		return !hidden;
	});
}
function oldStarredRoles(rows) { // getDriveRole per item: chain walk + shares query
	for (const row of rows) {
		let cur = row; const chain = [row.id];
		while (cur.parent_id) { cur = one("SELECT * FROM drive_items WHERE id = ?", cur.parent_id); if (!cur) break; chain.push(cur.id); }
		if (row.owner_id !== "me") one(`SELECT role FROM drive_shares WHERE user_id='me' AND item_id IN (${chain.map(() => "?").join(",")})`, ...chain);
	}
}
const old = {
	folder: () => db.prepare("SELECT * FROM drive_items WHERE parent_id=? AND trashed_at IS NULL AND upload_id IS NULL").all(big),
	recent: () => oldWithoutTrashed(db.prepare("SELECT * FROM drive_items WHERE owner_id='me' AND kind='file' AND trashed_at IS NULL AND upload_id IS NULL ORDER BY updated_at DESC LIMIT 100").all()),
	search: () => db.prepare("SELECT * FROM drive_items WHERE owner_id='me' AND trashed_at IS NULL AND upload_id IS NULL AND name LIKE '%invoice-2026%' ESCAPE '!' ORDER BY updated_at DESC LIMIT 200").all(),
	shared: () => oldWithoutTrashed(db.prepare("SELECT i.* FROM drive_shares s JOIN drive_items i ON i.id=s.item_id WHERE s.user_id='me' AND i.trashed_at IS NULL AND i.upload_id IS NULL ORDER BY s.created_at DESC").all()),
	trash: () => db.prepare("SELECT * FROM drive_items WHERE owner_id='me' AND trashed_at IS NOT NULL ORDER BY trashed_at DESC").all(),
	starred: () => { const ids = db.prepare("SELECT item_id FROM ep_drive_stars WHERE user_id='me' ORDER BY created_at DESC LIMIT 200").all().map((r) => r.item_id);
		const rows = db.prepare(`SELECT * FROM drive_items WHERE id IN (${ids.map(() => "?").join(",")}) AND trashed_at IS NULL AND upload_id IS NULL ORDER BY updated_at DESC`).all(...ids);
		const vis = oldWithoutTrashed(rows); oldStarredRoles(vis); return vis; },
	storage: () => db.prepare("SELECT coalesce(sum(size),0) t FROM drive_items WHERE owner_id='me'").get().t,
	folders: () => oldWithoutTrashed(db.prepare("SELECT * FROM drive_items WHERE owner_id='me' AND kind='folder' AND trashed_at IS NULL LIMIT 2000").all()),
};
console.log("\nEXPLAIN (old):");
for (const [label, sql, arg] of [
	["folder", "SELECT * FROM drive_items WHERE parent_id=? AND trashed_at IS NULL AND upload_id IS NULL", big],
	["recent", "SELECT * FROM drive_items WHERE owner_id='me' AND kind='file' AND trashed_at IS NULL ORDER BY updated_at DESC LIMIT 100"],
	["trash", "SELECT * FROM drive_items WHERE owner_id='me' AND trashed_at IS NOT NULL ORDER BY trashed_at DESC"],
	["shared", "SELECT i.* FROM drive_shares s JOIN drive_items i ON i.id=s.item_id WHERE s.user_id='me' AND i.trashed_at IS NULL AND i.upload_id IS NULL ORDER BY s.created_at DESC"],
]) console.log(label, db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(arg ? [arg] : [])).map((r) => r.detail).join(" | "));

const before = {};
for (const [k, fn] of Object.entries(old)) { queries = 0; const r = median(fn); before[k] = { ...r, queries: Math.round(queries / 26) }; }

// --- NEW: indexes from migration 0136 + bounded/batched queries ---
db.exec(`
CREATE INDEX IF NOT EXISTS drive_items_parent_idx ON drive_items (parent_id, trashed_at, updated_at);
CREATE INDEX IF NOT EXISTS drive_items_owner_updated_idx ON drive_items (owner_id, trashed_at, updated_at);
CREATE INDEX IF NOT EXISTS drive_shares_user_created_idx ON drive_shares (user_id, created_at, item_id, role);
CREATE INDEX IF NOT EXISTS ep_drive_stars_user_created_idx ON ep_drive_stars (user_id, created_at);
`);
function newWithoutTrashed(rows) { // level-batched IN queries, only needed columns
	const known = new Map(); let frontier = [...new Set(rows.map((r) => r.parent_id).filter(Boolean))];
	const parentOf = new Map(), trashed = new Set();
	while (frontier.length) {
		const next = [];
		for (let i = 0; i < frontier.length; i += 50) {
			const slice = frontier.slice(i, i + 50); queries++;
			for (const f of db.prepare(`SELECT id, parent_id, trashed_at FROM drive_items WHERE id IN (${slice.map(() => "?").join(",")})`).all(...slice)) {
				parentOf.set(f.id, f.parent_id); if (f.trashed_at) trashed.add(f.id);
				if (f.parent_id && !parentOf.has(f.parent_id)) next.push(f.parent_id);
			}
		}
		frontier = [...new Set(next)];
	}
	const hidden = (id) => { let cur = id; while (cur) { if (known.has(cur)) return known.get(cur); if (trashed.has(cur)) { known.set(id, true); return true; } cur = parentOf.get(cur); } known.set(id, false); return false; };
	return rows.filter((r) => !r.parent_id || !hidden(r.parent_id));
}
function newStarredRoles(rows) { // one batched ancestor walk + chunked shares lookup (owners short-circuit)
	const need = rows.filter((r) => r.owner_id !== "me");
	if (!need.length) return;
	const parentOf = new Map(rows.map((r) => [r.id, r.parent_id]));
	let frontier = [...new Set(need.map((r) => r.parent_id).filter(Boolean))];
	while (frontier.length) { const next = [];
		for (let i = 0; i < frontier.length; i += 50) { const slice = frontier.slice(i, i + 50); queries++;
			for (const f of db.prepare(`SELECT id, parent_id FROM drive_items WHERE id IN (${slice.map(() => "?").join(",")})`).all(...slice)) { parentOf.set(f.id, f.parent_id); if (f.parent_id && !parentOf.has(f.parent_id)) next.push(f.parent_id); } }
		frontier = [...new Set(next)]; }
	const chainIds = [...parentOf.keys()];
	for (let i = 0; i < chainIds.length; i += 50) { const slice = chainIds.slice(i, i + 50); queries++;
		db.prepare(`SELECT item_id, role FROM drive_shares WHERE user_id='me' AND item_id IN (${slice.map(() => "?").join(",")})`).all(...slice); }
}
const PAGE = 1001; // limit 1000 + hasMore probe
const neu = {
	folder: () => db.prepare(`SELECT ${COLS} FROM drive_items WHERE parent_id=? AND trashed_at IS NULL AND upload_id IS NULL ORDER BY updated_at DESC LIMIT ${PAGE}`).all(big),
	recent: () => newWithoutTrashed(db.prepare(`SELECT ${COLS} FROM drive_items WHERE owner_id='me' AND kind='file' AND trashed_at IS NULL AND upload_id IS NULL ORDER BY updated_at DESC LIMIT 101`).all()),
	search: () => db.prepare(`SELECT ${COLS} FROM drive_items WHERE owner_id='me' AND trashed_at IS NULL AND upload_id IS NULL AND name LIKE '%invoice-2026%' ESCAPE '!' ORDER BY updated_at DESC LIMIT 201`).all(),
	shared: () => newWithoutTrashed(db.prepare(`SELECT ${COLS.split(", ").map((c) => "i." + c).join(", ")} FROM drive_shares s JOIN drive_items i ON i.id=s.item_id WHERE s.user_id='me' AND i.trashed_at IS NULL AND i.upload_id IS NULL ORDER BY s.created_at DESC LIMIT ${PAGE}`).all()),
	trash: () => db.prepare(`SELECT ${COLS} FROM drive_items WHERE owner_id='me' AND trashed_at IS NOT NULL ORDER BY trashed_at DESC LIMIT ${PAGE}`).all(),
	starred: () => { const ids = db.prepare("SELECT item_id FROM ep_drive_stars WHERE user_id='me' ORDER BY created_at DESC LIMIT 200").all().map((r) => r.item_id);
		const rows = db.prepare(`SELECT ${COLS} FROM drive_items WHERE id IN (${ids.map(() => "?").join(",")}) AND trashed_at IS NULL AND upload_id IS NULL ORDER BY updated_at DESC`).all(...ids);
		const vis = newWithoutTrashed(rows); newStarredRoles(vis); return vis; },
	storage: old.storage,
	folders: () => newWithoutTrashed(db.prepare("SELECT id, name, parent_id FROM drive_items WHERE owner_id='me' AND kind='folder' AND trashed_at IS NULL LIMIT 2000").all()),
};
console.log("\nEXPLAIN (new):");
for (const [label, sql, arg] of [
	["folder", `SELECT ${COLS} FROM drive_items WHERE parent_id=? AND trashed_at IS NULL AND upload_id IS NULL ORDER BY updated_at DESC LIMIT 1001`, big],
	["recent", `SELECT ${COLS} FROM drive_items WHERE owner_id='me' AND kind='file' AND trashed_at IS NULL ORDER BY updated_at DESC LIMIT 101`],
	["trash", `SELECT ${COLS} FROM drive_items WHERE owner_id='me' AND trashed_at IS NOT NULL ORDER BY trashed_at DESC LIMIT 1001`],
	["shared", `SELECT ${COLS.split(", ").map((c) => "i." + c).join(", ")} FROM drive_shares s JOIN drive_items i ON i.id=s.item_id WHERE s.user_id='me' AND i.trashed_at IS NULL AND i.upload_id IS NULL ORDER BY s.created_at DESC LIMIT 1001`],
]) console.log(label, db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(arg ? [arg] : [])).map((r) => r.detail).join(" | "));

console.log("\nview      before_ms  after_ms  speedup  rows_b->a  extra_queries_b->a");
for (const k of Object.keys(old)) {
	queries = 0; const r = median(neu[k]); const q = Math.round(queries / 26);
	const b = before[k];
	console.log(`${k.padEnd(9)} ${b.ms.toFixed(3).padStart(9)} ${r.ms.toFixed(3).padStart(9)} ${(b.ms / r.ms).toFixed(1).padStart(7)}x  ${b.rows}->${r.rows}  ${b.queries}->${q}`);
}
const payload = (rows) => JSON.stringify(rows).length;
console.log(`\nfolder payload bytes: old=${payload(old.folder())} new(page1000)=${payload(neu.folder().slice(0, 1000))}`);
