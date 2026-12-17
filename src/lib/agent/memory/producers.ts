import { generateText } from "ai";
import { schemaDialect } from "@/db/dialect";
import { recordAiUsage } from "@/lib/ai/usage";
import { htmlToReadableText } from "@/lib/email/reply-content-utils";
import { decryptDriveBytes } from "@/lib/drive/encryption";
import { driveObjectKey } from "@/lib/drive/utils";
import { isQuarantined } from "@/lib/scanning/store";
import { driveFileText } from "../drive-file-text";
import { getAgentModel } from "../model";
import { getAgentEnabled } from "../provider";
import { authoredPart } from "../writing-style";
import { parseExtractedMemories, type MemoryConsents } from "./memory-utils";
import {
	EXTRACTION_DOCUMENT_BATCH,
	EXTRACTION_DOCUMENT_ITEM_CHARS,
	EXTRACTION_MAIL_BATCH,
	EXTRACTION_MAIL_ITEM_CHARS,
	EXTRACTION_MAX_PER_BATCH,
	attributeExtracted,
	batchExtractionItems,
	extractionBatchPayload,
	extractionPrompt,
	heuristicExtracted,
	mailItemLabel,
	prepareExtractionText,
	type ExtractionItem,
	type ExtractionSource,
} from "./producers-utils";
import { memoryAvailability, storeExtractedMemories, type ExtractionOutcome } from "./service";
import {
	auditMemory,
	extractionCandidateUsers,
	getExtractionState,
	getMemoryConsents,
	markExtractionSeen,
	pruneExtractionSeen,
	saveExtractionState,
} from "./store";

/*
 * Mail/document memory producers: the incremental sweep behind the per-source
 * consents. Design rules, in order:
 *
 * - Opt-in per source (memory + autoExtract consent), admin policy and the
 *   encryption key gate everything (memoryAvailability); nothing runs by
 *   default and nothing is stored unencrypted.
 * - Baseline, not history: enabling a source sets the cursor to "now", so
 *   only new mail/documents are learned from. Scanning older history is an
 *   explicit user action (backfill), never a surprise token bill.
 * - Incremental without duplicates: a seen table records every processed
 *   message id and every document id+version; edited documents reprocess
 *   once per version, everything else exactly once.
 * - Token-frugal: small batches per tick, one model call per batch, hard
 *   character caps, secrets redacted before the call, usage recorded.
 * - Sensitive findings become proposals (storeExtractedMemories), secrets
 *   never become memories, audit rows carry counts only.
 * - Heuristic fallback only where first-person patterns mean the user:
 *   sent mail and own documents. Received mail needs the model, because
 *   "bydlím v…" in an inbound mail describes the sender, not the user.
 */

export type ExtractionRunOutcome = ExtractionOutcome & {
	source: ExtractionSource;
	processed: number;
	/** ok | heuristic | baseline | disabled | no_consent | backoff | error */
	status: string;
};

const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;
const DOCUMENT_SETTLE_MS = 5 * 60_000;
const ERROR_BACKOFF_MS = 30 * 60_000;
const USERS_PER_SWEEP = 10;

type Attributed = { item: ExtractionItem; memory: ReturnType<typeof parseExtractedMemories>[number] };
export type ExtractionModelCall = (source: ExtractionSource, items: ExtractionItem[]) => Promise<Attributed[]>;

/** Default model call: configured provider, or null when none is available. */
async function modelExtractor(env: CloudflareEnv): Promise<ExtractionModelCall | null> {
	if (!(await getAgentEnabled(env).catch(() => false))) return null;
	const selection = await getAgentModel(env).catch(() => null);
	if (!selection) return null;
	return async (source, items) => {
		const generated = await generateText({
			model: selection.model,
			system: extractionPrompt(source),
			prompt: extractionBatchPayload(items),
			maxOutputTokens: 900,
			abortSignal: AbortSignal.timeout(60_000),
		});
		await recordAiUsage({ env, details: selection, usage: generated.usage, source: "memory_extract" });
		return attributeExtracted(parseExtractedMemories(generated.text, EXTRACTION_MAX_PER_BATCH), items);
	};
}

type MailRow = {
	id: string;
	direction: string;
	from_addr: string;
	to_addr: string;
	subject: string | null;
	text_body: string | null;
	html_body: string | null;
	created_at: number;
};

