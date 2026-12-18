/**
 * Bulk rename planning for Drive: pure name computation, no I/O, so the API
 * route and the dialog preview share exactly one implementation.
 *
 * Pattern mode placeholders:
 *   {name}  original base name without extension
 *   {ext}   extension including the dot ("" when there is none)
 *   {n}     sequence number, {n:03} zero-padded to the given width
 *   {date}  today as YYYY-MM-DD
 * When the pattern has no {ext}, the original extension is appended, so
 * "Foto {n:03}" turns IMG_1.jpg into "Foto 001.jpg".
 *
 * Find/replace mode replaces a literal string (or a regular expression when
 * regex is set) in the full name, extension included.
 */

export type BulkRenameSpec =
	| { mode: "pattern"; pattern: string; startAt?: number; step?: number }
	| { mode: "replace"; find: string; replace: string; regex?: boolean; caseSensitive?: boolean };

export type BulkRenameItem = {
	id: string;
	name: string;
	kind: "file" | "folder";
	/** Collision scope (e.g. owner + parent folder); items in different groups may share a target name. */
	group?: string;
};
export type BulkRenameResult = { id: string; from: string; to: string | null; error?: string };

export const MAX_BULK_RENAME_PATTERN = 200;

function splitExtension(name: string, kind: "file" | "folder"): { base: string; ext: string } {
	if (kind === "folder") return { base: name, ext: "" };
	const dot = name.lastIndexOf(".");
	// ".gitignore" and "archive." have no usable extension.
	if (dot <= 0 || dot === name.length - 1) return { base: name, ext: "" };
	return { base: name.slice(0, dot), ext: name.slice(dot) };
}

/** Same cleaning as normalizeDriveName, kept local so this module stays dependency-free. */
function cleanName(value: string): string | null {
	const name = value.replace(/[\u0000-\u001f/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 255).replace(/[\ud800-\udbff]$/, "");
	return name && name !== "." && name !== ".." ? name : null;
}

export function validateBulkRenameSpec(spec: unknown): BulkRenameSpec | null {
	if (!spec || typeof spec !== "object") return null;
	const raw = spec as Record<string, unknown>;
	if (raw.mode === "pattern") {
		if (typeof raw.pattern !== "string" || !raw.pattern.trim() || raw.pattern.length > MAX_BULK_RENAME_PATTERN) return null;
		const startAt = raw.startAt === undefined ? 1 : raw.startAt;
		const step = raw.step === undefined ? 1 : raw.step;
		if (!Number.isInteger(startAt) || (startAt as number) < 0 || (startAt as number) > 999_999) return null;
		if (!Number.isInteger(step) || (step as number) < 1 || (step as number) > 10_000) return null;
		return { mode: "pattern", pattern: raw.pattern, startAt: startAt as number, step: step as number };
	}
	if (raw.mode === "replace") {
		if (typeof raw.find !== "string" || !raw.find || raw.find.length > MAX_BULK_RENAME_PATTERN) return null;
		if (typeof raw.replace !== "string" || raw.replace.length > MAX_BULK_RENAME_PATTERN) return null;
		if (raw.regex) {
			try {
				new RegExp(raw.find);
			} catch {
				return null;
			}
		}
		return {
			mode: "replace",
			find: raw.find,
			replace: raw.replace,
			regex: !!raw.regex,
			caseSensitive: raw.caseSensitive !== false,
		};
	}
	return null;
}

function patternName(pattern: string, item: BulkRenameItem, sequence: number, today: string): string {
	const { base, ext } = splitExtension(item.name, item.kind);
	let usedExt = false;
	const rendered = pattern.replace(/\{(name|ext|date|n(?::0(\d{1,2}))?)\}/g, (_match, token: string, width?: string) => {
		if (token === "name") return base;
		if (token === "ext") {
			usedExt = true;
			return ext;
		}
		if (token === "date") return today;
		return width ? String(sequence).padStart(Number(width), "0") : String(sequence);
	});
	return usedExt ? rendered : rendered + ext;
}

/**
 * Computes the new name for every item, in the given order (the sequence
 * follows the caller's ordering). Items whose name would not change, become
 * invalid, or collide with another planned name get an error instead of a
 * target, so the caller can report them per item and rename the rest.
 * Collisions with items outside the selection are the caller's check.
 */
export function planBulkRename(
	items: BulkRenameItem[],
	spec: BulkRenameSpec,
	now = new Date(),
): BulkRenameResult[] {
	const today = now.toISOString().slice(0, 10);
	const results: BulkRenameResult[] = items.map((item, index) => {
		let raw: string;
		if (spec.mode === "pattern") {
			raw = patternName(spec.pattern, item, (spec.startAt ?? 1) + index * (spec.step ?? 1), today);
		} else if (spec.regex) {
			raw = item.name.replace(new RegExp(spec.find, spec.caseSensitive === false ? "gi" : "g"), spec.replace);
		} else if (spec.caseSensitive === false) {
			raw = item.name.replace(new RegExp(spec.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), spec.replace);
		} else {
			raw = item.name.split(spec.find).join(spec.replace);
		}
		const to = cleanName(raw);
		if (!to) return { id: item.id, from: item.name, to: null, error: "invalid_name" };
		if (to === item.name) return { id: item.id, from: item.name, to: null, error: "unchanged" };
		return { id: item.id, from: item.name, to };
	});
	const planned = new Map<string, number>();
	const scopeOf = (index: number, to: string) => `${items[index]?.group ?? ""}\n${to.toLowerCase()}`;
	results.forEach((result, index) => {
		if (result.to) planned.set(scopeOf(index, result.to), (planned.get(scopeOf(index, result.to)) ?? 0) + 1);
	});
	results.forEach((result, index) => {
		if (result.to && (planned.get(scopeOf(index, result.to)) ?? 0) > 1) {
			result.to = null;
			result.error = "name_collision";
		}
	});
	return results;
}
