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

export const WORKSPACE_MIME = {
	doc: "application/vnd.ep-workspace.doc+html",
	sheet: "application/vnd.ep-workspace.sheet+json",
	slide: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const;

export type BuiltinTemplate = {
	id: string;
	kind: WorkspaceFileKind;
	name: string;
	description: string;
	builtin: true;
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
		ct.includes("wordprocessingml") ||
		ct.includes("opendocument.text") ||
		/\.(epdoc|docx|odt|doc|rtf|md)$/i.test(lower)
	) {
		return "doc";
	}
	if (
		ct === WORKSPACE_MIME.sheet ||
		ct.includes("spreadsheetml") ||
		ct.includes("opendocument.spreadsheet") ||
		/\.(epsheet|xlsx|ods|xls|csv)$/i.test(lower)
	) {
		return "sheet";
	}
	if (
		ct === WORKSPACE_MIME.slide ||
		ct.includes("presentationml") ||
		ct.includes("opendocument.presentation") ||
		/\.(pptx|odp|ppt)$/i.test(lower)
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
	if (kind === "doc") return "Untitled document.epdoc";
	if (kind === "sheet") return "Untitled spreadsheet.epsheet";
	return "Untitled presentation.pptx";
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
	const cleanDeckTitle = deckTitle.replace(/\.pptx$/i, "").trim() || "Untitled presentation";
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
	const cleanTitle = fallbackTitle.replace(/\.pptx$/i, "").trim() || "Untitled presentation";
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
						title: typeof s.title === "string" ? s.title : "",
						body: typeof s.body === "string" ? s.body : "",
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
	const cleanTitle = title.replace(/\.pptx$/i, "").trim() || "Untitled presentation";
	return createPptxFromSlides(
		[{ id: "slide-1", title: cleanTitle, body: "Click to add subtitle or bullet points", notes: "", bg: "dark" }],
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
		kind: "slide",
		name: "Pitch deck",
		description: "Opens in Collabora Online for full .pptx editing",
		builtin: true,
		content: "",
		cs: { name: "Představení projektu", description: "Otevře se v Collabora Online pro plnou úpravu .pptx", content: "" },
	},
	{
		id: "tpl-slide-update",
		kind: "slide",
		name: "Team status update",
		description: "Weekly highlights, metrics, and roadmap",
		builtin: true,
		content: "",
		cs: { name: "Stav týmu", description: "Týdenní novinky, metriky a plán", content: "" },
	},
];

/**
 * Native Open Workspace formats.
 *
 * A document created in the built-in editor is stored as a `.epdoc` file whose
 * content is the editor's HTML (`application/vnd.ep-workspace.doc+html`), and
 * a spreadsheet as a `.epsheet` file whose content is the Univer workbook
 * JSON (`application/vnd.ep-workspace.sheet+json`). Presentations have no
 * native extension: they are real `.pptx` archives (with the slide JSON
 * embedded for a lossless round-trip, see `createPptxFromSlides`), so a
 * native presentation cannot be told apart from an uploaded `.pptx` in a
 * listing and keeps its name as-is.
 *
 * The extension is part of the stored file name and other code (editors,
 * search, WebDAV, scanning) keys off it, so it stays on disk; only the
 * display name hides it, paired with a human-readable type label.
 */
export type NativeWorkspaceKind = "doc" | "sheet";

export function nativeWorkspaceKind(name: string, contentType: string): NativeWorkspaceKind | null {
	const lower = name.toLowerCase();
	const ct = contentType.toLowerCase();
	if (ct === WORKSPACE_MIME.doc || lower.endsWith(".epdoc")) return "doc";
	if (ct === WORKSPACE_MIME.sheet || lower.endsWith(".epsheet")) return "sheet";
	return null;
}

/** File name for display: the native `.epdoc`/`.epsheet` extension is hidden, everything else is untouched. */
export function workspaceDisplayName(name: string, contentType: string): string {
	if (!nativeWorkspaceKind(name, contentType)) return name;
	const stripped = name.replace(/\.(epdoc|epsheet)$/i, "");
	return stripped.trim() ? stripped : name;
}

/** Office format a native file can be exported to for use outside Open Workspace. */
export const NATIVE_EXPORT_EXTENSION: Record<NativeWorkspaceKind, string> = {
	doc: "docx",
	sheet: "xlsx",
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
 * Exports a native document (`.epdoc`, editor HTML) as a real `.docx`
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
 * Exports a native spreadsheet (`.epsheet`, Univer workbook JSON) as a real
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
