import crypto from "node:crypto";

/**
 * Persistent DB-backed Queue producer/consumer for the self-hosted Node runtime
 * (with automatic in-memory fallback when no database is attached, e.g. in unit tests).
 *
 * Unlike the upstream in-memory-only implementation, jobs are persisted in `ep_job_queue`
 * (compatible with PostgreSQL, SQLite, and MySQL via Mailflare's D1Database interface),
 * survive Coolify redeploys/restarts, recover orphaned `running` jobs on startup, and move
 * exhausted jobs to `dead` (dead-letter) instead of silently dropping them.
 */
export type QueueConsumer = (body: unknown) => Promise<void>;

type Pending = { body: unknown; attempts: number };

type JobRow = {
	id: string;
	payload_json: string;
	attempts: number;
};

type QueueDb = Pick<D1Database, "prepare">;

/** Queue bodies can carry a credential (an IMAP import's password), which never goes to the log. */
function redactSecrets(body: unknown): unknown {
	return body && typeof body === "object" && "imapPassword" in body ? { ...body, imapPassword: "[redacted]" } : body;
}

function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message.slice(0, 1000);
	return String(error).slice(0, 1000);
}

export class InProcessQueue {
	readonly name: string;
	private consumer: QueueConsumer | null = null;
	private readonly maxRetries: number;
	private readonly pollIntervalMs: number;
	private readonly baseRetryDelayMs: number;
	private readonly timers = new Set<ReturnType<typeof setTimeout>>();
	private db: QueueDb | null = null;
	private pollTimer: ReturnType<typeof setInterval> | null = null;
	private drainPromise: Promise<void> | null = null;
	private stopped = false;

	constructor(
		name: string,
		options?: { maxRetries?: number; pollIntervalMs?: number; baseRetryDelayMs?: number },
	) {
		this.name = name;
		this.maxRetries = options?.maxRetries ?? 3;
		this.pollIntervalMs = options?.pollIntervalMs ?? 1000;
		this.baseRetryDelayMs = options?.baseRetryDelayMs ?? 10_000;
	}

	setConsumer(consumer: QueueConsumer) {
		this.consumer = consumer;
		if (this.db && !this.stopped) {
			setImmediate(() => void this.drain());
		}
	}

