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
		return "<h1>Untitled document</h1><p></p>";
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

export type SlideItem = {
	id: string;
	title: string;
	body: string;
	notes: string;
	bg: SlideBg;
	imageUrl?: string;
};

function escapeXml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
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
  </p:spTree></p:cSld>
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
