export type LinkedChartRef = {
	id: string;
	sourceFileId: string;
	chartId: string;
	title?: string;
	sourceName?: string;
};

function cleanLinkedId(value: unknown, max: number): string | null {
	return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

export function sanitizeLinkedChartRefs(value: unknown): LinkedChartRef[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const refs: LinkedChartRef[] = [];
	for (const entry of value.slice(0, 50)) {
		if (!entry || typeof entry !== "object") continue;
		const ref = entry as Record<string, unknown>;
		const sourceFileId = cleanLinkedId(ref.sourceFileId, 128);
		const chartId = cleanLinkedId(ref.chartId, 64);
		if (!sourceFileId || !chartId) continue;
		refs.push({
			id: cleanLinkedId(ref.id, 64) ?? `linked-${chartId}`,
			sourceFileId,
			chartId,
			title: typeof ref.title === "string" && ref.title.trim() ? ref.title.slice(0, 200) : undefined,
			sourceName: typeof ref.sourceName === "string" && ref.sourceName.trim() ? ref.sourceName.slice(0, 200) : undefined,
		});
	}
	return refs.length ? refs : undefined;
}

export type WorkspaceFileKind = "doc" | "sheet" | "slide";

/**
 * The native Open Workspace file formats (the `.open*` family).
 *
 * One format per mini-service, named after the app that owns it:
 * `.opendocs`, `.opensheets`, `.openslides`, `.openforms`, `.openkeep`,
 * `.opentasks`, `.openchat` and `.openautomate`. Only docs/sheets/slides are
 * Drive files today; forms/keep/tasks/chat/automate live in their own tables,
 * so their entries reserve the extension, MIME type and icon for a future
 * export/import file instead of inventing a second naming scheme later.
 *
 * Content is unchanged from the legacy formats: docs are editor HTML, sheets
 * are Univer workbook JSON and slides are a PPTX zip (with the slide JSON
 * embedded), so migration is a rename + retype, never a conversion.
 */
export type OpenFormatKind = "docs" | "sheets" | "slides" | "forms" | "keep" | "tasks" | "chat" | "automate" | "mind";

export type OpenFormat = {
	kind: OpenFormatKind;
	extension: string;
	mime: string;
	/** File-type icon (document shape in the module colour), distinct from the launcher app icon. */
	icon: string;
	/** True when the format is a real Drive file today. */
	fileBacked: boolean;
	legacyExtensions: readonly string[];
	legacyMimes: readonly string[];
};

export const OPEN_FORMATS: Record<OpenFormatKind, OpenFormat> = {
	docs: { kind: "docs", extension: ".opendocs", mime: "application/vnd.open-workspace.docs+html", icon: "/icons/formats/opendocs.svg", fileBacked: true, legacyExtensions: [".epdoc"], legacyMimes: ["application/vnd.ep-workspace.doc+html"] },
	sheets: { kind: "sheets", extension: ".opensheets", mime: "application/vnd.open-workspace.sheets+json", icon: "/icons/formats/opensheets.svg", fileBacked: true, legacyExtensions: [".epsheet"], legacyMimes: ["application/vnd.ep-workspace.sheet+json"] },
	slides: { kind: "slides", extension: ".openslides", mime: "application/vnd.open-workspace.slides+zip", icon: "/icons/formats/openslides.svg", fileBacked: true, legacyExtensions: [".pptx", ".epslides"], legacyMimes: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"] },
	forms: { kind: "forms", extension: ".openforms", mime: "application/vnd.open-workspace.forms+json", icon: "/icons/formats/openforms.svg", fileBacked: false, legacyExtensions: [], legacyMimes: [] },
	keep: { kind: "keep", extension: ".openkeep", mime: "application/vnd.open-workspace.keep+json", icon: "/icons/formats/openkeep.svg", fileBacked: false, legacyExtensions: [], legacyMimes: [] },
	tasks: { kind: "tasks", extension: ".opentasks", mime: "application/vnd.open-workspace.tasks+json", icon: "/icons/formats/opentasks.svg", fileBacked: false, legacyExtensions: [], legacyMimes: [] },
	chat: { kind: "chat", extension: ".openchat", mime: "application/vnd.open-workspace.chat+json", icon: "/icons/formats/openchat.svg", fileBacked: false, legacyExtensions: [], legacyMimes: [] },
	mind: { kind: "mind", extension: ".openmind", mime: "application/vnd.open-workspace.mind+json", icon: "/icons/formats/openmind.svg", fileBacked: true, legacyExtensions: [], legacyMimes: [] },
	automate: { kind: "automate", extension: ".openautomate", mime: "application/vnd.open-workspace.automate+json", icon: "/icons/formats/openautomate.svg", fileBacked: false, legacyExtensions: [], legacyMimes: [] },
};

/** Workspace editor kind -> its `.open*` format. */
export const WORKSPACE_FORMAT_KIND: Record<WorkspaceFileKind, OpenFormatKind> = { doc: "docs", sheet: "sheets", slide: "slides" };

export const WORKSPACE_EXTENSION: Record<WorkspaceFileKind, string> = {
	doc: OPEN_FORMATS.docs.extension,
	sheet: OPEN_FORMATS.sheets.extension,
	slide: OPEN_FORMATS.slides.extension,
};

export const WORKSPACE_MIME = {
	doc: OPEN_FORMATS.docs.mime,
	sheet: OPEN_FORMATS.sheets.mime,
	slide: OPEN_FORMATS.slides.mime,
} as const;

/** Pre-`.open*` MIME types, still recognised on read and migrated on open. */
export const LEGACY_WORKSPACE_MIME: Record<WorkspaceFileKind, string> = {
	doc: OPEN_FORMATS.docs.legacyMimes[0]!,
	sheet: OPEN_FORMATS.sheets.legacyMimes[0]!,
	slide: OPEN_FORMATS.slides.legacyMimes[0]!,
};

/** The `.open*` format a file name / MIME type belongs to, new or legacy, or null. */
export function openFormatFor(name: string, contentType: string): OpenFormat | null {
	const lower = name.toLowerCase();
	const ct = contentType.toLowerCase().split(";")[0]!.trim();
	for (const format of Object.values(OPEN_FORMATS)) {
		if (ct === format.mime || format.legacyMimes.includes(ct)) return format;
		if (lower.endsWith(format.extension)) return format;
		// `.pptx` is a foreign format too, so it never identifies a native deck
		// by name alone; only the legacy native extensions do.
		if (format.legacyExtensions.some((ext) => ext !== ".pptx" && lower.endsWith(ext))) return format;
	}
	return null;
}

const STRIPPABLE_EXTENSION = /\.(opendocs|opensheets|openslides|openforms|openkeep|opentasks|openchat|openautomate|openmind|epdoc|epsheet|epslides)$/i;

/** File name without its native (new or legacy) extension; foreign extensions stay. */
export function stripWorkspaceExtension(name: string): string {
	const stripped = name.replace(STRIPPABLE_EXTENSION, "");
	return stripped.trim() ? stripped : name;
}

export type LegacyFormatMigration = {
	kind: WorkspaceFileKind;
	fromExtension: string;
	toExtension: string;
	newName: string;
	newContentType: string;
};

/**
 * Migration plan for a file still in a legacy native format, or null when the
 * file is already `.open*` (or foreign). A `.pptx` counts as legacy slides:
 * decks used to be stored as real `.pptx`, and opening one in the Slides
 * editor adopts it as a native deck (the editor rewrites the archive on save
 * anyway), so it is retyped to `.openslides` with the bytes untouched and
 * `.pptx` remains available as the export format. Foreign documents
 * (`.docx`, `.xlsx`, `.odt`, ...) are never migrated.
 */
export function legacyFormatMigration(name: string, contentType: string): LegacyFormatMigration | null {
	const lower = name.toLowerCase();
	const ct = contentType.toLowerCase().split(";")[0]!.trim();
	for (const kind of ["doc", "sheet", "slide"] as const) {
		const format = OPEN_FORMATS[WORKSPACE_FORMAT_KIND[kind]];
		const legacyExt = format.legacyExtensions.find((ext) => lower.endsWith(ext));
		const legacyMime = format.legacyMimes.includes(ct);
		// Also retype a file that already carries the new extension (or MIME)
		// but not both, e.g. a WebDAV upload stored as octet-stream.
		const halfMigrated = lower.endsWith(format.extension) !== (ct === format.mime) && (lower.endsWith(format.extension) || ct === format.mime);
		if (!legacyExt && !legacyMime && !halfMigrated) continue;
		if (lower.endsWith(format.extension) && ct === format.mime) return null;
		const base = legacyExt ? name.slice(0, name.length - legacyExt.length) : stripWorkspaceExtension(name);
		return {
			kind,
			fromExtension: legacyExt ?? (lower.endsWith(format.extension) ? format.extension : format.legacyExtensions[0] ?? ""),
			toExtension: format.extension,
			newName: `${base.trim() ? base : "Untitled"}${format.extension}`,
			newContentType: format.mime,
		};
	}
	return null;
}

export type TemplateCategory = "work" | "personal" | "finance" | "education" | "custom";

/** Every template kind in the shared gallery; doc/sheet/slide are Drive files, form/task are not. */
export type TemplateKind = WorkspaceFileKind | "form" | "task";

export type BuiltinTemplate = {
	id: string;
	kind: WorkspaceFileKind;
	name: string;
	description: string;
	builtin: true;
	category: TemplateCategory;
	content: string;
	/** Czech variant of name/description/content, used when the creator's UI locale is cs. */
	cs?: { name: string; description: string; content: string };
};

/** Built-in template localized for the creator's locale (cs variant when present). */
export function localizeBuiltinTemplate(template: BuiltinTemplate, locale: string): BuiltinTemplate {
	if (locale !== "cs" || !template.cs) return template;
	return { ...template, name: template.cs.name, description: template.cs.description, content: template.cs.content };
}

export function classifyDriveFile(name: string, contentType: string): WorkspaceFileKind | null {
	const lower = name.toLowerCase();
	const ct = contentType.toLowerCase();
	if (
		ct === WORKSPACE_MIME.doc ||
		ct === LEGACY_WORKSPACE_MIME.doc ||
		ct.includes("wordprocessingml") ||
		ct.includes("opendocument.text") ||
		/\.(opendocs|epdoc|docx|odt|doc|rtf|md)$/i.test(lower)
	) {
		return "doc";
	}
	if (
		ct === WORKSPACE_MIME.sheet ||
		ct === LEGACY_WORKSPACE_MIME.sheet ||
		ct.includes("spreadsheetml") ||
		ct.includes("opendocument.spreadsheet") ||
		/\.(opensheets|epsheet|xlsx|ods|xls|csv)$/i.test(lower)
	) {
		return "sheet";
	}
	if (
		ct === WORKSPACE_MIME.slide ||
		ct.includes("presentationml") ||
		ct.includes("opendocument.presentation") ||
		/\.(openslides|epslides|pptx|odp|ppt)$/i.test(lower)
	) {
		return "slide";
	}
	return null;
}

export function workspaceFileUrl(kind: WorkspaceFileKind, id: string): string {
	if (kind === "doc") return `/docs/${id}`;
	if (kind === "sheet") return `/sheets/${id}`;
	return `/slides/${id}`;
}

export function defaultFileName(kind: WorkspaceFileKind): string {
	if (kind === "doc") return `Untitled document${WORKSPACE_EXTENSION.doc}`;
	if (kind === "sheet") return `Untitled spreadsheet${WORKSPACE_EXTENSION.sheet}`;
	return `Untitled presentation${WORKSPACE_EXTENSION.slide}`;
}

/**
 * Stored name for a newly created native file: the `.open*` extension is
 * appended when the name has none, a legacy extension is upgraded, and a
 * foreign extension the user typed explicitly is left alone.
 */
export function workspaceFileName(kind: WorkspaceFileKind, name: string): string {
	const trimmed = name.trim();
	if (!trimmed) return defaultFileName(kind);
	const format = OPEN_FORMATS[WORKSPACE_FORMAT_KIND[kind]];
	if (trimmed.toLowerCase().endsWith(format.extension)) return trimmed;
	const legacy = format.legacyExtensions.find((ext) => trimmed.toLowerCase().endsWith(ext));
	if (legacy) return `${trimmed.slice(0, trimmed.length - legacy.length)}${format.extension}`;
	return trimmed.includes(".") ? trimmed : `${trimmed}${format.extension}`;
}

export function defaultBlankContent(kind: WorkspaceFileKind): string {
	if (kind === "doc") {
		return "<p></p>";
	}
	if (kind === "sheet") {
		return JSON.stringify(createUniverWorkbook("Untitled spreadsheet", {}));
	}
	return "";
}

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i += 1) {
		crc ^= bytes[i]!;
		for (let j = 0; j < 8; j += 1) {
			crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function buildStoredZip(entries: { name: string; data: Uint8Array }[]): Uint8Array {
	const encoder = new TextEncoder();
	const localParts: Uint8Array[] = [];
	const centralParts: Uint8Array[] = [];
	let offset = 0;

	for (const entry of entries) {
		const nameBytes = encoder.encode(entry.name);
		const data = entry.data;
		const crc = crc32(data);

		const local = new Uint8Array(30 + nameBytes.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(4, 20, true);
		lv.setUint16(6, 0, true);
		lv.setUint16(8, 0, true); // store (no compression)
		lv.setUint16(10, 0, true);
		lv.setUint16(12, 0, true);
		lv.setUint32(14, crc, true);
		lv.setUint32(18, data.length, true);
		lv.setUint32(22, data.length, true);
		lv.setUint16(26, nameBytes.length, true);
		lv.setUint16(28, 0, true);
		local.set(nameBytes, 30);

		localParts.push(local, data);

		const central = new Uint8Array(46 + nameBytes.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(4, 20, true);
		cv.setUint16(6, 20, true);
		cv.setUint16(8, 0, true);
		cv.setUint16(10, 0, true);
		cv.setUint16(12, 0, true);
		cv.setUint16(14, 0, true);
		cv.setUint32(16, crc, true);
		cv.setUint32(20, data.length, true);
		cv.setUint32(24, data.length, true);
		cv.setUint16(28, nameBytes.length, true);
		cv.setUint16(30, 0, true);
		cv.setUint16(32, 0, true);
		cv.setUint16(34, 0, true);
		cv.setUint16(36, 0, true);
		cv.setUint32(38, 0, true);
		cv.setUint32(42, offset, true);
		central.set(nameBytes, 46);
		centralParts.push(central);

		offset += local.length + data.length;
	}

	const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
	const eocd = new Uint8Array(22);
	const ev = new DataView(eocd.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(4, 0, true);
	ev.setUint16(6, 0, true);
	ev.setUint16(8, entries.length, true);
	ev.setUint16(10, entries.length, true);
	ev.setUint32(12, centralSize, true);
	ev.setUint32(16, offset, true);
	ev.setUint16(20, 0, true);

	const total = offset + centralSize + eocd.length;
	const out = new Uint8Array(total);
	let pos = 0;
	for (const part of [...localParts, ...centralParts, eocd]) {
		out.set(part, pos);
		pos += part.length;
	}
	return out;
}

export type SlideBg = "dark" | "light" | "blue" | "emerald" | "amber" | "violet";

export type SlideShapeKind = "rect" | "ellipse" | "arrow" | "line";

/** A free shape on a slide; geometry is in percent of the 16:9 canvas. */
export type SlideShape = {
	id: string;
	kind: SlideShapeKind;
	/** Fill (stroke for lines) as `#rrggbb`. */
	color: string;
	x: number;
	y: number;
	w: number;
	h: number;
	/** Rotation in degrees (0-359); absent means unrotated. */
	rotation?: number;
};

/** Transition played when entering the slide in presentation mode. */
export type SlideTransition = "none" | "fade" | "slide" | "zoom";

/** Entrance effect for the slide's elements (title, body, image, shapes). */
export type SlideAnimation = "none" | "fade" | "rise" | "zoom";

export type SlideItem = {
	id: string;
	title: string;
	body: string;
	notes: string;
	bg: SlideBg;
	imageUrl?: string;
	/** Body text alignment and size, and the slide layout preset. */
	align?: "left" | "center";
	bodySize?: "s" | "m" | "l";
	layout?: "standard" | "centered" | "title-only";
	/** Shapes, transition and element animation; absent on older decks. */
	shapes?: SlideShape[];
	/** Live charts linked to Sheets workbooks (references only, no data). */
	charts?: LinkedChartRef[];
	transition?: SlideTransition;
	animation?: SlideAnimation;
};

const SLIDE_SHAPE_KINDS: SlideShapeKind[] = ["rect", "ellipse", "arrow", "line"];
const SLIDE_TRANSITIONS: SlideTransition[] = ["none", "fade", "slide", "zoom"];
const SLIDE_ANIMATIONS: SlideAnimation[] = ["none", "fade", "rise", "zoom"];

function clampPercent(value: unknown, fallback: number): number {
	const num = typeof value === "number" && Number.isFinite(value) ? value : fallback;
	return Math.min(100, Math.max(0, num));
}

/** Validates shapes loaded from a deck file; anything malformed is dropped. */
export function sanitizeSlideShapes(value: unknown): SlideShape[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const shapes: SlideShape[] = [];
	for (const entry of value.slice(0, 100)) {
		if (!entry || typeof entry !== "object") continue;
		const s = entry as Record<string, unknown>;
		if (!SLIDE_SHAPE_KINDS.includes(s.kind as SlideShapeKind)) continue;
		const x = Math.min(99, clampPercent(s.x, 10));
		const y = Math.min(99, clampPercent(s.y, 10));
		shapes.push({
			id: typeof s.id === "string" && s.id ? s.id.slice(0, 64) : `shape-${shapes.length + 1}`,
			kind: s.kind as SlideShapeKind,
			color: typeof s.color === "string" && /^#[0-9a-fA-F]{6}$/.test(s.color) ? s.color.toLowerCase() : "#f9ab00",
			x,
			y,
			w: Math.min(100 - x, Math.max(1, clampPercent(s.w, 20))),
			h: Math.min(100 - y, Math.max(1, clampPercent(s.h, 14))),
			rotation: typeof s.rotation === "number" && Number.isFinite(s.rotation) ? ((Math.round(s.rotation) % 360) + 360) % 360 || undefined : undefined,
		});
	}
	return shapes.length ? shapes : undefined;
}

export function sanitizeSlideTransition(value: unknown): SlideTransition | undefined {
	return SLIDE_TRANSITIONS.includes(value as SlideTransition) && value !== "none"
		? (value as SlideTransition)
		: undefined;
}

export function sanitizeSlideAnimation(value: unknown): SlideAnimation | undefined {
	return SLIDE_ANIMATIONS.includes(value as SlideAnimation) && value !== "none"
		? (value as SlideAnimation)
		: undefined;
}

/** Validates a whole deck from an untrusted source (collab peer, embedded JSON). */
export function sanitizeSlides(value: unknown): SlideItem[] | null {
	if (!Array.isArray(value) || value.length === 0) return null;
	const slides: SlideItem[] = [];
	for (const [idx, entry] of value.slice(0, 500).entries()) {
		if (!entry || typeof entry !== "object") continue;
		const s = entry as Partial<SlideItem>;
		slides.push({
			id: typeof s.id === "string" && s.id ? s.id.slice(0, 128) : `slide-${idx + 1}`,
			title: typeof s.title === "string" ? s.title.slice(0, 10_000) : "",
			body: typeof s.body === "string" ? s.body.slice(0, 100_000) : "",
			notes: typeof s.notes === "string" ? s.notes.slice(0, 100_000) : "",
			bg: (["dark", "light", "blue", "emerald", "amber", "violet"].includes(s.bg ?? "") ? s.bg : "dark") as SlideBg,
			imageUrl: typeof s.imageUrl === "string" && /^(https?:\/\/|data:image\/|\/)/i.test(s.imageUrl) ? s.imageUrl.slice(0, 2_000_000) : undefined,
			align: s.align === "center" ? "center" : s.align === "left" ? "left" : undefined,
			bodySize: (["s", "m", "l"].includes(s.bodySize ?? "") ? s.bodySize : undefined) as SlideItem["bodySize"],
			layout: (["standard", "centered", "title-only"].includes(s.layout ?? "") ? s.layout : undefined) as SlideItem["layout"],
			shapes: sanitizeSlideShapes(s.shapes),
			charts: sanitizeLinkedChartRefs(s.charts),
			transition: sanitizeSlideTransition(s.transition),
			animation: sanitizeSlideAnimation(s.animation),
		});
	}
	return slides.length ? slides : null;
}

function escapeXml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const SLIDE_W_EMU = 12192000;
const SLIDE_H_EMU = 6858000;
const SHAPE_PRESET: Record<SlideShapeKind, string> = {
	rect: "rect",
	ellipse: "ellipse",
	arrow: "rightArrow",
	line: "line",
};

/** Shapes as native DrawingML preset geometry, so PowerPoint/LibreOffice show them too. */
function buildShapesXml(slide: SlideItem): string {
	return (sanitizeSlideShapes(slide.shapes) ?? [])
		.map((shape, idx) => {
			const x = Math.round((shape.x / 100) * SLIDE_W_EMU);
			const y = Math.round((shape.y / 100) * SLIDE_H_EMU);
			const cx = Math.max(1, Math.round((shape.w / 100) * SLIDE_W_EMU));
			const cy = Math.max(1, Math.round((shape.h / 100) * SLIDE_H_EMU));
			const hex = shape.color.slice(1).toUpperCase();
			const fill =
				shape.kind === "line"
					? `<a:noFill/><a:ln w="38100"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:ln>`
					: `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill><a:ln><a:noFill/></a:ln>`;
			return `    <p:sp>
      <p:nvSpPr><p:cNvPr id="${10 + idx}" name="Shape ${idx + 1}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm${shape.rotation ? ` rot="${shape.rotation * 60000}"` : ""}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="${SHAPE_PRESET[shape.kind]}"><a:avLst/></a:prstGeom>${fill}</p:spPr>
    </p:sp>`;
		})
		.join("\n");
}

/** Slide transition as native PresentationML (element animations stay in the embedded JSON). */
function buildTransitionXml(slide: SlideItem): string {
	switch (sanitizeSlideTransition(slide.transition)) {
		case "fade":
			return `\n  <p:transition spd="med"><p:fade thruBlk="1"/></p:transition>`;
		case "slide":
			return `\n  <p:transition spd="med"><p:push dir="l"/></p:transition>`;
		case "zoom":
			return `\n  <p:transition spd="med"><p:zoom/></p:transition>`;
		default:
			return "";
	}
}

function buildSlideXml(slide: SlideItem): string {
	const safeTitle = escapeXml(slide.title || "");
	const bodyLines = (slide.body || "").split(/\r?\n/);
	const bodyParagraphs = bodyLines
		.map((line) => {
			const safeLine = escapeXml(line);
			return `<a:p><a:r><a:rPr lang="en-US" sz="2000"/><a:t>${safeLine}</a:t></a:r></a:p>`;
		})
		.join("");
	const shapesXml = buildShapesXml(slide);
	// Linked charts render live in Open Workspace; other PPTX readers get a
	// labelled placeholder (the reference itself rides in ep-slides.json).
	const chartsXml = (sanitizeLinkedChartRefs(slide.charts) ?? [])
		.map((ref, idx) => {
			const label = escapeXml(
				`[Linked chart${ref.title ? `: ${ref.title}` : ""}${ref.sourceName ? ` — ${ref.sourceName}` : ""}]`,
			);
			const y = 5486400 + idx * 457200;
			return `    <p:sp>\n      <p:nvSpPr><p:cNvPr id="${200 + idx}" name="Linked chart ${idx + 1}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>\n      <p:spPr><a:xfrm><a:off x="685800" y="${y}"/><a:ext cx="10820400" cy="457200"/></a:xfrm></p:spPr>\n      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1400" i="1"/><a:t>${label}</a:t></a:r></a:p></p:txBody>\n    </p:sp>`;
		})
		.join("\n");

	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr/>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="685800" y="685800"/><a:ext cx="10820400" cy="1143000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="3600" b="1"/><a:t>${safeTitle}</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="Content 2"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="685800" y="2057400"/><a:ext cx="10820400" cy="4114800"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/>${bodyParagraphs || "<a:p/>"}</p:txBody>
    </p:sp>
${shapesXml ? `${shapesXml}\n` : ""}${chartsXml ? `${chartsXml}\n` : ""}  </p:spTree></p:cSld>${buildTransitionXml(slide)}
</p:sld>`;
}

/** Generates a valid multi-slide 16:9 OpenXML .pptx archive with embedded JSON metadata for lossless Native Slides round-trip. */
export function createPptxFromSlides(slides: SlideItem[], deckTitle = "Untitled presentation"): Uint8Array {
	const enc = new TextEncoder();
	const cleanDeckTitle = deckTitle.replace(/\.(openslides|pptx)$/i, "").trim() || "Untitled presentation";
	const list: SlideItem[] =
		slides.length > 0
			? slides
			: [{ id: "slide-1", title: cleanDeckTitle, body: "", notes: "", bg: "dark" }];

	const slideOverrides = list
		.map(
			(_, idx) =>
				`  <Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
		)
		.join("\n");

	const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="json" ContentType="application/json"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
${slideOverrides}
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
</Types>`;

	const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;

	const sldIdLst = list
		.map((_, idx) => `<p:sldId id="${256 + idx}" r:id="rId${idx + 2}"/>`)
		.join("");

	const presentationXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${sldIdLst}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`;

	const slideRelsEntries = list
		.map(
			(_, idx) =>
				`  <Relationship Id="rId${idx + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`,
		)
		.join("\n");

	const presentationRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
${slideRelsEntries}
</Relationships>`;

	const slideMasterXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`;

	const slideMasterRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`;

	const slideLayoutXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="title">
  <p:cSld name="Title Slide"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>`;

	const slideLayoutRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`;

	const slideRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`;

	const entries: { name: string; data: Uint8Array }[] = [
		{ name: "[Content_Types].xml", data: enc.encode(contentTypes) },
		{ name: "_rels/.rels", data: enc.encode(rootRels) },
		{ name: "ppt/presentation.xml", data: enc.encode(presentationXml) },
		{ name: "ppt/_rels/presentation.xml.rels", data: enc.encode(presentationRels) },
		{ name: "ppt/slideMasters/slideMaster1.xml", data: enc.encode(slideMasterXml) },
		{ name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", data: enc.encode(slideMasterRels) },
		{ name: "ppt/slideLayouts/slideLayout1.xml", data: enc.encode(slideLayoutXml) },
		{ name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", data: enc.encode(slideLayoutRels) },
		{ name: "docProps/ep-slides.json", data: enc.encode(JSON.stringify({ version: 1, slides: list })) },
	];

	list.forEach((slide, idx) => {
		const n = idx + 1;
		entries.push({ name: `ppt/slides/slide${n}.xml`, data: enc.encode(buildSlideXml(slide)) });
		entries.push({ name: `ppt/slides/_rels/slide${n}.xml.rels`, data: enc.encode(slideRelsXml) });
	});

	return buildStoredZip(entries);
}

/** Extracts Native Slides JSON from a stored .pptx archive created by Open Workspace, or returns a clean default slide. */
export function extractSlidesFromPptx(bytes: Uint8Array, fallbackTitle = "Untitled presentation"): SlideItem[] {
	const cleanTitle = fallbackTitle.replace(/\.(openslides|pptx)$/i, "").trim() || "Untitled presentation";
	const fallback: SlideItem[] = [{ id: "slide-1", title: cleanTitle, body: "", notes: "", bg: "dark" }];
	if (!bytes || bytes.length < 30) return fallback;

	try {
		const dec = new TextDecoder();
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		let offset = 0;
		while (offset + 30 <= bytes.length) {
			const sig = view.getUint32(offset, true);
			if (sig !== 0x04034b50) break;
			const compression = view.getUint16(offset + 8, true);
			const compSize = view.getUint32(offset + 18, true);
			const nameLen = view.getUint16(offset + 26, true);
			const extraLen = view.getUint16(offset + 28, true);
			const nameStart = offset + 30;
			const dataStart = nameStart + nameLen + extraLen;
			const dataEnd = dataStart + compSize;
			if (dataEnd > bytes.length) break;

			const name = dec.decode(bytes.subarray(nameStart, nameStart + nameLen));
			if (name === "docProps/ep-slides.json" && compression === 0) {
				const parsed = JSON.parse(dec.decode(bytes.subarray(dataStart, dataEnd))) as { slides?: SlideItem[] };
				if (Array.isArray(parsed.slides) && parsed.slides.length > 0) {
					return parsed.slides.map((s, idx) => ({
						id: typeof s.id === "string" && s.id ? s.id : `slide-${idx + 1}`,
						// Placeholder prompts are display text, never slide content:
						// decks saved by older builds carry them as real text.
						title: typeof s.title === "string" && !/^click to add( slide)? title\u2026?$/i.test(s.title.trim()) ? s.title : "",
						body: typeof s.body === "string" && s.body.trim() !== "Click to add subtitle or bullet points" ? s.body : "",
						notes: typeof s.notes === "string" ? s.notes : "",
						bg: (["dark", "light", "blue", "emerald", "amber", "violet"].includes(s.bg) ? s.bg : "dark") as SlideBg,
						imageUrl: typeof s.imageUrl === "string" ? s.imageUrl : undefined,
						align: s.align === "center" ? ("center" as const) : s.align === "left" ? ("left" as const) : undefined,
						bodySize: (["s", "m", "l"].includes(s.bodySize ?? "") ? s.bodySize : undefined) as SlideItem["bodySize"],
						layout: (["standard", "centered", "title-only"].includes(s.layout ?? "")
							? s.layout
							: undefined) as SlideItem["layout"],
						shapes: sanitizeSlideShapes(s.shapes),
						charts: sanitizeLinkedChartRefs(s.charts),
						transition: sanitizeSlideTransition(s.transition),
						animation: sanitizeSlideAnimation(s.animation),
					}));
				}
			}
			offset = dataEnd;
		}
	} catch {
		// fall back gracefully for third-party compressed .pptx files
	}
	return fallback;
}

/** Generates a valid, non-empty OpenXML .pptx archive that opens in Collabora, LibreOffice, and PowerPoint. */
export function createMinimalPptxBytes(title = "Untitled presentation"): Uint8Array {
	const cleanTitle = title.replace(/\.(openslides|pptx)$/i, "").trim() || "Untitled presentation";
	return createPptxFromSlides(
		[{ id: "slide-1", title: cleanTitle, body: "", notes: "", bg: "dark" }],
		cleanTitle,
	);
}

export function createUniverWorkbook(
	name: string,
	cellData: Record<number, Record<number, { v?: string | number; f?: string; s?: Record<string, unknown> }>>,
) {
	return {
		id: "ep-workbook",
		name,
		appVersion: "3.0.0-alpha",
		locale: "enUS",
		styles: {},
		sheetOrder: ["sheet-01"],
		sheets: {
			"sheet-01": {
				id: "sheet-01",
				name: "Sheet 1",
				rowCount: 100,
				columnCount: 26,
				cellData,
			},
		},
	};
}

export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
	{
		id: "tpl-doc-meeting",
		category: "work",
		kind: "doc",
		name: "Meeting notes",
		description: "Attendees, agenda, decisions, and action items",
		builtin: true,
		content:
			"<h1>Meeting notes</h1><p><strong>Date:</strong> Today &nbsp;|&nbsp; <strong>Attendees:</strong> Team</p><h2>Agenda</h2><ul><li>Key updates</li><li>Open questions</li></ul><h2>Decisions</h2><p>Record final decisions here.</p><h2>Action items</h2><ul><li>[ ] Owner — Next step</li></ul>",
		cs: {
			name: "Zápis ze schůzky",
			description: "Účastníci, program, rozhodnutí a úkoly",
			content:
				"<h1>Zápis ze schůzky</h1><p><strong>Datum:</strong> Dnes &nbsp;|&nbsp; <strong>Účastníci:</strong> Tým</p><h2>Projednané body</h2><ul><li>Klíčové novinky</li><li>Otevřené otázky</li></ul><h2>Rozhodnutí</h2><p>Sem zapište konečná rozhodnutí.</p><h2>Další kroky</h2><ul><li>[ ] Odpovědná osoba — Další krok</li></ul>",
		},
	},
	{
		id: "tpl-doc-proposal",
		category: "work",
		kind: "doc",
		name: "Project proposal",
		description: "Overview, goals, milestones, and risks",
		builtin: true,
		content:
			"<h1>Project proposal</h1><h2>1. Overview</h2><p>Describe the problem and proposed solution.</p><h2>2. Goals &amp; Metrics</h2><ul><li>Primary goal</li><li>Success metric</li></ul><h2>3. Timeline</h2><table><tbody><tr><th>Phase</th><th>Deliverable</th><th>Target</th></tr><tr><td>Phase 1</td><td>Discovery &amp; spec</td><td>Week 1</td></tr><tr><td>Phase 2</td><td>Implementation</td><td>Week 2–3</td></tr></tbody></table>",
		cs: {
			name: "Návrh projektu",
			description: "Přehled, cíle, milníky a rizika",
			content:
				"<h1>Návrh projektu</h1><h2>1. Přehled</h2><p>Popište problém a navrhované řešení.</p><h2>2. Cíle a metriky</h2><ul><li>Hlavní cíl</li><li>Metrika úspěchu</li></ul><h2>3. Harmonogram</h2><table><tbody><tr><th>Fáze</th><th>Výstup</th><th>Termín</th></tr><tr><td>Fáze 1</td><td>Průzkum a zadání</td><td>1. týden</td></tr><tr><td>Fáze 2</td><td>Realizace</td><td>2.–3. týden</td></tr></tbody></table>",
		},
	},
	{
		id: "tpl-sheet-budget",
		category: "finance",
		kind: "sheet",
		name: "Monthly budget",
		description: "Income, expenses, and automatic SUM totals",
		builtin: true,
		content: JSON.stringify(
			createUniverWorkbook("Monthly budget", {
				0: { 0: { v: "Category" }, 1: { v: "Planned" }, 2: { v: "Actual" }, 3: { v: "Diff" } },
				1: { 0: { v: "Infrastructure" }, 1: { v: 120 }, 2: { v: 110 }, 3: { f: "=B2-C2" } },
				2: { 0: { v: "Domains & TLS" }, 1: { v: 40 }, 2: { v: 35 }, 3: { f: "=B3-C3" } },
				3: { 0: { v: "Software" }, 1: { v: 80 }, 2: { v: 60 }, 3: { f: "=B4-C4" } },
				4: { 0: { v: "Total" }, 1: { f: "=SUM(B2:B4)" }, 2: { f: "=SUM(C2:C4)" }, 3: { f: "=SUM(D2:D4)" } },
			}),
		),
		cs: {
			name: "Měsíční rozpočet",
			description: "Příjmy, výdaje a automatické součty SUM",
			content: JSON.stringify(
				createUniverWorkbook("Měsíční rozpočet", {
					0: { 0: { v: "Kategorie" }, 1: { v: "Plán" }, 2: { v: "Skutečnost" }, 3: { v: "Rozdíl" } },
					1: { 0: { v: "Infrastruktura" }, 1: { v: 120 }, 2: { v: 110 }, 3: { f: "=B2-C2" } },
					2: { 0: { v: "Domény a TLS" }, 1: { v: 40 }, 2: { v: 35 }, 3: { f: "=B3-C3" } },
					3: { 0: { v: "Software" }, 1: { v: 80 }, 2: { v: 60 }, 3: { f: "=B4-C4" } },
					4: { 0: { v: "Celkem" }, 1: { f: "=SUM(B2:B4)" }, 2: { f: "=SUM(C2:C4)" }, 3: { f: "=SUM(D2:D4)" } },
				}),
			),
		},
	},
	{
		id: "tpl-sheet-tracker",
		category: "work",
		kind: "sheet",
		name: "Project tracker",
		description: "Tasks, owners, priority, and status",
		builtin: true,
		content: JSON.stringify(
			createUniverWorkbook("Project tracker", {
				0: { 0: { v: "Task" }, 1: { v: "Owner" }, 2: { v: "Priority" }, 3: { v: "Status" } },
				1: { 0: { v: "Kickoff & scope" }, 1: { v: "David" }, 2: { v: "High" }, 3: { v: "Done" } },
				2: { 0: { v: "Design review" }, 1: { v: "Team" }, 2: { v: "Medium" }, 3: { v: "In progress" } },
				3: { 0: { v: "Launch checklist" }, 1: { v: "Team" }, 2: { v: "High" }, 3: { v: "Planned" } },
			}),
		),
		cs: {
			name: "Sledování projektu",
			description: "Úkoly, odpovědné osoby, priorita a stav",
			content: JSON.stringify(
				createUniverWorkbook("Sledování projektu", {
					0: { 0: { v: "Úkol" }, 1: { v: "Odpovědná osoba" }, 2: { v: "Priorita" }, 3: { v: "Stav" } },
					1: { 0: { v: "Zahájení a rozsah" }, 1: { v: "David" }, 2: { v: "Vysoká" }, 3: { v: "Hotovo" } },
					2: { 0: { v: "Kontrola návrhu" }, 1: { v: "Tým" }, 2: { v: "Střední" }, 3: { v: "Probíhá" } },
					3: { 0: { v: "Kontrolní seznam spuštění" }, 1: { v: "Tým" }, 2: { v: "Vysoká" }, 3: { v: "Plánováno" } },
				}),
			),
		},
	},
	{
		id: "tpl-slide-pitch",
		category: "work",
		kind: "slide",
		name: "Pitch deck",
		description: "Problem, solution, market, and the ask",
		builtin: true,
		content: JSON.stringify([
			{ id: "slide-1", title: "Project pitch", body: "One line on what we are building", notes: "", bg: "dark", layout: "centered" },
			{ id: "slide-2", title: "The problem", body: "• Who hurts today\n• How often\n• What it costs", notes: "", bg: "light" },
			{ id: "slide-3", title: "Our solution", body: "• What we built\n• Why it wins\n• Proof so far", notes: "", bg: "blue" },
			{ id: "slide-4", title: "The ask", body: "• What we need\n• By when\n• What you get", notes: "", bg: "dark" },
		]),
		cs: {
			name: "Představení projektu",
			description: "Problém, řešení, trh a co potřebujeme",
			content: JSON.stringify([
				{ id: "slide-1", title: "Představení projektu", body: "Jednou větou, co stavíme", notes: "", bg: "dark", layout: "centered" },
				{ id: "slide-2", title: "Problém", body: "• Koho to dnes bolí\n• Jak často\n• Kolik to stojí", notes: "", bg: "light" },
				{ id: "slide-3", title: "Naše řešení", body: "• Co jsme postavili\n• Proč to vyhrává\n• Dosavadní důkazy", notes: "", bg: "blue" },
				{ id: "slide-4", title: "Co potřebujeme", body: "• Co potřebujeme\n• Do kdy\n• Co za to získáte", notes: "", bg: "dark" },
			]),
		},
	},
	{
		id: "tpl-slide-update",
		category: "work",
		kind: "slide",
		name: "Team status update",
		description: "Weekly highlights, metrics, and roadmap",
		builtin: true,
		content: JSON.stringify([
			{ id: "slide-1", title: "Team status update", body: "Week of …", notes: "", bg: "emerald", layout: "centered" },
			{ id: "slide-2", title: "Highlights", body: "• Shipped\n• Learned\n• Decided", notes: "", bg: "light" },
			{ id: "slide-3", title: "Metrics", body: "• Key number 1\n• Key number 2\n• Trend", notes: "", bg: "light" },
			{ id: "slide-4", title: "Next week", body: "• Focus\n• Risks\n• Help needed", notes: "", bg: "dark" },
		]),
		cs: {
			name: "Stav týmu",
			description: "Týdenní novinky, metriky a plán",
			content: JSON.stringify([
				{ id: "slide-1", title: "Stav týmu", body: "Týden od …", notes: "", bg: "emerald", layout: "centered" },
				{ id: "slide-2", title: "Novinky", body: "• Hotovo\n• Naučili jsme se\n• Rozhodnuto", notes: "", bg: "light" },
				{ id: "slide-3", title: "Metriky", body: "• Klíčové číslo 1\n• Klíčové číslo 2\n• Trend", notes: "", bg: "light" },
				{ id: "slide-4", title: "Příští týden", body: "• Zaměření\n• Rizika\n• Potřebná pomoc", notes: "", bg: "dark" },
			]),
		},
	},
	{
		id: "tpl-doc-letter",
		kind: "doc",
		category: "personal",
		name: "Formal letter",
		description: "Sender, recipient, subject, and sign-off",
		builtin: true,
		content:
			"<p>Your name<br>Street 1<br>City</p><p>Recipient name<br>Street 2<br>City</p><p><strong>Subject: …</strong></p><p>Dear …,</p><p>Write the letter here.</p><p>Kind regards,<br>Your name</p>",
		cs: {
			name: "Formální dopis",
			description: "Odesílatel, adresát, věc a rozloučení",
			content:
				"<p>Vaše jméno<br>Ulice 1<br>Město</p><p>Jméno adresáta<br>Ulice 2<br>Město</p><p><strong>Věc: …</strong></p><p>Vážená paní / Vážený pane …,</p><p>Sem napište text dopisu.</p><p>S pozdravem<br>Vaše jméno</p>",
		},
	},
	{
		id: "tpl-doc-cv",
		kind: "doc",
		category: "personal",
		name: "CV / résumé",
		description: "Experience, education, and skills",
		builtin: true,
		content:
			"<h1>Your name</h1><p>email@example.com · +420 000 000 000 · City</p><h2>Experience</h2><p><strong>Role — Company</strong> (2023–present)</p><ul><li>What you achieved</li></ul><h2>Education</h2><p>School, field (year)</p><h2>Skills</h2><ul><li>Skill</li></ul>",
		cs: {
			name: "Životopis",
			description: "Praxe, vzdělání a dovednosti",
			content:
				"<h1>Vaše jméno</h1><p>email@example.com · +420 000 000 000 · Město</p><h2>Praxe</h2><p><strong>Pozice — Firma</strong> (2023–dosud)</p><ul><li>Čeho jste dosáhli</li></ul><h2>Vzdělání</h2><p>Škola, obor (rok)</p><h2>Dovednosti</h2><ul><li>Dovednost</li></ul>",
		},
	},
	{
		id: "tpl-sheet-invoice",
		kind: "sheet",
		category: "finance",
		name: "Invoice",
		description: "Items, quantities, VAT, and total",
		builtin: true,
		content: JSON.stringify(
			createUniverWorkbook("Invoice", {
				0: { 0: { v: "Item" }, 1: { v: "Qty" }, 2: { v: "Unit price" }, 3: { v: "Line total" } },
				1: { 0: { v: "Service" }, 1: { v: 1 }, 2: { v: 1000 }, 3: { f: "=B2*C2" } },
				2: { 0: { v: "Subtotal" }, 3: { f: "=SUM(D2:D2)" } },
				3: { 0: { v: "VAT 21%" }, 3: { f: "=D3*0.21" } },
				4: { 0: { v: "Total due" }, 3: { f: "=D3+D4" } },
			}),
		),
		cs: {
			name: "Faktura",
			description: "Položky, množství, DPH a celkem",
			content: JSON.stringify(
				createUniverWorkbook("Faktura", {
					0: { 0: { v: "Položka" }, 1: { v: "Množství" }, 2: { v: "Cena za kus" }, 3: { v: "Celkem" } },
					1: { 0: { v: "Služba" }, 1: { v: 1 }, 2: { v: 1000 }, 3: { f: "=B2*C2" } },
					2: { 0: { v: "Mezisoučet" }, 3: { f: "=SUM(D2:D2)" } },
					3: { 0: { v: "DPH 21 %" }, 3: { f: "=D3*0.21" } },
					4: { 0: { v: "Celkem k úhradě" }, 3: { f: "=D3+D4" } },
				}),
			),
		},
	},
	{
		id: "tpl-sheet-attendance",
		kind: "sheet",
		category: "education",
		name: "Attendance",
		description: "Names against days of the week",
		builtin: true,
		content: JSON.stringify(
			createUniverWorkbook("Attendance", {
				0: { 0: { v: "Name" }, 1: { v: "Mon" }, 2: { v: "Tue" }, 3: { v: "Wed" }, 4: { v: "Thu" }, 5: { v: "Fri" } },
				1: { 0: { v: "Student 1" }, 1: { v: "✓" }, 2: { v: "✓" } },
				2: { 0: { v: "Student 2" }, 1: { v: "✓" } },
			}),
		),
		cs: {
			name: "Docházka",
			description: "Jména proti dnům v týdnu",
			content: JSON.stringify(
				createUniverWorkbook("Docházka", {
					0: { 0: { v: "Jméno" }, 1: { v: "Po" }, 2: { v: "Út" }, 3: { v: "St" }, 4: { v: "Čt" }, 5: { v: "Pá" } },
					1: { 0: { v: "Žák 1" }, 1: { v: "✓" }, 2: { v: "✓" } },
					2: { 0: { v: "Žák 2" }, 1: { v: "✓" } },
				}),
			),
		},
	},
	{
		id: "tpl-slide-school",
		kind: "slide",
		category: "education",
		name: "School presentation",
		description: "Title, outline, content, and sources",
		builtin: true,
		content: JSON.stringify([
			{ id: "slide-1", title: "Topic title", body: "Your name · Class", notes: "", bg: "blue", layout: "centered" },
			{ id: "slide-2", title: "Outline", body: "• Introduction\n• Main part\n• Conclusion", notes: "", bg: "light" },
			{ id: "slide-3", title: "Main part", body: "• Key point\n• Example\n• Picture", notes: "", bg: "light" },
			{ id: "slide-4", title: "Sources", body: "• Book / website 1\n• Book / website 2", notes: "", bg: "dark" },
		]),
		cs: {
			name: "Školní prezentace",
			description: "Titul, osnova, obsah a zdroje",
			content: JSON.stringify([
				{ id: "slide-1", title: "Název tématu", body: "Vaše jméno · Třída", notes: "", bg: "blue", layout: "centered" },
				{ id: "slide-2", title: "Osnova", body: "• Úvod\n• Hlavní část\n• Závěr", notes: "", bg: "light" },
				{ id: "slide-3", title: "Hlavní část", body: "• Klíčový bod\n• Příklad\n• Obrázek", notes: "", bg: "light" },
				{ id: "slide-4", title: "Zdroje", body: "• Kniha / web 1\n• Kniha / web 2", notes: "", bg: "dark" },
			]),
		},
	},

];

/** Slides stored as template content (JSON), or null when the content is not a deck. */
export function parseSlideTemplateContent(content: string): SlideItem[] | null {
	if (!content.trim()) return null;
	try {
		return sanitizeSlides(JSON.parse(content));
	} catch {
		return null;
	}
}

/**
 * Whether template content is usable for its kind. Docs are HTML (the editor
 * sanitises on load), sheets must be workbook JSON, slides a JSON deck;
 * empty content is a blank start and always allowed.
 */
export function isValidTemplateContent(kind: WorkspaceFileKind, content: string): boolean {
	if (!content.trim()) return true;
	if (kind === "doc") return true;
	if (kind === "slide") return parseSlideTemplateContent(content) !== null;
	try {
		const parsed = JSON.parse(content) as Record<string, unknown>;
		return Boolean(parsed && typeof parsed === "object" && parsed.sheets && typeof parsed.sheets === "object");
	} catch {
		return false;
	}
}

/**
 * Short plain-text preview lines for a template card: document text, the
 * first sheet's cell values, or slide titles. Never markup, so the gallery
 * can render it as text without an HTML sanitiser in the loop.
 */
export function templatePreviewLines(kind: WorkspaceFileKind, content: string, maxLines = 6): string[] {
	const clean = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 120);
	let lines: string[] = [];
	if (kind === "doc") {
		lines = content
			.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
			.split(/<\/(?:h[1-6]|p|li|tr)>/i)
			.map((chunk) => clean(decodeHtmlEntities(chunk.replace(/<[^>]+>/g, " "))))
			.filter(Boolean);
	} else if (kind === "slide") {
		lines = (parseSlideTemplateContent(content) ?? []).map((slide) => clean(slide.title)).filter(Boolean);
	} else {
		try {
			const parsed = JSON.parse(content) as { sheets?: Record<string, { cellData?: Record<string, Record<string, { v?: unknown }>> }> };
			const first = Object.values(parsed.sheets ?? {})[0];
			const cellData = first?.cellData ?? {};
			lines = Object.keys(cellData)
				.sort((a, b) => Number(a) - Number(b))
				.map((row) =>
					Object.keys(cellData[row] ?? {})
						.sort((a, b) => Number(a) - Number(b))
						.map((col) => cellData[row]![col]?.v)
						.filter((v) => v !== undefined && v !== "")
						.join(" · "),
				)
				.map(clean)
				.filter(Boolean);
		} catch {
			lines = [];
		}
	}
	return lines.slice(0, maxLines);
}

/**
 * Native Open Workspace formats are the `.open*` family (see OPEN_FORMATS):
 * `.opendocs` (editor HTML), `.opensheets` (Univer workbook JSON) and
 * `.openslides` (a PPTX zip with the slide JSON embedded). The legacy
 * `.epdoc`/`.epsheet` names and MIME types are still recognised on read and
 * migrated to `.open*` when the file is opened in its editor
 * (`legacyFormatMigration`); a legacy `.pptx` deck is recognised as a
 * presentation but is not "native" until that migration retypes it, because
 * an uploaded `.pptx` cannot be told apart from a native deck in a listing.
 *
 * The extension is part of the stored file name and other code (editors,
 * search, WebDAV, scanning) keys off it, so it stays on disk; only the
 * display name hides it, paired with a human-readable type label.
 */
export type NativeWorkspaceKind = WorkspaceFileKind;

export function nativeWorkspaceKind(name: string, contentType: string): NativeWorkspaceKind | null {
	const lower = name.toLowerCase();
	const ct = contentType.toLowerCase().split(";")[0]!.trim();
	if (ct === WORKSPACE_MIME.doc || ct === LEGACY_WORKSPACE_MIME.doc || lower.endsWith(".opendocs") || lower.endsWith(".epdoc")) return "doc";
	if (ct === WORKSPACE_MIME.sheet || ct === LEGACY_WORKSPACE_MIME.sheet || lower.endsWith(".opensheets") || lower.endsWith(".epsheet")) return "sheet";
	if (ct === WORKSPACE_MIME.slide || lower.endsWith(".openslides")) return "slide";
	return null;
}

/**
 * File name for display: the native `.open*` (or legacy) extension is hidden,
 * everything else is untouched. Covers every file-backed format, not just
 * doc/sheet/slide — a `.openmind` map in Drive showed its extension while
 * `.opendocs` did not, because this gated on `nativeWorkspaceKind` alone.
 */
export function workspaceDisplayName(name: string, contentType: string): string {
	if (!nativeWorkspaceKind(name, contentType) && !openFormatFor(name, contentType)?.fileBacked) return name;
	return stripWorkspaceExtension(name);
}

/**
 * Embedded `.open*` metadata: which instance a native file belongs to and
 * which Drive item it is, so the desktop app can open a double-clicked
 * download/mirror file straight in the right editor (see
 * `desktop/src/filetypes.rs`, whose parser defines the shapes below).
 *
 * The server is the source of truth. Metadata is (re)written by the server
 * on every save and download, replacing whatever a file arrived with, so an
 * uploaded/imported file cannot claim to belong to another instance or item:
 *  - `.opendocs` (HTML): `<meta name="openworkspace:instance|file-id|url">`
 *    tags prepended to the fragment (existing ones are removed first);
 *  - `.opensheets` (JSON): an `openWorkspace: { instance, fileId, url }`
 *    object as the first top-level key;
 *  - `.openslides` (ZIP): a stored `docProps/openworkspace.json` entry
 *    holding the same object, placed first in the archive.
 * The `url` deep link is always embedded alongside instance + file id: the
 * desktop parser prefers a deep link and would otherwise pick up an editor
 * URL that merely appears in the document content. No account is embedded:
 * an e-mail address would leak to anyone the file is shared with (including
 * public-link downloads), the server user id does not match the desktop
 * app's local account ids, and with the deep link present the account would
 * not change where the file opens anyway.
 *
 * Embedding is deterministic (no timestamps) and idempotent, so a mirror
 * sync round-trip (download via WebDAV, upload back) does not churn bytes.
 * Editors never see the metadata: the workspace file API strips it from the
 * content it returns and re-embeds on save.
 */
export type NativeFileMetadata = {
	/** Instance base URL, e.g. `https://workspace.example.eu` (may carry a path prefix). */
	instance: string;
	/** Drive item id on that instance. */
	fileId: string;
};

/**
 * Largest native file whose metadata is rewritten. Matches the workspace
 * editor's whole-file limit and the desktop parser's read cap; larger files
 * are served/stored untouched (they cannot be opened in the editor either).
 */
export const NATIVE_METADATA_MAX_BYTES = 32 * 1024 * 1024;

/**
 * Native kind for metadata purposes: like `nativeWorkspaceKind`, plus the
 * legacy `.epslides` name the desktop app also registers. A legacy `.pptx`
 * deck is deliberately excluded — the desktop does not claim `.pptx`.
 */
export function nativeMetadataKind(name: string, contentType: string): NativeWorkspaceKind | null {
	return nativeWorkspaceKind(name, contentType) ?? (name.toLowerCase().endsWith(".epslides") ? "slide" : null);
}

/**
 * Instance base URL to embed, mirroring `getPublicOrigin`
 * (`src/lib/auth/oidc.ts`): the configured `APP_URL` wins, otherwise the
 * address the request came in on. Kept here (pure, no env access) so the
 * Drive plugin routes, which cannot import the OIDC module, resolve the
 * instance exactly the same way. Set `APP_URL` so embedded metadata always
 * carries the canonical public address.
 */
export function nativeMetadataInstance(
	appUrl: string | null | undefined,
	request: { url: string; headers: { get(name: string): string | null } },
): string {
	const configured = (appUrl ?? "").trim().replace(/\/+$/, "");
	if (configured) return configured;
	const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
	const host =
		request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
		request.headers.get("host")?.trim();
	if (host && !host.startsWith("0.0.0.0")) return `${proto}://${host}`;
	try {
		return new URL(request.url).origin;
	} catch {
		return "";
	}
}

/** Validated instance base (no credentials/query/fragment), or null when unusable. */
function normalizeMetadataInstance(raw: string): string | null {
	try {
		const url = new URL(raw.trim());
		if (url.protocol !== "https:" && url.protocol !== "http:") return null;
		if (url.username || url.password || url.search || url.hash) return null;
		return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
	} catch {
		return null;
	}
}

function validMetadataFileId(fileId: string): boolean {
	// Same shape the desktop parser trusts into a URL.
	return /^[A-Za-z0-9_-]{1,128}$/.test(fileId);
}

function escapeHtmlAttribute(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Top-level keys that carry (or could spoof) metadata in a sheets workbook / slides JSON. */
const METADATA_JSON_KEYS = [
	"openWorkspace", "openworkspace", "owMeta", "__ow",
	"instanceUrl", "instance_url", "serverUrl", "server_url",
	"fileId", "file_id", "documentId",
	"accountEmail", "account_email", "accountId", "account_id",
	"deepLink", "deep_link",
] as const;

/**
 * Marker spellings the desktop parser scans for in raw text. Only used to
 * neutralise files too malformed for structured rewriting (unparseable
 * workbook JSON, non-ZIP slides): such a file cannot be opened in an editor
 * anyway, and leaving the markers would let it spoof another instance.
 */
const METADATA_MARKERS = [
	"openWorkspace", "openworkspace", "owMeta", "__ow",
	"instanceUrl", "accountEmail", "accountId", "deepLink", "fileId",
];

function neutralizeMetadataMarkers(text: string): string {
	let out = text;
	for (const marker of METADATA_MARKERS) out = out.split(marker).join("ow-removed");
	return out;
}

/** Same-length byte-level marker removal, so offsets in a malformed binary stay put. */
function neutralizeMetadataMarkerBytes(bytes: Uint8Array): Uint8Array {
	const out = new Uint8Array(bytes);
	const enc = new TextEncoder();
	for (const marker of METADATA_MARKERS) {
		const needle = enc.encode(marker.toLowerCase());
		const replacement = enc.encode("ow-removed".slice(0, marker.length).padEnd(marker.length, "-"));
		for (let i = 0; i + needle.length <= out.length; i += 1) {
			let match = true;
			for (let j = 0; j < needle.length; j += 1) {
				const byte = out[i + j]!;
				const lower = byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte;
				if (lower !== needle[j]) { match = false; break; }
			}
			if (match) out.set(replacement, i);
		}
	}
	return out;
}

const DOC_METADATA_TAG = /<meta\b[^>]*\bopenworkspace:[^>]*>(?:\r?\n)?/gi;

function stripDocMetadata(html: string): string {
	return html.replace(DOC_METADATA_TAG, "");
}

function embedDocMetadata(html: string, instance: string, fileId: string, url: string): string {
	const tags =
		`<meta name="openworkspace:instance" content="${escapeHtmlAttribute(instance)}">\n` +
		`<meta name="openworkspace:file-id" content="${escapeHtmlAttribute(fileId)}">\n` +
		`<meta name="openworkspace:url" content="${escapeHtmlAttribute(url)}">\n`;
	return tags + stripDocMetadata(html);
}

function parseJsonObject(text: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(text);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function stripSheetMetadata(text: string): string {
	const parsed = parseJsonObject(text);
	if (!parsed) return neutralizeMetadataMarkers(text);
	if (!METADATA_JSON_KEYS.some((key) => key in parsed)) return text;
	for (const key of METADATA_JSON_KEYS) delete parsed[key];
	return JSON.stringify(parsed);
}

function embedSheetMetadata(text: string, instance: string, fileId: string, url: string): string {
	const parsed = parseJsonObject(text);
	if (!parsed) return neutralizeMetadataMarkers(text);
	const meta = { instance, fileId, url };
	const existing = parsed.openWorkspace as Record<string, unknown> | undefined;
	const otherKeys = METADATA_JSON_KEYS.filter((key) => key !== "openWorkspace" && key in parsed);
	// Already carrying exactly this metadata as the first key: keep the
	// original bytes (formatting included) so re-embedding is a no-op.
	if (
		existing && otherKeys.length === 0 &&
		existing.instance === instance && existing.fileId === fileId && existing.url === url &&
		/^\s*\{\s*"openWorkspace"\s*:/.test(text)
	) {
		return text;
	}
	if (!METADATA_JSON_KEYS.some((key) => key in parsed)) {
		// No metadata yet: insert as the first key without reformatting the
		// rest of the workbook.
		const brace = text.indexOf("{");
		if (brace >= 0) {
			const rest = text.slice(brace + 1);
			const separator = rest.trimStart().startsWith("}") ? "" : ",";
			return `${text.slice(0, brace + 1)}"openWorkspace":${JSON.stringify(meta)}${separator}${rest}`;
		}
	}
	for (const key of METADATA_JSON_KEYS) delete parsed[key];
	return JSON.stringify({ openWorkspace: meta, ...parsed });
}

type ZipEntryRaw = {
	name: string;
	nameBytes: Uint8Array;
	method: number;
	flags: number;
	modTime: number;
	modDate: number;
	crc: number;
	/** Compressed payload, copied verbatim (entries are never inflated). */
	data: Uint8Array;
	uncompressedSize: number;
	versionMadeBy: number;
	internalAttrs: number;
	externalAttrs: number;
};

/**
 * Reads a ZIP's central directory. Returns null for anything that cannot be
 * rewritten safely (zip64, multi-disk, encrypted entries, truncated data);
 * callers then fall back to marker neutralisation / leaving bytes alone.
 */
function parseZipEntries(bytes: Uint8Array): ZipEntryRaw[] | null {
	if (bytes.length < 22) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	// End of central directory: last 22 bytes plus an optional comment.
	let eocd = -1;
	const scanFrom = Math.max(0, bytes.length - 22 - 0xffff);
	for (let i = bytes.length - 22; i >= scanFrom; i -= 1) {
		if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) {
			eocd = i;
			break;
		}
	}
	if (eocd < 0) return null;
	const count = view.getUint16(eocd + 10, true);
	const cdSize = view.getUint32(eocd + 12, true);
	const cdOffset = view.getUint32(eocd + 16, true);
	if (view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0) return null;
	if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return null;
	if (cdOffset + cdSize > eocd) return null;

	const dec = new TextDecoder();
	const entries: ZipEntryRaw[] = [];
	let offset = cdOffset;
	for (let n = 0; n < count; n += 1) {
		if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) return null;
		const flags = view.getUint16(offset + 8, true);
		const method = view.getUint16(offset + 10, true);
		const crc = view.getUint32(offset + 16, true);
		const compressedSize = view.getUint32(offset + 20, true);
		const uncompressedSize = view.getUint32(offset + 24, true);
		const nameLen = view.getUint16(offset + 28, true);
		const extraLen = view.getUint16(offset + 30, true);
		const commentLen = view.getUint16(offset + 32, true);
		const diskStart = view.getUint16(offset + 34, true);
		const localOffset = view.getUint32(offset + 42, true);
		if (diskStart !== 0 || flags & 0x1) return null;
		if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) return null;
		const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLen);
		if (nameBytes.length !== nameLen) return null;
		// The payload is located through the local header (its name/extra
		// lengths may differ from the central ones).
		if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) return null;
		const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
		if (dataStart + compressedSize > bytes.length) return null;
		entries.push({
			name: dec.decode(nameBytes),
			nameBytes: new Uint8Array(nameBytes),
			method,
			flags,
			modTime: view.getUint16(offset + 12, true),
			modDate: view.getUint16(offset + 14, true),
			crc,
			data: bytes.subarray(dataStart, dataStart + compressedSize),
			uncompressedSize,
			versionMadeBy: view.getUint16(offset + 4, true),
			internalAttrs: view.getUint16(offset + 36, true),
			externalAttrs: view.getUint32(offset + 38, true),
		});
		offset += 46 + nameLen + extraLen + commentLen;
	}
	return entries;
}

/** Rebuilds a ZIP from raw entries (payloads copied verbatim, no archive comment). */
function buildZipFromRawEntries(entries: ZipEntryRaw[]): Uint8Array {
	const localParts: Uint8Array[] = [];
	const centralParts: Uint8Array[] = [];
	let offset = 0;
	for (const entry of entries) {
		// Sizes are written into the local header, so the data-descriptor
		// flag goes; the UTF-8 name flag stays.
		const flags = entry.flags & 0x800;
		const local = new Uint8Array(30 + entry.nameBytes.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(4, 20, true);
		lv.setUint16(6, flags, true);
		lv.setUint16(8, entry.method, true);
		lv.setUint16(10, entry.modTime, true);
		lv.setUint16(12, entry.modDate, true);
		lv.setUint32(14, entry.crc, true);
		lv.setUint32(18, entry.data.length, true);
		lv.setUint32(22, entry.uncompressedSize, true);
		lv.setUint16(26, entry.nameBytes.length, true);
		lv.setUint16(28, 0, true);
		local.set(entry.nameBytes, 30);
		localParts.push(local, entry.data);

		const central = new Uint8Array(46 + entry.nameBytes.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(4, entry.versionMadeBy, true);
		cv.setUint16(6, 20, true);
		cv.setUint16(8, flags, true);
		cv.setUint16(10, entry.method, true);
		cv.setUint16(12, entry.modTime, true);
		cv.setUint16(14, entry.modDate, true);
		cv.setUint32(16, entry.crc, true);
		cv.setUint32(20, entry.data.length, true);
		cv.setUint32(24, entry.uncompressedSize, true);
		cv.setUint16(28, entry.nameBytes.length, true);
		cv.setUint16(32, 0, true);
		cv.setUint16(36, entry.internalAttrs, true);
		cv.setUint32(38, entry.externalAttrs, true);
		cv.setUint32(42, offset, true);
		central.set(entry.nameBytes, 46);
		centralParts.push(central);

		offset += local.length + entry.data.length;
	}
	const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
	const eocd = new Uint8Array(22);
	const ev = new DataView(eocd.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, entries.length, true);
	ev.setUint16(10, entries.length, true);
	ev.setUint32(12, centralSize, true);
	ev.setUint32(16, offset, true);
	const out = new Uint8Array(offset + centralSize + eocd.length);
	let pos = 0;
	for (const part of [...localParts, ...centralParts, eocd]) {
		out.set(part, pos);
		pos += part.length;
	}
	return out;
}

function storedZipEntry(name: string, data: Uint8Array): ZipEntryRaw {
	return {
		name,
		nameBytes: new TextEncoder().encode(name),
		method: 0,
		flags: 0x800,
		modTime: 0,
		modDate: 0,
		crc: crc32(data),
		data,
		uncompressedSize: data.length,
		versionMadeBy: 20,
		internalAttrs: 0,
		externalAttrs: 0,
	};
}

const SLIDES_METADATA_ENTRY = "docProps/openworkspace.json";

/**
 * Cleans a stored entry that the desktop parser also reads metadata from
 * (`docProps/ep-slides.json`, `customXml/…`), so foreign metadata there
 * cannot fill in fields (e.g. account) next to ours. Deflated entries are
 * left alone: the parser cannot read their text either.
 */
function cleanSlidesSideEntry(entry: ZipEntryRaw): ZipEntryRaw {
	const lower = entry.name.toLowerCase();
	const isSlidesJson = lower === "docProps/ep-slides.json";
	if (entry.method !== 0 || (!isSlidesJson && !lower.startsWith("customxml/"))) return entry;
	const text = new TextDecoder().decode(entry.data);
	let cleaned: string;
	if (isSlidesJson) {
		const parsed = parseJsonObject(text);
		if (!parsed) {
			cleaned = neutralizeMetadataMarkers(text);
		} else if (METADATA_JSON_KEYS.some((key) => key in parsed)) {
			for (const key of METADATA_JSON_KEYS) delete parsed[key];
			cleaned = JSON.stringify(parsed);
		} else {
			return entry;
		}
	} else {
		cleaned = neutralizeMetadataMarkers(text);
	}
	if (cleaned === text) return entry;
	const data = new TextEncoder().encode(cleaned);
	return { ...entry, data, crc: crc32(data), uncompressedSize: data.length };
}

/**
 * Makes sure `[Content_Types].xml` declares the JSON metadata part, so
 * PowerPoint does not meet an undeclared part in a `.pptx` export. Only
 * possible when the entry is stored; our own decks already declare a JSON
 * default, foreign deflated ones are left as they are.
 */
function declareSlidesMetadataPart(entry: ZipEntryRaw): ZipEntryRaw {
	if (entry.name !== "[Content_Types].xml" || entry.method !== 0) return entry;
	const text = new TextDecoder().decode(entry.data);
	if (/Extension="json"/i.test(text) || text.includes(`PartName="/${SLIDES_METADATA_ENTRY}"`)) return entry;
	if (!text.includes("</Types>")) return entry;
	const override = `  <Override PartName="/${SLIDES_METADATA_ENTRY}" ContentType="application/json"/>\n`;
	const data = new TextEncoder().encode(text.replace("</Types>", `${override}</Types>`));
	return { ...entry, data, crc: crc32(data), uncompressedSize: data.length };
}

function rewriteSlidesMetadata(
	bytes: Uint8Array,
	meta: { instance: string; fileId: string; url: string } | null,
): Uint8Array {
	const entries = parseZipEntries(bytes);
	if (!entries) return neutralizeMetadataMarkerBytes(bytes);
	const kept = entries
		.filter((entry) => !entry.name.toLowerCase().includes("openworkspace"))
		.map((entry) => {
			const cleaned = cleanSlidesSideEntry(entry);
			return meta ? declareSlidesMetadataPart(cleaned) : cleaned;
		});
	if (!meta) return buildZipFromRawEntries(kept);
	// First entry, so entry-scoped parsing on the desktop finds ours before
	// anything else in the archive.
	const data = new TextEncoder().encode(JSON.stringify({ openWorkspace: meta }));
	return buildZipFromRawEntries([storedZipEntry(SLIDES_METADATA_ENTRY, data), ...kept]);
}

/**
 * Returns `bytes` with this instance's metadata embedded (replacing any
 * metadata the file arrived with). Invalid instance/file id leaves the
 * bytes untouched rather than embedding something the desktop cannot use.
 */
export function embedNativeMetadata(
	kind: NativeWorkspaceKind,
	bytes: Uint8Array,
	metadata: NativeFileMetadata,
): Uint8Array {
	const instance = normalizeMetadataInstance(metadata.instance);
	if (!instance || !validMetadataFileId(metadata.fileId)) return bytes;
	const url = `${instance}${workspaceFileUrl(kind, metadata.fileId)}`;
	const meta = { instance, fileId: metadata.fileId, url };
	if (kind === "slide") return rewriteSlidesMetadata(bytes, meta);
	const text = new TextDecoder().decode(bytes);
	const embedded = kind === "doc"
		? embedDocMetadata(text, instance, metadata.fileId, url)
		: embedSheetMetadata(text, instance, metadata.fileId, url);
	return new TextEncoder().encode(embedded);
}

/** Returns `bytes` with embedded metadata removed (editor view of a stored file). */
export function stripNativeMetadata(kind: NativeWorkspaceKind, bytes: Uint8Array): Uint8Array {
	if (kind === "slide") return rewriteSlidesMetadata(bytes, null);
	const text = new TextDecoder().decode(bytes);
	const stripped = kind === "doc" ? stripDocMetadata(text) : stripSheetMetadata(text);
	return stripped === text ? bytes : new TextEncoder().encode(stripped);
}

/**
 * Embeds metadata when `name`/`contentType` is a native file within the
 * size cap; otherwise returns `bytes` unchanged. This is the entry point
 * for save/download/upload paths, which handle native and foreign files
 * alike.
 */
export function embedNativeFileMetadata(
	name: string,
	contentType: string,
	bytes: Uint8Array,
	metadata: NativeFileMetadata,
): Uint8Array {
	const kind = nativeMetadataKind(name, contentType);
	if (!kind || bytes.byteLength > NATIVE_METADATA_MAX_BYTES) return bytes;
	return embedNativeMetadata(kind, bytes, metadata);
}

/** Strips metadata when `name`/`contentType` is a native file within the size cap. */
export function stripNativeFileMetadata(name: string, contentType: string, bytes: Uint8Array): Uint8Array {
	const kind = nativeMetadataKind(name, contentType);
	if (!kind || bytes.byteLength > NATIVE_METADATA_MAX_BYTES) return bytes;
	return stripNativeMetadata(kind, bytes);
}

/** Office format a native file can be exported to for use outside Open Workspace. */
export const NATIVE_EXPORT_EXTENSION: Record<NativeWorkspaceKind, string> = {
	doc: "docx",
	sheet: "xlsx",
	slide: "pptx",
};

export const NATIVE_EXPORT_MIME: Record<NativeWorkspaceKind, string> = {
	doc: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	sheet: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	slide: LEGACY_WORKSPACE_MIME.slide,
};

function decodeHtmlEntities(text: string): string {
	return text
		.replace(/&nbsp;/gi, "\u00a0")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&apos;/gi, "'")
		.replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
		.replace(/&amp;/gi, "&");
}

type DocxRun = { text: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; sizeHalfPoints?: number };
type DocxParagraph = { runs: DocxRun[]; headingLevel?: number; bullet?: boolean; orderedIndex?: number };

const HEADING_SIZES = [36, 32, 28, 24, 22, 20];

/**
 * Minimal HTML (the subset the Docs editor produces) to a list of paragraphs.
 * Unknown tags are unwrapped; scripts/styles/images are dropped (alt text of
 * an image is kept). Tables become one paragraph per row, cells joined by
 * " | " — enough for a readable export, not a layout-faithful conversion.
 */
function htmlToParagraphs(html: string): DocxParagraph[] {
	const paragraphs: DocxParagraph[] = [];
	let current: DocxParagraph | null = null;
	const inline = { bold: 0, italic: 0, underline: 0, strike: 0 };
	let listStack: { ordered: boolean; index: number }[] = [];
	let skipDepth = 0;

	const ensureParagraph = (): DocxParagraph => {
		if (!current) current = { runs: [] };
		return current;
	};
	const flush = () => {
		if (current && current.runs.some((run) => run.text.trim())) paragraphs.push(current);
		current = null;
	};
	const pushText = (raw: string) => {
		const text = decodeHtmlEntities(raw).replace(/\s+/g, " ");
		if (!text.trim() && !current?.runs.length) return;
		ensureParagraph().runs.push({
			text,
			bold: inline.bold > 0 || undefined,
			italic: inline.italic > 0 || undefined,
			underline: inline.underline > 0 || undefined,
			strike: inline.strike > 0 || undefined,
		});
	};

	const tokenPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s[^>]*)?)>|([^<]+)/g;
	let match: RegExpExecArray | null;
	while ((match = tokenPattern.exec(html)) !== null) {
		const [, closingSlash, rawTag, attrs, text] = match;
		if (text !== undefined) {
			if (skipDepth === 0) pushText(text);
			continue;
		}
		const tag = (rawTag ?? "").toLowerCase();
		const closing = closingSlash === "/";
		if (tag === "script" || tag === "style" || tag === "head") {
			skipDepth = Math.max(0, skipDepth + (closing ? -1 : 1));
			continue;
		}
		if (skipDepth > 0) continue;
		if (tag === "br" && !closing) {
			pushText("\n");
		} else if (tag === "strong" || tag === "b") {
			inline.bold = Math.max(0, inline.bold + (closing ? -1 : 1));
		} else if (tag === "em" || tag === "i") {
			inline.italic = Math.max(0, inline.italic + (closing ? -1 : 1));
		} else if (tag === "u") {
			inline.underline = Math.max(0, inline.underline + (closing ? -1 : 1));
		} else if (tag === "s" || tag === "del" || tag === "strike") {
			inline.strike = Math.max(0, inline.strike + (closing ? -1 : 1));
		} else if (/^h[1-6]$/.test(tag)) {
			flush();
			if (!closing) current = { runs: [], headingLevel: Number(tag[1]) };
		} else if (tag === "p" || tag === "blockquote" || tag === "pre" || tag === "div" || tag === "tr") {
			flush();
			if (!closing) current = { runs: [] };
		} else if (tag === "ul" || tag === "ol") {
			flush();
			if (closing) listStack = listStack.slice(0, -1);
			else listStack.push({ ordered: tag === "ol", index: 0 });
		} else if (tag === "li") {
			flush();
			if (!closing) {
				const list = listStack[listStack.length - 1];
				if (list?.ordered) {
					list.index += 1;
					current = { runs: [], orderedIndex: list.index };
				} else {
					current = { runs: [], bullet: true };
				}
			}
		} else if ((tag === "td" || tag === "th") && !closing) {
			if (current?.runs.some((run) => run.text.trim())) pushText(" | ");
			if (tag === "th") inline.bold += 1;
		} else if (tag === "th" && closing) {
			inline.bold = Math.max(0, inline.bold - 1);
		} else if (tag === "img" && !closing) {
			const alt = /alt\s*=\s*"([^"]*)"/i.exec(attrs ?? "")?.[1];
			if (alt?.trim()) pushText(`[${decodeHtmlEntities(alt)}]`);
		}
		// a, span, code, table, thead/tbody, hr and everything else: unwrap.
	}
	flush();
	return paragraphs;
}

