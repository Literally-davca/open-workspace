"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Badge, Button, Checkbox, Input } from "@/design-system";
import { showUndoToast } from "@/components/undo-toast";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { barcodeSvgPath, formatPriceCents, formatQtyMilli, itemBarcode } from "@/lib/warehouse/core";
import { warehouseText, type WarehouseStringKey } from "@/lib/warehouse/i18n";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";
import { WarehouseItemForm } from "@/components/warehouse/item-form";
import { canManageUi, useWarehouseMeta, WarehousePager } from "@/components/warehouse/warehouse-ui";

const PAGE_SIZE = 50;

type Item = {
	id: string; sku: string; name: string; description: string; ean: string | null; barcode: string;
	unit: string; minStockMilli: number; priceCents: number | null; currency: string;
	trackBatch: boolean; externalRef: string; archived: boolean; totalMilli: number;
};

function BarcodeLabel({ item }: { item: Item }) {
	const bc = itemBarcode(item);
	if (!bc) return null;
	const { path, width } = barcodeSvgPath(bc.runs, 2, 56);
	return (
		<figure className="inline-block rounded-xl border border-line bg-white p-3 text-center text-black">
			<svg viewBox={`0 0 ${width} 56`} width={Math.min(width, 280)} height={56} role="img" aria-label={bc.text}>
				<rect width={width} height={56} fill="#fff" />
				<path d={path} fill="#000" />
			</svg>
			<figcaption className="mt-1 font-mono text-xs tracking-widest">{bc.text}</figcaption>
			<div className="text-[11px]">{item.sku} · {item.name}</div>
		</figure>
	);
}

