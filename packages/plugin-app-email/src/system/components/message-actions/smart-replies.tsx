"use client";

import { useState } from "react";
import { Sparkles } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";

type SmartRepliesState =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "ready"; replies: string[] }
	| { status: "error"; code: string | null };

/**
 * On-demand AI reply suggestions above the reply bar. Nothing is fetched until
 * the user asks (each ask is a provider call), and picking a suggestion only
 * opens the reply draft prefilled — it never sends.
 */
export function SmartReplies({ messageId, onPick, disabled }: {
	messageId: string;
	onPick: (text: string) => void;
	disabled?: boolean;
}) {
	const { t, locale } = useLanguage();
	const [state, setState] = useState<SmartRepliesState>({ status: "idle" });

	async function load() {
		setState({ status: "loading" });
		try {
			const response = await authFetch(`/api/messages/${messageId}/smart-replies`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ language: locale }),
			});
			const data = (await response.json().catch(() => null)) as { replies?: string[]; code?: string } | null;
			if (!response.ok || !data?.replies?.length) {
				setState({ status: "error", code: data?.code ?? null });
				return;
			}
			setState({ status: "ready", replies: data.replies });
		} catch {
			setState({ status: "error", code: null });
		}
	}

	if (state.status === "ready") {
		return (
			<div className="flex flex-wrap items-center gap-2" aria-label={t("smartReply.label")}>
				<Sparkles className="h-4 w-4 shrink-0 text-neutral-400" aria-hidden="true" />
				{state.replies.map((reply) => (
					<button
						key={reply}
						type="button"
						disabled={disabled}
						onClick={() => onPick(reply)}
						className="max-w-full truncate rounded-full border border-neutral-200 bg-white px-3 py-1.5 text-sm text-neutral-700 transition-colors hover:border-blue-200 hover:bg-blue-50/60 hover:text-blue-700 disabled:opacity-50"
						title={reply}
					>
						{reply}
					</button>
				))}
			</div>
		);
	}

	return (
		<div className="flex flex-wrap items-center gap-2">
			<button
				type="button"
				disabled={disabled || state.status === "loading"}
				onClick={() => void load()}
				className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 py-1.5 text-sm text-neutral-600 transition-colors hover:border-blue-200 hover:bg-blue-50/60 hover:text-blue-700 disabled:opacity-50"
			>
				<Sparkles className="h-4 w-4" aria-hidden="true" />
				{state.status === "loading" ? t("smartReply.loading") : t("smartReply.suggest")}
			</button>
			{state.status === "error" && (
				<span role="alert" className="text-xs text-neutral-500">
					{state.code === "disabled" || state.code === "not_configured"
						? t("smartReply.unavailable")
						: state.code === "rate_limited"
							? t("smartReply.rateLimited")
							: t("smartReply.failed")}
				</span>
			)}
		</div>
	);
}
