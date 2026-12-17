import { schemaDialect } from "@/db/dialect";
import { newId } from "@/lib/ids";

/*
 * Interactive choices: the assistant asks instead of guessing. A choice is a
 * structured question (permission yes/no, or a pick from variants) stored
 * server-side; the chat/panel UI renders its options as buttons, and the
 * server validates the answer — the option must be one that was offered,
 * the choice must belong to the answering user, be unanswered and unexpired.
 * Every creation and answer lands in the audit table, so a sensitive memory
 * save or action can later show exactly what the user picked.
 *
 * Tables are created by migration (0129 / pg+mysql 0053); the ensure below
 * mirrors the DDL like the other ep_* modules.
 */

type Db = CloudflareEnv["DB"];

export const CHOICE_KINDS = ["permission", "confirm", "options"] as const;
export type ChoiceKind = typeof CHOICE_KINDS[number];
export const CHOICE_PURPOSES = ["memory", "action", "general"] as const;
export type ChoicePurpose = typeof CHOICE_PURPOSES[number];

export type ChoiceOption = { id: string; label: string; detail?: string };

export type AgentChoice = {
	id: string;
	userId: string;
	conversationId: string | null;
	kind: ChoiceKind;
	purpose: ChoicePurpose;
	title: string;
	detail: string;
	options: ChoiceOption[];
	status: "pending" | "answered" | "expired" | "cancelled";
	answerOptionId: string | null;
	answeredAt: number | null;
	expiresAt: number;
	createdAt: number;
};

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1_000;

export async function ensureChoiceTables(db: Db): Promise<void> {
	const json = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
	const statements = [
		`CREATE TABLE IF NOT EXISTS ep_agent_choices (
			id VARCHAR(191) PRIMARY KEY,
			user_id VARCHAR(191) NOT NULL,
			conversation_id VARCHAR(191),
			kind VARCHAR(16) NOT NULL DEFAULT 'options',
			purpose VARCHAR(16) NOT NULL DEFAULT 'general',
			title ${json} NOT NULL,
			detail ${json} NOT NULL DEFAULT '',
			options_json ${json} NOT NULL,
			status VARCHAR(16) NOT NULL DEFAULT 'pending',
			answer_option_id VARCHAR(191),
			answered_at BIGINT,
			expires_at BIGINT NOT NULL,
			created_at BIGINT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS ep_agent_choice_audit (
			id VARCHAR(191) PRIMARY KEY,
			choice_id VARCHAR(191) NOT NULL,
			user_id VARCHAR(191) NOT NULL,
			event VARCHAR(32) NOT NULL,
			detail_json ${json} NOT NULL DEFAULT '{}',
			created_at BIGINT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS ep_agent_choices_user_idx ON ep_agent_choices (user_id, status, created_at)`,
		`CREATE INDEX IF NOT EXISTS ep_agent_choices_conversation_idx ON ep_agent_choices (conversation_id, status)`,
		`CREATE INDEX IF NOT EXISTS ep_agent_choice_audit_choice_idx ON ep_agent_choice_audit (choice_id, created_at)`,
	];
	for (const statement of statements) {
		await db.prepare(statement).run().catch((error: unknown) => {
			if (!statement.startsWith("CREATE INDEX")) throw error;
		});
	}
}

type ChoiceRow = {
	id: string; user_id: string; conversation_id: string | null; kind: string; purpose: string;
	title: string; detail: string; options_json: string; status: string;
	answer_option_id: string | null; answered_at: number | null; expires_at: number; created_at: number;
};

function parseOptions(raw: string): ChoiceOption[] {
	try {
		const value: unknown = JSON.parse(raw);
		if (!Array.isArray(value)) return [];
		return value.filter((item): item is ChoiceOption => !!item && typeof item === "object"
			&& typeof (item as ChoiceOption).id === "string" && typeof (item as ChoiceOption).label === "string");
	} catch {
		return [];
	}
}

