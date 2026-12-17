"use client";

import { useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authFetch } from "@/lib/auth/client";
import type { Account, MergeReport } from "./types";

/**
 * Completes a pending deletion right away: the scheduled merge (if any) runs, then the account
 * and everything left of its data are permanently removed. Typing the e-mail or name is the
 * confirmation, so this cannot happen from a stray click.
 */
export function PurgeAccountDialog({ account, onOpenChange, onPurged }: { account: Account | null; onOpenChange: (open: boolean) => void; onPurged: () => void }) {
	const { t } = useLanguage();
	const [confirmation, setConfirmation] = useState("");
	const [purging, setPurging] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [report, setReport] = useState<MergeReport | null>(null);
	const matches = !!account && [account.email.toLowerCase(), account.name.trim().toLowerCase()].includes(confirmation.trim().toLowerCase());

	function close() {
		if (purging) return;
		setConfirmation("");
		setMessage(null);
		setReport(null);
		onOpenChange(false);
	}

	async function confirm() {
		if (!account) return;
		setPurging(true);
		setMessage(null);
		try {
			const response = await authFetch(`/api/accounts/${account.id}/purge`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ confirmation }),
			});
			const data = (await response.json()) as { error?: string; report?: MergeReport | null };
			if (!response.ok) throw new Error(data.error ?? t("accounts.purgeFailed"));
			setReport(data.report ?? null);
			setConfirmation("");
			onPurged();
			if (!data.report) close();
		} catch (error) {
			setMessage(error instanceof Error ? error.message : t("accounts.purgeFailed"));
		} finally {
			setPurging(false);
		}
	}

	const moved = report ? Object.entries(report.moved).filter(([, count]) => count > 0) : [];
	const skipped = report ? Object.entries(report.skipped).filter(([, count]) => count > 0) : [];

	return <Dialog open={!!account} onOpenChange={(next) => { if (!next) close(); }}>
		<DialogContent className="max-h-[calc(100dvh-4rem)] w-[min(520px,calc(100vw-32px))] overflow-y-auto">
			<DialogHeader><DialogTitle>{t("accounts.purgeTitle")}</DialogTitle><DialogDescription>{account?.mergeTargetEmail ? t("accounts.purgeDescriptionMerge", { email: account.email, target: account.mergeTargetEmail }) : t("accounts.purgeDescription", { email: account?.email ?? "" })}</DialogDescription></DialogHeader>
			{report ? <div className="space-y-3 text-sm text-neutral-700">
				<p>{t("accounts.purgeDone")}</p>
				{moved.length > 0 && <ul className="space-y-1">{moved.map(([category, count]) => <li key={category}>{category}: {count}</li>)}</ul>}
				{skipped.length > 0 && <p className="text-neutral-500">{t("accounts.mergeSkipped", { items: skipped.map(([category, count]) => `${category} ${count}`).join(", ") })}</p>}
				{report.renamed.length > 0 && <p className="text-neutral-500">{t("accounts.mergeRenamed", { items: report.renamed.join("; ") })}</p>}
				{report.notes.map((note) => <p key={note} className="text-xs text-neutral-500">{note}</p>)}
				<div className="flex justify-end"><Button onClick={close}>{t("common.done")}</Button></div>
			</div> : <>
				<div className="space-y-2"><Label htmlFor="purge-confirmation">{t("accounts.purgeConfirmLabel", { email: account?.email ?? "" })}</Label>
					<Input id="purge-confirmation" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" /></div>
				{message && <p role="alert" className="text-sm text-red-600">{message}</p>}
				<div className="flex justify-end gap-2"><Button variant="outline" disabled={purging} onClick={close}>{t("common.cancel")}</Button><Button variant="destructive" disabled={purging || !matches} onClick={confirm}>{purging ? t("accounts.purging") : t("accounts.confirmPurge")}</Button></div>
			</>}
		</DialogContent>
	</Dialog>;
}
