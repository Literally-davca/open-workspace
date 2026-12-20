"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { tx } from "@/components/mail-i18n-fallback";
import { authFetch } from "@/lib/auth/client";

type ConfidentialMessage = {
	id: string;
	recipient: string;
	subject: string;
	expiresAt: number;
	revokedAt: number | null;
	views: number;
};

/** Sent confidential messages with revoke, shown under the mailbox settings. */
export function ConfidentialSentList() {
	const { t } = useLanguage();
	const [messages, setMessages] = useState<ConfidentialMessage[]>([]);

	const load = useCallback(async () => {
		const response = await authFetch("/api/mail/confidential").catch(() => null);
		if (!response?.ok) return;
		const data = (await response.json()) as { messages?: ConfidentialMessage[] };
		setMessages(data.messages ?? []);
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	if (messages.length === 0) return null;
	return (
		<section className="mt-8">
			<h2 className="text-base font-semibold">
				{tx(t, "mail.confidential.sentTitle", "Confidential messages")}
			</h2>
			<ul className="mt-3 divide-y divide-neutral-100 rounded-2xl border border-neutral-200 bg-white">
				{messages.map((message) => {
					const expired = message.expiresAt <= Date.now();
					return (
						<li key={message.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
							<span className="min-w-0 flex-1">
								<span className="block truncate font-medium">{message.subject}</span>
								<span className="block truncate text-neutral-500">
									{message.recipient} ·{" "}
									{message.revokedAt
										? tx(t, "mail.confidential.revoked", "The sender has revoked this message.")
										: expired
											? tx(t, "mail.confidential.expired", "This confidential message has expired.")
											: tx(t, "mail.confidential.expiresOn", "Expires on {date}", {
													date: new Date(message.expiresAt).toLocaleDateString(),
												})}
								</span>
							</span>
							{!message.revokedAt && !expired && (
								<button
									type="button"
									onClick={() =>
										void authFetch(`/api/mail/confidential?id=${encodeURIComponent(message.id)}`, {
											method: "DELETE",
										}).then(load)
									}
									className="text-red-600 hover:underline"
								>
									{tx(t, "mail.confidential.revoke", "Revoke access")}
								</button>
							)}
						</li>
					);
				})}
			</ul>
		</section>
	);
}
