"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Alert, Badge, Button, Input, Select } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { formatQtyMilli, MANUAL_MOVEMENT_KINDS, MOVEMENT_KINDS } from "@/lib/warehouse/core";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";
import {
	canWriteStockUi, FieldLabel, jsonInit, useItemOptions, useWarehouseMeta,
	warehouseApi, WarehousePager,
} from "@/components/warehouse/warehouse-ui";

type Movement = {
	id: string; sku: string; itemName: string; unit: string;
	warehouseCode: string; locationCode: string; kind: string;
	qtyDeltaMilli: number; qtyAfterMilli: number; reason: string;
	userName: string; createdAt: number;
};

const PAGE_SIZE = 50;
const KIND_LABEL: Record<string, [string, string]> = {
	receipt: ["Příjem", "Receipt"], issue: ["Výdej", "Issue"], correction: ["Korekce", "Correction"],
	transfer_out: ["Převod ven", "Transfer out"], transfer_in: ["Převod dovnitř", "Transfer in"],
	stocktake: ["Inventura", "Stocktake"],
};

export default function WarehouseMovementsPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const { warehouses, locations, access } = useWarehouseMeta();
	const [rows, setRows] = useState<Movement[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [offset, setOffset] = useState(0);
	const [kindFilter, setKindFilter] = useState("");
	const [search, setSearch] = useState("");
	const [creating, setCreating] = useState(false);
	const [saving, setSaving] = useState(false);
	const [itemSearch, setItemSearch] = useState("");
	const itemOptions = useItemOptions(itemSearch);
	const [form, setForm] = useState({
		itemId: "", warehouseId: "", locationId: "", kind: "receipt",
		qty: "", batch: "", expiryDate: "", reason: "",
	});

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
			if (kindFilter) params.set("kind", kindFilter);
			if (search.trim()) params.set("search", search.trim());
			const data = await warehouseApi<{ movements: Movement[] }>(`/api/warehouse/movements?${params.toString()}`);
			setRows(data.movements ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load movements");
		} finally {
			setLoading(false);
		}
	}, [offset, kindFilter, search]);

	useEffect(() => { void load(); }, [load]);

	async function record() {
		setSaving(true);
		try {
			await warehouseApi("/api/warehouse/movements", jsonInit("POST", {
				itemId: form.itemId, warehouseId: form.warehouseId, locationId: form.locationId || undefined,
				kind: form.kind, qty: form.qty, batch: form.batch || undefined,
				expiryDate: form.expiryDate || undefined, reason: form.reason || undefined,
			}));
			toast.success(isCs ? "Pohyb zapsán" : "Movement recorded");
			setCreating(false);
			setForm({ ...form, qty: "", batch: "", expiryDate: "", reason: "" });
			setOffset(0);
			await load();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		} finally {
			setSaving(false);
		}
	}

	const formLocations = locations.filter((l) => l.warehouseId === form.warehouseId);

	return (
		<WarehouseShell>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="text-xl font-semibold text-fg">{isCs ? "Deník pohybů" : "Movement Ledger"}</h1>
				{canWriteStockUi(access) ? (
					<Button onClick={() => setCreating((v) => !v)}>
						{creating ? (isCs ? "Zavřít" : "Cancel") : (isCs ? "Nový pohyb" : "Record movement")}
					</Button>
				) : null}
			</div>

			{creating ? (
				<section className="mt-4 rounded-2xl border border-line bg-surface p-4 shadow-sm">
					<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
						<FieldLabel label={isCs ? "Hledat položku" : "Search item"}>
							<Input value={itemSearch} onChange={(e) => setItemSearch(e.target.value)} placeholder="SKU / EAN" />
						</FieldLabel>
						<FieldLabel label={isCs ? "Položka" : "Item"}>
							<Select value={form.itemId} onChange={(e) => setForm({ ...form, itemId: e.target.value })} aria-label="Item">
								<option value="">{isCs ? "Vyberte položku…" : "Choose item…"}</option>
								{itemOptions.map((item) => (
									<option key={item.id} value={item.id}>{item.sku} — {item.name} ({item.unit})</option>
								))}
							</Select>
						</FieldLabel>
						<FieldLabel label={isCs ? "Druh pohybu" : "Kind"}>
							<Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} aria-label="Kind">
								{MANUAL_MOVEMENT_KINDS.map((kind) => (
									<option key={kind} value={kind}>{isCs ? KIND_LABEL[kind][0] : KIND_LABEL[kind][1]}</option>
								))}
							</Select>
						</FieldLabel>
						<FieldLabel label={isCs ? "Sklad" : "Warehouse"}>
							<Select value={form.warehouseId}
								onChange={(e) => setForm({ ...form, warehouseId: e.target.value, locationId: "" })} aria-label="Warehouse">
								<option value="">{isCs ? "Vyberte sklad…" : "Choose warehouse…"}</option>
								{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
							</Select>
						</FieldLabel>
						<FieldLabel label={isCs ? "Lokace" : "Location"}>
							<Select value={form.locationId} onChange={(e) => setForm({ ...form, locationId: e.target.value })} aria-label="Location">
								<option value="">{isCs ? "Bez lokace" : "No location"}</option>
								{formLocations.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
							</Select>
						</FieldLabel>
						<FieldLabel label={isCs ? "Množství" : "Quantity"}>
							<Input value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })}
								placeholder={form.kind === "correction" ? "-2 / 2" : "10"} inputMode="decimal" />
						</FieldLabel>
						<FieldLabel label={isCs ? "Šarže" : "Batch"}>
							<Input value={form.batch} onChange={(e) => setForm({ ...form, batch: e.target.value })} />
						</FieldLabel>
						<FieldLabel label={isCs ? "Expirace" : "Expiry"}>
							<Input type="date" value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} />
						</FieldLabel>
						<FieldLabel label={isCs ? "Důvod" : "Reason"}>
							<Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })}
								placeholder={form.kind === "correction" ? (isCs ? "Povinný u korekce" : "Required for corrections") : ""} />
						</FieldLabel>
					</div>
					<Button className="mt-4" disabled={saving || !form.itemId || !form.warehouseId || !form.qty.trim()}
						onClick={() => void record()}>
						{isCs ? "Zapsat pohyb" : "Record movement"}
					</Button>
				</section>
			) : null}

			<div className="mt-4 flex flex-wrap items-center gap-2">
				<Input value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }}
					placeholder={isCs ? "Hledat SKU, název, důvod, šarži…" : "Search SKU, name, reason, batch…"} className="w-72" />
				<Select value={kindFilter} onChange={(e) => { setKindFilter(e.target.value); setOffset(0); }} aria-label="Kind filter">
					<option value="">{isCs ? "Všechny druhy" : "All kinds"}</option>
					{MOVEMENT_KINDS.map((kind) => (
						<option key={kind} value={kind}>{isCs ? KIND_LABEL[kind][0] : KIND_LABEL[kind][1]}</option>
					))}
				</Select>
			</div>

			{error ? <Alert tone="danger" className="mt-4">{error}</Alert> : null}
			{loading ? (
				<p className="mt-6 text-sm text-fg-muted">…</p>
			) : (
				<div className="mt-5 divide-y divide-line rounded-2xl border border-line bg-surface shadow-sm">
					{rows.length === 0 ? (
						<p className="p-6 text-sm text-fg-muted">{isCs ? "Zatím žádné pohyby." : "No movements yet."}</p>
					) : rows.map((m) => (
						<div key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
							<div>
								<span className="font-mono text-xs text-fg-muted">{m.sku}</span>{" "}
								<span className="font-medium text-fg">{m.itemName}</span>{" "}
								<Badge variant="secondary">{isCs ? (KIND_LABEL[m.kind]?.[0] ?? m.kind) : (KIND_LABEL[m.kind]?.[1] ?? m.kind)}</Badge>
								<div className="text-xs text-fg-muted">
									{new Date(m.createdAt).toLocaleString(locale)} · {m.warehouseCode}
									{m.locationCode ? ` / ${m.locationCode}` : ""}
									{m.reason ? ` · ${m.reason}` : ""}
									{m.userName ? ` · ${m.userName}` : ""}
								</div>
							</div>
							<div className="text-right text-xs">
								<div className={`font-semibold ${m.qtyDeltaMilli >= 0 ? "text-emerald-600" : "text-red-600"}`}>
									{m.qtyDeltaMilli >= 0 ? "+" : ""}{formatQtyMilli(m.qtyDeltaMilli)} {m.unit}
								</div>
								<div className="text-fg-muted">→ {formatQtyMilli(m.qtyAfterMilli)} {m.unit}</div>
							</div>
						</div>
					))}
				</div>
			)}
			<WarehousePager offset={offset} pageSize={PAGE_SIZE} count={rows.length} isCs={isCs} onOffset={setOffset} />
		</WarehouseShell>
	);
}
