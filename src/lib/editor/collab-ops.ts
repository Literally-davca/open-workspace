/**
 * Operation model for realtime co-editing of the native Docs/Sheets/Slides
 * editors, shared by the browser client and the collab hub (server), which
 * sequences every op into a single total order per file room.
 *
 * Three op kinds cover the three document models without a CRDT dependency:
 * - `text`: OT-lite over a serialized state string (Docs HTML, Slides JSON).
 *   Components are retain/insert/delete; the hub transforms an incoming op
 *   against the ops sequenced since the sender's baseSeq, and clients
 *   transform their unacked op against incoming remote ops (classic OT
 *   client, one outstanding op + a composed buffer).
 * - `cells`: per-cell changes diffed from a Univer workbook snapshot
 *   (Sheets). Cells are independent, so server order is last-write-wins per
 *   cell and no transform is needed; the sender re-applies its cells on ack
 *   in case a remote op sequenced before it overwrote the same cell locally.
 * - `snapshot`: whole-state replacement for structural Sheets changes that
 *   are not cell edits (sheet add/rename, merges, …). Only accepted when
 *   based on the current room seq, so it can never silently drop a peer op
 *   sequenced in between — a stale snapshot is rejected and the sender
 *   resyncs instead.
 */

export type TextComponent = { r: number } | { i: string } | { d: number };

export type CellChange = {
	sheet: string;
	row: number;
	col: number;
	/** New Univer cell object, or null when the cell was cleared. */
	cell: Record<string, unknown> | null;
};

export type CollabOp =
	| { kind: "text"; ops: TextComponent[] }
	| { kind: "cells"; cells: CellChange[] }
	| { kind: "snapshot"; state: string };

const MAX_TEXT_COMPONENTS = 10_000;
const MAX_INSERT_CHARS = 2 * 1024 * 1024;
const MAX_CELLS_PER_OP = 5_000;
const MAX_SNAPSHOT_CHARS = 8 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Structural validation for ops arriving over the wire (hub side). */
export function validateCollabOp(value: unknown): CollabOp | null {
	if (!isRecord(value)) return null;
	if (value.kind === "text" && Array.isArray(value.ops)) {
		if (value.ops.length === 0 || value.ops.length > MAX_TEXT_COMPONENTS) return null;
		let insertChars = 0;
		for (const component of value.ops) {
			if (!isRecord(component)) return null;
			const keys = Object.keys(component);
			if (keys.length !== 1) return null;
			if ("r" in component) {
				if (!Number.isInteger(component.r) || (component.r as number) <= 0) return null;
			} else if ("d" in component) {
				if (!Number.isInteger(component.d) || (component.d as number) <= 0) return null;
			} else if ("i" in component) {
				if (typeof component.i !== "string" || component.i.length === 0) return null;
				insertChars += component.i.length;
				if (insertChars > MAX_INSERT_CHARS) return null;
			} else {
				return null;
			}
		}
		return { kind: "text", ops: value.ops as TextComponent[] };
	}
	if (value.kind === "cells" && Array.isArray(value.cells)) {
		if (value.cells.length === 0 || value.cells.length > MAX_CELLS_PER_OP) return null;
		for (const change of value.cells) {
			if (!isRecord(change)) return null;
			if (typeof change.sheet !== "string" || change.sheet.length === 0 || change.sheet.length > 128) return null;
			if (!Number.isInteger(change.row) || (change.row as number) < 0 || (change.row as number) > 1_000_000) return null;
			if (!Number.isInteger(change.col) || (change.col as number) < 0 || (change.col as number) > 100_000) return null;
			if (change.cell !== null && !isRecord(change.cell)) return null;
		}
		return { kind: "cells", cells: value.cells as CellChange[] };
	}
	if (value.kind === "snapshot" && typeof value.state === "string") {
		if (value.state.length > MAX_SNAPSHOT_CHARS) return null;
		return { kind: "snapshot", state: value.state };
	}
	return null;
}

