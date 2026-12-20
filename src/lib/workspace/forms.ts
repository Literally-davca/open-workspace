import type { TemplateCategory } from "./files";
// The explicit extension lets the node:test suite load this file directly.
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { ensureOnce } from "../ensure-once.ts";

export type FormFieldType =
	| "short_text"
	| "paragraph"
	| "multiple_choice"
	| "checkboxes"
	| "dropdown"
	| "email"
	| "rating"
	| "file_upload";

/** Where a file-upload answer lands: a shared drive (optionally a folder in it). */
export type FormUploadConfig = {
	sharedDriveId: string;
	/** Drive folder id inside the shared drive; absent = the drive root. */
	folderId?: string;
	maxFiles: number;
	maxSizeMb: number;
	/** Lower-case extensions without the dot; empty = the safe default set. */
	allowedExtensions: string[];
};

/** Extensions a public upload may never carry, whatever the owner configures. */
export const FORM_UPLOAD_BLOCKED_EXTENSIONS = [
	"exe", "dll", "com", "bat", "cmd", "sh", "ps1", "msi", "jar", "scr", "vbs", "js", "mjs", "html", "htm", "svg",
] as const;

export const FORM_UPLOAD_DEFAULT_EXTENSIONS = [
	"pdf", "png", "jpg", "jpeg", "gif", "webp", "txt", "md", "csv", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "zip",
] as const;

export const FORM_UPLOAD_MAX_FILES = 10;
export const FORM_UPLOAD_MAX_SIZE_MB = 100;

/** Normalises an owner's upload config; null when it cannot be used safely. */
export function normalizeUploadConfig(raw: unknown): FormUploadConfig | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const input = raw as Record<string, unknown>;
	const sharedDriveId = typeof input.sharedDriveId === "string" ? input.sharedDriveId.trim() : "";
	if (!sharedDriveId || sharedDriveId.length > 191) return null;
	const folderId = typeof input.folderId === "string" && input.folderId.trim() ? input.folderId.trim() : undefined;
	if (folderId && folderId.length > 191) return null;
	const maxFiles = Math.min(FORM_UPLOAD_MAX_FILES, Math.max(1, Math.floor(Number(input.maxFiles) || 1)));
	const maxSizeMb = Math.min(FORM_UPLOAD_MAX_SIZE_MB, Math.max(1, Math.floor(Number(input.maxSizeMb) || 10)));
	const requested = Array.isArray(input.allowedExtensions)
		? input.allowedExtensions
				.filter((v): v is string => typeof v === "string")
				.map((v) => v.trim().toLowerCase().replace(/^\./, ""))
				.filter((v) => /^[a-z0-9]{1,10}$/.test(v) && !(FORM_UPLOAD_BLOCKED_EXTENSIONS as readonly string[]).includes(v))
		: [];
	return {
		sharedDriveId,
		...(folderId ? { folderId } : {}),
		maxFiles,
		maxSizeMb,
		allowedExtensions: [...new Set(requested)].slice(0, 40),
	};
}

export function uploadExtensionAllowed(config: FormUploadConfig, fileName: string): boolean {
	const match = /\.([a-z0-9]+)$/i.exec(fileName.trim());
	if (!match) return false;
	const ext = match[1]!.toLowerCase();
	if ((FORM_UPLOAD_BLOCKED_EXTENSIONS as readonly string[]).includes(ext)) return false;
	const allowed = config.allowedExtensions.length > 0 ? config.allowedExtensions : [...FORM_UPLOAD_DEFAULT_EXTENSIONS];
	return allowed.includes(ext);
}

/** One uploaded file as stored in an answer (JSON-encoded string in the answers map). */
export type FormFileAnswer = { uploadId: string; driveItemId: string; name: string; size: number };

export function encodeFileAnswer(file: FormFileAnswer): string {
	return JSON.stringify(file);
}

