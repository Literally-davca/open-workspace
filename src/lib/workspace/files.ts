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
};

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
	},
	{
		id: "tpl-doc-proposal",
		kind: "doc",
		name: "Project proposal",
		description: "Overview, goals, milestones, and risks",
		builtin: true,
		content:
			"<h1>Project proposal</h1><h2>1. Overview</h2><p>Describe the problem and proposed solution.</p><h2>2. Goals &amp; Metrics</h2><ul><li>Primary goal</li><li>Success metric</li></ul><h2>3. Timeline</h2><table><tbody><tr><th>Phase</th><th>Deliverable</th><th>Target</th></tr><tr><td>Phase 1</td><td>Discovery &amp; spec</td><td>Week 1</td></tr><tr><td>Phase 2</td><td>Implementation</td><td>Week 2–3</td></tr></tbody></table>",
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
	},
	{
		id: "tpl-slide-pitch",
		kind: "slide",
		name: "Pitch deck",
		description: "Opens in Collabora Online for full .pptx editing",
		builtin: true,
		content: "",
	},
	{
		id: "tpl-slide-update",
		kind: "slide",
		name: "Team status update",
		description: "Weekly highlights, metrics, and roadmap",
		builtin: true,
		content: "",
	},
];
