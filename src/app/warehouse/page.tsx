"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Alert, Badge } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";

type AlertRow = {
	kind: string; sku: string; name: string; unit?: string;
	totalMilli?: number; minStockMilli?: number; batch?: string; expiryDate?: string; daysLeft?: number;
};

export default function WarehouseOverviewPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [alerts, setAlerts] = useState<AlertRow[]>([]);
	const [warehouseCount, setWarehouseCount] = useState(0);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const [whRes, alRes] = await Promise.all([
				authFetch("/api/warehouse/warehouses", { cache: "no-store" }),
				authFetch("/api/warehouse/alerts", { cache: "no-store" }),
			]);
			if (!whRes.ok) {
				const d = (await whRes.json().catch(() => ({}))) as { error?: string };
				throw new Error(d.error || `HTTP ${whRes.status}`);
			}
			const whData = (await whRes.json()) as { warehouses?: unknown[] };
			const alData = alRes.ok ? ((await alRes.json()) as { alerts?: AlertRow[] }) : { alerts: [] };
			setWarehouseCount(whData.warehouses?.length ?? 0);
			setAlerts(alData.alerts ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load overview");
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	return (
		<WarehouseShell>
			<h1 className="text-xl font-semibold text-fg">{isCs ? "Přehled skladu & Alerty" : "Warehouse Overview & Alerts"}</h1>
			<p className="mt-1 text-xs text-fg-muted">
				{isCs ? "Rychlý přehled nízkých stavů, expirací a vstup do jednotlivých sekcí." : "Low-stock and expiry alerts with direct navigation into stock, movements, transfers, and stocktakes."}
			</p>

			{error ? <Alert tone="danger" className="mt-4">{error}</Alert> : null}

			<div className="mt-5 grid gap-3 sm:grid-cols-3">
				<Link href="/warehouse/settings" className="rounded-2xl border border-line bg-surface p-4 shadow-sm hover:border-teal-500">
					<div className="text-xs text-fg-muted">{isCs ? "Sklady" : "Warehouses"}</div>
					<div className="mt-1 text-2xl font-semibold text-fg">{warehouseCount}</div>
				</Link>
				<Link href="/warehouse/stock" className="rounded-2xl border border-line bg-surface p-4 shadow-sm hover:border-teal-500">
					<div className="text-xs text-fg-muted">{isCs ? "Aktivní alerty" : "Active Alerts"}</div>
					<div className="mt-1 text-2xl font-semibold text-fg">{alerts.length}</div>
				</Link>
				<Link href="/warehouse/movements" className="rounded-2xl border border-line bg-surface p-4 shadow-sm hover:border-teal-500">
					<div className="text-xs text-fg-muted">{isCs ? "Deník pohybů" : "Movement Ledger"}</div>
					<div className="mt-1 text-sm font-semibold text-teal-600">{isCs ? "Otevřít pohyby →" : "Open ledger →"}</div>
				</Link>
			</div>

			<section className="mt-6 rounded-2xl border border-line bg-surface p-5 shadow-sm">
				<h2 className="text-sm font-semibold text-fg">{isCs ? "Upozornění" : "Alerts"}</h2>
				{loading ? (
					<p className="mt-3 text-sm text-fg-muted">…</p>
				) : alerts.length === 0 ? (
					<p className="mt-3 text-sm text-fg-muted">{isCs ? "Žádná upozornění — vše v pořádku." : "No active alerts — stock looks healthy."}</p>
				) : (
					<div className="mt-3 divide-y divide-line text-sm">
						{alerts.map((a, idx) => (
							<div key={`${a.kind}-${a.sku}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
								<div>
									<span className="font-mono text-xs text-fg-muted">{a.sku}</span>{" "}
									<span className="font-medium text-fg">{a.name}</span>
									{a.expiryDate ? <span className="ml-2 text-xs text-fg-muted">exp {a.expiryDate}</span> : null}
								</div>
								<Badge variant={a.kind === "expired" ? "warning" : "secondary"}>{a.kind}</Badge>
							</div>
						))}
					</div>
				)}
			</section>
		</WarehouseShell>
	);
}