function docxRunXml(run: DocxRun, headingLevel?: number): string {
	const properties: string[] = [];
	if (run.bold || headingLevel) properties.push("<w:b/>");
	if (run.italic) properties.push("<w:i/>");
	if (run.underline) properties.push('<w:u w:val="single"/>');
	if (run.strike) properties.push("<w:strike/>");
	const size = headingLevel ? HEADING_SIZES[headingLevel - 1] : run.sizeHalfPoints;
	if (size) properties.push(`<w:sz w:val="${size}"/>`);
	const rPr = properties.length ? `<w:rPr>${properties.join("")}</w:rPr>` : "";
	return run.text
		.split("\n")
		.map((part, index) => `${index > 0 ? `<w:r>${rPr}<w:br/></w:r>` : ""}${part ? `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(part)}</w:t></w:r>` : ""}`)
		.join("");
}

/**
 * Exports a native document (`.opendocs`, editor HTML) as a real `.docx`
 * (Office Open XML) archive that opens in Word, LibreOffice and Collabora.
 * Formatting is the editor subset: headings, bold/italic/underline/strike,
 * lists and table rows as text. Images are represented by their alt text.
 */
export function createDocxFromHtml(html: string): Uint8Array {
	const enc = new TextEncoder();
	const paragraphs = htmlToParagraphs(html);
	const body = (paragraphs.length ? paragraphs : [{ runs: [] }])
		.map((paragraph) => {
			const prefix = paragraph.bullet ? "•  " : paragraph.orderedIndex ? `${paragraph.orderedIndex}.  ` : "";
			const indent = paragraph.bullet || paragraph.orderedIndex ? '<w:ind w:left="360"/>' : "";
			const spacing = paragraph.headingLevel ? '<w:spacing w:before="240" w:after="120"/>' : '<w:spacing w:after="120"/>';
			const runs = `${prefix ? docxRunXml({ text: prefix }) : ""}${paragraph.runs.map((run) => docxRunXml(run, paragraph.headingLevel)).join("")}`;
			return `<w:p><w:pPr>${spacing}${indent}</w:pPr>${runs}</w:p>`;
		})
		.join("");
	const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`;
	const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
	const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
	return buildStoredZip([
		{ name: "[Content_Types].xml", data: enc.encode(contentTypes) },
		{ name: "_rels/.rels", data: enc.encode(rootRels) },
		{ name: "word/document.xml", data: enc.encode(documentXml) },
	]);
}

type UniverCell = { v?: string | number | boolean; f?: string };
type UniverSheet = { id?: string; name?: string; cellData?: Record<string, Record<string, UniverCell>> };
type UniverWorkbook = { sheetOrder?: string[]; sheets?: Record<string, UniverSheet> };

function columnLetters(index: number): string {
	let letters = "";
	let remaining = index;
	do {
		letters = String.fromCharCode(65 + (remaining % 26)) + letters;
		remaining = Math.floor(remaining / 26) - 1;
	} while (remaining >= 0);
	return letters;
}

function xlsxSheetName(raw: string, used: Set<string>): string {
	const base = (raw.replace(/[\\/?*[\]:]/g, " ").trim() || "Sheet").slice(0, 31);
	let name = base;
	for (let suffix = 2; used.has(name.toLowerCase()); suffix += 1) {
		name = `${base.slice(0, 31 - String(suffix).length - 1)} ${suffix}`;
	}
	used.add(name.toLowerCase());
	return name;
}

function xlsxSheetXml(sheet: UniverSheet): string {
	const rows = Object.entries(sheet.cellData ?? {})
		.map(([rowKey, cells]) => ({ row: Number(rowKey), cells }))
		.filter(({ row }) => Number.isInteger(row) && row >= 0)
		.sort((a, b) => a.row - b.row)
		.map(({ row, cells }) => {
			const cellXml = Object.entries(cells ?? {})
				.map(([colKey, cell]) => ({ col: Number(colKey), cell }))
				.filter(({ col, cell }) => Number.isInteger(col) && col >= 0 && cell && (cell.v !== undefined || cell.f))
				.sort((a, b) => a.col - b.col)
				.map(({ col, cell }) => {
					const ref = `${columnLetters(col)}${row + 1}`;
					const formula = cell.f ? `<f>${escapeXml(cell.f.replace(/^=/, ""))}</f>` : "";
					if (typeof cell.v === "number" && Number.isFinite(cell.v)) return `<c r="${ref}">${formula}<v>${cell.v}</v></c>`;
					if (typeof cell.v === "boolean") return `<c r="${ref}" t="b">${formula}<v>${cell.v ? 1 : 0}</v></c>`;
					if (cell.v !== undefined && String(cell.v) !== "") {
						return `<c r="${ref}" t="inlineStr">${formula}<is><t xml:space="preserve">${escapeXml(String(cell.v))}</t></is></c>`;
					}
					return formula ? `<c r="${ref}">${formula}</c>` : "";
				})
				.join("");
			return cellXml ? `<row r="${row + 1}">${cellXml}</row>` : "";
		})
		.join("");
	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
}

/**
 * Exports a native spreadsheet (`.opensheets`, Univer workbook JSON) as a real
 * `.xlsx` archive: every sheet, values and formulas (without cached results,
 * so the opening app recalculates). Cell styling is not carried over.
 * Throws when the content is not a workbook JSON object.
 */
export function createXlsxFromWorkbookJson(jsonText: string): Uint8Array {
	const workbook = JSON.parse(jsonText) as UniverWorkbook;
	if (!workbook || typeof workbook !== "object" || !workbook.sheets || typeof workbook.sheets !== "object") {
		throw new Error("Not a native spreadsheet workbook");
	}
	const orderedIds = (workbook.sheetOrder ?? []).filter((id) => workbook.sheets?.[id]);
	const sheetIds = orderedIds.length ? orderedIds : Object.keys(workbook.sheets);
	const usedNames = new Set<string>();
	const sheets = sheetIds.map((id, index) => ({
		name: xlsxSheetName(workbook.sheets![id]?.name || `Sheet ${index + 1}`, usedNames),
		xml: xlsxSheetXml(workbook.sheets![id] ?? {}),
	}));
	if (!sheets.length) sheets.push({ name: "Sheet 1", xml: xlsxSheetXml({}) });

	const enc = new TextEncoder();
	const sheetOverrides = sheets
		.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
		.join("");
	const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheetOverrides}</Types>`;
	const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
	const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((sheet, index) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`;
	const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>`;
	return buildStoredZip([
		{ name: "[Content_Types].xml", data: enc.encode(contentTypes) },
		{ name: "_rels/.rels", data: enc.encode(rootRels) },
		{ name: "xl/workbook.xml", data: enc.encode(workbookXml) },
		{ name: "xl/_rels/workbook.xml.rels", data: enc.encode(workbookRels) },
		...sheets.map((sheet, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data: enc.encode(sheet.xml) })),
	]);
}
