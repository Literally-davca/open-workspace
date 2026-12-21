"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Badge, Button, Input } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { barcodeSvgPath, formatPriceCents, formatQtyMilli, itemBarcode } from "@/lib/warehouse/core";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";

type Item = {
	id: string; sku: string; name: string; ean: string | null; barcode: string;
	unit: string; minStockMilli: number; priceCents: number | null; currency: string;
	externalRef: string; archived: boolean; totalMilli: number;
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
	const [search, setSearch] = useState("");
	const [items, setItems] = useState<Item[]>([]);
	const [labelItem, setLabelItem] = useState<Item | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const params = new URLSearchParams({ limit: "200" });
			if (search.trim()) params.set("search", search.trim());
			const res = await authFetch(`/api/warehouse/items?${params.toString()}`, { cache: "no-store" });
			const data = (await res.json().catch(() => ({}))) as { items?: Item[]; error?: string };
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			setItems(data.items ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load items");
		} finally {
			setLoading(false);
		}
	}, [search]);

	useEffect(() => {
		void load();
	}, [load]);

	return (
		<WarehouseShell>
			<h1 className="text-xl font-semibold text-fg">{isCs ? "Katalog položek & Čárové kódy" : "Items & Barcode Labels"}</h1>
			<div className="mt-4">
				<Input
					value={search}
					onChange={(e) => setSearch(e.target.value)}
					placeholder={isCs ? "Hledat SKU, EAN nebo název…" : "Search SKU, EAN, or name…"}
					className="w-72"
				/>
			</div>

			{error ? <Alert variant="danger" className="mt-4">{error}</Alert> : null}

			{labelItem ? (
				<div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line bg-surface p-4 shadow-sm">
					<BarcodeLabel item={labelItem} />
					<div className="flex gap-2">
						<Button size="sm" onClick={() => window.print()}>{isCs ? "Tisknout štítek" : "Print label"}</Button>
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
										{item.priceCents !== null ? <span>{formatPriceCents(item.priceCents, item.currency)}</span> : null}
										{item.externalRef ? <Badge variant="neutral">{item.externalRef}</Badge> : null}
									</div>
								</div>
								<div className="flex items-center gap-3">
									<span className="text-xs font-semibold text-fg">
										{formatQtyMilli(item.totalMilli, item.unit)} {item.unit}
									</span>
									<Button variant="ghost" size="sm" onClick={() => setLabelItem(item)}>
										{isCs ? "Štítek" : "Label"}
									</Button>
								</div>
							</div>
						))
					)}
				</div>
			)}
		</WarehouseShell>
	);
}