async function collectMailItems(env: CloudflareEnv, userId: string, cursorAt: number): Promise<ExtractionItem[]> {
	const bool = schemaDialect() === "postgres" ? { yes: "true", no: "false" } : { yes: "1", no: "0" };
	const { results } = await env.DB
		.prepare(
			`SELECT m.id, m.direction, m.from_addr, m.to_addr, m.subject, m.text_body, m.html_body, m.created_at
			 FROM messages m
			 WHERE m.user_id = ?
			   AND m.status IN ('received', 'sent', 'archived')
			   AND m.private_draft = ${bool.no}
			   AND m.created_at > ?
			   AND NOT (m.direction = 'inbound' AND (
			     COALESCE(m.category, '') IN ('promotions', 'social', 'newsletters')
			     OR COALESCE(m.spam_verdict, '') IN ('spam', 'suspicious')
			     OR m.has_unsubscribe = ${bool.yes}
			   ))
			   AND NOT EXISTS (
			     SELECT 1 FROM ep_ai_memory_extraction_seen s
			     WHERE s.user_id = m.user_id AND s.source = 'mail' AND s.source_ref = m.id
			   )
			 ORDER BY m.created_at ASC, m.id ASC
			 LIMIT ?`,
		)
		.bind(userId, Math.floor(cursorAt / 1000), EXTRACTION_MAIL_BATCH)
		.all<MailRow>();
	const items: ExtractionItem[] = [];
	for (const row of results ?? []) {
		const raw = authoredPart(row.text_body || htmlToReadableText(row.html_body));
		const text = prepareExtractionText(raw, EXTRACTION_MAIL_ITEM_CHARS);
		items.push({
			ref: row.id,
			versionKey: "",
			at: Number(row.created_at) * 1000,
			label: mailItemLabel({ direction: row.direction, fromAddr: row.from_addr, toAddr: row.to_addr, subject: row.subject }),
			// Too-short items carry empty text: processed and marked seen, never sent to a model.
			text: text ?? "",
		});
	}
	return items;
}

type DocumentRow = {
	id: string;
	name: string;
	r2_key: string | null;
	size: number;
	content_type: string;
	revision: number;
	updated_at: number;
};

const DOCUMENT_EXTENSIONS = [
	"opendocs", "opensheets", "openslides", "epdoc", "epsheet", "pptx", "docx", "xlsx", "odt", "ods", "odp", "pdf", "txt", "md", "rtf", "csv",
];

async function collectDocumentItems(
	env: CloudflareEnv,
	userId: string,
	cursorAt: number,
	settledBefore: number,
): Promise<ExtractionItem[]> {
	const versionExpr = schemaDialect() === "mysql"
		? "CONCAT(d.revision, ':', d.size)"
		: "(d.revision || ':' || d.size)";
	const nameFilter = DOCUMENT_EXTENSIONS.map((ext) => `lower(d.name) LIKE '%.${ext}'`).join(" OR ");
	const { results } = await env.DB
		.prepare(
			`SELECT d.id, d.name, d.r2_key, d.size, d.content_type, d.revision, d.updated_at
			 FROM drive_items d
			 LEFT JOIN ep_ai_memory_extraction_seen s
			   ON s.user_id = d.owner_id AND s.source = 'document' AND s.source_ref = d.id
			 WHERE d.owner_id = ?
			   AND d.kind = 'file'
			   AND d.trashed_at IS NULL
			   AND d.upload_id IS NULL
			   AND d.size > 0 AND d.size <= ?
			   AND d.updated_at > ? AND d.updated_at <= ?
			   AND (${nameFilter})
			   AND (s.source_ref IS NULL OR s.version_key <> ${versionExpr})
			 ORDER BY d.updated_at ASC, d.id ASC
			 LIMIT ?`,
		)
		.bind(
			userId,
			MAX_DOCUMENT_BYTES,
			Math.floor(cursorAt / 1000),
			Math.floor(settledBefore / 1000),
			EXTRACTION_DOCUMENT_BATCH * 4,
		)
		.all<DocumentRow>();
	const items: ExtractionItem[] = [];
	for (const row of results ?? []) {
		if (items.length >= EXTRACTION_DOCUMENT_BATCH) break;
		const versionKey = `${row.revision}:${row.size}`;
		// Quarantined files wait (not marked seen) until the scan clears them.
		if (await isQuarantined(env, row.id).catch(() => true)) continue;
		let text: string | null = null;
		try {
			const object = await env.BUCKET.get(row.r2_key ?? driveObjectKey(userId, row.id));
			if (object) {
				const bytes = decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env);
				const extracted = await driveFileText(row.name, row.content_type, bytes, EXTRACTION_DOCUMENT_ITEM_CHARS);
				text = extracted ? prepareExtractionText(extracted.text, EXTRACTION_DOCUMENT_ITEM_CHARS) : null;
			}
		} catch {
			text = null;
		}
		items.push({
			ref: row.id,
			versionKey,
			at: Number(row.updated_at) * 1000,
			label: `document: ${row.name.slice(0, 120)}`,
			text: text ?? "",
		});
	}
	return items;
}

/**
 * One producer run for one user and source. Safe to call on a timer and from
 * the settings "process now" action; every gate is re-checked here.
 */
