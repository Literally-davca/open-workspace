"use client";

/* OpenSign overview: requests sent by me + requests waiting for my signature. */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import type { SignStringKey } from "@/lib/sign/i18n";
import { NewSignRequest } from "./new-request";
import { ghostButton, primaryButton, useSignText } from "./sign-ui";

type SentRow = {
	id: string;
	title: string;
	status: string;
	mode: string;
	expiresAt: number;
	createdAt: number;
	signerCount: number;
	signedCount: number;
	signers: { name: string; email: string; status: string }[];
};
type ReceivedRow = {
	id: string;
	title: string;
	status: string;
	expiresAt: number;
	myStatus: string;
	myTurn: boolean;
	signerCount: number;
	signedCount: number;
};

const STATUS_STYLES: Record<string, string> = {
	pending: "bg-amber-100 text-amber-900",
	completed: "bg-green-100 text-green-900",
	declined: "bg-red-100 text-red-900",
	cancelled: "bg-surface-muted text-fg-muted",
	expired: "bg-surface-muted text-fg-muted",
};

export default function SignPage() {
	const { t, locale } = useLanguage();
	const s = useSignText(locale);
	const router = useRouter();
	const [sent, setSent] = useState<SentRow[]>([]);
	const [received, setReceived] = useState<ReceivedRow[]>([]);
	const [loading, setLoading] = useState(true);
	const [creating, setCreating] = useState(false);
	const [notice, setNotice] = useState("");

	const load = useCallback(async () => {
		try {
			const response = await authFetch("/api/sign");
			if (response.ok) {
				const data = (await response.json()) as { sent: SentRow[]; received: ReceivedRow[] };
				setSent(data.sent);
				setReceived(data.received);
			}
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const date = (ms: number) => new Date(ms).toLocaleDateString(locale);

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<AppHeader
				sticky
				className="lg:pr-[calc(var(--ep-right-rail-width)+0.5rem)] transition-[padding-right] duration-200 motion-reduce:transition-none"
				icon={WORKSPACE_APP_ICONS.sign}
				title={t("apps.sign")}
				href="/launch"
				search={<HeaderPaletteSearch placeholder={t("tasks.searchWorkspace")} />}
			/>
			<div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<p className="text-sm text-fg-muted">{s("sign.subtitle")}</p>
					{!creating && (
						<button type="button" className={primaryButton} onClick={() => setCreating(true)}>
							+ {s("sign.newRequest")}
						</button>
					)}
				</div>
				{notice && <p className="rounded-xl bg-amber-100 px-4 py-3 text-sm text-amber-900">{notice}</p>}
				{creating && (
					<NewSignRequest
						locale={locale}
						onCancel={() => setCreating(false)}
						onCreated={(requestId, mailFailed) => {
							if (mailFailed) setNotice(s("sign.mailFailed"));
							router.push(`/sign/${requestId}`);
						}}
					/>
				)}

				<section>
					<h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-fg-muted">{s("sign.received")}</h2>
					{loading ? (
						<p className="text-sm text-fg-muted">{s("sign.loading")}</p>
					) : received.length === 0 ? (
						<p className="text-sm text-fg-muted">{s("sign.emptyReceived")}</p>
					) : (
						<div className="space-y-2">
							{received.map((row) => (
								<Link
									key={row.id}
									href={`/sign/${row.id}`}
									className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm transition-colors hover:bg-surface-muted"
								>
									<span className="min-w-0 flex-1">
										<span className="block truncate font-medium">{row.title}</span>
										<span className="block text-xs text-fg-muted">
											{row.signedCount}/{row.signerCount} · {s("sign.expiresAt", { date: date(row.expiresAt) })}
											{row.myTurn && row.status === "pending" ? ` · ${s("sign.yourTurn")}` : ""}
										</span>
									</span>
									<span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLES[row.status] ?? ""}`}>
										{s(`sign.status.${row.status}` as SignStringKey)}
									</span>
								</Link>
							))}
						</div>
					)}
				</section>

				<section>
					<h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-fg-muted">{s("sign.sent")}</h2>
					{loading ? (
						<p className="text-sm text-fg-muted">{s("sign.loading")}</p>
					) : sent.length === 0 ? (
						<p className="text-sm text-fg-muted">{s("sign.emptySent")}</p>
					) : (
						<div className="space-y-2">
							{sent.map((row) => (
								<Link
									key={row.id}
									href={`/sign/${row.id}`}
									className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm transition-colors hover:bg-surface-muted"
								>
									<span className="min-w-0 flex-1">
										<span className="block truncate font-medium">{row.title}</span>
										<span className="block truncate text-xs text-fg-muted">
											{row.signers.map((signer) => signer.name).join(", ")} · {row.signedCount}/{row.signerCount} ·{" "}
											{s("sign.createdAt", { date: date(row.createdAt) })}
										</span>
									</span>
									<span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLES[row.status] ?? ""}`}>
										{s(`sign.status.${row.status}` as SignStringKey)}
									</span>
								</Link>
							))}
						</div>
					)}
				</section>
				<p className="text-xs text-fg-muted">{s("sign.legalNote")}</p>
				{creating && (
					<button type="button" className={ghostButton} onClick={() => setCreating(false)}>
						{s("sign.back")}
					</button>
				)}
			</div>
		</div>
	);
}