export function decodeFileAnswer(value: unknown): FormFileAnswer | null {
	if (typeof value !== "string" || value.length > 1000) return null;
	try {
		const parsed = JSON.parse(value) as Record<string, unknown>;
		if (typeof parsed.uploadId !== "string" || !parsed.uploadId) return null;
		if (typeof parsed.driveItemId !== "string" || !parsed.driveItemId) return null;
		if (typeof parsed.name !== "string" || !parsed.name) return null;
		const size = Number(parsed.size);
		if (!Number.isFinite(size) || size < 0) return null;
		return { uploadId: parsed.uploadId, driveItemId: parsed.driveItemId, name: parsed.name.slice(0, 300), size };
	} catch {
		return null;
	}
}

export type FormField = {
	id: string;
	type: FormFieldType;
	label: string;
	required: boolean;
	options?: string[];
	/** Optional end labels for rating fields (shown next to 1 and 5). Absent on older forms. */
	scaleMinLabel?: string;
	scaleMaxLabel?: string;
	/** Optional image attached to the question. */
	imageUrl?: string;
	/** file_upload only: destination shared drive + limits. Stripped of ids in the public view. */
	upload?: FormUploadConfig;
	/** Quiz: points this question is worth. Absent/0 = not graded. */
	points?: number;
	/** Quiz: accepted answer(s). Choice fields list option labels; text fields match case/diacritic-insensitively. Never sent to respondents. */
	correctAnswers?: string[];
	/** Quiz feedback shown with released results. Never sent before release. */
	feedbackCorrect?: string;
	feedbackIncorrect?: string;
	/** Quiz: always wait for the owner to score this question by hand. */
	manualReview?: boolean;
};

/** Form-level quiz behaviour, stored in ep_forms.settings_json. */
export type FormSettings = {
	quizEnabled: boolean;
	/** immediately = score in the submit response; after_review = owner releases; never = owner only. */
	releaseResults: "immediately" | "after_review" | "never";
};

export const DEFAULT_FORM_SETTINGS: FormSettings = { quizEnabled: false, releaseResults: "after_review" };

export function parseFormSettings(raw: string | null | undefined): FormSettings {
	if (!raw) return { ...DEFAULT_FORM_SETTINGS };
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		return {
			quizEnabled: parsed.quizEnabled === true,
			releaseResults:
				parsed.releaseResults === "immediately" || parsed.releaseResults === "never"
					? parsed.releaseResults
					: "after_review",
		};
	} catch {
		return { ...DEFAULT_FORM_SETTINGS };
	}
}

export type FieldGrade = {
	fieldId: string;
	label?: string;
	earned: number;
	max: number;
	status: "auto" | "pending" | "manual";
	correct: boolean | null;
	feedback: string;
};

export type ResponseGrade = {
	fields: FieldGrade[];
	earned: number;
	max: number;
	percent: number | null;
	/** True while at least one graded question still waits for manual scoring. */
	pendingManual: boolean;
	releasedAt: number | null;
	gradedAt: number;
};

function normalizeAnswerText(value: string): string {
	return value
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.trim()
		.toLowerCase()
		.replace(/\s+/g, " ");
}

/**
 * Grades one response. Choice/text questions with correctAnswers score
 * automatically (checkboxes: proportional credit, wrong picks cancel right
 * ones, floored at 0). Questions worth points without an answer key — and
 * any question flagged manualReview — stay "pending" until the owner scores
 * them; `manualScores` carries those decisions (and may override an auto
 * score). Ungraded questions (no points) are omitted.
 */
