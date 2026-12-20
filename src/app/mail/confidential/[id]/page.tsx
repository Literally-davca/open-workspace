"use client";

import { use, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { tx } from "@/components/mail-i18n-fallback";
import { sanitizeEmailHtml } from "@/lib/email/html";

type Opened = { subject: string; html: string | null; text: string | null; expiresAt: number };

/** Public confidential-message viewer: enter the access code the sender shared. */
export default function ConfidentialMessagePage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = use(params);
	const { t } = useLanguage();
	const [code, setCode] = useState("");
	const [opened, setOpened] = useState<Opened | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);

	async function open(event: React.FormEvent) {
		event.preventDefault();
		setLoading(true);
		setError(null);
		try {
			const response = await fetch(`/api/mail/confidential/${encodeURIComponent(id)}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code: code.trim() }),
			});
			const data = (await response.json()) as Opened & { error?: string };
			if (!response.ok) {
				setError(
					data.error === "expired"
						? tx(t, "mail.confidential.expired", "This confidential message has expired.")
						: data.error === "revoked"
							? tx(t, "mail.confidential.revoked", "The sender has revoked this message.")
							: data.error === "bad_code"
								? tx(t, "mail.confidential.badCode", "That access code is not correct.")
								: tx(t, "mail.confidential.notFound", "This confidential message was not found."),
				);
				return;
			}
			setOpened(data);
		} catch {
			setError(tx(t, "mail.confidential.notFound", "This confidential message was not found."));
		} finally {
			setLoading(false);
		}
	}

	return (
		<main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col px-4 py-10">
			<h1 className="text-xl font-semibold">
				{tx(t, "mail.confidential.title", "Confidential message")}
			</h1>
			{!opened ? (
				<form onSubmit={open} className="mt-6 space-y-4 rounded-2xl border border-neutral-200 bg-white p-6">
					<p className="text-sm text-neutral-600">
						{tx(t, "mail.confidential.enterCode", "Enter the access code the sender shared with you.")}
					</p>
					<input
						value={code}
						onChange={(event) => setCode(event.target.value)}
						inputMode="numeric"
						autoComplete="one-time-code"
						placeholder="123456"
						aria-label={tx(t, "mail.confidential.code", "Access code")}
						className="h-11 w-40 rounded-lg border border-neutral-300 px-3 text-center text-lg tracking-[0.3em] outline-none focus:border-blue-600"
					/>
					{error && <p role="alert" className="text-sm text-red-600">{error}</p>}
					<button
						type="submit"
						disabled={loading || code.trim().length < 4}
						className="rounded-full bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
					>
						{tx(t, "mail.confidential.open", "Open message")}
					</button>
				</form>
			) : (
				<article className="mt-6 rounded-2xl border border-neutral-200 bg-white p-6">
					<h2 className="text-lg font-semibold">{opened.subject}</h2>
					<p className="mt-1 text-xs text-neutral-500">
						{tx(t, "mail.confidential.expiresOn", "Expires on {date}", {
							date: new Date(opened.expiresAt).toLocaleDateString(),
						})}
					</p>
					{opened.html && sanitizeEmailHtml(opened.html) ? (
						<div className="prose mt-4 max-w-none text-sm" dangerouslySetInnerHTML={{ __html: sanitizeEmailHtml(opened.html) ?? "" }} />
					) : (
						<pre className="mt-4 whitespace-pre-wrap text-sm">{opened.text ?? ""}</pre>
					)}
				</article>
			)}
		</main>
	);
}