	/**
	 * Attach a persistent database, ensure `ep_job_queue` exists, recover any
	 * orphaned `running` jobs from a previous crash/restart, and start polling.
	 */
	async start(db: QueueDb): Promise<void> {
		this.db = db;
		this.stopped = false;
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_job_queue (
					id TEXT PRIMARY KEY,
					queue_name TEXT NOT NULL,
					payload_json TEXT NOT NULL,
					status TEXT NOT NULL DEFAULT 'pending',
					attempts INTEGER NOT NULL DEFAULT 0,
					run_at BIGINT NOT NULL,
					last_error TEXT,
					created_at BIGINT NOT NULL,
					updated_at BIGINT NOT NULL
				)`,
			)
			.run();
		await db
			.prepare(`CREATE INDEX IF NOT EXISTS idx_ep_job_queue_due ON ep_job_queue (queue_name, status, run_at)`)
			.run();

		// Recover jobs left in `running` state if the previous process was killed mid-job.
		const now = Date.now();
		await db
			.prepare(`UPDATE ep_job_queue SET status = 'pending', updated_at = ? WHERE queue_name = ? AND status = 'running'`)
			.bind(now, this.name)
			.run();

		if (this.pollTimer) clearInterval(this.pollTimer);
		this.pollTimer = setInterval(() => {
			void this.drain();
		}, this.pollIntervalMs);
		this.pollTimer.unref();

		void this.drain();
	}

	async send(body: unknown, options?: { delaySeconds?: number }) {
		const delayMs = Math.max(0, (options?.delaySeconds ?? 0) * 1000);
		if (this.db) {
			const now = Date.now();
			const runAt = now + delayMs;
			const id = crypto.randomUUID();
			await this.db
				.prepare(
					`INSERT INTO ep_job_queue (id, queue_name, payload_json, status, attempts, run_at, created_at, updated_at)
					 VALUES (?, ?, ?, 'pending', 0, ?, ?, ?)`,
				)
				.bind(id, this.name, JSON.stringify(body), runAt, now, now)
				.run();
			if (delayMs === 0 && !this.stopped) {
				setImmediate(() => void this.drain());
			}
			return;
		}
		this.schedule({ body, attempts: 0 }, delayMs);
	}

	async sendBatch(messages: Iterable<{ body: unknown; delaySeconds?: number }>) {
		for (const message of messages) await this.send(message.body, { delaySeconds: message.delaySeconds });
	}

	async metrics(): Promise<{ backlogCount: number; deadLetterCount?: number }> {
		if (this.db) {
			const pending = await this.db
				.prepare(`SELECT COUNT(*) AS count FROM ep_job_queue WHERE queue_name = ? AND status IN ('pending', 'running')`)
				.bind(this.name)
				.first<{ count: number | string }>();
			const dead = await this.db
				.prepare(`SELECT COUNT(*) AS count FROM ep_job_queue WHERE queue_name = ? AND status = 'dead'`)
				.bind(this.name)
				.first<{ count: number | string }>();
			return {
				backlogCount: Number(pending?.count ?? 0),
				deadLetterCount: Number(dead?.count ?? 0),
			};
		}
		return { backlogCount: this.timers.size };
	}

	/** Drain all currently due persistent jobs for this queue. */
	async drain(): Promise<void> {
		if (!this.db || !this.consumer || this.stopped) return;
		if (this.drainPromise) return this.drainPromise;
		const run = this.runDrain().finally(() => {
			this.drainPromise = null;
		});
		this.drainPromise = run;
		return run;
	}

	private async runDrain(): Promise<void> {
		if (!this.db || !this.consumer || this.stopped) return;
		try {
			while (!this.stopped) {
				const now = Date.now();
				const { results } = await this.db
					.prepare(
						`SELECT id, payload_json, attempts
						 FROM ep_job_queue
						 WHERE queue_name = ? AND status = 'pending' AND run_at <= ?
						 ORDER BY run_at ASC
						 LIMIT 10`,
					)
					.bind(this.name, now)
					.all<JobRow>();

				if (!results || results.length === 0) break;

				for (const row of results) {
					if (this.stopped) break;
					const claimTime = Date.now();
					const claimed = await this.db
						.prepare(`UPDATE ep_job_queue SET status = 'running', updated_at = ? WHERE id = ? AND status = 'pending'`)
						.bind(claimTime, row.id)
						.run();
					// Skip if another worker claimed it concurrently.
					if (claimed.meta && typeof claimed.meta.changes === "number" && claimed.meta.changes === 0) {
						continue;
					}

					let parsed: unknown;
					try {
						parsed = JSON.parse(row.payload_json);
					} catch (parseError) {
						await this.db
							.prepare(`UPDATE ep_job_queue SET status = 'dead', last_error = ?, updated_at = ? WHERE id = ?`)
							.bind(`Invalid JSON payload: ${errorMessage(parseError)}`, Date.now(), row.id)
							.run();
						continue;
					}

					try {
						await this.consumer(parsed);
						await this.db.prepare(`DELETE FROM ep_job_queue WHERE id = ?`).bind(row.id).run();
					} catch (error) {
						const nextAttempts = Number(row.attempts) + 1;
						const msg = errorMessage(error);
						console.error(`Queue ${this.name}: job ${row.id} failed (attempt ${nextAttempts}/${this.maxRetries})`, error);
						if (nextAttempts < this.maxRetries) {
							const backoffMs = this.baseRetryDelayMs * 2 ** (nextAttempts - 1);
							await this.db
								.prepare(
									`UPDATE ep_job_queue
									 SET status = 'pending', attempts = ?, run_at = ?, last_error = ?, updated_at = ?
									 WHERE id = ?`,
								)
								.bind(nextAttempts, Date.now() + backoffMs, msg, Date.now(), row.id)
								.run();
						} else {
							console.error(
								`Queue ${this.name}: moving job ${row.id} to dead-letter after ${nextAttempts} attempts`,
								redactSecrets(parsed),
							);
							await this.db
								.prepare(
									`UPDATE ep_job_queue
									 SET status = 'dead', attempts = ?, last_error = ?, updated_at = ?
									 WHERE id = ?`,
								)
								.bind(nextAttempts, msg, Date.now(), row.id)
								.run();
						}
					}
				}
			}
		} catch (error) {
			console.error(`Queue ${this.name}: drain error`, error);
		}
	}

	private schedule(pending: Pending, delayMs: number) {
		const timer = setTimeout(() => {
			this.timers.delete(timer);
			void this.deliver(pending);
		}, delayMs);
		this.timers.add(timer);
	}

	private async deliver(pending: Pending) {
		if (!this.consumer) {
			this.schedule(pending, 1000);
			return;
		}
		try {
			await this.consumer(pending.body);
		} catch (error) {
			console.error(`Queue ${this.name}: job failed`, error);
			if (pending.attempts < this.maxRetries) {
				this.schedule({ body: pending.body, attempts: pending.attempts + 1 }, this.baseRetryDelayMs);
			} else {
				console.error(`Queue ${this.name}: giving up after ${this.maxRetries} retries`, redactSecrets(pending.body));
			}
		}
	}

	stop() {
		this.stopped = true;
		if (this.pollTimer) {
			clearInterval(this.pollTimer);
			this.pollTimer = null;
		}
		for (const timer of this.timers) clearTimeout(timer);
		this.timers.clear();
	}
}

export function openQueue<T>(name: string): Queue<T> & InProcessQueue {
	return new InProcessQueue(name) as unknown as Queue<T> & InProcessQueue;
}
