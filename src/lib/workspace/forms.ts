export type FormFieldType =
	| "short_text"
	| "paragraph"
	| "multiple_choice"
	| "checkboxes"
	| "dropdown"
	| "email"
	| "rating";

export type FormField = {
	id: string;
	type: FormFieldType;
	label: string;
	required: boolean;
	options?: string[];
};

export type WorkspaceForm = {
	id: string;
	ownerId: string;
	title: string;
	description: string;
	fields: FormField[];
	acceptingResponses: boolean;
	themeColor: string;
	responseCount?: number;
	createdAt: number;
	updatedAt: number;
};

export type FormResponseItem = {
	id: string;
	formId: string;
	respondentEmail: string | null;
	answers: Record<string, string | string[]>;
	submittedAt: number;
};

export const FORM_TEMPLATES: { id: string; name: string; description: string; fields: FormField[] }[] = [
	{
		id: "blank",
		name: "Blank form",
		description: "Start with a single editable question",
		fields: [
			{ id: "q1", type: "short_text", label: "Untitled question", required: false },
		],
	},
	{
		id: "feedback",
		name: "Customer feedback",
		description: "Satisfaction rating, comments, and optional email",
		fields: [
			{ id: "q1", type: "rating", label: "How satisfied are you overall? (1–5)", required: true },
			{ id: "q2", type: "multiple_choice", label: "Would you recommend us?", required: true, options: ["Definitely", "Probably", "Not sure", "No"] },
			{ id: "q3", type: "paragraph", label: "What could we improve?", required: false },
			{ id: "q4", type: "email", label: "Email (optional, for follow-up)", required: false },
		],
	},
	{
		id: "rsvp",
		name: "Event RSVP",
		description: "Attendance confirmation, dietary preferences, and notes",
		fields: [
			{ id: "q1", type: "short_text", label: "Full name", required: true },
			{ id: "q2", type: "email", label: "Email address", required: true },
			{ id: "q3", type: "multiple_choice", label: "Will you attend?", required: true, options: ["Yes, I'll be there", "Maybe", "Can't make it"] },
			{ id: "q4", type: "checkboxes", label: "Dietary preferences", required: false, options: ["None", "Vegetarian", "Vegan", "Gluten-free"] },
		],
	},
];

export async function ensureFormsTables(db: CloudflareEnv["DB"]): Promise<void> {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_forms (
				id TEXT PRIMARY KEY,
				owner_id TEXT NOT NULL,
				title TEXT NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				fields_json TEXT NOT NULL,
				accepting_responses INTEGER NOT NULL DEFAULT 1,
				theme_color TEXT NOT NULL DEFAULT '#7c3aed',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_form_responses (
				id TEXT PRIMARY KEY,
				form_id TEXT NOT NULL,
				respondent_email TEXT,
				answers_json TEXT NOT NULL,
				submitted_at BIGINT NOT NULL
			)`,
		)
		.run();
}

export function validateFormSubmission(
	fields: FormField[],
	answers: Record<string, unknown>,
): { ok: true; cleaned: Record<string, string | string[]> } | { ok: false; error: string } {
	const cleaned: Record<string, string | string[]> = {};
	for (const field of fields) {
		const raw = answers[field.id];
		if (field.type === "checkboxes") {
			const list = Array.isArray(raw) ? raw.map((v) => String(v).trim()).filter(Boolean) : [];
			if (field.required && list.length === 0) {
				return { ok: false, error: `Question "${field.label}" is required.` };
			}
			cleaned[field.id] = list;
		} else {
			const val = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
			if (field.required && !val) {
				return { ok: false, error: `Question "${field.label}" is required.` };
			}
			if (val && field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
				return { ok: false, error: `Question "${field.label}" requires a valid email address.` };
			}
			if (val && field.type === "rating") {
				const num = Number(val);
				if (!Number.isInteger(num) || num < 1 || num > 5) {
					return { ok: false, error: `Question "${field.label}" must be a rating from 1 to 5.` };
				}
			}
			cleaned[field.id] = val;
		}
	}
	return { ok: true, cleaned };
}

function csvCell(value: string): string {
	if (/[",\r\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
	return value;
}

export function responsesToCsv(fields: FormField[], responses: FormResponseItem[]): string {
	const header = ["Submitted At", "Email", ...fields.map((f) => f.label)].map(csvCell).join(",");
	const rows = responses.map((r) => {
		const cols = [
			new Date(r.submittedAt).toISOString(),
			r.respondentEmail ?? "",
			...fields.map((f) => {
				const v = r.answers[f.id];
				return Array.isArray(v) ? v.join("; ") : (v ?? "");
			}),
		];
		return cols.map(csvCell).join(",");
	});
	return [header, ...rows].join("\r\n");
}
