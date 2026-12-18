/*
 * AI memory service: the rules layer over store.ts.
 *
 * Fail-closed throughout: no strong encryption key or an admin policy that
 * disables memory means nothing is stored and nothing is injected into
 * prompts. Automatic extraction additionally needs the user's per-source
 * consent, and sensitive extractions only ever become proposals.
 */

import { hasMemoryEncryptionKey, memoryEncryptionKeyProblem } from "./crypto";
import { buildSettingsUrl } from "@/lib/ui/highlight-registry";
import {
	assistantPreferencesPrompt,
	classifySensitivity,
	cleanMemoryText,
	extractMemoriesHeuristic,
	isDuplicateMemory,
	looksLikeSecret,
	matchMemoriesForForget,
	memoryPromptNote,
	parseExtractedMemories,
	parseMemoryCommand,
	selectRelevantMemories,
	type AiMemory,
	type AssistantPreferences,
	type ConsentSource,
	type ExtractedMemory,
	type MemoryConsents,
	type MemoryInput,
	type MemoryPolicy,
	type MemorySource,
} from "./memory-utils";
import {
	auditMemory,
	countMemories,
	deleteAllMemories,
	deleteMemory,
	getAssistantPreferences,
	getMemoryConsents,
	listExtractionStates,
	type ExtractionState,
	getMemoryPolicy,
	insertMemory,
	listMemories,
	purgeExpiredMemories,
	touchMemoriesUsed,
	updateMemory,
} from "./store";

type Db = CloudflareEnv["DB"];
type EnvLike = CloudflareEnv | Record<string, string | undefined> | undefined;

export class MemoryUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MemoryUnavailableError";
	}
}

export type MemoryAvailability = {
	available: boolean;
	/** Why not, for the settings UI / chat note; null when available. */
	reason: string | null;
	policy: MemoryPolicy;
};

export async function memoryAvailability(db: Db, env?: EnvLike): Promise<MemoryAvailability> {
	const policy = await getMemoryPolicy(db);
	if (!policy.enabled) return { available: false, reason: "AI memory is disabled by an administrator.", policy };
	const keyProblem = memoryEncryptionKeyProblem(env);
	if (keyProblem) return { available: false, reason: keyProblem, policy };
	return { available: true, reason: null, policy };
}

async function requireAvailable(db: Db, env?: EnvLike): Promise<MemoryPolicy> {
	const { available, reason, policy } = await memoryAvailability(db, env);
	if (!available) throw new MemoryUnavailableError(reason ?? "AI memory is unavailable.");
	return policy;
}

function defaultExpiry(policy: MemoryPolicy, explicit?: number | null): number | null {
	if (explicit !== undefined) return explicit;
	return policy.retentionDays > 0 ? Date.now() + policy.retentionDays * 86_400_000 : null;
}

/**
 * Stores one memory after every gate: availability, secret refusal,
 * sensitive policy, per-user cap and dedupe against what is already kept.
 * Returns the stored memory, the existing duplicate, or null when refused
 * by a soft rule (duplicate/cap); hard unavailability throws.
 */
export async function rememberMemory(
	db: Db,
	userId: string,
	input: MemoryInput,
	env?: EnvLike,
): Promise<{ memory: AiMemory; created: boolean } | null> {
	const policy = await requireAvailable(db, env);
	const text = cleanMemoryText(input.text);
	if (!text) throw new MemoryUnavailableError("That text cannot be stored as a memory.");
	if (looksLikeSecret(text)) throw new MemoryUnavailableError("Secrets, keys and payment details are never stored as memories.");
	const sensitivity = input.sensitivity === "sensitive" || classifySensitivity(text) === "sensitive" ? "sensitive" : "normal";
	if (sensitivity === "sensitive" && !policy.allowSensitive) {
		throw new MemoryUnavailableError("Sensitive memories are disabled by an administrator.");
	}
	await purgeExpiredMemories(db, userId);
	const existing = await listMemories(db, userId, env);
	const duplicate = existing.find((memory) => isDuplicateMemory(memory.text, text));
	if (duplicate) return { memory: duplicate, created: false };
	if (existing.length >= policy.maxMemoriesPerUser) return null;
	const memory = await insertMemory(db, userId, {
		...input,
		text,
		sensitivity,
		expiresAt: defaultExpiry(policy, input.expiresAt),
	}, env);
	await auditMemory(db, userId, input.status === "proposed" ? "memory.proposed" : "memory.created", memory.id, {
		source: memory.source,
		kind: memory.kind,
		scope: memory.scope,
		sensitivity: memory.sensitivity,
	});
	return { memory, created: true };
}

