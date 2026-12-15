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
	/** Optional end labels for rating fields (shown next to 1 and 5). Absent on older forms. */
	scaleMinLabel?: string;
	scaleMaxLabel?: string;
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

export type FormTemplate = {
	id: string;
	name: string;
	description: string;
	fields: FormField[];
	/** Czech variant used when the creator's UI locale is cs. */
	cs?: { name: string; description: string; fields: FormField[] };
};

/** Form template localized for the creator's locale (cs variant when present). */
export function localizeFormTemplate(template: FormTemplate, locale: string): FormTemplate {
	if (locale !== "cs" || !template.cs) return template;
	return { ...template, name: template.cs.name, description: template.cs.description, fields: template.cs.fields };
}

export const FORM_TEMPLATES: FormTemplate[] = [
	{
		id: "blank",
		name: "Blank form",
		description: "Start with a single editable question",
		fields: [
			{ id: "q1", type: "short_text", label: "Untitled question", required: false },
		],
		cs: {
			name: "Prázdný formulář",
			description: "Začněte jednou upravitelnou otázkou",
			fields: [{ id: "q1", type: "short_text", label: "Otázka bez názvu", required: false }],
		},
	},
	{
		id: "feedback",
		name: "Customer feedback",
		description: "Satisfaction rating, comments, and optional email",
		fields: [
			{ id: "q1", type: "rating", label: "How satisfied are you overall? (1–5)", required: true, scaleMinLabel: "Not at all", scaleMaxLabel: "Definitely" },
			{ id: "q2", type: "multiple_choice", label: "Would you recommend us?", required: true, options: ["Definitely", "Probably", "Not sure", "No"] },
			{ id: "q3", type: "paragraph", label: "What could we improve?", required: false },
			{ id: "q4", type: "email", label: "Email (optional, for follow-up)", required: false },
		],
		cs: {
			name: "Zpětná vazba zákazníků",
			description: "Hodnocení spokojenosti, komentáře a volitelný e-mail",
			fields: [
				{ id: "q1", type: "rating", label: "Jak jste celkově spokojeni? (1–5)", required: true, scaleMinLabel: "Vůbec ne", scaleMaxLabel: "Rozhodně ano" },
				{ id: "q2", type: "multiple_choice", label: "Doporučili byste nás?", required: true, options: ["Rozhodně ano", "Asi ano", "Nejsem si jistý/á", "Ne"] },
				{ id: "q3", type: "paragraph", label: "Co bychom mohli zlepšit?", required: false },
				{ id: "q4", type: "email", label: "E-mail (nepovinné, pro zpětnou vazbu)", required: false },
			],
		},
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
		cs: {
			name: "Registrace na akci",
			description: "Potvrzení účasti, stravovací preference a poznámky",
			fields: [
				{ id: "q1", type: "short_text", label: "Celé jméno", required: true },
				{ id: "q2", type: "email", label: "E-mailová adresa", required: true },
				{ id: "q3", type: "multiple_choice", label: "Zúčastníte se?", required: true, options: ["Ano, přijdu", "Možná", "Nemůžu přijít"] },
				{ id: "q4", type: "checkboxes", label: "Stravovací preference", required: false, options: ["Žádné", "Vegetariánské", "Veganské", "Bez lepku"] },
			],
		},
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

export type FieldResponseSummary =
	| {
			kind: "choice";
			answered: number;
			rows: { value: string; count: number; percent: number }[];
	  }
	| {
			kind: "rating";
			answered: number;
			average: number | null;
			rows: { value: number; count: number; percent: number }[];
	  }
	| {
			kind: "text";
			answered: number;
			entries: { text: string; submittedAt: number }[];
	  };

/**
 * Read-only summary of one field's answers for the responses analytics view.
 * Percentages are relative to the number of respondents who answered this
 * field (not all responses), so optional questions are not diluted by skips.
 * For checkboxes a respondent counts once per selected option, so percents
 * may add up to more than 100. Choice values that are no longer among the
 * field's options (edited after responses arrived) are kept as extra rows.
 */
export function summarizeFieldResponses(field: FormField, responses: FormResponseItem[]): FieldResponseSummary {
	if (field.type === "rating") {
		const counts = new Map<number, number>([1, 2, 3, 4, 5].map((n) => [n, 0]));
		let answered = 0;
		let sum = 0;
		for (const r of responses) {
			const raw = r.answers[field.id];
			const num = typeof raw === "string" ? Number(raw) : NaN;
			if (!Number.isInteger(num) || num < 1 || num > 5) continue;
			counts.set(num, (counts.get(num) ?? 0) + 1);
			answered += 1;
			sum += num;
		}
		return {
			kind: "rating",
			answered,
			average: answered > 0 ? sum / answered : null,
			rows: [1, 2, 3, 4, 5].map((value) => {
				const count = counts.get(value) ?? 0;
				return { value, count, percent: answered > 0 ? (count / answered) * 100 : 0 };
			}),
		};
	}

	if (field.type === "multiple_choice" || field.type === "checkboxes" || field.type === "dropdown") {
		const counts = new Map<string, number>();
		for (const option of field.options ?? []) {
			if (!counts.has(option)) counts.set(option, 0);
		}
		let answered = 0;
		for (const r of responses) {
			const raw = r.answers[field.id];
			const values = (Array.isArray(raw) ? raw : raw ? [raw] : [])
				.map((v) => String(v).trim())
				.filter(Boolean);
			if (values.length === 0) continue;
			answered += 1;
			for (const value of new Set(values)) {
				counts.set(value, (counts.get(value) ?? 0) + 1);
			}
		}
		return {
			kind: "choice",
			answered,
			rows: [...counts.entries()].map(([value, count]) => ({
				value,
				count,
				percent: answered > 0 ? (count / answered) * 100 : 0,
			})),
		};
	}

	const entries: { text: string; submittedAt: number }[] = [];
	for (const r of responses) {
		const raw = r.answers[field.id];
		const text = typeof raw === "string" ? raw.trim() : "";
		if (text) entries.push({ text, submittedAt: r.submittedAt });
	}
	return { kind: "text", answered: entries.length, entries };
}
