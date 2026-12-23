"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Alert, Badge, Button, Input, Select } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { formatQtyMilli } from "@/lib/warehouse/core";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";
import {
	canManageUi, canWriteStockUi, FieldLabel, jsonInit, useItemOptions, useWarehouseMeta,
	warehouseApi, WarehousePager,
} from "@/components/warehouse/warehouse-ui";

type StocktakeLine = {
	id: string; itemId: string; sku: string; itemName: string; unit: string;
	locationCode: string; batch: string; expiryDate: string;
	expectedMilli: number; countedMilli: number | null;
};
type Stocktake = {
	id: string; warehouseCode: string; locationCode: string;
	status: string; note: string; createdAt: number; lines: StocktakeLine[];
};

const PAGE_SIZE = 25;
const STATUS_LABEL: Record<string, [string, string]> = {
	counting: ["Počítá se", "Counting"], approved: ["Schváleno", "Approved"], cancelled: ["Zrušeno", "Cancelled"],
};

export default function WarehouseStocktakesPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const { warehouses, locations, access } = useWarehouseMeta();
	const [rows, setRows] = useState<Stocktake[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [offset, setOffset] = useState(0);
	const [statusFilter, setStatusFilter] = useState("");
	const [creating, setCreating] = useState(false);
	const [busy, setBusy] = useState(false);
	const [warehouseId, setWarehouseId] = useState("");
	const [locationId, setLocationId] = useState("");
	const [note, setNote] = useState("");
	const [counts, setCounts] = useState<Record<string, string>>({});
	const [foundSearch, setFoundSearch] = useState("");
	const foundOptions = useItemOptions(foundSearch);
	const [found, setFound] = useState<Record<string, { itemId: string; qty: string }>>({});

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
			if (statusFilter) params.set("status", statusFilter);
			const data = await warehouseApi<{ stocktakes: Stocktake[] }>(`/api/warehouse/stocktakes?${params.toString()}`);
			setRows(data.stocktakes ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load stocktakes");
		} finally {
			setLoading(false);
		}
	}, [offset, statusFilter]);

	useEffect(() => { void load(); }, [load]);

	async function act(action: () => Promise<unknown>, done: string) {
		setBusy(true);
		try {
			await action();
			toast.success(done);
			await load();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		} finally {
			setBusy(false);
		}
	}

	async function saveCounts(stocktake: Stocktake) {
		const lineCounts = stocktake.lines
			.filter((line) => (counts[line.id] ?? "").trim() !== "")
			.map((line) => ({ lineId: line.id, qty: counts[line.id] }));
		const extra = found[stocktake.id];
		const all = extra?.itemId && extra.qty.trim()
			? [...lineCounts, { itemId: extra.itemId, qty: extra.qty }]
			: lineCounts;
		if (all.length === 0) return;
		await act(async () => {
			await warehouseApi(`/api/warehouse/stocktakes/${stocktake.id}`,
				jsonInit("POST", { action: "count", counts: all }));
			setCounts({});
			setFound({ ...found, [stocktake.id]: { itemId: "", qty: "" } });
		}, isCs ? "Počty uloženy" : "Counts saved");
	}

	return (
		<WarehouseShell>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="text-xl font-semibold text-fg">{isCs ? "Inventury" : "Stocktakes"}</h1>
				{canWriteStockUi(access) ? (
					<Button onClick={() => setCreating((v) => !v)}>
						{creating ? (isCs ? "Zavřít" : "Cancel") : (isCs ? "Nová inventura" : "New stocktake")}
					</Button>
				) : null}
			</div>

			{creating ? (
				<section className="mt-4 rounded-2xl border border-line bg-surface p-4 shadow-sm">
					<div className="grid gap-3 sm:grid-cols-3">
						<FieldLabel label={isCs ? "Sklad" : "Warehouse"}>
							<Select value={warehouseId} aria-label="Warehouse"
								onChange={(e) => { setWarehouseId(e.target.value); setLocationId(""); }}>
								<option value="">{isCs ? "Vyberte sklad…" : "Choose warehouse…"}</option>
								{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
							</Select>
						</FieldLabel>
						<FieldLabel label={isCs ? "Lokace (volitelně)" : "Location (optional)"}>
							<Select value={locationId} onChange={(e) => setLocationId(e.target.value)} aria-label="Location">
								<option value="">{isCs ? "Celý sklad" : "Whole warehouse"}</option>
								{locations.filter((l) => l.warehouseId === warehouseId).map((l) => (
									<option key={l.id} value={l.id}>{l.label}</option>
								))}
							</Select>
						</FieldLabel>
						<FieldLabel label={isCs ? "Poznámka" : "Note"}>
							<Input value={note} onChange={(e) => setNote(e.target.value)} />
						</FieldLabel>
					</div>
					<Button className="mt-4" disabled={busy || !warehouseId}
						onClick={() => void act(async () => {
							await warehouseApi("/api/warehouse/stocktakes", jsonInit("POST", {
								warehouseId, locationId: locationId || undefined, note: note || undefined,
							}));
							setCreating(false);
							setNote("");
							setOffset(0);
						}, isCs ? "Inventura založena" : "Stocktake created")}>
						{isCs ? "Založit inventuru" : "Create stocktake"}
					</Button>
				</section>
			) : null}

			<div className="mt-4">
				<Select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setOffset(0); }} aria-label="Status filter">
					<option value="">{isCs ? "Všechny stavy" : "All statuses"}</option>
					{Object.keys(STATUS_LABEL).map((status) => (
						<option key={status} value={status}>{isCs ? STATUS_LABEL[status][0] : STATUS_LABEL[status][1]}</option>
					))}
				</Select>
			</div>

			{error ? <Alert tone="danger" className="mt-4">{error}</Alert> : null}
			{loading ? (
				<p className="mt-6 text-sm text-fg-muted">…</p>
			) : (
				<div className="mt-5 space-y-3">
					{rows.length === 0 ? (
						<p className="rounded-2xl border border-line bg-surface p-6 text-sm text-fg-muted">
							{isCs ? "Žádné inventury." : "No stocktakes yet."}
						</p>
					) : rows.map((st) => {
						const uncounted = st.lines.filter((l) => l.countedMilli === null).length;
						const extra = found[st.id] ?? { itemId: "", qty: "" };
						return (
							<section key={st.id} className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
								<div className="flex flex-wrap items-center justify-between gap-2 text-sm">
									<div className="font-medium text-fg">
										{st.warehouseCode}{st.locationCode ? ` / ${st.locationCode}` : ""}
										<span className="ml-2 text-xs font-normal text-fg-muted">
											{new Date(st.createdAt).toLocaleString(locale)}
											{st.status === "counting" && uncounted > 0
												? ` · ${uncounted} ${isCs ? "nespočítáno" : "uncounted"}` : ""}
										</span>
									</div>
									<Badge variant="default">{isCs ? (STATUS_LABEL[st.status]?.[0] ?? st.status) : (STATUS_LABEL[st.status]?.[1] ?? st.status)}</Badge>
								</div>
								{st.note ? <p className="mt-1 text-xs text-fg-muted">{st.note}</p> : null}
								<div className="mt-2 divide-y divide-line text-sm">
									{st.lines.length === 0 ? (
										<p className="py-2 text-xs text-fg-muted">
											{isCs ? "Žádné řádky — sklad byl při založení prázdný." : "No lines — the warehouse was empty."}
										</p>
									) : st.lines.map((line) => (
										<div key={line.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
											<span>
												<span className="font-mono text-xs text-fg-muted">{line.sku}</span>{" "}
												{line.itemName}
												<span className="text-xs text-fg-muted">
													{line.locationCode ? ` · ${line.locationCode}` : ""}
													{line.batch ? ` · ${line.batch}` : ""}
												</span>
											</span>
											<span className="flex items-center gap-2 text-xs text-fg-muted">
												{isCs ? "očekáváno" : "expected"} {formatQtyMilli(line.expectedMilli)} {line.unit}
												{line.countedMilli !== null
													? ` · ${isCs ? "napočítáno" : "counted"} ${formatQtyMilli(line.countedMilli)}`
													: null}
												{st.status === "counting" && canWriteStockUi(access) ? (
													<Input className="w-24" inputMode="decimal"
														aria-label={isCs ? "Napočítané množství" : "Counted qty"}
														placeholder={line.countedMilli !== null ? formatQtyMilli(line.countedMilli) : "0"}
														value={counts[line.id] ?? ""}
														onChange={(e) => setCounts({ ...counts, [line.id]: e.target.value })} />
												) : null}
											</span>
										</div>
									))}
								</div>
								{st.status === "counting" && canWriteStockUi(access) ? (
									<div className="mt-3 flex flex-wrap items-end gap-2">
										<FieldLabel label={isCs ? "Nalezená položka (mimo snapshot)" : "Found item (not in snapshot)"}>
											<div className="flex gap-2">
												<Input className="w-36" value={foundSearch} placeholder="SKU"
													onChange={(e) => setFoundSearch(e.target.value)} />
												<Select value={extra.itemId} aria-label="Found item"
													onChange={(e) => setFound({ ...found, [st.id]: { ...extra, itemId: e.target.value } })}>
													<option value="">{isCs ? "Položka…" : "Item…"}</option>
													{foundOptions.map((item) => (
														<option key={item.id} value={item.id}>{item.sku} — {item.name}</option>
													))}
												</Select>
												<Input className="w-24" inputMode="decimal" placeholder={isCs ? "Množství" : "Qty"}
													value={extra.qty}
													onChange={(e) => setFound({ ...found, [st.id]: { ...extra, qty: e.target.value } })} />
											</div>
										</FieldLabel>
										<Button size="sm" disabled={busy} onClick={() => void saveCounts(st)}>
											{isCs ? "Uložit počty" : "Save counts"}
										</Button>
										{canManageUi(access) ? (
											<>
												<Button size="sm" variant="ghost" disabled={busy}
													onClick={() => void act(
														() => warehouseApi(`/api/warehouse/stocktakes/${st.id}`,
															jsonInit("POST", { action: "approve" })),
														isCs ? "Inventura schválena" : "Stocktake approved")}>
													{isCs ? "Schválit rozdíly" : "Approve differences"}
												</Button>
												<Button size="sm" variant="ghost" disabled={busy}
													onClick={() => {
														if (!window.confirm(isCs ? "Zrušit inventuru?" : "Cancel this stocktake?")) return;
														void act(
															() => warehouseApi(`/api/warehouse/stocktakes/${st.id}`,
																jsonInit("POST", { action: "cancel" })),
															isCs ? "Inventura zrušena" : "Stocktake cancelled");
													}}>
													{isCs ? "Zrušit" : "Cancel"}
												</Button>
											</>
										) : null}
									</div>
								) : null}
							</section>
						);
					})}
				</div>
			)}
			<WarehousePager offset={offset} pageSize={PAGE_SIZE} count={rows.length} isCs={isCs} onOffset={setOffset} />
		</WarehouseShell>
	);
}
