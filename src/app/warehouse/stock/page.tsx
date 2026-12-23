"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Input, Select } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { formatQtyMilli } from "@/lib/warehouse/core";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";
import { WarehousePager } from "@/components/warehouse/warehouse-ui";

const PAGE_SIZE = 100;

type Warehouse = { id: string; code: string; name: string };
type StockRow = {
	itemId: string; sku: string; itemName: string; unit: string;
	warehouseId: string; warehouseCode: string; locationCode: string;
	batch: string; expiryDate: string; qtyMilli: number;
};

export default function WarehouseStockPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
	const [warehouseId, setWarehouseId] = useState("");
	const [search, setSearch] = useState("");
	const [rows, setRows] = useState<StockRow[]>([]);
	const [loading, setLoading] = useState(true);
	const [offset, setOffset] = useState(0);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		authFetch("/api/warehouse/warehouses", { cache: "no-store" })
			.then((r) => (r.ok ? (r.json() as Promise<{ warehouses?: Warehouse[] }>) : null))
			.then((d) => {
				if (d?.warehouses) setWarehouses(d.warehouses);
			})
			.catch(() => {});
	}, []);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
			if (warehouseId) params.set("warehouseId", warehouseId);
			if (search.trim()) params.set("search", search.trim());
			const res = await authFetch(`/api/warehouse/stock?${params.toString()}`, { cache: "no-store" });
			const data = (await res.json().catch(() => ({}))) as { stock?: StockRow[]; error?: string };
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			setRows(data.stock ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load stock");
		} finally {
			setLoading(false);
		}
	}, [warehouseId, search, offset]);

	useEffect(() => {
		void load();
	}, [load]);

	return (
		<WarehouseShell>
			<h1 className="text-xl font-semibold text-fg">{isCs ? "Stav skladu" : "Stock Balances"}</h1>
			<div className="mt-4 flex flex-wrap items-center gap-2">
				<Input
					value={search}
					onChange={(e) => { setSearch(e.target.value); setOffset(0); }}
					placeholder={isCs ? "Hledat SKU, název nebo šarži…" : "Search SKU, name, or batch…"}
					className="w-64"
				/>
				<Select value={warehouseId} onChange={(e) => { setWarehouseId(e.target.value); setOffset(0); }} aria-label="Warehouse">
					<option value="">{isCs ? "Všechny sklady" : "All warehouses"}</option>
					{warehouses.map((w) => (
						<option key={w.id} value={w.id}>{w.code} — {w.name}</option>
					))}
				</Select>
			</div>

			{error ? <Alert tone="danger" className="mt-4">{error}</Alert> : null}

			{loading ? (
				<p className="mt-6 text-sm text-fg-muted">…</p>
			) : (
				<div className="mt-5 divide-y divide-line rounded-2xl border border-line bg-surface shadow-sm">
					{rows.length === 0 ? (
						<p className="p-6 text-sm text-fg-muted">{isCs ? "Žádné skladové zásoby." : "No stock rows."}</p>
					) : (
						rows.map((r, idx) => (
							<div key={`${r.itemId}-${r.warehouseId}-${r.locationCode}-${r.batch}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
								<div>
									<span className="font-mono text-xs text-fg-muted">{r.sku}</span>{" "}
									<span className="font-medium text-fg">{r.itemName}</span>
									<div className="text-xs text-fg-muted">
										{r.warehouseCode}{r.locationCode ? ` / ${r.locationCode}` : ""}
										{r.batch ? ` · ${r.batch}` : ""}
										{r.expiryDate ? ` · exp ${r.expiryDate}` : ""}
									</div>
								</div>
								<div className="font-semibold text-fg">
									{formatQtyMilli(r.qtyMilli)} {r.unit}
								</div>
							</div>
						))
					)}
				</div>
			)}
			<WarehousePager offset={offset} pageSize={PAGE_SIZE} count={rows.length} isCs={isCs} onOffset={setOffset} />
		</WarehouseShell>
	);
}
