"use client";

import { useMemo, useState } from "react";
import { Check, Copy } from "@mailflare/plugin-sdk/host/components/icons";
import { useCompose } from "@mailflare/plugin-sdk/host/components/compose/compose-context";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { detectMessageCodes, type DetectedCodeKind } from "@mailflare/plugin-sdk/host/lib/email/code-detection";
import type { TranslationKey } from "@mailflare/plugin-sdk/host/lib/i18n/types";

const KIND_LABEL: Record<DetectedCodeKind, TranslationKey> = {
	verification: "codes.verification",
	discount: "codes.discount",
	tracking: "codes.tracking",
};

/** Clipboard with a textarea fallback for non-secure contexts. The code goes nowhere else. */
async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		try {
			const area = document.createElement("textarea");
			area.value = text;
			area.style.position = "fixed";
			area.style.opacity = "0";
			document.body.appendChild(area);
			area.select();
			const copied = document.execCommand("copy");
			area.remove();
			return copied;
		} catch {
			return false;
		}
	}
}

/** Plain text of an HTML body, for messages that arrived without a text part. */
function htmlToText(html: string): string {
	return html
		.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;|&apos;/gi, "'");
}

/**
 * Copy cards for codes detected in the open message (verification, discount,
 * tracking). Detection is a pure function over the subject and body already on
 * screen; codes are never logged or sent to the server.
 */
export function MessageCodes({ subject, textBody, htmlBody }: {
	subject?: string | null;
	textBody?: string | null;
	htmlBody?: string | null;
}) {
	const { t } = useLanguage();
	const { showNotice } = useCompose();
	const [copiedCode, setCopiedCode] = useState<string | null>(null);
	const codes = useMemo(
		() => detectMessageCodes({ subject, body: textBody ?? (htmlBody ? htmlToText(htmlBody) : null) }),
		[subject, textBody, htmlBody],
	);
	if (codes.length === 0) return null;

	async function onCopy(code: string) {
		if (await copyText(code)) {
			setCopiedCode(code);
			showNotice(t("codes.copied"));
			window.setTimeout(() => setCopiedCode((current) => (current === code ? null : current)), 2000);
		} else {
			showNotice(t("codes.copyFailed"), { tone: "error" });
		}
	}

	return (
		<div className="mx-4 mb-3 flex flex-wrap gap-2 sm:mx-0 sm:ml-[var(--reader-indent,30px)] sm:mr-6">
			{codes.map(({ kind, code }) => (
				<div
					key={`${kind}:${code}`}
					className="flex items-center gap-3 rounded-lg border border-neutral-200 bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-800 py-2 pl-4 pr-2"
				>
					<div className="min-w-0">
						<p className="text-[11px] font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">{t(KIND_LABEL[kind])}</p>
						<p className="select-all font-mono text-base font-semibold tracking-wider text-neutral-900 dark:text-neutral-50">{code}</p>
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="shrink-0 gap-1.5"
						aria-label={`${t("codes.copy")} ${code}`}
						onClick={() => void onCopy(code)}
					>
						{copiedCode === code ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
						{copiedCode === code ? t("common.copied") : t("codes.copy")}
					</Button>
				</div>
			))}
		</div>
	);
}