export function gradeFormResponse(
	fields: FormField[],
	answers: Record<string, string | string[]>,
	manualScores: Record<string, { earned: number; feedback?: string }> = {},
	now = Date.now(),
): ResponseGrade {
	const graded: FieldGrade[] = [];
	for (const field of fields) {
		const max = Math.max(0, Math.min(1000, Number(field.points) || 0));
		if (max <= 0) continue;
		const manual = manualScores[field.id];
		if (manual && Number.isFinite(manual.earned)) {
			const earned = Math.max(0, Math.min(max, manual.earned));
			graded.push({
				fieldId: field.id,
				label: field.label,
				earned,
				max,
				status: "manual",
				correct: earned >= max,
				feedback: (manual.feedback ?? "").slice(0, 1000),
			});
			continue;
		}
		const key = (field.correctAnswers ?? []).map((v) => v.trim()).filter(Boolean);
		if (field.manualReview || key.length === 0) {
			graded.push({ fieldId: field.id,
				label: field.label, earned: 0, max, status: "pending", correct: null, feedback: "" });
			continue;
		}
		const raw = answers[field.id];
		let earned = 0;
		if (field.type === "checkboxes") {
			const picked = new Set((Array.isArray(raw) ? raw : []).map(normalizeAnswerText));
			const wanted = new Set(key.map(normalizeAnswerText));
			let right = 0;
			let wrong = 0;
			for (const value of picked) {
				if (wanted.has(value)) right += 1;
				else wrong += 1;
			}
			earned = wanted.size > 0 ? (max * Math.max(0, right - wrong)) / wanted.size : 0;
		} else {
			const value = typeof raw === "string" ? normalizeAnswerText(raw) : "";
			earned = value && key.some((candidate) => normalizeAnswerText(candidate) === value) ? max : 0;
		}
		earned = Math.round(earned * 100) / 100;
		const correct = earned >= max;
		graded.push({
			fieldId: field.id,
			label: field.label,
			earned,
			max,
			status: "auto",
			correct,
			feedback: ((correct ? field.feedbackCorrect : field.feedbackIncorrect) ?? "").slice(0, 1000),
		});
	}
	const earnedTotal = Math.round(graded.reduce((sum, f) => sum + f.earned, 0) * 100) / 100;
	const maxTotal = graded.reduce((sum, f) => sum + f.max, 0);
	return {
		fields: graded,
		earned: earnedTotal,
		max: maxTotal,
		percent: maxTotal > 0 ? Math.round((earnedTotal / maxTotal) * 1000) / 10 : null,
		pendingManual: graded.some((f) => f.status === "pending"),
		releasedAt: null,
		gradedAt: now,
	};
}

/** Whether a respondent may see this grade yet, per the form's release mode. */
export function gradeVisibleToRespondent(settings: FormSettings, grade: ResponseGrade | null): boolean {
	if (!settings.quizEnabled || !grade) return false;
	if (settings.releaseResults === "never") return false;
	if (settings.releaseResults === "immediately") return !grade.pendingManual;
	return grade.releasedAt !== null;
}

/**
 * The respondent-safe view of a field: answer keys and feedback never leave
 * the server before release, and the upload destination ids are the owner's
 * business — only the limits a respondent needs are kept.
 */
export function publicFormField(field: FormField): FormField {
	const { correctAnswers: _key, feedbackCorrect: _fc, feedbackIncorrect: _fi, manualReview: _mr, upload, ...rest } = field;
	return {
		...rest,
		...(upload
			? {
					upload: {
						sharedDriveId: "",
						maxFiles: upload.maxFiles,
						maxSizeMb: upload.maxSizeMb,
						allowedExtensions: upload.allowedExtensions,
					},
				}
			: {}),
	};
}

export type WorkspaceForm = {
	id: string;
	ownerId: string;
	title: string;
	description: string;
	fields: FormField[];
	/** Listings omit `fields` and send only the count. */
	fieldCount?: number;
	acceptingResponses: boolean;
	themeColor: string;
	settings?: FormSettings;
	responseCount?: number;
	/** Set while the form sits in the trash (soft-deleted, restorable). */
	trashedAt?: number | null;
	createdAt: number;
	updatedAt: number;
};

export type FormResponseItem = {
	id: string;
	formId: string;
	respondentEmail: string | null;
	answers: Record<string, string | string[]>;
	submittedAt: number;
	/** Quiz grade; present for the owner, and for respondents only once released. */
	grade?: ResponseGrade | null;
};