/** Merge adjacent components and drop a trailing retain (it is implicit). */
export function normalizeTextOp(ops: TextComponent[]): TextComponent[] {
	const out: TextComponent[] = [];
	for (const component of ops) {
		const last = out[out.length - 1];
		if ("r" in component) {
			if (component.r <= 0) continue;
			if (last && "r" in last) last.r += component.r;
			else out.push({ r: component.r });
		} else if ("d" in component) {
			if (component.d <= 0) continue;
			if (last && "d" in last) last.d += component.d;
			else out.push({ d: component.d });
		} else {
			if (!component.i) continue;
			if (last && "i" in last) last.i += component.i;
			else out.push({ i: component.i });
		}
	}
	if (out.length > 0 && "r" in out[out.length - 1]!) out.pop();
	return out;
}

/**
 * Single-splice diff (common prefix/suffix). Typing, paste and formatting
 * changes in the editors all reduce to one splice of the serialized state,
 * which keeps ops small and transform trivially correct.
 */
export function diffText(before: string, after: string): CollabOp | null {
	if (before === after) return null;
	let prefix = 0;
	const maxPrefix = Math.min(before.length, after.length);
	while (prefix < maxPrefix && before[prefix] === after[prefix]) prefix += 1;
	let suffix = 0;
	while (
		suffix < before.length - prefix &&
		suffix < after.length - prefix &&
		before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
	) {
		suffix += 1;
	}
	const ops: TextComponent[] = [];
	if (prefix > 0) ops.push({ r: prefix });
	const deleted = before.length - prefix - suffix;
	if (deleted > 0) ops.push({ d: deleted });
	const inserted = after.slice(prefix, after.length - suffix);
	if (inserted) ops.push({ i: inserted });
	return { kind: "text", ops: normalizeTextOp(ops) };
}

export function applyTextOp(doc: string, ops: TextComponent[]): string {
	let out = "";
	let pos = 0;
	for (const component of ops) {
		if ("r" in component) {
			if (pos + component.r > doc.length) throw new Error("text op retain past end");
			out += doc.slice(pos, pos + component.r);
			pos += component.r;
		} else if ("d" in component) {
			if (pos + component.d > doc.length) throw new Error("text op delete past end");
			pos += component.d;
		} else {
			out += component.i;
		}
	}
	out += doc.slice(pos);
	return out;
}

type OpIterator = {
	peek: () => TextComponent | null;
	next: (take?: number) => TextComponent | null;
};

function opIterator(ops: TextComponent[]): OpIterator {
	let index = 0;
	let offset = 0;
	const peek = (): TextComponent | null => {
		const component = ops[index];
		if (!component) return null;
		if ("i" in component) return { i: component.i.slice(offset) };
		if ("r" in component) return { r: component.r - offset };
		return { d: component.d - offset };
	};
	const next = (take?: number): TextComponent | null => {
		const component = peek();
		if (!component) return null;
		const remaining = "i" in component ? component.i.length : "r" in component ? component.r : component.d;
		const amount = take === undefined ? remaining : Math.min(take, remaining);
		offset += amount;
		const original = ops[index]!;
		const originalLength = "i" in original ? original.i.length : "r" in original ? original.r : original.d;
		if (offset >= originalLength) {
			index += 1;
			offset = 0;
		}
		if ("i" in component) return { i: component.i.slice(0, amount) };
		if ("r" in component) return { r: amount };
		return { d: amount };
	};
	return { peek, next };
}

function componentLength(component: TextComponent): number {
	return "i" in component ? component.i.length : "r" in component ? component.r : component.d;
}

/** compose(a, b): one op with the effect of applying a then b. */
export function composeTextOps(a: TextComponent[], b: TextComponent[]): TextComponent[] {
	const iterA = opIterator(a);
	const iterB = opIterator(b);
	const out: TextComponent[] = [];
	for (;;) {
		const compB = iterB.peek();
		if (compB && "i" in compB) {
			out.push(iterB.next()!);
			continue;
		}
		const compA = iterA.peek();
		if (!compA && !compB) break;
		if (!compA) {
			out.push(iterB.next()!);
			continue;
		}
		if (!compB) {
			out.push(iterA.next()!);
			continue;
		}
		if ("d" in compA) {
			out.push(iterA.next()!);
			continue;
		}
		const take = Math.min(componentLength(compA), componentLength(compB));
		const partA = iterA.next(take)!;
		const partB = iterB.next(take)!;
		if ("r" in partB) out.push(partA);
		else if ("d" in partB && "i" in partA) {
			// Inserted then deleted: cancels out.
		} else if ("d" in partB) out.push({ d: take });
	}
	return normalizeTextOp(out);
}

