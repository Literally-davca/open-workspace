/**
 * Serialized autosave coordinator shared by the native Docs/Sheets/Slides
 * editors.
 *
 * Guarantees the editors previously lacked:
 * - saves never run concurrently, so an older PUT cannot land after a newer
 *   one and silently roll the document back;
 * - edits made while a save is in flight stay dirty and are saved next,
 *   instead of being marked "saved" (or overwritten by the failed payload);
 * - every save carries the drive_items.revision the editor loaded, so the
 *   server can answer 409 instead of last-write-wins overwriting a peer;
 * - transient failures retry with backoff and stay visible as `error`
 *   until they succeed or the user retries manually;
 * - while offline the newest payload is queued (status `offline`) and
 *   synced on reconnect, and every unsaved payload is backed up to
 *   localStorage so a closed tab does not lose work (offline-backup.ts).
 */

import { clearOfflineBackup, writeOfflineBackup } from "./offline-backup";

export type EditorSaveStatus = "loading" | "saved" | "unsaved" | "saving" | "error" | "conflict" | "offline";

/** Opaque version token wrapping drive_items.revision: "rev:<n>". */
export type SaveResult = { token: string };

export function makeVersionToken(revision: number | null | undefined): string | null {
	if (revision === null || revision === undefined || !Number.isInteger(revision) || revision < 0) return null;
	return `rev:${revision}`;
}