export async function editMemory(
	db: Db,
	userId: string,
	memoryId: string,
	patch: Partial<MemoryInput>,
	env?: EnvLike,
): Promise<AiMemory | null> {
	const policy = await requireAvailable(db, env);
	if (patch.text !== undefined) {
		const text = cleanMemoryText(patch.text);
		if (!text) throw new MemoryUnavailableError("That text cannot be stored as a memory.");
		if (looksLikeSecret(text)) throw new MemoryUnavailableError("Secrets, keys and payment details are never stored as memories.");
		patch = { ...patch, text, sensitivity: classifySensitivity(text) };
	}
	if (patch.sensitivity === "sensitive" && !policy.allowSensitive) {
		throw new MemoryUnavailableError("Sensitive memories are disabled by an administrator.");
	}
	if (patch.status === "active" && !policy.allowSensitive) {
		const existing = (await listMemories(db, userId, env)).find((memory) => memory.id === memoryId);
		if (existing?.sensitivity === "sensitive" && patch.sensitivity !== "normal") {
			throw new MemoryUnavailableError("Sensitive memories are disabled by an administrator.");
		}
	}
	const updated = await updateMemory(db, userId, memoryId, patch, env);
	if (updated) await auditMemory(db, userId, patch.status === "active" ? "memory.approved" : "memory.updated", memoryId, { status: updated.status });
	return updated;
}

export async function forgetMemory(db: Db, userId: string, memoryId: string): Promise<boolean> {
	const deleted = await deleteMemory(db, userId, memoryId);
	if (deleted) await auditMemory(db, userId, "memory.deleted", memoryId);
	return deleted;
}

export async function forgetAllMemories(db: Db, userId: string): Promise<number> {
	const total = await deleteAllMemories(db, userId);
	await auditMemory(db, userId, "memory.deleted_all", null, { count: total });
	return total;
}

export type MemoryState = {
	available: boolean;
	reason: string | null;
	isAdmin: boolean;
	policy: MemoryPolicy;
	preferences: AssistantPreferences;
	consents: MemoryConsents;
	memories: AiMemory[];
	/** Mail/document producer progress per source (empty until first enabled). */
	extraction: ExtractionState[];
};

export async function getMemoryState(db: Db, userId: string, isAdmin: boolean, env?: EnvLike): Promise<MemoryState> {
	const { available, reason, policy } = await memoryAvailability(db, env);
	const [preferences, consents, extraction] = await Promise.all([
		getAssistantPreferences(db, userId),
		getMemoryConsents(db, userId),
		listExtractionStates(db, userId).catch(() => [] as ExtractionState[]),
	]);
	// Without the key the rows cannot be decrypted; report unavailable instead
	// of failing the whole settings page. Preferences/consents still load.
	let memories: AiMemory[] = [];
	if (hasMemoryEncryptionKey(env)) {
		await purgeExpiredMemories(db, userId);
		memories = await listMemories(db, userId, env);
	}
	return { available, reason, isAdmin, policy, preferences, consents, memories, extraction };
}

/** Full export of the user's own memory data (decrypted, for the owner only). */
export async function exportMemories(db: Db, userId: string, env?: EnvLike) {
	const state = await getMemoryState(db, userId, false, env);
	await auditMemory(db, userId, "memory.exported", null, { count: state.memories.length });
	return {
		exportedAt: new Date().toISOString(),
		preferences: state.preferences,
		consents: state.consents,
		memories: state.memories.map(({ userId: _userId, ...memory }) => memory),
	};
}

