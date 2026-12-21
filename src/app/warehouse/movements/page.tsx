"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Badge } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { formatQtyMilli } from "@/lib/warehouse/core";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";

type Movement = {
	id: string; sku: string; itemName: string; unit: string;
	warehouseCode: string; locationCode: string; kind: string;
	qtyDeltaMilli: number; qtyAfterMilli: number; reason: string;
	userName: string; createdAt: number;
};

export default function WarehouseMovementsPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [rows, setRows] = useState<Movement[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const res = await authFetch("/api/warehouse/movements?limit=100", { cache: "no-store" });
			const data = (await res.json().catch(() => ({}))) as { movements?: Movement[]; error?: string };
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			setRows(data.movements ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load movements");
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	return (
		<WarehouseShell>
			<h1 className="text-xl font-semibold text-fg">{isCs ? "Deník pohybů" : "Movement Ledger"}</h1>
			{error ? <Alert variant="danger" className="mt-4">{error}</Alert> : null}
			{loading ? (
				<p className="mt-6 text-sm text-fg-muted">…</p>
			) : (
				<div className="mt-5 divide-y divide-line rounded-2xl border border-line bg-surface shadow-sm">
					{rows.length === 0 ? (
						<p className="p-6 text-sm text-fg-muted">{isCs ? "Zatím žádné pohyby." : "No movements yet."}</p>
					) : (
						rows.map((m) => (
							<div key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
								<div>
									<span className="font-mono text-xs text-fg-muted">{m.sku}</span>{" "}
									<span className="font-medium text-fg">{m.itemName}</span>{" "}
									<Badge variant="neutral">{m.kind}</Badge>
									<div className="text-xs text-fg-muted">
										{m.warehouseCode}{m.locationCode ? ` / ${m.locationCode}` : ""}
										{m.reason ? ` · ${m.reason}` : ""}
										{m.userName ? ` · ${m.userName}` : ""}
									</div>
								</div>
								<div className="text-right text-xs">
									<div className={`font-semibold ${m.qtyDeltaMilli >= 0 ? "text-emerald-600" : "text-red-600"}`}>
										{m.qtyDeltaMilli >= 0 ? "+" : ""}{formatQtyMilli(m.qtyDeltaMilli, m.unit)} {m.unit}
									</div>
									<div className="text-fg-muted">→ {formatQtyMilli(m.qtyAfterMilli, m.unit)} {m.unit}</div>
								</div>
							</div>
						))
					)}
				</div>
			)}
		</WarehouseShell>
	);
}