const toChoice = (row: ChoiceRow): AgentChoice => ({
	id: row.id,
	userId: row.user_id,
	conversationId: row.conversation_id,
	kind: (CHOICE_KINDS as readonly string[]).includes(row.kind) ? row.kind as ChoiceKind : "options",
	purpose: (CHOICE_PURPOSES as readonly string[]).includes(row.purpose) ? row.purpose as ChoicePurpose : "general",
	title: row.title,
	detail: row.detail ?? "",
	options: parseOptions(row.options_json),
	status: (["pending", "answered", "expired", "cancelled"] as const).includes(row.status as AgentChoice["status"]) ? row.status as AgentChoice["status"] : "pending",
	answerOptionId: row.answer_option_id,
	answeredAt: row.answered_at === null ? null : Number(row.answered_at),
	expiresAt: Number(row.expires_at),
	createdAt: Number(row.created_at),
});

async function audit(db: Db, choiceId: string, userId: string, event: string, detail: Record<string, unknown>): Promise<void> {
	await db.prepare("INSERT INTO ep_agent_choice_audit (id, choice_id, user_id, event, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
		.bind(newId("audit"), choiceId, userId, event, JSON.stringify(detail).slice(0, 4_000), Date.now()).run();
	console.info(JSON.stringify({ audit: "assistant-choice", event, choiceId, userId, ...detail }));
}

/** Option ids are server-issued slugs; the model only supplies labels. */
export function normalizeChoiceOptions(kind: ChoiceKind, options: { label: string; detail?: string }[] | undefined): ChoiceOption[] {
	if (kind === "permission" || kind === "confirm") {
		return [
			{ id: "yes", label: options?.[0]?.label?.trim().slice(0, 120) || "Yes" },
			{ id: "no", label: options?.[1]?.label?.trim().slice(0, 120) || "No" },
		];
	}
	const cleaned = (options ?? [])
		.map((option) => ({ label: option.label.trim().slice(0, 120), detail: option.detail?.trim().slice(0, 300) || undefined }))
		.filter((option) => option.label)
		.slice(0, 6);
	if (cleaned.length < 2) throw new Error("An options choice needs at least two options");
	return cleaned.map((option, index) => ({ id: `option-${index + 1}`, ...option }));
}

export async function createChoice(db: Db, input: {
	userId: string;
	conversationId?: string | null;
	kind: ChoiceKind;
	purpose?: ChoicePurpose;
	title: string;
	detail?: string;
	options?: { label: string; detail?: string }[];
	ttlMs?: number;
}): Promise<AgentChoice> {
	await ensureChoiceTables(db);
	const title = input.title.trim().slice(0, 300);
	if (!title) throw new Error("A choice needs a title");
	const options = normalizeChoiceOptions(input.kind, input.options);
	const now = Date.now();
	const choice: AgentChoice = {
		id: newId("choice"),
		userId: input.userId,
		conversationId: input.conversationId ?? null,
		kind: input.kind,
		purpose: input.purpose && (CHOICE_PURPOSES as readonly string[]).includes(input.purpose) ? input.purpose : "general",
		title,
		detail: (input.detail ?? "").trim().slice(0, 2_000),
		options,
		status: "pending",
		answerOptionId: null,
		answeredAt: null,
		expiresAt: now + Math.max(60_000, Math.min(input.ttlMs ?? DEFAULT_TTL_MS, 7 * DEFAULT_TTL_MS)),
		createdAt: now,
	};
	await db.prepare("INSERT INTO ep_agent_choices (id, user_id, conversation_id, kind, purpose, title, detail, options_json, status, answer_option_id, answered_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, ?)")
		.bind(choice.id, choice.userId, choice.conversationId, choice.kind, choice.purpose, choice.title, choice.detail, JSON.stringify(options), choice.expiresAt, now).run();
	await audit(db, choice.id, choice.userId, "created", { kind: choice.kind, purpose: choice.purpose, options: options.map((option) => option.id) });
	return choice;
}

export async function getChoice(db: Db, userId: string, choiceId: string): Promise<AgentChoice | null> {
	await ensureChoiceTables(db);
	const row = await db.prepare("SELECT * FROM ep_agent_choices WHERE id = ? AND user_id = ? LIMIT 1")
		.bind(choiceId, userId).first<ChoiceRow>();
	return row ? toChoice(row) : null;
}

export async function listPendingChoices(db: Db, userId: string, conversationId?: string): Promise<AgentChoice[]> {
	await ensureChoiceTables(db);
	const rows = conversationId
		? await db.prepare("SELECT * FROM ep_agent_choices WHERE user_id = ? AND conversation_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at").bind(userId, conversationId, Date.now()).all<ChoiceRow>()
		: await db.prepare("SELECT * FROM ep_agent_choices WHERE user_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at").bind(userId, Date.now()).all<ChoiceRow>();
	return rows.results.map(toChoice);
}

/**
 * Record the user's pick. The server is the authority: the choice must be
 * theirs, still pending, unexpired, and the option one that was offered.
 * The conditional UPDATE claims the answer so a double click cannot change it.
 */
export async function answerChoice(db: Db, userId: string, choiceId: string, optionId: string): Promise<AgentChoice> {
	const choice = await getChoice(db, userId, choiceId);
	if (!choice) throw new Error("Choice not found");
	if (choice.status === "answered") throw new Error("This choice was already answered");
	if (choice.status !== "pending") throw new Error("This choice is no longer open");
	if (choice.expiresAt <= Date.now()) {
		await db.prepare("UPDATE ep_agent_choices SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(choiceId).run();
		await audit(db, choiceId, userId, "expired", {});
		throw new Error("This choice has expired; ask again");
	}
	const option = choice.options.find((item) => item.id === optionId);
	if (!option) throw new Error("That option was not offered");
	const now = Date.now();
	const claimed = await db.prepare("UPDATE ep_agent_choices SET status = 'answered', answer_option_id = ?, answered_at = ? WHERE id = ? AND user_id = ? AND status = 'pending' AND expires_at > ?")
		.bind(optionId, now, choiceId, userId, now).run();
	if (!claimed.meta.changes) throw new Error("This choice was already answered");
	await audit(db, choiceId, userId, "answered", { optionId, purpose: choice.purpose });
	return { ...choice, status: "answered", answerOptionId: optionId, answeredAt: now };
}

export async function cancelChoice(db: Db, userId: string, choiceId: string): Promise<AgentChoice> {
	const choice = await getChoice(db, userId, choiceId);
	if (!choice) throw new Error("Choice not found");
	if (choice.status !== "pending") throw new Error("This choice is no longer open");
	const cancelled = await db.prepare("UPDATE ep_agent_choices SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'pending'").bind(choiceId, userId).run();
	if (!cancelled.meta.changes) throw new Error("This choice is no longer open");
	await audit(db, choiceId, userId, "cancelled", {});
	return { ...choice, status: "cancelled" };
}

/** Answered choices of a conversation, as a note the model reads on resume. */
export async function answeredChoicesNote(db: Db, userId: string, conversationId: string): Promise<string | null> {
	try {
		await ensureChoiceTables(db);
		const rows = await db.prepare("SELECT * FROM ep_agent_choices WHERE user_id = ? AND conversation_id = ? AND status = 'answered' ORDER BY answered_at DESC LIMIT 5")
			.bind(userId, conversationId).all<ChoiceRow>();
		if (!rows.results.length) return null;
		const lines = rows.results.map(toChoice).map((choice) => {
			const picked = choice.options.find((option) => option.id === choice.answerOptionId);
			return `- "${choice.title}" (${choice.purpose}): user chose "${picked?.label ?? choice.answerOptionId}"`;
		});
		return `(Choices the user answered in this chat. Act on the latest answer; a "no" means do not do it and do not ask again in this chat:\n${lines.join("\n")})`;
	} catch {
		return null;
	}
}

export async function listChoiceAudit(db: Db, userId: string, choiceId: string): Promise<{ event: string; detail: Record<string, unknown>; createdAt: number }[]> {
	await ensureChoiceTables(db);
	const rows = await db.prepare("SELECT event, detail_json, created_at FROM ep_agent_choice_audit WHERE choice_id = ? AND user_id = ? ORDER BY created_at")
		.bind(choiceId, userId).all<{ event: string; detail_json: string; created_at: number }>();
	return rows.results.map((row) => {
		let detail: Record<string, unknown> = {};
		try { detail = JSON.parse(row.detail_json) as Record<string, unknown>; } catch { /* keep empty */ }
		return { event: row.event, detail, createdAt: Number(row.created_at) };
	});
}