/**
 * Transform two ops based on the same document: returns [a', b'] such that
 * apply(apply(doc, a), b') === apply(apply(doc, b), a'). On an
 * insert/insert tie at the same position `a` wins (its text lands first);
 * both the hub (a = incoming op) and the authoring client (a = its own
 * outstanding op) pick the same winner, which is what makes them converge.
 */
export function transformTextOps(a: TextComponent[], b: TextComponent[]): [TextComponent[], TextComponent[]] {
	const iterA = opIterator(a);
	const iterB = opIterator(b);
	const aPrime: TextComponent[] = [];
	const bPrime: TextComponent[] = [];
	for (;;) {
		const compA = iterA.peek();
		const compB = iterB.peek();
		if (!compA && !compB) break;
		if (compA && "i" in compA) {
			aPrime.push(iterA.next()!);
			bPrime.push({ r: componentLength(compA) });
			continue;
		}
		if (compB && "i" in compB) {
			bPrime.push(iterB.next()!);
			aPrime.push({ r: componentLength(compB) });
			continue;
		}
		if (!compA) {
			// b retains/deletes past a's end (a's trailing retain is implicit).
			const rest = iterB.next()!;
			bPrime.push(rest);
			aPrime.push({ r: componentLength(rest) });
			continue;
		}
		if (!compB) {
			const rest = iterA.next()!;
			aPrime.push(rest);
			bPrime.push({ r: componentLength(rest) });
			continue;
		}
		const take = Math.min(componentLength(compA), componentLength(compB));
		const partA = iterA.next(take)!;
		const partB = iterB.next(take)!;
		if ("d" in partA && "d" in partB) {
			// Both deleted the same range: nothing left for either.
		} else if ("d" in partA) {
			aPrime.push({ d: take });
		} else if ("d" in partB) {
			bPrime.push({ d: take });
		} else {
			aPrime.push({ r: take });
			bPrime.push({ r: take });
		}
	}
	return [normalizeTextOp(aPrime), normalizeTextOp(bPrime)];
}

/** Apply any collab op to a serialized document state. Throws on bad ops. */
export function applyCollabOp(state: string, op: CollabOp): string {
	if (op.kind === "snapshot") return op.state;
	if (op.kind === "text") return applyTextOp(state, op.ops);
	return applyCellsToWorkbook(state, op.cells);
}

/**
 * Transform a pair of concurrent ops. Only text/text needs real OT; cells
 * commute by server order (last write wins per cell), and snapshots are
 * sequenced only when current, so they never transform against a peer op.
 */
export function transformCollabPair(a: CollabOp, b: CollabOp): [CollabOp, CollabOp] {
	if (a.kind === "text" && b.kind === "text") {
		const [aPrime, bPrime] = transformTextOps(a.ops, b.ops);
		return [
			{ kind: "text", ops: aPrime },
			{ kind: "text", ops: bPrime },
		];
	}
	return [a, b];
}

/** Compose two sequential ops from the same author into one. */
export function composeCollabOps(a: CollabOp, b: CollabOp): CollabOp {
	if (b.kind === "snapshot") return b;
	if (a.kind === "snapshot") {
		return { kind: "snapshot", state: applyCollabOp(a.state, b) };
	}
	if (a.kind === "text" && b.kind === "text") {
		return { kind: "text", ops: composeTextOps(a.ops, b.ops) };
	}
	if (a.kind === "cells" && b.kind === "cells") {
		const byKey = new Map<string, CellChange>();
		for (const change of [...a.cells, ...b.cells]) {
			byKey.set(`${change.sheet}:${change.row}:${change.col}`, change);
		}
		return { kind: "cells", cells: Array.from(byKey.values()) };
	}
	// Mixed kinds never occur within one editor; the newer op wins.
	return b;
}

