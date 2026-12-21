"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Alert, Badge } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import type { Activity, Ticket } from "@/lib/crm/core";
import { crmText } from "@/lib/crm/i18n";
import { CrmShell } from "@/components/crm/crm-shell";

type Overview = {
	counts: Record<string, number>;
	pipeline: { stage: string; currency: string; count: number; totalMinor: number }[];
	openTickets: { priority: string; count: number }[];
	recentActivities: Activity[];
	dueTickets: Ticket[];
};

export default function CrmOverviewPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [overview, setOverview] = useState<Overview | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const res = await authFetch("/api/crm/overview", { cache: "no-store" });
			const data = (await res.json().catch(() => ({}))) as Overview & { error?: string };
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			setOverview(data);
		} catch (err) {
			setError(err instanceof Error ? err.message : crmText(locale, "crm.loadFailed"));
		} finally {
			setLoading(false);
		}
	}, [locale]);

	useEffect(() => {
		void load();
	}, [load]);

	const cards = [
		{ key: "companies", href: "/crm/companies", label: isCs ? "Firmy" : "Companies" },
		{ key: "contacts", href: "/crm/contacts", label: isCs ? "Kontakty" : "Contacts" },
		{ key: "deals", href: "/crm/deals", label: isCs ? "Obchody" : "Deals" },
		{ key: "tickets", href: "/crm/tickets", label: isCs ? "Tickety" : "Tickets" },
	];

	return (
		<CrmShell>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h1 className="text-xl font-semibold text-fg">{isCs ? "Přehled OpenCRM" : "OpenCRM Overview"}</h1>
					<p className="text-xs text-fg-muted">
						{isCs ? "Klíčové metriky obchodu, ticketů a posledních aktivit." : "Key metrics across deals, support tickets, and recent activities."}
					</p>
				</div>
			</div>

			{error ? <Alert variant="danger" className="mt-4">{error}</Alert> : null}

			{loading ? (
				<p className="mt-6 text-sm text-fg-muted">…</p>
			) : overview ? (
				<>
					<div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
						{cards.map((c) => (
							<Link
								key={c.key}
								href={c.href}
								className="rounded-2xl border border-line bg-surface p-4 shadow-sm transition hover:border-teal-500"
							>
								<div className="text-xs font-medium text-fg-muted">{c.label}</div>
								<div className="mt-1 text-2xl font-semibold text-fg">{overview.counts[c.key] ?? 0}</div>
							</Link>
						))}
					</div>

					<div className="mt-6 grid gap-4 lg:grid-cols-2">
						<section className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
							<div className="flex items-center justify-between">
								<h2 className="text-sm font-semibold text-fg">{isCs ? "Obchodní pipeline" : "Deal Pipeline"}</h2>
								<Link href="/crm/deals" className="text-xs font-medium text-teal-600 hover:underline">
									{isCs ? "Otevřít Kanban →" : "Open Kanban →"}
								</Link>
							</div>
							{overview.pipeline.length === 0 ? (
								<p className="mt-3 text-xs text-fg-muted">{isCs ? "Zatím žádné obchody." : "No deals yet."}</p>
							) : (
								<ul className="mt-3 divide-y divide-line text-sm">
									{overview.pipeline.map((row) => (
										<li key={`${row.stage}-${row.currency}`} className="flex items-center justify-between py-2">
											<span className="font-medium capitalize text-fg">{row.stage}</span>
											<span className="text-xs text-fg-muted">
												{row.count} · {(row.totalMinor / 100).toLocaleString(locale)} {row.currency}
											</span>
										</li>
									))}
								</ul>
							)}
						</section>

						<section className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
							<div className="flex items-center justify-between">
								<h2 className="text-sm font-semibold text-fg">{isCs ? "Otevřené tickety" : "Open Tickets"}</h2>
								<Link href="/crm/tickets" className="text-xs font-medium text-teal-600 hover:underline">
									{isCs ? "Všechny tickety →" : "All tickets →"}
								</Link>
							</div>
							{overview.openTickets.length === 0 ? (
								<p className="mt-3 text-xs text-fg-muted">{isCs ? "Žádné otevřené tickety." : "No open tickets."}</p>
							) : (
								<div className="mt-3 flex flex-wrap gap-2">
									{overview.openTickets.map((row) => (
										<Badge key={row.priority} variant="neutral">
											{row.priority}: {row.count}
										</Badge>
									))}
								</div>
							)}
						</section>
					</div>
				</>
			) : null}
		</CrmShell>
	);
}