export type FormTemplate = {
	id: string;
	name: string;
	description: string;
	category: TemplateCategory;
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
		category: "custom",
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
		category: "work",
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
		category: "personal",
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
	{
		id: "order",
		category: "work",
		name: "Order form",
		description: "Product, quantity, delivery, and contact details",
		fields: [
			{ id: "q1", type: "short_text", label: "Full name", required: true },
			{ id: "q2", type: "email", label: "Email address", required: true },
			{ id: "q3", type: "dropdown", label: "Product", required: true, options: ["Product A", "Product B", "Product C"] },
			{ id: "q4", type: "dropdown", label: "Quantity", required: true, options: ["1", "2", "3", "4", "5 or more"] },
			{ id: "q5", type: "multiple_choice", label: "Delivery method", required: true, options: ["Pickup", "Courier", "Parcel locker", "Post"] },
			{ id: "q6", type: "paragraph", label: "Delivery address and notes", required: false },
		],
		cs: {
			name: "Objednávkový formulář",
			description: "Produkt, množství, doručení a kontaktní údaje",
			fields: [
				{ id: "q1", type: "short_text", label: "Celé jméno", required: true },
				{ id: "q2", type: "email", label: "E-mailová adresa", required: true },
				{ id: "q3", type: "dropdown", label: "Produkt", required: true, options: ["Produkt A", "Produkt B", "Produkt C"] },
				{ id: "q4", type: "dropdown", label: "Množství", required: true, options: ["1", "2", "3", "4", "5 a více"] },
				{ id: "q5", type: "multiple_choice", label: "Způsob doručení", required: true, options: ["Osobní odběr", "Kurýr", "Výdejní box", "Pošta"] },
				{ id: "q6", type: "paragraph", label: "Doručovací adresa a poznámky", required: false },
			],
		},
	},
	{
		id: "satisfaction",
		category: "work",
		name: "Satisfaction survey",
		description: "Ratings for quality, speed, and support, plus open comments",
		fields: [
			{ id: "q1", type: "rating", label: "Overall, how satisfied are you? (1–5)", required: true, scaleMinLabel: "Very dissatisfied", scaleMaxLabel: "Very satisfied" },
			{ id: "q2", type: "rating", label: "Quality of the product or service (1–5)", required: true, scaleMinLabel: "Poor", scaleMaxLabel: "Excellent" },
			{ id: "q3", type: "rating", label: "Speed of delivery or response (1–5)", required: false, scaleMinLabel: "Slow", scaleMaxLabel: "Fast" },
			{ id: "q4", type: "multiple_choice", label: "How likely are you to use us again?", required: true, options: ["Definitely", "Probably", "Not sure", "Probably not", "Definitely not"] },
			{ id: "q5", type: "checkboxes", label: "What did you like most?", required: false, options: ["Quality", "Price", "Speed", "Support", "Ease of use"] },
			{ id: "q6", type: "paragraph", label: "Anything else you would like to tell us?", required: false },
		],
		cs: {
			name: "Průzkum spokojenosti",
			description: "Hodnocení kvality, rychlosti a podpory plus volné komentáře",
			fields: [
				{ id: "q1", type: "rating", label: "Jak jste celkově spokojeni? (1–5)", required: true, scaleMinLabel: "Velmi nespokojeni", scaleMaxLabel: "Velmi spokojeni" },
				{ id: "q2", type: "rating", label: "Kvalita produktu nebo služby (1–5)", required: true, scaleMinLabel: "Špatná", scaleMaxLabel: "Výborná" },
				{ id: "q3", type: "rating", label: "Rychlost doručení nebo odpovědi (1–5)", required: false, scaleMinLabel: "Pomalá", scaleMaxLabel: "Rychlá" },
				{ id: "q4", type: "multiple_choice", label: "Jak pravděpodobně nás využijete znovu?", required: true, options: ["Rozhodně ano", "Asi ano", "Nejsem si jistý/á", "Asi ne", "Rozhodně ne"] },
				{ id: "q5", type: "checkboxes", label: "Co se vám líbilo nejvíce?", required: false, options: ["Kvalita", "Cena", "Rychlost", "Podpora", "Snadné použití"] },
				{ id: "q6", type: "paragraph", label: "Chcete nám ještě něco sdělit?", required: false },
			],
		},
	},
	{
		id: "vacation",
		category: "work",
		name: "Vacation request",
		description: "Dates, type of leave, cover, and handover notes",
		fields: [
			{ id: "q1", type: "short_text", label: "Full name", required: true },
			{ id: "q2", type: "email", label: "Work email", required: true },
			{ id: "q3", type: "multiple_choice", label: "Type of leave", required: true, options: ["Vacation", "Sick leave", "Personal day", "Unpaid leave", "Other"] },
			{ id: "q4", type: "short_text", label: "First day of leave (YYYY-MM-DD)", required: true },
			{ id: "q5", type: "short_text", label: "Last day of leave (YYYY-MM-DD)", required: true },
			{ id: "q6", type: "short_text", label: "Who covers for you?", required: false },
			{ id: "q7", type: "paragraph", label: "Handover notes", required: false },
		],
		cs: {
			name: "Žádost o dovolenou",
			description: "Termíny, typ volna, zástup a předávací poznámky",
			fields: [
				{ id: "q1", type: "short_text", label: "Celé jméno", required: true },
				{ id: "q2", type: "email", label: "Pracovní e-mail", required: true },
				{ id: "q3", type: "multiple_choice", label: "Typ volna", required: true, options: ["Dovolená", "Nemocenská", "Osobní volno", "Neplacené volno", "Jiné"] },
				{ id: "q4", type: "short_text", label: "První den volna (RRRR-MM-DD)", required: true },
				{ id: "q5", type: "short_text", label: "Poslední den volna (RRRR-MM-DD)", required: true },
				{ id: "q6", type: "short_text", label: "Kdo vás zastoupí?", required: false },
				{ id: "q7", type: "paragraph", label: "Předávací poznámky", required: false },
			],
		},
	},
	{
		id: "job-application",
		category: "work",
		name: "Job application",
		description: "Contact details, role, experience, and motivation",
		fields: [
			{ id: "q1", type: "short_text", label: "Full name", required: true },
			{ id: "q2", type: "email", label: "Email address", required: true },
			{ id: "q3", type: "short_text", label: "Phone number", required: false },
			{ id: "q4", type: "dropdown", label: "Position you are applying for", required: true, options: ["Engineering", "Design", "Marketing", "Sales", "Support", "Other"] },
			{ id: "q5", type: "multiple_choice", label: "Years of experience", required: true, options: ["0–1", "2–4", "5–9", "10 or more"] },
			{ id: "q6", type: "paragraph", label: "Why are you a good fit for this role?", required: true },
			{ id: "q7", type: "short_text", label: "Link to CV or portfolio", required: false },
		],
		cs: {
			name: "Přihláška na pozici",
			description: "Kontaktní údaje, pozice, praxe a motivace",
			fields: [
				{ id: "q1", type: "short_text", label: "Celé jméno", required: true },
				{ id: "q2", type: "email", label: "E-mailová adresa", required: true },
				{ id: "q3", type: "short_text", label: "Telefonní číslo", required: false },
				{ id: "q4", type: "dropdown", label: "Pozice, o kterou se ucházíte", required: true, options: ["Vývoj", "Design", "Marketing", "Obchod", "Podpora", "Jiná"] },
				{ id: "q5", type: "multiple_choice", label: "Roky praxe", required: true, options: ["0–1", "2–4", "5–9", "10 a více"] },
				{ id: "q6", type: "paragraph", label: "Proč jste vhodným kandidátem na tuto pozici?", required: true },
				{ id: "q7", type: "short_text", label: "Odkaz na životopis nebo portfolio", required: false },
			],
		},
	},
];