export async function runMemoryExtractionForUser(
	env: CloudflareEnv,
	userId: string,
	source: ExtractionSource,
	options?: { manual?: boolean; now?: number; extract?: ExtractionModelCall | null },
): Promise<ExtractionRunOutcome> {
	const now = options?.now ?? Date.now();
	const done = (status: string, processed = 0, outcome: ExtractionOutcome = { stored: 0, proposed: 0 }): ExtractionRunOutcome => ({
		source, status, processed, ...outcome,
	});
	const { available, policy } = await memoryAvailability(env.DB, env);
	if (!available || !policy.allowAutoExtract) return done("disabled");
	const consents = await getMemoryConsents(env.DB, userId);
	if (!consents.memory[source] || !consents.autoExtract[source]) return done("no_consent");

	let state = await getExtractionState(env.DB, userId, source);
	if (!state) {
		// First run after enabling (or consent predates producers): baseline at
		// now, learn only from what arrives next. Backfill is explicit.
		state = await saveExtractionState(env.DB, userId, source, {
			cursorAt: now, lastRunAt: now, lastStatus: "baseline",
		});
		return done("baseline");
	}
	if (
		!options?.manual
		&& state.lastStatus?.startsWith("error")
		&& state.lastRunAt !== null
		&& now - state.lastRunAt < ERROR_BACKOFF_MS
	) {
		return done("backoff");
	}

	const items = source === "mail"
		? await collectMailItems(env, userId, state.cursorAt)
		: await collectDocumentItems(env, userId, state.cursorAt, options?.manual ? now : now - DOCUMENT_SETTLE_MS);
	if (!items.length) {
		await saveExtractionState(env.DB, userId, source, { lastRunAt: now, lastStatus: "ok" });
		return done("ok");
	}

	const extract = options?.extract !== undefined ? options.extract : await modelExtractor(env);
	const usable = items.filter((item) => item.text.length > 0);
	// Without a model, received mail is not heuristic-extracted (see header);
	// it is still marked seen so the queue keeps moving.
	const heuristicItems = usable.filter(
		(item) => source === "document" || item.label.startsWith("sent mail"),
	);
	let attributed: Attributed[] = [];
	let status = "ok";
	try {
		if (extract && usable.length) {
			for (const batch of batchExtractionItems(usable)) {
				attributed.push(...(await extract(source, batch)));
			}
		} else if (usable.length) {
			status = "heuristic";
			attributed = heuristicExtracted(heuristicItems);
		}
	} catch {
		// Provider failure: keep the items unseen and retry after backoff,
		// instead of consuming them with a weaker extractor.
		await saveExtractionState(env.DB, userId, source, { lastRunAt: now, lastStatus: "error" });
		return done("error");
	}

	const outcome = await storeExtractedMemories(
		env.DB,
		userId,
		attributed.map(({ item, memory }) => ({ memory, sourceRef: item.ref })),
		{ source, policy, env },
	);
	await markExtractionSeen(env.DB, userId, source, items.map((item) => ({ ref: item.ref, versionKey: item.versionKey })));
	await saveExtractionState(env.DB, userId, source, {
		lastRunAt: now,
		lastStatus: status,
		processedTotal: state.processedTotal + items.length,
		storedTotal: state.storedTotal + outcome.stored,
		proposedTotal: state.proposedTotal + outcome.proposed,
	});
	await auditMemory(env.DB, userId, "memory.auto_extracted", null, {
		source, processed: items.length, stored: outcome.stored, proposed: outcome.proposed,
	});
	return done(status, items.length, outcome);
}

/** Timer entry point: a bounded slice of opted-in users per source. */
export async function runMemoryExtractionSweep(env: CloudflareEnv): Promise<void> {
	const { available, policy } = await memoryAvailability(env.DB, env).catch(() => ({ available: false, policy: null }));
	if (!available || !policy?.allowAutoExtract) return;
	await pruneExtractionSeen(env.DB).catch(() => undefined);
	for (const source of ["mail", "document"] as const) {
		const users = await extractionCandidateUsers(env.DB, source, USERS_PER_SWEEP).catch(() => [] as string[]);
		for (const userId of users) {
			await runMemoryExtractionForUser(env, userId, source).catch(() => undefined);
		}
	}
}

/**
 * Consent transitions set the baseline: when a source becomes effectively
 * enabled (memory + autoExtract), learning starts from now — the period
 * before enabling, and any disabled gap, is not scanned unless the user
 * explicitly asks for a backfill.
 */
export async function noteExtractionConsentChange(
	env: CloudflareEnv,
	userId: string,
	before: MemoryConsents,
	after: MemoryConsents,
	now = Date.now(),
): Promise<void> {
	for (const source of ["mail", "document"] as const) {
		const wasEnabled = before.memory[source] && before.autoExtract[source];
		const isEnabled = after.memory[source] && after.autoExtract[source];
		if (isEnabled && !wasEnabled) {
			await saveExtractionState(env.DB, userId, source, {
				cursorAt: now, lastRunAt: now, lastStatus: "baseline",
			}).catch(() => undefined);
		}
	}
}

/** Explicit history scan: rewind the baseline, then run one bounded batch. */
export async function backfillMemoryExtraction(
	env: CloudflareEnv,
	userId: string,
	source: ExtractionSource,
): Promise<ExtractionRunOutcome> {
	await saveExtractionState(env.DB, userId, source, { cursorAt: 0, lastStatus: "backfill" });
	return runMemoryExtractionForUser(env, userId, source, { manual: true });
}
