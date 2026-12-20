"use client";

/*
 * Public signing page for external signers: /sign-doc/<token>. The link
 * alone shows only who asks for a signature; the document unlocks after the
 * 6-digit code e-mailed to the signer is verified (grant cookie).
 */

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { SigningPanel, ghostButton, inputClass, labelClass, primaryButton, useSignText, type SignFieldDto } from "@/app/sign/sign-ui";

type PublicMeta = {
	title: string;
	message: string;
	senderName: string;
	signerName: string;
	signerEmail: string;
	expiresAt: number;
	myTurn: boolean;
	verified: boolean;
	fields: SignFieldDto[];
};

export default function PublicSignPage() {
	const { locale } = useLanguage();
	const s = useSignText(locale);
	const params = useParams<{ token: string }>();
	const token = params?.token ?? "";
	const [meta, setMeta] = useState<PublicMeta | null>(null);
	const [invalid, setInvalid] = useState(false);
	const [code, setCode] = useState("");
	const [codeSent, setCodeSent] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState("");
	const [done, setDone] = useState("");

	const load = useCallback(async () => {
		const response = await fetch(`/api/sign/public/${encodeURIComponent(token)}`);
		if (!response.ok) {
			setInvalid(true);
			return;
		}
		setMeta((await response.json()) as PublicMeta);
	}, [token]);

	useEffect(() => {
		void load();
	}, [load]);

	const post = async (path: string, body: Record<string, unknown>) => {
		const response = await fetch(path, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		const data = (await response.json().catch(() => ({}))) as { error?: string; status?: string };
		if (!response.ok) throw new Error(data.error || s("sign.error"));
		return data;
	};

	const requestCode = async () => {
		setBusy(true);
		setMessage("");
		try {
			await post(`/api/sign/public/${encodeURIComponent(token)}`, { action: "request-code" });
			setCodeSent(true);
		} catch (error) {
			setMessage(error instanceof Error ? error.message : s("sign.error"));
		} finally {
			setBusy(false);
		}
	};

	const verifyCode = async () => {
		setBusy(true);
		setMessage("");
		try {
			await post(`/api/sign/public/${encodeURIComponent(token)}`, { action: "verify-code", code });
			await load();
		} catch (error) {
			setMessage(error instanceof Error ? error.message : s("sign.codeInvalid"));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<div className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-6">
				<header className="flex items-center gap-3">
					{/* eslint-disable-next-line @next/next/no-img-element -- app icon */}
					<img src={WORKSPACE_APP_ICONS.sign} alt="" className="h-10 w-10" />
					<div>
						<h1 className="text-lg font-semibold">{s("sign.publicTitle")}</h1>
						<p className="text-xs text-fg-muted">OpenSign</p>
					</div>
				</header>

				{invalid && <p className="rounded-2xl border border-line bg-surface p-6 text-sm">{s("sign.linkInvalid")}</p>}
				{!meta && !invalid && <p className="text-sm text-fg-muted">{s("sign.loading")}</p>}
				{done && <p className="rounded-2xl bg-green-100 p-6 text-sm text-green-900">{done}</p>}

				{meta && !done && (
					<>
						<div className="rounded-2xl border border-line bg-surface p-6 shadow-sm">
							<p className="font-medium">{s("sign.publicIntro", { sender: meta.senderName, title: meta.title })}</p>
							{meta.message && <p className="mt-2 whitespace-pre-wrap text-sm text-fg-muted">{meta.message}</p>}
							<p className="mt-2 text-xs text-fg-muted">
								{meta.signerName} · {meta.signerEmail} · {s("sign.expiresAt", { date: new Date(meta.expiresAt).toLocaleDateString(locale) })}
							</p>
							<p className="mt-2 text-xs text-fg-muted">{s("sign.legalNote")}</p>
						</div>

						{!meta.myTurn && <p className="text-sm text-fg-muted">{s("sign.notYourTurn")}</p>}

						{meta.myTurn && !meta.verified && (
							<div className="space-y-3 rounded-2xl border border-line bg-surface p-6 shadow-sm">
								{!codeSent ? (
									<button type="button" className={primaryButton} disabled={busy} onClick={() => void requestCode()}>
										{s("sign.requestCode")}
									</button>
								) : (
									<>
										<p className="text-sm">{s("sign.codeSent", { email: meta.signerEmail })}</p>
										<label className="block max-w-xs">
											<span className={labelClass}>{s("sign.enterCode")}</span>
											<input
												className={`${inputClass} text-center text-lg tracking-[0.4em]`}
												inputMode="numeric"
												autoComplete="one-time-code"
												maxLength={6}
												value={code}
												onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
											/>
										</label>
										<div className="flex flex-wrap gap-2">
											<button type="button" className={primaryButton} disabled={busy || code.length !== 6} onClick={() => void verifyCode()}>
												{s("sign.verifyCode")}
											</button>
											<button type="button" className={ghostButton} disabled={busy} onClick={() => void requestCode()}>
												{s("sign.requestCode")}
											</button>
										</div>
									</>
								)}
								{message && <p className="text-sm text-red-600">{message}</p>}
							</div>
						)}

						{meta.myTurn && meta.verified && (
							<SigningPanel
								locale={locale}
								signerName={meta.signerName}
								fields={meta.fields}
								documentUrl={`/api/sign/public/${encodeURIComponent(token)}/document`}
								authenticated={false}
								onSubmit={async (values) => {
									const data = await post(`/api/sign/public/${encodeURIComponent(token)}/sign`, { values });
									setDone(data.status === "completed" ? s("sign.allSignedDone") : s("sign.signedDone"));
								}}
								onDecline={async (reason) => {
									await post(`/api/sign/public/${encodeURIComponent(token)}/sign`, { action: "decline", reason });
									setDone(s("sign.declinedDone"));
								}}
							/>
						)}
					</>
				)}
			</div>
		</div>
 	);
}
