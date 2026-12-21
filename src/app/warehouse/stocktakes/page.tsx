"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Badge } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";

type Stocktake = {
	id: string; warehouseCode: string; locationCode: string;
	status: string; note: string; createdAt: number;
	lines: { id: string; sku: string; itemName: string }[];
};

export default function WarehouseStocktakesPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [rows, setRows] = useState<Stocktake[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		try {
			const res = await authFetch("/api/warehouse/stocktakes", { cache: "no-store" });
			const data = (await res.json().catch(() => ({}))) as { stocktakes?: Stocktake[]; error?: string };
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			setRows(data.stocktakes ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load stocktakes");
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	return (
		<WarehouseShell>
			<h1 className="text-xl font-semibold text-fg">{isCs ? "Inventury" : "Stocktakes"}</h1>
			{error ? <Alert tone="danger" className="mt-4">{error}</Alert> : null}
			{loading ? (
				<p className="mt-6 text-sm text-fg-muted">…</p>
			) : (
				<div className="mt-5 divide-y divide-line rounded-2xl border border-line bg-surface shadow-sm">
					{rows.length === 0 ? (
						<p className="p-6 text-sm text-fg-muted">{isCs ? "Žádné inventury." : "No stocktakes yet."}</p>
					) : (
						rows.map((st) => (
							<div key={st.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
								<div>
									<div className="font-medium text-fg">
										{st.warehouseCode}{st.locationCode ? ` / ${st.locationCode}` : ""}
									</div>
									{st.note ? <div className="text-xs text-fg-muted">{st.note}</div> : null}
								</div>
								<div className="flex items-center gap-2">
									<Badge variant="default">{st.status}</Badge>
									<span className="text-xs text-fg-muted">{st.lines.length} {isCs ? "položek" : "lines"}</span>
								</div>
							</div>
						))
					)}
				</div>
			)}
		</WarehouseShell>
	);
}