/* Prompt use ---------------------------------------------------------- */

export type MemoryPromptContext = {
	/** System-prompt suffix: preferences + selected memories. */
	systemSuffix: string;
	usedMemoryIds: string[];
};

/**
 * What this turn may use: preferences always (they are plain settings, not
 * memories), memories only when available + promptUse consent for the
 * source. Selection is relevance-ranked and capped (see memory-utils).
 */
export async function memoryPromptContext(
	db: Db,
	userId: string,
	query: string,
	options?: { app?: string | null; source?: ConsentSource; env?: EnvLike },
): Promise<MemoryPromptContext> {
	const source = options?.source ?? "chat";
	const preferences = await getAssistantPreferences(db, userId).catch(() => null);
	const suffix = preferences ? assistantPreferencesPrompt(preferences) : "";
	try {
		const { available } = await memoryAvailability(db, options?.env);
		if (!available) return { systemSuffix: suffix, usedMemoryIds: [] };
		const consents = await getMemoryConsents(db, userId);
		if (!consents.memory[source] || !consents.promptUse[source]) return { systemSuffix: suffix, usedMemoryIds: [] };
		await purgeExpiredMemories(db, userId);
		const memories = await listMemories(db, userId, options?.env);
		const selected = selectRelevantMemories(memories, query, { app: options?.app ?? null });
		if (selected.length > 0) {
			await touchMemoriesUsed(db, userId, selected.map((memory) => memory.id)).catch(() => undefined);
			await auditMemory(db, userId, "memory.used_in_prompt", null, { count: selected.length, source });
		}
		return { systemSuffix: suffix + memoryPromptNote(selected), usedMemoryIds: selected.map((memory) => memory.id) };
	} catch {
		// Memory must never break a chat turn.
		return { systemSuffix: suffix, usedMemoryIds: [] };
	}
}

/* Explicit commands + automatic extraction ---------------------------- */

export type MemoryCommandResult = {
	/** Note for the model describing what already happened; null = no command. */
	note: string | null;
};

/**
 * Handles a whole-message "zapamatuj si …" / "zapomeň na …" (or English)
 * before the model runs. The returned note tells the model the outcome so
 * its reply confirms reality instead of pretending.
 */
