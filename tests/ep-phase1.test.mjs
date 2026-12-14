import test from "node:test";
import assert from "node:assert/strict";
import { InProcessQueue } from "../server/runtime/queue.ts";
import { clearGeneratedSetupToken, verifySetupToken } from "../src/lib/setup/bootstrap-token.ts";

/** Minimal in-memory SQLite-like mock of Mailflare's D1Database interface for queue tests. */
function createMockQueueDb() {
	const rows = new Map();
	return {
		rows,
		prepare(sql) {
			const exec = (params = []) => ({
				async run() {
					if (/CREATE (TABLE|INDEX)/i.test(sql)) return { meta: { changes: 0 } };
					if (/INSERT INTO ep_job_queue/i.test(sql)) {
						const [id, queue_name, payload_json, run_at, created_at, updated_at] = params;
						rows.set(id, { id, queue_name, payload_json, status: "pending", attempts: 0, run_at, last_error: null, created_at, updated_at });
						return { meta: { changes: 1 } };
					}
					if (/UPDATE ep_job_queue SET status = 'pending', updated_at = \? WHERE queue_name = \? AND status = 'running'/i.test(sql)) {
						const [updated_at, queue_name] = params;
						let changes = 0;
						for (const row of rows.values()) {
							if (row.queue_name === queue_name && row.status === "running") {
								row.status = "pending";
								row.updated_at = updated_at;
								changes++;
							}
						}
						return { meta: { changes } };
					}
					if (/UPDATE ep_job_queue SET status = 'running'/i.test(sql)) {
						const [updated_at, id] = params;
						const row = rows.get(id);
						if (!row || row.status !== "pending") return { meta: { changes: 0 } };
						row.status = "running";
						row.updated_at = updated_at;
						return { meta: { changes: 1 } };
					}
					if (/DELETE FROM ep_job_queue WHERE id = \?/i.test(sql)) {
						const [id] = params;
						const existed = rows.delete(id);
						return { meta: { changes: existed ? 1 : 0 } };
					}
					if (/SET status = 'pending', attempts = \?/i.test(sql)) {
						const [attempts, run_at, last_error, updated_at, id] = params;
						const row = rows.get(id);
						if (row) Object.assign(row, { status: "pending", attempts, run_at, last_error, updated_at });
						return { meta: { changes: row ? 1 : 0 } };
					}
					if (/SET status = 'dead', attempts = \?/i.test(sql)) {
						const [attempts, last_error, updated_at, id] = params;
						const row = rows.get(id);
						if (row) Object.assign(row, { status: "dead", attempts, last_error, updated_at });
						return { meta: { changes: row ? 1 : 0 } };
					}
					return { meta: { changes: 0 } };
				},
				async all() {
					if (/SELECT id, payload_json, attempts/i.test(sql)) {
						const [queue_name, now] = params;
						const results = [...rows.values()]
							.filter((r) => r.queue_name === queue_name && r.status === "pending" && r.run_at <= now)
							.sort((a, b) => a.run_at - b.run_at)
							.slice(0, 10)
							.map((r) => ({ id: r.id, payload_json: r.payload_json, attempts: r.attempts }));
						return { results };
					}
					return { results: [] };
				},
				async first() {
					const [queue_name] = params;
					if (/status IN \('pending', 'running'\)/i.test(sql)) {
						const count = [...rows.values()].filter((r) => r.queue_name === queue_name && (r.status === "pending" || r.status === "running")).length;
						return { count };
					}
					if (/status = 'dead'/i.test(sql)) {
						const count = [...rows.values()].filter((r) => r.queue_name === queue_name && r.status === "dead").length;
						return { count };
					}
					return null;
				},
			});
			return {
				...exec([]),
				bind(...params) {
					return exec(params);
				},
			};
		},
	};
}

test("persistent queue survives simulated restart and recovers running jobs", async () => {
	const db = createMockQueueDb();

	// Boot 1: enqueue a job before any consumer is attached, then stop (simulate crash/redeploy).
	const q1 = new InProcessQueue("mailflare-inbound", { maxRetries: 2, pollIntervalMs: 50, baseRetryDelayMs: 5 });
	await q1.start(db);
	await q1.send({ kind: "inbound", key: "raw-1" });
	// Also insert an orphaned running job from a crashed worker.
	db.rows.set("orphaned-1", {
		id: "orphaned-1",
		queue_name: "mailflare-inbound",
		payload_json: JSON.stringify({ kind: "inbound", key: "raw-orphan" }),
		status: "running",
		attempts: 0,
		run_at: Date.now() - 1000,
		last_error: null,
		created_at: Date.now() - 2000,
		updated_at: Date.now() - 2000,
	});
	q1.stop();

	// Boot 2: new queue instance against same DB recovers both jobs and processes them.
	const processed = [];
	const q2 = new InProcessQueue("mailflare-inbound", { maxRetries: 2, pollIntervalMs: 50, baseRetryDelayMs: 5 });
	q2.setConsumer(async (body) => {
		processed.push(body.key);
	});
	await q2.start(db);
	await q2.drain();
	q2.stop();

	assert.deepEqual(processed.sort(), ["raw-1", "raw-orphan"]);
	const metrics = await q2.metrics();
	assert.equal(metrics.backlogCount, 0);
	assert.equal(metrics.deadLetterCount, 0);
});

test("persistent queue retries failed jobs and moves exhausted jobs to dead-letter", async () => {
	const db = createMockQueueDb();
	let calls = 0;
	const q = new InProcessQueue("mailflare-outbound", { maxRetries: 2, pollIntervalMs: 1000, baseRetryDelayMs: 1 });
	q.setConsumer(async () => {
		calls++;
		throw new Error("Simulated transient SMTP failure");
	});
	await q.start(db);
	await q.send({ messageId: "msg-fail" });

	await q.drain();
	await new Promise((r) => setTimeout(r, 15));
	await q.drain();
	q.stop();

	assert.equal(calls, 2);
	const metrics = await q.metrics();
	assert.equal(metrics.backlogCount, 0);
	assert.equal(metrics.deadLetterCount, 1);
});

test("setup bootstrap token enforces x-ep-setup-token when EP_SETUP_TOKEN is set", () => {
	const env = { EP_SETUP_TOKEN: "super-secret-ep-token-123456" };
	const noHeader = verifySetupToken(env, new Request("http://localhost/api/setup/prepare"));
	assert.equal(noHeader.ok, false);

	const wrongHeader = verifySetupToken(env, new Request("http://localhost/api/setup/prepare", { headers: { "x-ep-setup-token": "wrong" } }));
	assert.equal(wrongHeader.ok, false);

	const okHeader = verifySetupToken(env, new Request("http://localhost/api/setup/prepare", { headers: { "x-ep-setup-token": "super-secret-ep-token-123456" } }));
	assert.equal(okHeader.ok, true);

	clearGeneratedSetupToken();
});
