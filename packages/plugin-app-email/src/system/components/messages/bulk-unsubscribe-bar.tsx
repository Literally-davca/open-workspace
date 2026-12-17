"use client";

import { useMemo, useState } from "react";
import { BellOff } from "@mailflare/plugin-sdk/host/components/icons";
import { useCompose } from "@mailflare/plugin-sdk/host/components/compose/compose-context";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@mailflare/plugin-sdk/host/components/ui/dialog";
import { markMessageUnsubscribed, requestUnsubscribe } from "@mailflare/plugin-sdk/host/components/messages/unsubscribe-button-utils";
import type { Message } from "@mailflare/plugin-sdk/host/hooks/types";

/** The unsubscribe route allows 30 attempts a minute per user; stay under it. */
const MAX_BULK_SENDERS = 25;

/**
 * One representative message per selected sender that offers an unsubscribe
 * path. Unsubscribing acts on the sender's list, so several selected issues of
 * the same newsletter need exactly one request.
 */
export function unsubscribeTargets(messages: Message[]): Message[] {
	const bySender = new Map<string, Message>();
	for (const message of messages) {
		if (!message.hasUnsubscribe || message.status === "spam") continue;
		const sender = (message.senderAddress ?? message.fromAddr).trim().toLowerCase();
		if (sender && !bySender.has(sender)) bySender.set(sender, message);
	}
	return [...bySender.values()].slice(0, MAX_BULK_SENDERS);
}

/** How many distinct senders could be unsubscribed, before the cap above. */
export function unsubscribeTargetCount(messages: Message[]): number {
	const senders = new Set<string>();
	for (const message of messages) {
		if (!message.hasUnsubscribe || message.status === "spam") continue;
		const sender = (message.senderAddress ?? message.fromAddr).trim().toLowerCase();
		if (sender) senders.add(sender);
	}
	return senders.size;
}

/**
 * Bulk unsubscribe for the Newsletters folder: one confirmed action unsubscribes
 * every selected sender through the existing per-message route (RFC 8058
 * one-click, then mailto). Senders whose only path is a web page are counted,
 * not opened in a pile of tabs — the toast says how many still need the
 * per-message button.
 */
export function BulkUnsubscribeBar({ messages, onDone }: { messages: Message[]; onDone: () => void }) {
	const { t } = useLanguage();
	const { showNotice } = useCompose();
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [pending, setPending] = useState(false);
	const targets = useMemo(() => unsubscribeTargets(messages), [messages]);
	const totalTargets = useMemo(() => unsubscribeTargetCount(messages), [messages]);
	if (targets.length === 0) return null;

	async function onUnsubscribeAll() {
		setConfirmOpen(false);
		setPending(true);
		showNotice(t("actions.unsubscribing"), { tone: "loading" });
		let done = 0;
		let needsPage = 0;
		let failed = 0;
		// Sequential on purpose: the route is rate-limited and each request may
		// send mail; a burst would trip the limit and lose the tail.
		for (const target of targets) {
			try {
				const result = await requestUnsubscribe(target.id);
				if (result.method === "link") {
					needsPage += 1;
				} else {
					markMessageUnsubscribed(target.id);
					done += 1;
				}
			} catch {
				failed += 1;
			}
		}
		setPending(false);
		if (done > 0 && needsPage === 0 && failed === 0) {
			showNotice(t("newsletters.unsubscribeDone", { count: done }));
		} else if (done > 0) {
			showNotice(t("newsletters.unsubscribePartial", { done, remaining: needsPage + failed }));
		} else {
			showNotice(t("actions.unsubscribeFailed"), { tone: "error" });
		}
		if (done > 0) onDone();
	}

	return (
		<div className="flex items-center gap-3 border-b border-neutral-100 bg-neutral-50 px-4 py-2 text-sm text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-200">
			<BellOff className="h-4 w-4 shrink-0 text-neutral-500 dark:text-neutral-400" aria-hidden="true" />
			<span className="min-w-0 flex-1">
				{t("newsletters.selectedSenders", { count: targets.length })}
				{totalTargets > targets.length ? ` ${t("newsletters.unsubscribeTruncated", { shown: targets.length, total: totalTargets })}` : ""}
			</span>
			<Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => setConfirmOpen(true)}>
				{t("newsletters.unsubscribeSelected")}
			</Button>
			<Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{t("newsletters.unsubscribeConfirmTitle", { count: targets.length })}</DialogTitle>
						<DialogDescription>{t("newsletters.unsubscribeConfirmDescription")}</DialogDescription>
					</DialogHeader>
					<div className="flex justify-end gap-2">
						<Button type="button" variant="outline" size="sm" onClick={() => setConfirmOpen(false)}>
							{t("common.cancel")}
						</Button>
						<Button type="button" size="sm" disabled={pending} onClick={() => void onUnsubscribeAll()}>
							{t("actions.unsubscribe")}
						</Button>
					</div>
				</DialogContent>
			</Dialog>
		</div>
	);
}
