import type { AccountMergeReport } from "./merge";

export type DeleteAccountsInput = {
	ids: string[];
	transferToId?: string | null;
};

export type DeleteAccountsResult =
	| { ok: true; deleted: number; mergeScheduled?: boolean }
	| { ok: false; status: number; error: string };

export type PurgeAccountResult =
	| { ok: true; report: AccountMergeReport | null }
	| { ok: false; status: number; error: string };
