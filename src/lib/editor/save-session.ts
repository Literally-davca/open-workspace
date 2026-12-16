/**
 * Serialized autosave coordinator shared by the native Docs/Sheets/Slides
 * editors.
 *
 * Guarantees the editors previously lacked:
 * - saves never run concurrently, so an older PUT cannot land after a newer
 *   one and silently roll the document back;
 * - edits made while a save is in flight stay dirty and are saved next,
 *   instead of being marked "saved" (or overwritten by the failed payload);
 * - every save carries the version token the editor loaded, so the server
 *   can answer 409 instead of last-write-wins overwriting a peer's work;
 * - transient failures retry with backoff and stay visible as `error`
 *   until they succeed or the user retries manually.
 */

export type EditorSaveStatus = "loading" | "saved" | "unsaved" | "saving" | "error" | "conflict";

/** Opaque version token: "<updatedAt ISO>|<content hash>" (hash may be empty). */
export type SaveResult = { token: string };

export function makeVersionToken(updatedAt: string | null, version: string | null): string | null {
	if (!updatedAt && !version) return null;
	return `${updatedAt ?? ""}|${version ?? ""}`;
}

/** Error shape the editors' PUT wrapper throws; `status` is the HTTP status. */
export class EditorSaveError extends Error {
	readonly status: number;
	/** Server's current version token, present on 409 version conflicts. */
	readonly serverToken: string | null;

	constructor(status: number, message: string, serverToken: string | null = null) {
		super(message);
		this.name = "EditorSaveError";
		this.status = status;
		this.serverToken = serverToken;
	}
}

export type EditorSaveSessionOptions<Payload> = {
	debounceMs: number;
	/** Performs one PUT. Must throw EditorSaveError on non-2xx. */
	save: (payload: Payload, baseToken: string | null, force: boolean) => Promise<SaveResult>;
	onStatus: (status: EditorSaveStatus) => void;
	/** Called after each successful save (e.g. to broadcast presence "saved"). */
	onSaved?: (token: string) => void;
	/** Backoff delays for automatic retries; after these, manual retry only. */
	retryDelaysMs?: readonly number[];
};

const DEFAULT_RETRY_DELAYS = [2_000, 5_000, 15_000, 30_000] as const;

export class EditorSaveSession<Payload> {
	private readonly options: EditorSaveSessionOptions<Payload>;
	private baseToken: string | null = null;
	private pending: Payload | null = null;
	private status: EditorSaveStatus = "loading";
	private debounceTimer: ReturnType<typeof setTimeout> | null = null;
	private retryTimer: ReturnType<typeof setTimeout> | null = null;
	private retryAttempt = 0;
	private running: Promise<void> | null = null;
	private conflictServerToken: string | null = null;
	private forceNextSave = false;
	private disposed = false;

	constructor(options: EditorSaveSessionOptions<Payload>) {
		this.options = options;
	}

	get currentStatus(): EditorSaveStatus {
		return this.status;
	}

	get isDirty(): boolean {
		return this.pending !== null;
	}

	get isSaving(): boolean {
		return this.running !== null;
	}

	/** Latest unsaved payload (for keepalive flush on pagehide), or null. */
	get pendingPayload(): Payload | null {
		return this.pending;
	}

	get baseVersion(): string | null {
		return this.baseToken;
	}

	get conflictVersion(): string | null {
		return this.conflictServerToken;
	}

	/** Call after (re)loading the document from the server. */
	reset(token: string | null): void {
		this.clearTimers();
		this.baseToken = token;
		this.pending = null;
		this.retryAttempt = 0;
		this.conflictServerToken = null;
		this.forceNextSave = false;
		this.setStatus("saved");
	}

	/** Record the newest editor state and schedule a debounced save. */
	markDirty(payload: Payload): void {
		if (this.disposed) return;
		this.pending = payload;
		if (this.status === "conflict") return; // wait for the user's choice
		if (!this.running) this.setStatus("unsaved");
		this.scheduleDebounce();
	}

	/** Save the latest payload (or the given one) immediately. */
	saveNow(payload?: Payload): Promise<void> {
		if (payload !== undefined) this.pending = payload;
		this.clearDebounce();
		this.clearRetry();
		if (this.status === "conflict" && !this.forceNextSave) return Promise.resolve();
		return this.run();
	}

