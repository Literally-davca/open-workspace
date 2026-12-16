/**
 * Local backup of unsaved editor payloads (localStorage), so closing the
 * tab or losing the network never loses work: the save session writes the
 * newest pending payload here on every edit and clears it once the server
 * confirms the save. On the next open the editor compares the backup's
 * baseRevision with the loaded file revision — same revision means the
 * backup is simply unsynced work and is restored + saved; a newer server
 * revision means someone else saved meanwhile and the backup is offered
 * through the normal conflict flow instead of silently overwriting.
 *
 * localStorage (not IndexedDB) keeps this synchronous on pagehide; payloads
 * above the cap or over quota are skipped and reported via the return value
 * so the editor can warn instead of pretending the backup exists.
 */

export type OfflineBackup<Payload> = {
	fileId: string;
	payload: Payload;
	/** Revision token the payload is based on ("rev:<n>"), or null. */
	baseToken: string | null;
	savedAt: number;
};

const KEY_PREFIX = "ep-editor-backup:";
/** localStorage quotas sit around 5 MB per origin; stay well under. */
export const MAX_BACKUP_CHARS = 2_000_000;

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
	try {
		return typeof window !== "undefined" ? window.localStorage : null;
	} catch {
		return null;
	}
}

export function writeOfflineBackup<Payload>(
	backup: OfflineBackup<Payload>,
	storage: StorageLike | null = defaultStorage(),
): boolean {
	if (!storage) return false;
	try {
		const serialized = JSON.stringify(backup);
		if (serialized.length > MAX_BACKUP_CHARS) return false;
		storage.setItem(`${KEY_PREFIX}${backup.fileId}`, serialized);
		return true;
	} catch {
		return false;
	}
}

export function readOfflineBackup<Payload>(
	fileId: string,
	storage: StorageLike | null = defaultStorage(),
): OfflineBackup<Payload> | null {
	if (!storage) return null;
	try {
		const raw = storage.getItem(`${KEY_PREFIX}${fileId}`);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<OfflineBackup<Payload>>;
		if (parsed.fileId !== fileId || parsed.payload === undefined || typeof parsed.savedAt !== "number") {
			return null;
		}
		return {
			fileId,
			payload: parsed.payload,
			baseToken: typeof parsed.baseToken === "string" ? parsed.baseToken : null,
			savedAt: parsed.savedAt,
		};
	} catch {
		return null;
	}
}

export function clearOfflineBackup(fileId: string, storage: StorageLike | null = defaultStorage()): void {
	try {
		storage?.removeItem(`${KEY_PREFIX}${fileId}`);
	} catch {
		// ignore
	}
}
