/**
 * Memoised lazy-DDL runner.
 *
 * Many tables are created lazily with `CREATE TABLE IF NOT EXISTS` on first
 * use. That DDL is idempotent but not free: on Postgres/MySQL every statement
 * is a round trip, and on SQLite DDL takes the write lock, serialising the
 * parallel requests a single page navigation fires. Running the same ensure
 * on every request multiplied that cost across nearly every API call.
 *
 * `ensureOnce` runs the DDL once per DB binding per process (the binding
 * object is stable for the life of the server; tests that build a fresh DB
 * get a fresh entry). Concurrent callers share the in-flight promise, and a
 * failure is evicted so the next request retries instead of caching the error.
 */
const ensured = new WeakMap<object, Map<string, Promise<void>>>();

export function ensureOnce(db: object, key: string, run: () => Promise<void>): Promise<void> {
	let perDb = ensured.get(db);
	if (!perDb) {
		perDb = new Map();
		ensured.set(db, perDb);
	}
	const existing = perDb.get(key);
	if (existing) return existing;
	const promise = run().catch((error: unknown) => {
		perDb.delete(key);
		throw error;
	});
	perDb.set(key, promise);
	return promise;
}