	/** Manual retry after an error (also resets the backoff ladder). */
	retryNow(): Promise<void> {
		this.retryAttempt = 0;
		return this.saveNow();
	}

	/**
	 * Resolve a 409. "overwrite" re-saves the local payload on top of the
	 * server version (the overwritten version stays in version history);
	 * "discard" drops local changes — the caller reloads the document.
	 */
	resolveConflict(choice: "overwrite" | "discard"): Promise<void> {
		if (choice === "discard") {
			this.pending = null;
			this.conflictServerToken = null;
			this.setStatus("saved");
			return Promise.resolve();
		}
		this.forceNextSave = true;
		this.conflictServerToken = null;
		this.setStatus("unsaved");
		return this.saveNow();
	}

	dispose(): void {
		this.disposed = true;
		this.clearTimers();
	}

	private setStatus(status: EditorSaveStatus): void {
		if (this.status === status) return;
		this.status = status;
		this.options.onStatus(status);
	}

	private scheduleDebounce(): void {
		this.clearDebounce();
		this.debounceTimer = setTimeout(() => {
			this.debounceTimer = null;
			void this.run();
		}, this.options.debounceMs);
	}

	private clearDebounce(): void {
		if (this.debounceTimer) clearTimeout(this.debounceTimer);
		this.debounceTimer = null;
	}

	private clearRetry(): void {
		if (this.retryTimer) clearTimeout(this.retryTimer);
		this.retryTimer = null;
	}

	private clearTimers(): void {
		this.clearDebounce();
		this.clearRetry();
	}

	private run(): Promise<void> {
		if (this.running) return this.running;
		if (this.pending === null) return Promise.resolve();
		this.running = this.drain().finally(() => {
			this.running = null;
		});
		return this.running;
	}

	private async drain(): Promise<void> {
		while (this.pending !== null && !this.disposed) {
			const payload = this.pending;
			this.pending = null;
			this.setStatus("saving");
			try {
				const result = await this.options.save(payload, this.baseToken, this.forceNextSave);
				this.forceNextSave = false;
				this.baseToken = result.token;
				this.retryAttempt = 0;
				this.options.onSaved?.(result.token);
				// Newer edits may have arrived during the await; they are in
				// `pending` and the loop saves them before reporting "saved".
				if (this.pending === null) this.setStatus("saved");
			} catch (error) {
				// Keep the newest payload: edits during the failed save win
				// over the payload that just failed.
				if (this.pending === null) this.pending = payload;
				if (error instanceof EditorSaveError && error.status === 409) {
					this.forceNextSave = false;
					this.conflictServerToken = error.serverToken;
					this.clearTimers();
					this.setStatus("conflict");
					return;
				}
				this.setStatus("error");
				this.scheduleRetry();
				return;
			}
		}
	}

	private scheduleRetry(): void {
		const delays = this.options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS;
		if (this.retryAttempt >= delays.length || this.disposed) return;
		const delay = delays[this.retryAttempt]!;
		this.retryAttempt += 1;
		this.clearRetry();
		this.retryTimer = setTimeout(() => {
			this.retryTimer = null;
			if (this.pending !== null && this.status !== "conflict") void this.run();
		}, delay);
	}
}

/**
 * PUT wrapper shared by the three editors: sends the payload plus the
 * optimistic-locking fields and normalizes failures to EditorSaveError.
 */
export async function putWorkspaceFile(
	fileId: string,
	payload: Record<string, unknown>,
	baseToken: string | null,
	force: boolean,
	fetchImpl: typeof fetch,
): Promise<SaveResult> {
	const [baseUpdatedAt, baseVersion] = (baseToken ?? "").split("|");
	const res = await fetchImpl(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			...payload,
			...(baseUpdatedAt ? { baseUpdatedAt } : {}),
			...(baseVersion ? { baseVersion } : {}),
			...(force ? { force: true } : {}),
		}),
	});
	const data = (await res.json().catch(() => ({}))) as { updatedAt?: string; version?: string | null; error?: string };
	if (!res.ok) {
		throw new EditorSaveError(
			res.status,
			data.error ?? `HTTP ${res.status}`,
			makeVersionToken(data.updatedAt ?? null, data.version ?? null),
		);
	}
	return { token: makeVersionToken(data.updatedAt ?? new Date().toISOString(), data.version ?? null) ?? "" };
}