export function isEmptyCollabOp(op: CollabOp): boolean {
	if (op.kind === "text") return op.ops.length === 0;
	if (op.kind === "cells") return op.cells.length === 0;
	return false;
}

// --- Sheets: cell diffs over Univer workbook snapshots ---------------------

type WorkbookSnapshot = {
	sheets?: Record<string, { cellData?: Record<string, Record<string, unknown>> } & Record<string, unknown>>;
	[key: string]: unknown;
};

function parseWorkbook(state: string): WorkbookSnapshot | null {
	try {
		const parsed = JSON.parse(state) as unknown;
		return isRecord(parsed) ? (parsed as WorkbookSnapshot) : null;
	} catch {
		return null;
	}
}

/** Workbook JSON with every sheet's cellData removed (structural part). */
function workbookStructure(snapshot: WorkbookSnapshot): string {
	const sheets: Record<string, unknown> = {};
	for (const [sheetId, sheet] of Object.entries(snapshot.sheets ?? {})) {
		const { cellData: _cellData, ...rest } = sheet ?? {};
		sheets[sheetId] = rest;
	}
	return JSON.stringify({ ...snapshot, sheets });
}

/**
 * Diff two serialized Univer workbooks. Pure cell edits become a `cells`
 * op; anything structural (new/renamed sheet, merges, styles outside
 * cellData, …) becomes a `snapshot` op. Returns null when identical.
 */
export function diffWorkbook(before: string, after: string): CollabOp | null {
	if (before === after) return null;
	const prev = parseWorkbook(before);
	const next = parseWorkbook(after);
	if (!prev || !next) return { kind: "snapshot", state: after };
	if (workbookStructure(prev) !== workbookStructure(next)) {
		return { kind: "snapshot", state: after };
	}
	const cells: CellChange[] = [];
	for (const sheetId of Object.keys(next.sheets ?? {})) {
		const prevCells = prev.sheets?.[sheetId]?.cellData ?? {};
		const nextCells = next.sheets?.[sheetId]?.cellData ?? {};
		const rows = new Set([...Object.keys(prevCells), ...Object.keys(nextCells)]);
		for (const rowKey of rows) {
			const prevRow = prevCells[rowKey] ?? {};
			const nextRow = nextCells[rowKey] ?? {};
			const cols = new Set([...Object.keys(prevRow), ...Object.keys(nextRow)]);
			for (const colKey of cols) {
				const prevCell = prevRow[colKey] ?? null;
				const nextCell = nextRow[colKey] ?? null;
				if (JSON.stringify(prevCell) === JSON.stringify(nextCell)) continue;
				cells.push({
					sheet: sheetId,
					row: Number(rowKey),
					col: Number(colKey),
					cell: isRecord(nextCell) ? nextCell : null,
				});
				if (cells.length > MAX_CELLS_PER_OP) return { kind: "snapshot", state: after };
			}
		}
	}
	return cells.length > 0 ? { kind: "cells", cells } : null;
}

export function applyCellsToWorkbook(state: string, cells: CellChange[]): string {
	const snapshot = parseWorkbook(state);
	if (!snapshot) throw new Error("workbook state is not JSON");
	snapshot.sheets ??= {};
	for (const change of cells) {
		const sheet = (snapshot.sheets[change.sheet] ??= {});
		sheet.cellData ??= {};
		const rowKey = String(change.row);
		const colKey = String(change.col);
		if (change.cell === null) {
			if (sheet.cellData[rowKey]) {
				delete sheet.cellData[rowKey]![colKey];
				if (Object.keys(sheet.cellData[rowKey]!).length === 0) delete sheet.cellData[rowKey];
			}
		} else {
			(sheet.cellData[rowKey] ??= {})[colKey] = change.cell;
		}
	}
	return JSON.stringify(snapshot);
}