export async function handleMemoryCommand(
	db: Db,
	userId: string,
	text: string,
	options?: { app?: string | null; env?: EnvLike },
): Promise<MemoryCommandResult> {
	const command = parseMemoryCommand(text);
	if (!command) return { note: null };
	try {
		const { available, reason } = await memoryAvailability(db, options?.env);
		if (!available) {
			return { note: `(The user asked to ${command.type === "remember" ? "remember" : "forget"} something, but AI memory is unavailable: ${reason} Explain that briefly and do not claim anything was stored or deleted.)` };
		}
		if (command.type === "remember") {
			const consents = await getMemoryConsents(db, userId);
			const anyMemoryEnabled = Boolean(consents.memory.chat || consents.memory.mail || consents.memory.document);
			if (!anyMemoryEnabled) {
				return { note: `(The user asked you to remember something, but AI memory is completely off. Nothing was stored; tell them briefly and include this direct link: [Nastavení → AI paměť](${buildSettingsUrl("ai-memory", "ai-memory")}).)` };
			}
			const app = options?.app && options.app !== "workspace" ? options.app : null;
			const result = await rememberMemory(db, userId, {
				text: command.text,
				kind: "fact",
				scope: app ? "app" : "global",
				app: app as MemoryInput["app"],
				source: "chat",
			}, options?.env);
			if (!result) return { note: "(The memory store is full; nothing new was stored. Tell the user to delete some memories in Settings > AI memory.)" };
			return {
				note: result.created
					? `(Stored as a memory just now: "${result.memory.text}". Confirm briefly that you will remember it; it can be edited or deleted in Settings > AI memory.)`
					: `(That is already stored as a memory: "${result.memory.text}". Confirm briefly.)`,
			};
		}
		const memories = await listMemories(db, userId, options?.env);
		const matches = matchMemoriesForForget(memories, command.query);
		if (matches.length === 0) {
			return { note: `(The user asked to forget "${command.query}", but no stored memory matches it. Say so and point to Settings > AI memory for the full list.)` };
		}
		for (const match of matches) await forgetMemory(db, userId, match.id);
		return {
			note: `(Deleted ${matches.length} ${matches.length === 1 ? "memory" : "memories"} matching "${command.query}" just now. Confirm briefly without repeating the deleted content.)`,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : "AI memory failed.";
		return { note: `(The memory command could not be completed: ${message} Tell the user briefly; do not claim it succeeded.)` };
	}
}

export type ExtractionOutcome = { stored: number; proposed: number };

/**
 * Stores extracted items under the policy: sensitive findings only ever
 * become proposals (and are dropped entirely when the admin forbids them),
 * duplicates and cap overflow are silently skipped by rememberMemory.
 */
export async function storeExtractedMemories(
	db: Db,
	userId: string,
	items: { memory: ExtractedMemory; sourceRef: string | null }[],
	options: { source: MemorySource; app?: string | null; policy: MemoryPolicy; env?: EnvLike },
): Promise<ExtractionOutcome> {
	const outcome: ExtractionOutcome = { stored: 0, proposed: 0 };
	const app = options.app && options.app !== "workspace" ? options.app : null;
	for (const { memory: item, sourceRef } of items) {
		const status = item.sensitivity === "sensitive" ? "proposed" : "active";
		if (item.sensitivity === "sensitive" && !options.policy.allowSensitive) continue;
		const result = await rememberMemory(db, userId, {
			text: item.text,
			kind: item.kind,
			scope: app ? "app" : "global",
			app: app as MemoryInput["app"],
			source: options.source,
			sourceRef,
			sensitivity: item.sensitivity,
			status,
		}, options.env).catch(() => null);
		if (result?.created) {
			if (status === "proposed") outcome.proposed += 1;
			else outcome.stored += 1;
		}
	}
	return outcome;
}

/**
 * Learns from one user message when every gate allows it: policy, key,
 * master consent and auto-extract consent for the source. `extract` is the
 * optional model call; its failure (or absence) falls back to the heuristic
 * extractor. Sensitive findings are stored only as proposals.
 */
export async function extractMemoriesFromMessage(
	db: Db,
	userId: string,
	text: string,
	options?: {
		source?: ConsentSource;
		sourceRef?: string | null;
		app?: string | null;
		env?: EnvLike;
		extract?: (text: string) => Promise<string>;
	},
): Promise<ExtractionOutcome> {
	const none: ExtractionOutcome = { stored: 0, proposed: 0 };
	try {
		const source = options?.source ?? "chat";
		const { available, policy } = await memoryAvailability(db, options?.env);
		if (!available || !policy.allowAutoExtract) return none;
		const consents = await getMemoryConsents(db, userId);
		if (!consents.memory[source] || !consents.autoExtract[source]) return none;
		if ((await countMemories(db, userId)) >= policy.maxMemoriesPerUser) return none;

		let extracted: ExtractedMemory[] = [];
		if (options?.extract) {
			try {
				extracted = parseExtractedMemories(await options.extract(text));
			} catch {
				extracted = [];
			}
		}
		if (extracted.length === 0) extracted = extractMemoriesHeuristic(text);

		const outcome = await storeExtractedMemories(
			db,
			userId,
			extracted.map((memory) => ({ memory, sourceRef: options?.sourceRef ?? null })),
			{ source: source as MemorySource, app: options?.app ?? null, policy, env: options?.env },
		);
		if (outcome.stored + outcome.proposed > 0) {
			await auditMemory(db, userId, "memory.auto_extracted", null, { ...outcome, source });
		}
		return outcome;
	} catch {
		return none;
	}
}
