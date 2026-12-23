/*
 * OpenAutomate module-event outbox.
 *
 * The business modules (OpenCRM, OpenWarehouse, OpenTables, OpenAccounting)
 * call `emitAutomateModuleEvent` from their service layer — the one place
 * every surface (session UI, API keys, assistant tools, OpenAutomate actions
 * themselves) writes through — after a change has committed. The hook only
 * appends a row to `ep_automate_events`; it never runs a flow inline, so a
 * slow or failing flow can never break or delay the module write, and no
 * import cycle arises (module services depend on this file, this file
 * depends on nothing).
 *
 * The minute sweep (`runAutomateSweep` in service.ts) drains the outbox and
 * dispatches each event to enabled flows whose trigger matches, with the
 * usual dedupe/rate-limit/loop guards. Delivery is therefore at most about
 * a minute behind the change, like the Drive trigger. Events older than
 * the sweep's freshness window are dropped rather than fired late.
 *
 * Emitting is best-effort: if the table cannot be created or written (an
 * unmigrated database, a unit-test double), the module operation still
 * succeeds and the event is simply lost — the same contract as the mail and
 * form trigger dispatchers.
 */

export type AutomateModuleTriggerType = "crm_event" | "warehouse_event" | "tables_event" | "accounting_event";

export type AutomateModuleEvent = {
	triggerType: AutomateModuleTriggerType;
	/** Concrete event name, e.g. "deal_created", "movement_posted". */
	event: string;
	/**
	 * Stable dedupe identity of this occurrence (entity id + transition), so
	 * a redelivered outbox row can never start the same flow twice.
	 */
	dedupeKey: string;
	/** Trigger payload exposed to steps as {{trigger.*}}. Keep it small. */
	payload: Record<string, unknown>;
	/** Artifact-ledger kind/ref of the changed record, for the loop guard. */
	artifactKind?: string;
	artifactRefId?: string;
};

type EventDb = {
	prepare(sql: string): {
		bind(...values: unknown[]): { run(): Promise<unknown> };
		run(): Promise<unknown>;
	};
};

export const AUTOMATE_EVENTS_DDL = (json: string): string =>
	`CREATE TABLE IF NOT EXISTS ep_automate_events (
		id VARCHAR(191) PRIMARY KEY,
		trigger_type VARCHAR(32) NOT NULL,
		event VARCHAR(64) NOT NULL,
		dedupe_key VARCHAR(191) NOT NULL,
		payload_json ${json} NOT NULL DEFAULT '{}',
		artifact_kind VARCHAR(32) NOT NULL DEFAULT '',
		artifact_ref_id VARCHAR(191) NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL,
		processed_at BIGINT
	)`;

let sequence = 0;
function eventId(): string {
	sequence = (sequence + 1) % 1_000_000;
	return `aev_${Date.now().toString(36)}${sequence.toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

const MAX_PAYLOAD_CHARS = 8_000;

/**
 * Appends one module event to the outbox. Never throws. The payload is
 * JSON-bounded here so a huge record can never bloat the table or a run.
 */
export async function emitAutomateModuleEvent(db: EventDb, event: AutomateModuleEvent): Promise<void> {
	try {
		let payloadJson = JSON.stringify(event.payload ?? {});
		if (payloadJson.length > MAX_PAYLOAD_CHARS) {
			payloadJson = JSON.stringify({ truncated: true, event: event.event });
		}
		await db.prepare(AUTOMATE_EVENTS_DDL("TEXT")).run();
		await db
			.prepare(
				`INSERT INTO ep_automate_events
				 (id, trigger_type, event, dedupe_key, payload_json, artifact_kind, artifact_ref_id, created_at, processed_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
			)
			.bind(
				eventId(),
				event.triggerType,
				event.event.slice(0, 64),
				event.dedupeKey.slice(0, 191),
				payloadJson,
				(event.artifactKind ?? "").slice(0, 32),
				(event.artifactRefId ?? "").slice(0, 191),
				Date.now(),
			)
			.run();
	} catch {
		// Best-effort by design (see header): the module write already succeeded.
	}
}