export function parseRevisionToken(token: string | null | undefined): number | null {
	const match = /^rev:(\d+)$/.exec(token ?? "");
	return match ? Number(match[1]) : null;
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
	/** When set, unsaved payloads are backed up to localStorage under this file id. */
	backupFileId?: string;
	/** The localStorage offline backup could not be written (too large / quota). */
	onBackupFailed?: () => void;
	/** Connectivity probe; while it returns false saves queue as `offline`. */
	isOnline?: () => boolean;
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
	private backupFailed = false;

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

	/**
	 * Adopt a newer base revision without reloading: a co-editing peer saved
	 * a document state that already includes everything this editor has
	 * (their save seq <= our collab seq), so our next PUT may build on that
	 * revision instead of 409ing against identical content.
	 */
	adoptBaseToken(token: string | null): void {
		if (!token || token === this.baseToken || this.status === "conflict") return;
		const current = parseRevisionToken(this.baseToken);
		const next = parseRevisionToken(token);
		if (current !== null && next !== null && next < current) return;
		this.baseToken = token;
		if (this.pending !== null) this.persistBackup(this.pending);
	}

	/**
	 * Restore a localStorage backup after load. "sync" when the backup is
	 * based on the revision just loaded (plain unsynced work); "conflict"
	 * when the server moved on meanwhile — the user picks overwrite/reload
	 * through the normal conflict banner.
	 */
	restoreBackup(payload: Payload, mode: "sync" | "conflict"): void {
		this.pending = payload;
		this.persistBackup(payload);
		if (mode === "conflict") {
			this.conflictServerToken = this.baseToken;
			this.clearTimers();
			this.setStatus("conflict");
			return;
		}
		this.setStatus(this.isOffline() ? "offline" : "unsaved");
		this.scheduleDebounce();
	}

	/** Connectivity changed (window online/offline events). */
	setOnline(online: boolean): void {
		if (!online) {
			if (this.pending !== null && this.status !== "conflict") this.setStatus("offline");
			return;
		}
		this.retryAttempt = 0;
		this.clearRetry();
		if (this.pending !== null && this.status !== "conflict") void this.run();
	}

	/** Record the newest editor state and schedule a debounced save. */
	markDirty(payload: Payload): void {
		if (this.disposed) return;
		this.pending = payload;
		this.persistBackup(payload);
		if (this.status === "conflict") return; // wait for the user's choice
		if (!this.running) this.setStatus(this.isOffline() ? "offline" : "unsaved");
		this.scheduleDebounce();
	}

	/** Save the latest payload (or the given one) immediately. */
	saveNow(payload?: Payload): Promise<void> {
		if (payload !== undefined) {
			this.pending = payload;
			this.persistBackup(payload);
		}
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
			this.clearBackup();
			this.setStatus("saved");
			return Promise.resolve();
		}
		this.forceNextSave = true;
		this.conflictServerToken = null;
		this.setStatus(this.isOffline() ? "offline" : "unsaved");
		return this.saveNow();
	}

	dispose(): void {
		this.disposed = true;
		this.clearTimers();
	}

	private isOffline(): boolean {
		return this.options.isOnline ? !this.options.isOnline() : false;
	}

	private persistBackup(payload: Payload): void {
		if (!this.options.backupFileId) return;
		const ok = writeOfflineBackup({
			fileId: this.options.backupFileId,
			payload,
			baseToken: this.baseToken,
			savedAt: Date.now(),
		});
		if (!ok && !this.backupFailed) this.options.onBackupFailed?.();
		this.backupFailed = !ok;
	}

	private clearBackup(): void {
		if (this.options.backupFileId) clearOfflineBackup(this.options.backupFileId);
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
			if (this.isOffline()) {
				// Queued, not failed: setOnline(true) drains the queue.
				this.setStatus("offline");
				return;
			}
			const payload = this.pending;
			const tokenAtStart = this.baseToken;
			this.pending = null;
			this.setStatus("saving");
			try {
				const result = await this.options.save(payload, tokenAtStart, this.forceNextSave);
				this.forceNextSave = false;
				// A peer-save adoption during the flight may already be newer.
				const adopted = parseRevisionToken(this.baseToken);
				const saved = parseRevisionToken(result.token);
				if (adopted === null || saved === null || saved >= adopted) {
					this.baseToken = result.token;
				}
				this.retryAttempt = 0;
				this.options.onSaved?.(result.token);
				if (this.pending === null) {
					this.clearBackup();
					this.setStatus("saved");
				} else {
					this.persistBackup(this.pending);
				}
			} catch (error) {
				// Keep the newest payload: edits during the failed save win
				// over the payload that just failed.
				if (this.pending === null) this.pending = payload;
				this.persistBackup(this.pending);
				if (error instanceof EditorSaveError && error.status === 409) {
					// A co-editing peer's save was adopted as the new base while
					// this PUT was in flight: retry on top of it instead of
					// surfacing a conflict over content we already include.
					if (this.baseToken !== tokenAtStart && !this.forceNextSave) continue;
					this.forceNextSave = false;
					this.conflictServerToken = error.serverToken;
					this.clearTimers();
					this.setStatus("conflict");
					return;
				}
				this.setStatus(this.isOffline() || !(error instanceof EditorSaveError) ? "offline" : "error");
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

/** PUT body for a workspace file save (shared by autosave + pagehide flush). */
export function workspaceFilePutBody(
	payload: Record<string, unknown>,
	baseToken: string | null,
	force = false,
): Record<string, unknown> {
	const baseRevision = parseRevisionToken(baseToken);
	return {
		...payload,
		...(baseRevision !== null ? { baseRevision } : {}),
		...(force ? { force: true } : {}),
	};
}

/**
 * PUT wrapper shared by the three editors: sends the payload plus the
 * optimistic-locking revision and normalizes failures to EditorSaveError.
 */
export async function putWorkspaceFile(
	fileId: string,
	payload: Record<string, unknown>,
	baseToken: string | null,
	force: boolean,
	fetchImpl: typeof fetch,
): Promise<SaveResult> {
	const res = await fetchImpl(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(workspaceFilePutBody(payload, baseToken, force)),
	});
	const data = (await res.json().catch(() => ({}))) as { revision?: number; error?: string };
	if (!res.ok) {
		throw new EditorSaveError(res.status, data.error ?? `HTTP ${res.status}`, makeVersionToken(data.revision ?? null));
	}
	return { token: makeVersionToken(data.revision ?? null) ?? "" };
}