export default function WarehouseItemsPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const t = useCallback(
		(key: WarehouseStringKey, vars?: Record<string, string | number>) => warehouseText(locale, key, vars),
		[locale],
	);
	const { access } = useWarehouseMeta();
	const [search, setSearch] = useState("");
	const [showArchived, setShowArchived] = useState(false);
	const [offset, setOffset] = useState(0);
	const [items, setItems] = useState<Item[]>([]);
	const [formItem, setFormItem] = useState<Item | null | undefined>(undefined);
	const [labelItem, setLabelItem] = useState<Item | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
			if (search.trim()) params.set("search", search.trim());
			if (showArchived) params.set("archived", "1");
			const res = await authFetch(`/api/warehouse/items?${params.toString()}`, { cache: "no-store" });
			const data = (await res.json().catch(() => ({}))) as { items?: Item[]; error?: string };
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			setItems(data.items ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load items");
		} finally {
			setLoading(false);
		}
	}, [search, showArchived, offset]);

	useEffect(() => {
		void load();
	}, [load]);

	async function deleteOrArchiveItem(item: Item) {
		if (!window.confirm(t("warehouse.confirmDelete", { name: item.sku }))) return;
		const res = await authFetch(`/api/warehouse/items/${item.id}`, { method: "DELETE" });
		if (!res.ok) return;
		const data = (await res.json().catch(() => ({}))) as { archived?: boolean };
		if (data.archived) {
			showUndoToast(t("warehouse.archivedDone"), t("warehouse.undo"), () => {
				void authFetch(`/api/warehouse/items/${item.id}`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ archived: false }),
				}).then(() => load());
			});
		}
		await load();
	}

	async function restoreItem(item: Item) {
		await authFetch(`/api/warehouse/items/${item.id}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ archived: false }),
		});
		await load();
	}

	return (
		<WarehouseShell>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="text-xl font-semibold text-fg">{isCs ? "Katalog položek & Čárové kódy" : "Items & Barcode Labels"}</h1>
				{canManageUi(access) ? (
					<Button onClick={() => setFormItem(null)}>{isCs ? "Nová položka" : "New item"}</Button>
				) : null}
			</div>
			{formItem !== undefined ? (
				<WarehouseItemForm item={formItem} isCs={isCs}
					onClose={() => setFormItem(undefined)} onSaved={() => void load()} />
			) : null}
			<div className="mt-4 flex flex-wrap items-center gap-3">
				<Input
					value={search}
					onChange={(e) => { setSearch(e.target.value); setOffset(0); }}
					placeholder={isCs ? "Hledat SKU, EAN nebo název…" : "Search SKU, EAN, or name…"}
					className="w-72"
				/>
				<label className="flex items-center gap-2 text-sm text-fg">
					<Checkbox checked={showArchived}
						onChange={(event) => { setShowArchived(event.target.checked); setOffset(0); }} />
					{isCs ? "Zobrazit archivované" : "Show archived"}
				</label>
			</div>

			{error ? <Alert tone="danger" className="mt-4">{error}</Alert> : null}

			{labelItem ? (
				<div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line bg-surface p-4 shadow-sm">
					<BarcodeLabel item={labelItem} />
					<div className="flex gap-2">
						<Button size="sm" onClick={() => window.print()}>{isCs ? "Tisknout štítek" : "Print label"}</Button>
						<Button
							variant="ghost"
							size="sm"
							onClick={async () => {
								const token = localStorage.getItem("ep-warehouse-bridge-token") || "";
								const port = localStorage.getItem("ep-warehouse-bridge-port") || "47291";
								if (!token) {
									const entered = window.prompt(isCs ? "Zadejte párovací token z Open Workspace Desktop (Nastavení → Komponenty):" : "Enter pairing token from Open Workspace Desktop (Settings → Components):");
									if (!entered?.trim()) return;
									localStorage.setItem("ep-warehouse-bridge-token", entered.trim());
								}
								const activeToken = localStorage.getItem("ep-warehouse-bridge-token") || "";
								const zpl = `^XA^FO40,30^A0N,32,32^FD${labelItem.name.slice(0, 32)}^FS^FO40,75^BY2^BCN,70,Y,N,N^FD${labelItem.ean || labelItem.sku}^FS^XZ`;
								try {
									const res = await fetch(`http://127.0.0.1:${port}/print/zpl`, {
										method: "POST",
										headers: { Authorization: `Bearer ${activeToken}`, "Content-Type": "text/plain" },
										body: zpl,
									});
									if (!res.ok) throw new Error(`HTTP ${res.status}`);
								} catch {
									window.print();
								}
							}}
						>
							{isCs ? "Tisk (Desktop Bridge / ZPL)" : "Print (Desktop Bridge / ZPL)"}
						</Button>
						<Button variant="ghost" size="sm" onClick={() => setLabelItem(null)}>{isCs ? "Zavřít" : "Close"}</Button>
					</div>
				</div>
			) : null}

			{loading ? (
				<p className="mt-6 text-sm text-fg-muted">…</p>
			) : (
				<div className="mt-5 divide-y divide-line rounded-2xl border border-line bg-surface shadow-sm">
					{items.length === 0 ? (
						<p className="p-6 text-sm text-fg-muted">{isCs ? "Žádné položky." : "No items found."}</p>
					) : (
						items.map((item) => (
							<div key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
								<div>
									<span className="font-mono text-xs text-fg-muted">{item.sku}</span>{" "}
									<span className="font-medium text-fg">{item.name}</span>
									<div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
										{item.ean ? <span>EAN: {item.ean}</span> : null}
										{item.priceCents !== null ? <span>{formatPriceCents(item.priceCents)} {item.currency}</span> : null}
										{item.externalRef ? <Badge variant="secondary">{item.externalRef}</Badge> : null}
									</div>
								</div>
								<div className="flex items-center gap-3">
									<span className="text-xs font-semibold text-fg">
										{formatQtyMilli(item.totalMilli)} {item.unit}
									</span>
									<Button variant="ghost" size="sm" onClick={() => setLabelItem(item)}>
										{isCs ? "Štítek" : "Label"}
									</Button>
									{canManageUi(access) ? (
										<Button variant="ghost" size="sm" onClick={() => setFormItem(item)}>
											{isCs ? "Upravit" : "Edit"}
										</Button>
									) : null}
									{item.archived ? (
										<Button variant="ghost" size="sm" onClick={() => void restoreItem(item)}>
											{t("warehouse.restore")}
										</Button>
									) : (
										<Button variant="ghost" size="sm" onClick={() => void deleteOrArchiveItem(item)}>
											{isCs ? "Smazat" : "Delete"}
										</Button>
									)}
								</div>
							</div>
						))
					)}
				</div>
			)}
			<WarehousePager offset={offset} pageSize={PAGE_SIZE} count={items.length} isCs={isCs} onOffset={setOffset} />
		</WarehouseShell>
	);
}