export async function ensureFormsTables(db: CloudflareEnv["DB"]): Promise<void> {
	await ensureOnce(db, "ep_forms_tables", () => createFormsTables(db));
}

async function createFormsTables(db: CloudflareEnv["DB"]): Promise<void> {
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
	// Listings filter by owner and count responses per form; without these
	// indexes both degrade to scans as forms/responses accumulate. Index
	// creation errors (already exists on MySQL) are ignored.
	for (const ddl of [
		`CREATE INDEX ep_forms_owner_updated_idx ON ep_forms (owner_id, updated_at)`,
		`CREATE INDEX ep_form_responses_form_idx ON ep_form_responses (form_id)`,
	]) {
		await db.prepare(ddl).run().catch(() => undefined);
	}
	// Wave 1 (quiz settings, grades, upload claims) as lazy additive DDL, the
	// same pattern as ep_keep_notes: re-adding an existing column errors and
	// is ignored, so this is safe on SQLite, Postgres and MySQL alike.
	for (const ddl of [
		// Trash (soft delete, the ep_keep_notes trashed_at model): deleting a
		// form only stamps this; responses/uploads survive until the owner
		// deletes it forever from the trash.
		`ALTER TABLE ep_forms ADD COLUMN trashed_at BIGINT`,
		`ALTER TABLE ep_forms ADD COLUMN settings_json TEXT`,
		`ALTER TABLE ep_form_responses ADD COLUMN grade_json TEXT`,
		`ALTER TABLE ep_form_responses ADD COLUMN result_token_hash TEXT`,
	]) {
		await db.prepare(ddl).run().catch(() => undefined);
	}
	// A public upload lands in the destination shared drive immediately; this
	// row is the claim ticket a submission must present, so a respondent can
	// only attach files they uploaded for this exact form and question.
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_form_uploads (
				id TEXT PRIMARY KEY,
				form_id TEXT NOT NULL,
				field_id TEXT NOT NULL,
				drive_item_id TEXT NOT NULL,
				file_name TEXT NOT NULL,
				size_bytes BIGINT NOT NULL DEFAULT 0,
				claimed_response_id TEXT,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(`CREATE INDEX ep_form_uploads_form_idx ON ep_form_uploads (form_id, field_id)`)
		.run()
		.catch(() => undefined);
}

/** Longest answer accepted per field type, so one public submission cannot store unbounded text. */
export const FORM_ANSWER_MAX_LENGTH: Record<FormFieldType, number> = {
	short_text: 1000,
	paragraph: 10_000,
	multiple_choice: 200,
	checkboxes: 200,
	dropdown: 200,
	email: 254,
	rating: 1,
	file_upload: 1000,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidRespondentEmail(value: string): boolean {
	return value.length <= FORM_ANSWER_MAX_LENGTH.email && EMAIL_RE.test(value);
}

/** A #rgb or #rrggbb color; anything else would land verbatim in a style attribute. */
export function isValidThemeColor(value: string): boolean {
	return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value);
}

/** Duplicate field ids would make answers overwrite each other, so a definition carrying them is refused. */
export function hasDuplicateFieldIds(fields: { id: string }[]): boolean {
	return new Set(fields.map((f) => f.id)).size !== fields.length;
}

export function validateFormSubmission(
	fields: FormField[],
	answers: Record<string, unknown>,
): { ok: true; cleaned: Record<string, string | string[]> } | { ok: false; error: string } {
	if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
		return { ok: false, error: "Answers must be an object." };
	}
	const cleaned: Record<string, string | string[]> = {};
	for (const field of fields) {
		const raw = answers[field.id];
		const options = (field.options ?? []).map((o) => o.trim()).filter(Boolean);
		if (field.type === "file_upload") {
			const maxFiles = field.upload?.maxFiles ?? 1;
			const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
			if (list.length > maxFiles) {
				return { ok: false, error: `Question "${field.label}" accepts at most ${maxFiles} file(s).` };
			}
			const files: string[] = [];
			for (const entry of list) {
				const decoded = decodeFileAnswer(entry);
				if (!decoded) return { ok: false, error: `Question "${field.label}" has an invalid file reference.` };
				files.push(encodeFileAnswer(decoded));
			}
			if (field.required && files.length === 0) {
				return { ok: false, error: `Question "${field.label}" is required.` };
			}
			cleaned[field.id] = files;
		} else if (field.type === "checkboxes") {
			if (Array.isArray(raw) && raw.length > (options.length > 0 ? options.length : 50)) {
				return { ok: false, error: `Question "${field.label}" has an invalid choice.` };
			}
			const list = Array.isArray(raw) ? [...new Set(raw.map((v) => String(v).trim()).filter(Boolean))] : [];
			if (field.required && list.length === 0) {
				return { ok: false, error: `Question "${field.label}" is required.` };
			}
			if (options.length > 0 && (list.length > options.length || list.some((v) => !options.includes(v)))) {
				return { ok: false, error: `Question "${field.label}" has an invalid choice.` };
			}
			if (list.some((v) => v.length > FORM_ANSWER_MAX_LENGTH.checkboxes)) {
				return { ok: false, error: `Question "${field.label}" is too long.` };
			}
			cleaned[field.id] = list;
		} else {
			const val = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
			if (field.required && !val) {
				return { ok: false, error: `Question "${field.label}" is required.` };
			}
			if (val.length > FORM_ANSWER_MAX_LENGTH[field.type]) {
				return { ok: false, error: `Question "${field.label}" is too long.` };
			}
			if (val && (field.type === "multiple_choice" || field.type === "dropdown") && options.length > 0 && !options.includes(val)) {
				return { ok: false, error: `Question "${field.label}" has an invalid choice.` };
			}
			if (val && field.type === "email" && !isValidRespondentEmail(val)) {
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

export function csvCell(value: string): string {
	// Spreadsheet formula injection: a cell starting with = + - @ (or a tab/CR
	// smuggling one past a parser, or whitespace before the trigger) would run
	// as a formula when the owner opens the export. The apostrophe forces text.
	const safe = /^[=+\-@\t\r]/.test(value) || /^\s+[=+\-@]/.test(value) ? `'${value}` : value;
	if (/[",\r\n]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
	return safe;
}

export function responsesToCsv(fields: FormField[], responses: FormResponseItem[]): string {
	const header = ["Submitted At", "Email", ...fields.map((f) => f.label)].map(csvCell).join(",");
	const rows = responses.map((r) => {
		const cols = [
			new Date(r.submittedAt).toISOString(),
			r.respondentEmail ?? "",
			...fields.map((f) => {
				const v = r.answers[f.id];
				if (f.type === "file_upload" && Array.isArray(v)) {
					return v.map((entry) => decodeFileAnswer(entry)?.name ?? "").filter(Boolean).join("; ");
				}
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
		if (field.type === "file_upload") {
			const names = (Array.isArray(raw) ? raw : [])
				.map((entry) => decodeFileAnswer(entry)?.name ?? "")
				.filter(Boolean);
			if (names.length > 0) entries.push({ text: names.join(", "), submittedAt: r.submittedAt });
			continue;
		}
		const text = typeof raw === "string" ? raw.trim() : "";
		if (text) entries.push({ text, submittedAt: r.submittedAt });
	}
	return { kind: "text", answered: entries.length, entries };
}

/** What a form template stores in the shared templates table (kind "form"). */
export type FormTemplateContent = {
	description: string;
	fields: FormField[];
	themeColor?: string;
};

export function formTemplateContent(template: FormTemplate): string {
	return JSON.stringify({ description: template.description, fields: template.fields } satisfies FormTemplateContent);
}

const FORM_FIELD_TYPES: FormFieldType[] = [
	"short_text",
	"paragraph",
	"multiple_choice",
	"checkboxes",
	"dropdown",
	"email",
	"rating",
	"file_upload",
];

/**
 * Parses stored form-template content, or null when it is not a usable form
 * definition. Limits mirror the forms API schema, so anything accepted here
 * can be created as a form without further checks.
 */
export function parseFormTemplateContent(content: string): FormTemplateContent | null {
	if (!content.trim()) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(content);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
	const raw = parsed as Record<string, unknown>;
	if (!Array.isArray(raw.fields) || raw.fields.length === 0 || raw.fields.length > 100) return null;
	const fields: FormField[] = [];
	for (const entry of raw.fields) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
		const field = entry as Record<string, unknown>;
		if (typeof field.id !== "string" || !field.id.trim() || field.id.length > 64) return null;
		if (!FORM_FIELD_TYPES.includes(field.type as FormFieldType)) return null;
		if (typeof field.label !== "string" || !field.label.trim() || field.label.trim().length > 300) return null;
		let options: string[] | undefined;
		if (field.options !== undefined) {
			if (!Array.isArray(field.options) || field.options.length > 50) return null;
			options = [];
			for (const option of field.options) {
				if (typeof option !== "string" || !option.trim() || option.trim().length > 200) return null;
				options.push(option.trim());
			}
		}
		const scaleLabel = (value: unknown): string | undefined | null =>
			value === undefined ? undefined : typeof value === "string" && value.trim().length <= 100 ? value.trim() || undefined : null;
		const scaleMinLabel = scaleLabel(field.scaleMinLabel);
		const scaleMaxLabel = scaleLabel(field.scaleMaxLabel);
		if (scaleMinLabel === null || scaleMaxLabel === null) return null;
		const points =
			typeof field.points === "number" && Number.isFinite(field.points)
				? Math.max(0, Math.min(1000, field.points))
				: undefined;
		const correctAnswers = Array.isArray(field.correctAnswers)
			? field.correctAnswers
					.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
					.map((v) => v.trim().slice(0, 300))
					.slice(0, 50)
			: undefined;
		const feedback = (value: unknown): string | undefined =>
			typeof value === "string" && value.trim() ? value.trim().slice(0, 1000) : undefined;
		fields.push({
			id: field.id,
			type: field.type as FormFieldType,
			label: field.label.trim(),
			required: field.required === true,
			...(options ? { options } : {}),
			...(scaleMinLabel ? { scaleMinLabel } : {}),
			...(scaleMaxLabel ? { scaleMaxLabel } : {}),
			...(points ? { points } : {}),
			...(correctAnswers?.length ? { correctAnswers } : {}),
			...(feedback(field.feedbackCorrect) ? { feedbackCorrect: feedback(field.feedbackCorrect) } : {}),
			...(feedback(field.feedbackIncorrect) ? { feedbackIncorrect: feedback(field.feedbackIncorrect) } : {}),
			...(field.manualReview === true ? { manualReview: true } : {}),
			// Upload destinations are deliberately not templated: the shared
			// drive belongs to the template author's workspace, not the copier's.
		});
	}
	if (hasDuplicateFieldIds(fields)) return null;
	const description = typeof raw.description === "string" ? raw.description.slice(0, 2000) : "";
	const themeColor =
		typeof raw.themeColor === "string" && isValidThemeColor(raw.themeColor) ? raw.themeColor : undefined;
	return { description, fields, ...(themeColor ? { themeColor } : {}) };
}

/** Question labels as plain-text preview lines for the template gallery card. */
export function formTemplatePreviewLines(content: string, maxLines = 6): string[] {
	const parsed = parseFormTemplateContent(content);
	if (!parsed) return [];
	return parsed.fields.map((field) => field.label.replace(/\s+/g, " ").trim().slice(0, 120)).slice(0, maxLines);
}
