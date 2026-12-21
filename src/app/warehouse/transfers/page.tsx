"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Badge } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";

type Transfer = {
	id: string; fromWarehouseCode: string; toWarehouseCode: string;
	status: string; note: string; createdAt: number;
	lines: { id: string; sku: string; itemName: string; unit: string; qtyMilli: number }[];
};

export default function WarehouseTransfersPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [transfers, setTransfers] = useState<Transfer[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		try {
			const res = await authFetch("/api/warehouse/transfers", { cache: "no-store" });
			const data = (await res.json().catch(() => ({}))) as { transfers?: Transfer[]; error?: string };
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			setTransfers(data.transfers ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load transfers");
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	return (
		<WarehouseShell>
			<h1 className="text-xl font-semibold text-fg">{isCs ? "Převodky mezi sklady" : "Warehouse Transfers"}</h1>
			{error ? <Alert variant="danger" className="mt-4">{error}</Alert> : null}
			{loading ? (
				<p className="mt-6 text-sm text-fg-muted">…</p>
			) : (
				<div className="mt-5 divide-y divide-line rounded-2xl border border-line bg-surface shadow-sm">
					{transfers.length === 0 ? (
						<p className="p-6 text-sm text-fg-muted">{isCs ? "Žádné převodky." : "No transfers yet."}</p>
					) : (
						transfers.map((tr) => (
							<div key={tr.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
								<div>
									<div className="font-medium text-fg">
										{tr.fromWarehouseCode} → {tr.toWarehouseCode}
									</div>
									{tr.note ? <div className="text-xs text-fg-muted">{tr.note}</div> : null}
								</div>
								<div className="flex items-center gap-2">
									<Badge variant="info">{tr.status}</Badge>
									<span className="text-xs text-fg-muted">{tr.lines.length} {isCs ? "položek" : "lines"}</span>
								</div>
							</div>
						))
					)}
				</div>
			)}
		</WarehouseShell>
	);
}
