"use client";

/*
 * Signature request detail: signer progress, owner actions (remind / new
 * link / revoke / cancel), the audit trail, signed outputs in Drive, and —
 * for an internal signer whose turn it is — the signing panel.
 */

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { confirmDestructive } from "@/design-system";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import type { SignStringKey } from "@/lib/sign/i18n";
import { SigningPanel, ghostButton, primaryButton, useSignText, type SignFieldDto } from "../sign-ui";

type Detail = {
	request: {
		id: string;
		title: string;
		message: string;
		mode: string;
		status: string;
		sourceName: string;
		sourceSha256: string;
		signedDriveItemId: string | null;
		certificateDriveItemId: string | null;
		signedSha256: string | null;
		expiresAt: number;
		createdAt: number;
		completedAt: number | null;
	};
	role: "owner" | "signer";
	mySignerId: string | null;
	signers: {
		id: string;
		name: string;
		email: string;
		internal: boolean;
		status: string;
		active: boolean;
		signedAt: number | null;
		declineReason: string | null;
		linkRevoked: boolean;
	}[];
	fields: SignFieldDto[];
	events: { seq: number; kind: string; actor: string; detail: string; hash: string; createdAt: number }[];
};

export default function SignDetailPage() {
	const { t, locale } = useLanguage();
	const s = useSignText(locale);
	const params = useParams<{ id: string }>();
	const id = params?.id ?? "";
	const [detail, setDetail] = useState<Detail | null>(null);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [done, setDone] = useState("");

	const load = useCallback(async () => {
		const response = await authFetch(`/api/sign/${encodeURIComponent(id)}`);
		if (!response.ok) {
			setError(s("sign.linkInvalid"));
			return;
		}
		setDetail((await response.json()) as Detail);
	}, [id, s]);

	useEffect(() => {
		void load();
	}, [load]);

	const action = async (body: Record<string, unknown>) => {
		setNotice("");
		const response = await authFetch(`/api/sign/${encodeURIComponent(id)}/actions`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		const data = (await response.json().catch(() => ({}))) as { error?: string; sent?: boolean; link?: string | null };
		if (!response.ok) {
			setNotice(data.error || s("sign.error"));
			return data;
		}
		if (body.action === "remind") setNotice(data.sent ? s("sign.reminded") : s("sign.mailFailed"));
		if (body.action === "revoke-link") setNotice(s("sign.linkRevoked"));
		if (body.action === "cancel") setNotice(s("sign.cancelled"));
		if (data.link) {
			await navigator.clipboard?.writeText(data.link).catch(() => undefined);
			setNotice(`${s("sign.linkCopied")} ${data.link}`);
		}
		await load();
		return data;
	};

	const dateTime = (ms: number) => new Date(ms).toLocaleString(locale);
	const me = detail?.signers.find((signer) => signer.id === detail.mySignerId) ?? null;
	const canSign = !!detail && detail.request.status === "pending" && me?.status === "pending" && me.active;

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<AppHeader
				sticky
				className="lg:pr-[calc(var(--ep-right-rail-width)+0.5rem)] transition-[padding-right] duration-200 motion-reduce:transition-none"
				icon={WORKSPACE_APP_ICONS.sign}
				title={t("apps.sign")}
				href="/sign"
				search={<HeaderPaletteSearch placeholder={t("tasks.searchWorkspace")} />}
			/>
			<div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
				{error && <p className="text-sm text-red-600">{error}</p>}
				{!detail && !error && <p className="text-sm text-fg-muted">{s("sign.loading")}</p>}
				{detail && (
					<>
						<div>
							<h1 className="text-xl font-semibold">{detail.request.title}</h1>
							<p className="mt-1 text-sm text-fg-muted">
								{s(`sign.status.${detail.request.status}` as SignStringKey)} · {detail.request.sourceName} ·{" "}
								{s("sign.createdAt", { date: dateTime(detail.request.createdAt) })} ·{" "}
								{s("sign.expiresAt", { date: dateTime(detail.request.expiresAt) })}
							</p>
							{detail.request.message && <p className="mt-2 whitespace-pre-wrap text-sm">{detail.request.message}</p>}
							<p className="mt-1 break-all text-xs text-fg-muted">SHA-256: {detail.request.sourceSha256}</p>
							{detail.request.signedSha256 && (
								<p className="break-all text-xs text-fg-muted">
									{s("sign.signedDocument")} SHA-256: {detail.request.signedSha256}
								</p>
							)}
						</div>
						{notice && <p className="break-all rounded-xl bg-surface-muted px-4 py-3 text-sm">{notice}</p>}
						{done && <p className="rounded-xl bg-green-100 px-4 py-3 text-sm text-green-900">{done}</p>}

						{detail.request.status === "completed" && (
							<div className="flex flex-wrap gap-2">
								{detail.request.signedDriveItemId && (
									<a
										className={primaryButton}
										href={`/api/drive/items/${encodeURIComponent(detail.request.signedDriveItemId)}/content?download=1`}
									>
										{s("sign.downloadSigned")}
									</a>
								)}
								{detail.request.certificateDriveItemId && (
									<a
										className={ghostButton}
										href={`/api/drive/items/${encodeURIComponent(detail.request.certificateDriveItemId)}/content?download=1`}
									>
										{s("sign.certificate")}
									</a>
								)}
								<Link className={ghostButton} href="/drive">
									{s("sign.openInDrive")}
								</Link>
							</div>
						)}

						<section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
							<h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-fg-muted">{s("sign.detailSigners")}</h2>
							<div className="space-y-3">
								{detail.signers.map((signer, index) => (
									<div key={signer.id} className="flex flex-wrap items-center gap-2">
										<span className="min-w-0 flex-1">
											<span className="block truncate font-medium">
												{index + 1}. {signer.name}
											</span>
											<span className="block truncate text-xs text-fg-muted">
												{signer.email} · {signer.internal ? s("sign.internalSigner") : s("sign.externalSigner")}
												{signer.signedAt ? ` · ${s("sign.signedAt", { date: dateTime(signer.signedAt) })}` : ""}
												{signer.declineReason ? ` · ${s("sign.declineReason", { reason: signer.declineReason })}` : ""}
											</span>
										</span>
										<span className="rounded-full bg-surface-muted px-2.5 py-1 text-xs font-semibold">
											{signer.status === "pending" && !signer.active && detail.request.status === "pending"
												? s("sign.signerStatus.waitingTurn")
												: s(`sign.signerStatus.${signer.status}` as SignStringKey)}
										</span>
										{detail.role === "owner" && detail.request.status === "pending" && signer.status === "pending" && signer.active && (
											<>
												<button type="button" className={ghostButton} onClick={() => void action({ action: "remind", signerId: signer.id })}>
													{s("sign.remind")}
												</button>
												{!signer.internal && (
													<>
														<button type="button" className={ghostButton} onClick={() => void action({ action: "resend-link", signerId: signer.id })}>
															{s("sign.resendLink")}
														</button>
														{!signer.linkRevoked && (
															<button type="button" className={ghostButton} onClick={() => void action({ action: "revoke-link", signerId: signer.id })}>
																{s("sign.revokeLink")}
															</button>
														)}
													</>
												)}
											</>
										)}
									</div>
								))}
							</div>
							{detail.role === "owner" && detail.request.status === "pending" && (
								<button
									type="button"
									className={`${ghostButton} mt-4 text-red-700`}
									onClick={() =>
										void confirmDestructive({ title: s("sign.cancelRequest"), message: s("sign.cancelConfirm") }).then((ok) => {
											if (ok) void action({ action: "cancel" });
										})
									}
								>
									{s("sign.cancelRequest")}
								</button>
							)}
						</section>

						{canSign && me && (
							<section>
								<h2 className="mb-3 text-base font-semibold">{s("sign.signNow")}</h2>
								<SigningPanel
									locale={locale}
									signerName={me.name}
									fields={detail.fields.filter((field) => field.signerId === me.id)}
									documentUrl={`/api/sign/${encodeURIComponent(id)}/document`}
									authenticated
									onSubmit={async (values) => {
										const response = await authFetch(`/api/sign/${encodeURIComponent(id)}/sign`, {
											method: "POST",
											headers: { "Content-Type": "application/json" },
											body: JSON.stringify({ values }),
										});
										const data = (await response.json().catch(() => ({}))) as { error?: string; status?: string };
										if (!response.ok) throw new Error(data.error || s("sign.error"));
										setDone(data.status === "completed" ? s("sign.allSignedDone") : s("sign.signedDone"));
										await load();
									}}
									onDecline={async (reason) => {
										const response = await authFetch(`/api/sign/${encodeURIComponent(id)}/sign`, {
											method: "POST",
											headers: { "Content-Type": "application/json" },
											body: JSON.stringify({ action: "decline", reason }),
										});
										const data = (await response.json().catch(() => ({}))) as { error?: string };
										if (!response.ok) throw new Error(data.error || s("sign.error"));
										setDone(s("sign.declinedDone"));
										await load();
									}}
								/>
							</section>
						)}
						{detail.request.status === "pending" && me?.status === "pending" && !me.active && (
							<p className="text-sm text-fg-muted">{s("sign.notYourTurn")}</p>
						)}

						{detail.role === "owner" && detail.events.length > 0 && (
							<section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
								<h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-fg-muted">{s("sign.detailEvents")}</h2>
								<ol className="space-y-1.5 text-sm">
									{detail.events.map((event) => (
										<li key={event.seq} className="flex flex-wrap gap-x-2">
											<span className="text-fg-muted">{dateTime(event.createdAt)}</span>
											<span className="font-medium">{event.kind}</span>
											<span>{event.actor}</span>
											{event.detail && <span className="text-fg-muted">{event.detail}</span>}
											<span className="break-all text-xs text-fg-muted">#{event.seq} {event.hash.slice(0, 12)}…</span>
										</li>
									))}
								</ol>
							</section>
						)}
					</>
				)}
			</div>
		</div>
	);
}
