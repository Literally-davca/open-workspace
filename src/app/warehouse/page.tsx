"use client";

/*
 * OpenWarehouse UI: one page, tabs for overview/alerts, items, stock,
 * movements (the ledger), transfers, stocktakes, warehouses/locations and
 * roles. All writes go through /api/warehouse/*; server errors are shown
 * inline and as toasts, never swallowed. Labels print the item's EAN-13
 * (or Code 128 of the SKU) as inline SVG from the shared core encoder.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { showUndoToast } from "@/components/undo-toast";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { barcodeSvgPath, formatPriceCents, formatQtyMilli, itemBarcode } from "@/lib/warehouse/core";
import { warehouseText, type WarehouseStringKey } from "@/lib/warehouse/i18n";

type Access = "admin" | "manager" | "keeper" | "reader";
type Warehouse = { id: string; code: string; name: string; description: string; address: string; archived: boolean };
type Location = { id: string; warehouseId: string; code: string; name: string; zone: string; rack: string; shelf: string; bin: string; label: string; archived: boolean };
type Item = {
	id: string; sku: string; name: string; description: string; ean: string | null; barcode: string;
	unit: string; minStockMilli: number; priceCents: number | null; currency: string;
	trackBatch: boolean; externalRef: string; archived: boolean; totalMilli: number;
};
type StockRow = {
	itemId: string; sku: string; itemName: string; unit: string; warehouseId: string; warehouseCode: string;
	locationId: string; locationCode: string; locationLabel: string; batch: string; expiryDate: string; qtyMilli: number;
};
type Movement = {
	id: string; sku: string; itemName: string; unit: string; warehouseCode: string; locationCode: string;
	batch: string; expiryDate: string; kind: string; qtyDeltaMilli: number; qtyAfterMilli: number;
	reason: string; userName: string; createdAt: number;
};
type TransferLine = { id: string; itemId: string; sku: string; itemName: string; unit: string; batch: string; expiryDate: string; qtyMilli: number; receivedQtyMilli: number | null };
type Transfer = {
	id: string; fromWarehouseId: string; fromWarehouseCode: string; fromLocationCode: string;
	toWarehouseId: string; toWarehouseCode: string; toLocationCode: string;
	status: string; note: string; createdAt: number; lines: TransferLine[];
};
type StocktakeLine = { id: string; sku: string; itemName: string; unit: string; locationCode: string; batch: string; expiryDate: string; expectedMilli: number; countedMilli: number | null };
type Stocktake = { id: string; warehouseCode: string; locationCode: string; status: string; note: string; createdAt: number; lines: StocktakeLine[] };
type Alert = { kind: string; sku: string; name: string; unit?: string; totalMilli?: number; minStockMilli?: number; batch?: string; expiryDate?: string; qtyMilli?: number; daysLeft?: number; daysSince?: number };
type Member = { userId: string; email: string; name: string; role: string };
type ItemDetail = { item: Item; stock: StockRow[]; movements: Movement[] };

const inputClass = "rounded-xl border border-line bg-canvas px-3 py-2 text-sm outline-none focus:border-teal-500";
const buttonClass = "rounded-full bg-teal-600 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60";
const ghostClass = "rounded-full border border-line bg-surface px-3 py-1.5 text-sm hover:bg-surface-muted disabled:opacity-60";
const cardClass = "rounded-2xl border border-line bg-surface p-5 shadow-sm";

async function api<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await authFetch(path, {
		...init,
		headers: { "Content-Type": "application/json", ...init?.headers },
	});
	const data = (await response.json().catch(() => ({}))) as T & { error?: string };
	if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
	return data;
}

function Barcode({ item }: { item: Item }) {
	const barcode = itemBarcode(item);
	if (!barcode) return null;
	const { path, width } = barcodeSvgPath(barcode.runs, 2, 64);
	return (
		<figure className="inline-block rounded-xl bg-white p-3 text-center text-black">
			<svg viewBox={`0 0 ${width} 64`} width={Math.min(width, 320)} height={64} role="img" aria-label={barcode.text}>
				<rect width={width} height={64} fill="#fff" />
				<path d={path} fill="#000" />
			</svg>
			<figcaption className="mt-1 font-mono text-sm tracking-widest">{barcode.text}</figcaption>
			<div className="text-xs">{item.sku} · {item.name}</div>
		</figure>
	);
}

type BarcodeDetectorLike = { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> };

export default function WarehousePage() {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: WarehouseStringKey, vars?: Record<string, string | number>) => warehouseText(locale, key, vars),
		[locale],
	);
	const [tab, setTab] = useState("overview");
	const [access, setAccess] = useState<Access>("reader");
	const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
	const [locations, setLocations] = useState<Location[]>([]);
	const [items, setItems] = useState<Item[]>([]);
	const [stock, setStock] = useState<StockRow[]>([]);
	const [movements, setMovements] = useState<Movement[]>([]);
	const [transfers, setTransfers] = useState<Transfer[]>([]);
	const [stocktakes, setStocktakes] = useState<Stocktake[]>([]);
	const [alerts, setAlerts] = useState<Alert[]>([]);
	const [members, setMembers] = useState<Member[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [loaded, setLoaded] = useState(false);
	const [busy, setBusy] = useState(false);
	const [detail, setDetail] = useState<ItemDetail | null>(null);
	const [labelItem, setLabelItem] = useState<Item | null>(null);

	const canWrite = access !== "reader";
	const canManage = access === "manager" || access === "admin";

	const reload = useCallback(async () => {
		try {
			const [wh, loc, it, st, mv, tr, stk, al] = await Promise.all([
				api<{ warehouses: Warehouse[]; access: Access }>("/api/warehouse/warehouses"),
				api<{ locations: Location[] }>("/api/warehouse/locations"),
				api<{ items: Item[] }>("/api/warehouse/items?archived=1&limit=500"),
				api<{ stock: StockRow[] }>("/api/warehouse/stock?limit=1000"),
				api<{ movements: Movement[] }>("/api/warehouse/movements?limit=200"),
				api<{ transfers: Transfer[] }>("/api/warehouse/transfers"),
				api<{ stocktakes: Stocktake[] }>("/api/warehouse/stocktakes"),
				api<{ alerts: Alert[] }>("/api/warehouse/alerts"),
			]);
			setAccess(wh.access);
			setWarehouses(wh.warehouses);
			setLocations(loc.locations);
			setItems(it.items);
			setStock(st.stock);
			setMovements(mv.movements);
			setTransfers(tr.transfers);
			setStocktakes(stk.stocktakes);
			setAlerts(al.alerts);
			if (wh.access === "manager" || wh.access === "admin") {
				const mb = await api<{ members: Member[] }>("/api/warehouse/members").catch(() => ({ members: [] as Member[] }));
				setMembers(mb.members);
			}
			setError(null);
			setLoaded(true);
		} catch {
			setError(t("warehouse.loadFailed"));
			setLoaded(true);
		}
	}, [t]);

	useEffect(() => { void reload(); }, [reload]);

	const act = useCallback(async (fn: () => Promise<void>, success?: string) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await fn();
			if (success) toast.success(success);
			await reload();
		} catch (e) {
			const message = e instanceof Error ? e.message : t("warehouse.saveFailed");
			setError(message);
			toast.error(message);
		} finally {
			setBusy(false);
		}
	}, [busy, reload, t]);

	// Soft delete where the record has history (server archives it): offer
	// Undo, and archived rows get a Restore button. Without history the
	// server deletes permanently — the confirm text says so.
	const restoreArchived = useCallback((path: string) => {
		void act(async () => {
			await api(path, { method: "PATCH", body: JSON.stringify({ archived: false }) });
		}, t("warehouse.restored"));
	}, [act, t]);
	const deleteArchivable = useCallback((path: string) => {
		void act(async () => {
			const result = await api<{ archived: boolean }>(path, { method: "DELETE" });
			if (result.archived) {
				showUndoToast(t("warehouse.archivedDone"), t("warehouse.undo"), () => restoreArchived(path));
			} else {
				toast.success(t("warehouse.deleted"));
			}
		});
	}, [act, restoreArchived, t]);

	/* -------------------------------------------------------------- scan */
	const [scanCode, setScanCode] = useState("");
	const [cameraOn, setCameraOn] = useState(false);
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const streamRef = useRef<MediaStream | null>(null);

	const lookup = useCallback(async (code: string) => {
		const cleaned = code.trim();
		if (!cleaned) return;
		try {
			const found = await api<{ item: Item; stock: StockRow[] }>(`/api/warehouse/lookup?code=${encodeURIComponent(cleaned)}`);
			const full = await api<ItemDetail>(`/api/warehouse/items/${found.item.id}`);
			setDetail(full);
			setError(null);
		} catch {
			setError(t("warehouse.scanNotFound", { code: cleaned }));
			toast.error(t("warehouse.scanNotFound", { code: cleaned }));
		}
	}, [t]);

	const stopCamera = useCallback(() => {
		streamRef.current?.getTracks().forEach((track) => track.stop());
		streamRef.current = null;
		setCameraOn(false);
	}, []);

	const startCamera = useCallback(async () => {
		const Detector = (window as unknown as { BarcodeDetector?: new (options?: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
		if (!Detector || !navigator.mediaDevices?.getUserMedia) {
			setError(t("warehouse.scanUnsupported"));
			toast.error(t("warehouse.scanUnsupported"));
			return;
		}
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
			streamRef.current = stream;
			setCameraOn(true);
			const detector = new Detector({ formats: ["ean_13", "code_128", "code_39", "qr_code"] });
			const tick = async () => {
				if (!streamRef.current || !videoRef.current) return;
				try {
					const codes = await detector.detect(videoRef.current);
					if (codes[0]?.rawValue) {
						setScanCode(codes[0].rawValue);
						stopCamera();
						await lookup(codes[0].rawValue);
						return;
					}
				} catch { /* frame not ready */ }
				if (streamRef.current) window.setTimeout(() => void tick(), 300);
			};
			window.setTimeout(() => {
				if (videoRef.current && streamRef.current) {
					videoRef.current.srcObject = streamRef.current;
					void videoRef.current.play().catch(() => undefined);
					void tick();
				}
			}, 50);
		} catch {
			setError(t("warehouse.scanUnsupported"));
		}
	}, [lookup, stopCamera, t]);

	useEffect(() => stopCamera, [stopCamera]);

	/* -------------------------------------------------------------- forms */
	const [warehouseForm, setWarehouseForm] = useState({ code: "", name: "", description: "", address: "" });
	const [locationForms, setLocationForms] = useState<Record<string, { code: string; zone: string; rack: string; shelf: string; bin: string }>>({});
	const emptyItem = { sku: "", name: "", description: "", ean: "", barcode: "", unit: "pcs", minStock: "", price: "", currency: "CZK", trackBatch: false, externalRef: "" };
	const [itemForm, setItemForm] = useState(emptyItem);
	const [editingItemId, setEditingItemId] = useState<string | null>(null);
	const [itemSearch, setItemSearch] = useState("");
	const [showArchived, setShowArchived] = useState(false);
	const [stockSearch, setStockSearch] = useState("");
	const [stockWarehouse, setStockWarehouse] = useState("");
	const [movementForm, setMovementForm] = useState({ itemId: "", warehouseId: "", locationId: "", kind: "receipt", qty: "", batch: "", expiryDate: "", reason: "" });
	const [transferForm, setTransferForm] = useState({
		fromWarehouseId: "", fromLocationId: "", toWarehouseId: "", toLocationId: "", note: "",
		lines: [{ itemId: "", qty: "", batch: "", expiryDate: "" }],
	});
	const [receivedQty, setReceivedQty] = useState<Record<string, string>>({});
	const [stocktakeForm, setStocktakeForm] = useState({ warehouseId: "", locationId: "", note: "" });
	const [counts, setCounts] = useState<Record<string, string>>({});
	const [memberForm, setMemberForm] = useState({ email: "", role: "keeper" });

	const locationsOf = (warehouseId: string) => locations.filter((location) => location.warehouseId === warehouseId && !location.archived);
	const allLocationsOf = (warehouseId: string) => locations.filter((location) => location.warehouseId === warehouseId);
	const activeWarehouses = warehouses.filter((warehouse) => !warehouse.archived);
	const activeItems = items.filter((item) => !item.archived);

	const alertText = (alert: Alert): string => {
		if (alert.kind === "low_stock") return t("warehouse.alert.low_stock", { sku: alert.sku, name: alert.name, total: formatQtyMilli(alert.totalMilli ?? 0), unit: alert.unit ?? "", min: formatQtyMilli(alert.minStockMilli ?? 0) });
		if (alert.kind === "expired") return t("warehouse.alert.expired", { sku: alert.sku, name: alert.name, batch: alert.batch || "—", date: alert.expiryDate ?? "", qty: formatQtyMilli(alert.qtyMilli ?? 0) });
		if (alert.kind === "expiring") return t("warehouse.alert.expiring", { sku: alert.sku, name: alert.name, batch: alert.batch || "—", date: alert.expiryDate ?? "", days: alert.daysLeft ?? 0, qty: formatQtyMilli(alert.qtyMilli ?? 0) });
		return t("warehouse.alert.stale", { sku: alert.sku, name: alert.name, total: formatQtyMilli(alert.totalMilli ?? 0), days: alert.daysSince ?? 0 });
	};

	const importCsv = (kind: "items" | "stock") => async (event: React.ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		const csv = await file.text();
		await act(async () => {
			const result = await api<{ created?: number; updated?: number; applied?: number; errors: { line: number; error: string }[] }>(
				"/api/warehouse/import", { method: "POST", body: JSON.stringify({ kind, csv }) },
			);
			const detailText = kind === "items"
				? `${result.created ?? 0} + ${result.updated ?? 0} updated`
				: `${result.applied ?? 0}`;
			toast.success(t("warehouse.importDone", { detail: detailText }));
			if (result.errors.length) {
				setError(t("warehouse.importErrors", {
					count: result.errors.length,
					detail: result.errors.slice(0, 5).map((row) => row.error).join("; "),
				}));
			}
		});
	};

	const tabs = ["overview", "items", "stock", "movements", "transfers", "stocktakes", "warehouses", ...(canManage ? ["members"] : [])];

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader sticky icon={WORKSPACE_APP_ICONS.warehouse} title={t("warehouse.title")} href="/warehouse" search={<HeaderPaletteSearch />} />
			<main className="mx-auto w-full max-w-6xl px-4 py-8 max-md:pb-24 sm:px-6">
				<p className="max-w-2xl text-sm text-fg-muted">{t("warehouse.subtitle")}</p>
				<p className="mt-1 text-xs text-fg-muted">{t("warehouse.access", { role: t(`warehouse.role.${access}` as WarehouseStringKey) })}</p>
				{!canWrite && loaded ? <p className="mt-2 text-sm text-amber-700">{t("warehouse.readOnly")}</p> : null}
				{error ? <p role="alert" className="mt-3 rounded-xl border border-red-300 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p> : null}

				<nav className="mt-5 flex flex-wrap gap-2" aria-label={t("warehouse.title")}>
					{tabs.map((name) => (
						<button key={name} type="button" onClick={() => setTab(name)}
							className={tab === name ? buttonClass : ghostClass}>
							{t(`warehouse.tab.${name}` as WarehouseStringKey)}
							{name === "overview" && alerts.length ? ` (${alerts.length})` : ""}
						</button>
					))}
				</nav>

				{!loaded ? <p className="mt-8 text-sm text-fg-muted">…</p> : null}

				{tab === "overview" && loaded ? (
					<section className="mt-6 space-y-6">
						<div className={cardClass}>
							<h2 className="text-sm font-semibold">{t("warehouse.scan")}</h2>
							<div className="mt-3 flex flex-wrap items-center gap-2">
								<input value={scanCode} onChange={(e) => setScanCode(e.target.value)}
									onKeyDown={(e) => { if (e.key === "Enter") void lookup(scanCode); }}
									placeholder={t("warehouse.scanPlaceholder")} className={`${inputClass} min-w-56 flex-1`} />
								<button type="button" className={buttonClass} onClick={() => void lookup(scanCode)}>{t("warehouse.search")}</button>
								{cameraOn ? (
									<button type="button" className={ghostClass} onClick={stopCamera}>{t("warehouse.scanStop")}</button>
								) : (
									<button type="button" className={ghostClass} onClick={() => void startCamera()}>{t("warehouse.scanCamera")}</button>
								)}
							</div>
							{cameraOn ? <video ref={videoRef} className="mt-3 max-h-72 w-full rounded-xl bg-black object-contain" muted playsInline /> : null}
							<p className="mt-3 text-xs text-fg-muted">
								{t("warehouse.counts", { warehouses: activeWarehouses.length, items: activeItems.length, stockRows: stock.length, alerts: alerts.length })}
							</p>
						</div>
						<div className={cardClass}>
							<h2 className="text-sm font-semibold">{t("warehouse.alerts")}</h2>
							{alerts.length === 0 ? (
								<p className="mt-2 text-sm text-fg-muted">{t("warehouse.noAlerts")}</p>
							) : (
								<ul className="mt-3 space-y-2">
									{alerts.map((alert, index) => (
										<li key={index} className={`rounded-xl px-3 py-2 text-sm ${alert.kind === "expired" || alert.kind === "low_stock" ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-900"}`}>
											{alertText(alert)}
										</li>
									))}
								</ul>
							)}
						</div>
					</section>
				) : null}

				{tab === "items" && loaded ? (
					<section className="mt-6 space-y-6">
						{canManage ? (
							<form className={cardClass} onSubmit={(e) => {
								e.preventDefault();
								void act(async () => {
									if (editingItemId) await api(`/api/warehouse/items/${editingItemId}`, { method: "PATCH", body: JSON.stringify(itemForm) });
									else await api("/api/warehouse/items", { method: "POST", body: JSON.stringify(itemForm) });
									setItemForm(emptyItem); setEditingItemId(null);
								}, t("warehouse.saved"));
							}}>
								<h2 className="text-sm font-semibold">{editingItemId ? t("warehouse.edit") : t("warehouse.newItem")}</h2>
								<div className="mt-3 grid gap-2 sm:grid-cols-3">
									<label className="text-xs">{t("warehouse.sku")}<input required value={itemForm.sku} onChange={(e) => setItemForm({ ...itemForm, sku: e.target.value })} className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.name")}<input required value={itemForm.name} onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })} className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.ean")}<input value={itemForm.ean} onChange={(e) => setItemForm({ ...itemForm, ean: e.target.value })} inputMode="numeric" placeholder="8591234567893" className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.barcode")}<input value={itemForm.barcode} onChange={(e) => setItemForm({ ...itemForm, barcode: e.target.value })} className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.unit")}
										<select value={itemForm.unit} onChange={(e) => setItemForm({ ...itemForm, unit: e.target.value })} className={`${inputClass} mt-1 w-full`}>
											{["pcs", "pack", "kg", "l", "m"].map((unit) => <option key={unit} value={unit}>{t(`warehouse.unit.${unit}` as WarehouseStringKey)}</option>)}
										</select>
									</label>
									<label className="text-xs">{t("warehouse.minStock")}<input value={itemForm.minStock} onChange={(e) => setItemForm({ ...itemForm, minStock: e.target.value })} inputMode="decimal" className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.price")}<input value={itemForm.price} onChange={(e) => setItemForm({ ...itemForm, price: e.target.value })} inputMode="decimal" className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.currency")}<input value={itemForm.currency} onChange={(e) => setItemForm({ ...itemForm, currency: e.target.value.toUpperCase() })} maxLength={3} className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.externalRef")}<input value={itemForm.externalRef} onChange={(e) => setItemForm({ ...itemForm, externalRef: e.target.value })} placeholder="crm:… / accounting:…" className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs sm:col-span-2">{t("warehouse.description")}<input value={itemForm.description} onChange={(e) => setItemForm({ ...itemForm, description: e.target.value })} className={`${inputClass} mt-1 w-full`} /></label>
									<label className="flex items-center gap-2 text-sm">
										<input type="checkbox" checked={itemForm.trackBatch} onChange={(e) => setItemForm({ ...itemForm, trackBatch: e.target.checked })} />
										{t("warehouse.trackBatch")}
									</label>
								</div>
								<div className="mt-3 flex gap-2">
									<button type="submit" disabled={busy} className={buttonClass}>{editingItemId ? t("warehouse.save") : t("warehouse.create")}</button>
									{editingItemId ? <button type="button" className={ghostClass} onClick={() => { setEditingItemId(null); setItemForm(emptyItem); }}>{t("warehouse.cancel")}</button> : null}
								</div>
							</form>
						) : null}

						<div className="flex flex-wrap items-center gap-2">
							<input value={itemSearch} onChange={(e) => setItemSearch(e.target.value)} placeholder={t("warehouse.search")} className={`${inputClass} min-w-48 flex-1`} />
							<label className="flex items-center gap-2 text-sm">
								<input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
								{t("warehouse.showArchived")}
							</label>
							<a className={ghostClass} href="/api/warehouse/export?kind=items">{t("warehouse.exportItems")}</a>
							<a className={ghostClass} href="/api/warehouse/export?kind=stock">{t("warehouse.exportStock")}</a>
							{canManage ? <label className={`${ghostClass} cursor-pointer`}>{t("warehouse.importItems")}<input type="file" accept=".csv,text/csv" className="hidden" onChange={importCsv("items")} /></label> : null}
							{canWrite ? <label className={`${ghostClass} cursor-pointer`}>{t("warehouse.importStock")}<input type="file" accept=".csv,text/csv" className="hidden" onChange={importCsv("stock")} /></label> : null}
						</div>

						{items.filter((item) => (showArchived || !item.archived) && (!itemSearch || `${item.sku} ${item.name} ${item.ean ?? ""} ${item.barcode}`.toLowerCase().includes(itemSearch.toLowerCase()))).length === 0 ? (
							<p className="text-sm text-fg-muted">{t("warehouse.noItems")}</p>
						) : (
							<div className="overflow-x-auto rounded-2xl border border-line bg-surface shadow-sm">
								<table className="w-full text-left text-sm">
									<thead><tr className="border-b border-line text-xs text-fg-muted">
										<th className="px-4 py-2">{t("warehouse.sku")}</th><th className="px-4 py-2">{t("warehouse.name")}</th>
										<th className="px-4 py-2">{t("warehouse.ean")}</th><th className="px-4 py-2">{t("warehouse.total")}</th>
										<th className="px-4 py-2">{t("warehouse.minStock")}</th><th className="px-4 py-2">{t("warehouse.price")}</th><th className="px-4 py-2" />
									</tr></thead>
									<tbody>
										{items.filter((item) => (showArchived || !item.archived) && (!itemSearch || `${item.sku} ${item.name} ${item.ean ?? ""} ${item.barcode}`.toLowerCase().includes(itemSearch.toLowerCase()))).map((item) => (
											<tr key={item.id} className={`border-b border-line last:border-0 ${item.archived ? "opacity-50" : ""}`}>
												<td className="px-4 py-2 font-mono">{item.sku}</td>
												<td className="px-4 py-2">{item.name}{item.archived ? ` (${t("warehouse.archived")})` : ""}</td>
												<td className="px-4 py-2 font-mono">{item.ean ?? item.barcode ?? ""}</td>
												<td className={`px-4 py-2 font-semibold ${item.minStockMilli > 0 && item.totalMilli <= item.minStockMilli ? "text-red-600" : ""}`}>
													{formatQtyMilli(item.totalMilli)} {t(`warehouse.unit.${item.unit}` as WarehouseStringKey)}
												</td>
												<td className="px-4 py-2">{item.minStockMilli ? formatQtyMilli(item.minStockMilli) : "—"}</td>
												<td className="px-4 py-2">{item.priceCents !== null ? `${formatPriceCents(item.priceCents)} ${item.currency}` : "—"}</td>
												<td className="px-4 py-2">
													<div className="flex flex-wrap justify-end gap-1">
														<button type="button" className={ghostClass} onClick={() => void api<ItemDetail>(`/api/warehouse/items/${item.id}`).then(setDetail).catch(() => setError(t("warehouse.loadFailed")))}>{t("warehouse.itemDetail")}</button>
														<button type="button" className={ghostClass} onClick={() => setLabelItem(item)}>{t("warehouse.label")}</button>
														{canManage ? <button type="button" className={ghostClass} onClick={() => {
															setEditingItemId(item.id);
															setItemForm({
																sku: item.sku, name: item.name, description: item.description, ean: item.ean ?? "",
																barcode: item.barcode, unit: item.unit, minStock: formatQtyMilli(item.minStockMilli),
																price: formatPriceCents(item.priceCents), currency: item.currency,
																trackBatch: item.trackBatch, externalRef: item.externalRef,
															});
														}}>{t("warehouse.edit")}</button> : null}
														{canManage && item.archived ? <button type="button" className={ghostClass} disabled={busy} onClick={() => restoreArchived(`/api/warehouse/items/${item.id}`)}>{t("warehouse.restore")}</button> : null}
														{canManage && !item.archived ? <button type="button" className={ghostClass} disabled={busy} onClick={() => {
															if (!window.confirm(t("warehouse.confirmDelete", { name: item.sku }))) return;
															deleteArchivable(`/api/warehouse/items/${item.id}`);
														}}>{t("warehouse.delete")}</button> : null}
													</div>
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</section>
				) : null}

				{tab === "stock" && loaded ? (
					<section className="mt-6 space-y-4">
						<div className="flex flex-wrap gap-2">
							<input value={stockSearch} onChange={(e) => setStockSearch(e.target.value)} placeholder={t("warehouse.search")} className={`${inputClass} min-w-48 flex-1`} />
							<select value={stockWarehouse} onChange={(e) => setStockWarehouse(e.target.value)} className={inputClass} aria-label={t("warehouse.warehouse")}>
								<option value="">{t("warehouse.allWarehouses")}</option>
								{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {warehouse.name}</option>)}
							</select>
						</div>
						{stock.filter((row) => (!stockWarehouse || row.warehouseId === stockWarehouse) && (!stockSearch || `${row.sku} ${row.itemName} ${row.locationCode} ${row.batch}`.toLowerCase().includes(stockSearch.toLowerCase()))).length === 0 ? (
							<p className="text-sm text-fg-muted">{t("warehouse.empty")}</p>
						) : (
							<div className="overflow-x-auto rounded-2xl border border-line bg-surface shadow-sm">
								<table className="w-full text-left text-sm">
									<thead><tr className="border-b border-line text-xs text-fg-muted">
										<th className="px-4 py-2">{t("warehouse.sku")}</th><th className="px-4 py-2">{t("warehouse.name")}</th>
										<th className="px-4 py-2">{t("warehouse.warehouse")}</th><th className="px-4 py-2">{t("warehouse.location")}</th>
										<th className="px-4 py-2">{t("warehouse.batch")}</th><th className="px-4 py-2">{t("warehouse.expiry")}</th>
										<th className="px-4 py-2">{t("warehouse.qty")}</th>
									</tr></thead>
									<tbody>
										{stock.filter((row) => (!stockWarehouse || row.warehouseId === stockWarehouse) && (!stockSearch || `${row.sku} ${row.itemName} ${row.locationCode} ${row.batch}`.toLowerCase().includes(stockSearch.toLowerCase()))).map((row, index) => (
											<tr key={index} className="border-b border-line last:border-0">
												<td className="px-4 py-2 font-mono">{row.sku}</td>
												<td className="px-4 py-2">{row.itemName}</td>
												<td className="px-4 py-2">{row.warehouseCode}</td>
												<td className="px-4 py-2">{row.locationLabel || "—"}</td>
												<td className="px-4 py-2">{row.batch || "—"}</td>
												<td className="px-4 py-2">{row.expiryDate || "—"}</td>
												<td className="px-4 py-2 font-semibold">{formatQtyMilli(row.qtyMilli)} {t(`warehouse.unit.${row.unit}` as WarehouseStringKey)}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</section>
				) : null}

				{tab === "movements" && loaded ? (
					<section className="mt-6 space-y-6">
						{canWrite ? (
							<form className={cardClass} onSubmit={(e) => {
								e.preventDefault();
								void act(async () => {
									const result = await api<{ qtyAfterMilli: number; lowStock: boolean }>("/api/warehouse/movements", {
										method: "POST", body: JSON.stringify(movementForm),
									});
									toast.success(t("warehouse.movementDone", { qty: formatQtyMilli(result.qtyAfterMilli) }));
									if (result.lowStock) toast.error(t("warehouse.lowStockWarning"));
									setMovementForm({ ...movementForm, qty: "", reason: "" });
								});
							}}>
								<h2 className="text-sm font-semibold">{t("warehouse.recordMovement")}</h2>
								<div className="mt-3 grid gap-2 sm:grid-cols-3">
									<label className="text-xs">{t("warehouse.sku")}
										<select required value={movementForm.itemId} onChange={(e) => setMovementForm({ ...movementForm, itemId: e.target.value })} className={`${inputClass} mt-1 w-full`}>
											<option value="">—</option>
											{activeItems.map((item) => <option key={item.id} value={item.id}>{item.sku} — {item.name} ({formatQtyMilli(item.totalMilli)} {item.unit})</option>)}
										</select>
									</label>
									<label className="text-xs">{t("warehouse.warehouse")}
										<select required value={movementForm.warehouseId} onChange={(e) => setMovementForm({ ...movementForm, warehouseId: e.target.value, locationId: "" })} className={`${inputClass} mt-1 w-full`}>
											<option value="">—</option>
											{activeWarehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {warehouse.name}</option>)}
										</select>
									</label>
									<label className="text-xs">{t("warehouse.location")}
										<select value={movementForm.locationId} onChange={(e) => setMovementForm({ ...movementForm, locationId: e.target.value })} className={`${inputClass} mt-1 w-full`}>
											<option value="">{t("warehouse.noLocation")}</option>
											{locationsOf(movementForm.warehouseId).map((location) => <option key={location.id} value={location.id}>{location.label}</option>)}
										</select>
									</label>
									<label className="text-xs">{t("warehouse.kind")}
										<select value={movementForm.kind} onChange={(e) => setMovementForm({ ...movementForm, kind: e.target.value })} className={`${inputClass} mt-1 w-full`}>
											{["receipt", "issue", "correction"].map((kind) => <option key={kind} value={kind}>{t(`warehouse.movement.${kind}` as WarehouseStringKey)}</option>)}
										</select>
									</label>
									<label className="text-xs">{t("warehouse.qty")}<input required value={movementForm.qty} onChange={(e) => setMovementForm({ ...movementForm, qty: e.target.value })} inputMode="decimal" className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.batch")}<input value={movementForm.batch} onChange={(e) => setMovementForm({ ...movementForm, batch: e.target.value })} className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.expiry")}<input type="date" value={movementForm.expiryDate} onChange={(e) => setMovementForm({ ...movementForm, expiryDate: e.target.value })} className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs sm:col-span-2">{t("warehouse.reason")}<input value={movementForm.reason} onChange={(e) => setMovementForm({ ...movementForm, reason: e.target.value })} className={`${inputClass} mt-1 w-full`} /></label>
								</div>
								<button type="submit" disabled={busy} className={`${buttonClass} mt-3`}>{t("warehouse.recordMovement")}</button>
							</form>
						) : null}
						{movements.length === 0 ? <p className="text-sm text-fg-muted">{t("warehouse.noMovements")}</p> : (
							<div className="overflow-x-auto rounded-2xl border border-line bg-surface shadow-sm">
								<table className="w-full text-left text-sm">
									<thead><tr className="border-b border-line text-xs text-fg-muted">
										<th className="px-4 py-2">{t("warehouse.when")}</th><th className="px-4 py-2">{t("warehouse.kind")}</th>
										<th className="px-4 py-2">{t("warehouse.sku")}</th><th className="px-4 py-2">{t("warehouse.warehouse")}</th>
										<th className="px-4 py-2">{t("warehouse.location")}</th><th className="px-4 py-2">{t("warehouse.batch")}</th>
										<th className="px-4 py-2">{t("warehouse.qty")}</th><th className="px-4 py-2">{t("warehouse.balanceAfter")}</th>
										<th className="px-4 py-2">{t("warehouse.reason")}</th><th className="px-4 py-2">{t("warehouse.who")}</th>
									</tr></thead>
									<tbody>
										{movements.map((movement) => (
											<tr key={movement.id} className="border-b border-line last:border-0">
												<td className="px-4 py-2 whitespace-nowrap">{new Date(movement.createdAt).toLocaleString(locale)}</td>
												<td className="px-4 py-2">{t(`warehouse.movement.${movement.kind}` as WarehouseStringKey)}</td>
												<td className="px-4 py-2 font-mono">{movement.sku}</td>
												<td className="px-4 py-2">{movement.warehouseCode}</td>
												<td className="px-4 py-2">{movement.locationCode || "—"}</td>
												<td className="px-4 py-2">{movement.batch || "—"}</td>
												<td className={`px-4 py-2 font-semibold ${movement.qtyDeltaMilli < 0 ? "text-red-600" : "text-teal-700"}`}>
													{movement.qtyDeltaMilli > 0 ? "+" : ""}{formatQtyMilli(movement.qtyDeltaMilli)} {movement.unit}
												</td>
												<td className="px-4 py-2">{formatQtyMilli(movement.qtyAfterMilli)}</td>
												<td className="px-4 py-2">{movement.reason}</td>
												<td className="px-4 py-2">{movement.userName}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</section>
				) : null}

				{tab === "transfers" && loaded ? (
					<section className="mt-6 space-y-6">
						{canWrite ? (
							<form className={cardClass} onSubmit={(e) => {
								e.preventDefault();
								void act(async () => {
									await api("/api/warehouse/transfers", { method: "POST", body: JSON.stringify(transferForm) });
									setTransferForm({ fromWarehouseId: "", fromLocationId: "", toWarehouseId: "", toLocationId: "", note: "", lines: [{ itemId: "", qty: "", batch: "", expiryDate: "" }] });
								}, t("warehouse.saved"));
							}}>
								<h2 className="text-sm font-semibold">{t("warehouse.newTransfer")}</h2>
								<div className="mt-3 grid gap-2 sm:grid-cols-2">
									<label className="text-xs">{t("warehouse.from")} — {t("warehouse.warehouse")}
										<select required value={transferForm.fromWarehouseId} onChange={(e) => setTransferForm({ ...transferForm, fromWarehouseId: e.target.value, fromLocationId: "" })} className={`${inputClass} mt-1 w-full`}>
											<option value="">—</option>
											{activeWarehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {warehouse.name}</option>)}
										</select>
									</label>
									<label className="text-xs">{t("warehouse.from")} — {t("warehouse.location")}
										<select value={transferForm.fromLocationId} onChange={(e) => setTransferForm({ ...transferForm, fromLocationId: e.target.value })} className={`${inputClass} mt-1 w-full`}>
											<option value="">{t("warehouse.noLocation")}</option>
											{locationsOf(transferForm.fromWarehouseId).map((location) => <option key={location.id} value={location.id}>{location.label}</option>)}
										</select>
									</label>
									<label className="text-xs">{t("warehouse.to")} — {t("warehouse.warehouse")}
										<select required value={transferForm.toWarehouseId} onChange={(e) => setTransferForm({ ...transferForm, toWarehouseId: e.target.value, toLocationId: "" })} className={`${inputClass} mt-1 w-full`}>
											<option value="">—</option>
											{activeWarehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {warehouse.name}</option>)}
										</select>
									</label>
									<label className="text-xs">{t("warehouse.to")} — {t("warehouse.location")}
										<select value={transferForm.toLocationId} onChange={(e) => setTransferForm({ ...transferForm, toLocationId: e.target.value })} className={`${inputClass} mt-1 w-full`}>
											<option value="">{t("warehouse.noLocation")}</option>
											{locationsOf(transferForm.toWarehouseId).map((location) => <option key={location.id} value={location.id}>{location.label}</option>)}
										</select>
									</label>
								</div>
								{transferForm.lines.map((line, index) => (
									<div key={index} className="mt-2 grid gap-2 sm:grid-cols-5">
										<select required value={line.itemId} aria-label={t("warehouse.sku")}
											onChange={(e) => setTransferForm({ ...transferForm, lines: transferForm.lines.map((l, i) => i === index ? { ...l, itemId: e.target.value } : l) })}
											className={inputClass}>
											<option value="">—</option>
											{activeItems.map((item) => <option key={item.id} value={item.id}>{item.sku} — {item.name}</option>)}
										</select>
										<input required value={line.qty} placeholder={t("warehouse.qty")} inputMode="decimal"
											onChange={(e) => setTransferForm({ ...transferForm, lines: transferForm.lines.map((l, i) => i === index ? { ...l, qty: e.target.value } : l) })}
											className={inputClass} />
										<input value={line.batch} placeholder={t("warehouse.batch")}
											onChange={(e) => setTransferForm({ ...transferForm, lines: transferForm.lines.map((l, i) => i === index ? { ...l, batch: e.target.value } : l) })}
											className={inputClass} />
										<input type="date" value={line.expiryDate} aria-label={t("warehouse.expiry")}
											onChange={(e) => setTransferForm({ ...transferForm, lines: transferForm.lines.map((l, i) => i === index ? { ...l, expiryDate: e.target.value } : l) })}
											className={inputClass} />
										<button type="button" className={ghostClass} disabled={transferForm.lines.length === 1}
											onClick={() => setTransferForm({ ...transferForm, lines: transferForm.lines.filter((_, i) => i !== index) })}>
											{t("warehouse.removeLine")}
										</button>
									</div>
								))}
								<div className="mt-3 flex flex-wrap gap-2">
									<button type="button" className={ghostClass} onClick={() => setTransferForm({ ...transferForm, lines: [...transferForm.lines, { itemId: "", qty: "", batch: "", expiryDate: "" }] })}>{t("warehouse.addLine")}</button>
									<input value={transferForm.note} onChange={(e) => setTransferForm({ ...transferForm, note: e.target.value })} placeholder={t("warehouse.note")} className={`${inputClass} flex-1`} />
									<button type="submit" disabled={busy} className={buttonClass}>{t("warehouse.create")}</button>
								</div>
							</form>
						) : null}
						{transfers.length === 0 ? <p className="text-sm text-fg-muted">{t("warehouse.noTransfers")}</p> : transfers.map((transfer) => (
							<article key={transfer.id} className={cardClass}>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<h3 className="text-sm font-semibold">
										{transfer.fromWarehouseCode}{transfer.fromLocationCode ? ` / ${transfer.fromLocationCode}` : ""} → {transfer.toWarehouseCode}{transfer.toLocationCode ? ` / ${transfer.toLocationCode}` : ""}
									</h3>
									<span className="rounded-full bg-surface-muted px-3 py-1 text-xs">{t(`warehouse.transferStatus.${transfer.status}` as WarehouseStringKey)}</span>
								</div>
								<p className="mt-1 text-xs text-fg-muted">{new Date(transfer.createdAt).toLocaleString(locale)}{transfer.note ? ` · ${transfer.note}` : ""}</p>
								<ul className="mt-2 space-y-1 text-sm">
									{transfer.lines.map((line) => (
										<li key={line.id} className="flex flex-wrap items-center gap-2">
											<span className="font-mono">{line.sku}</span> {line.itemName}
											{line.batch ? ` · ${line.batch}` : ""}
											<span className="font-semibold">{formatQtyMilli(line.qtyMilli)} {line.unit}</span>
											{line.receivedQtyMilli !== null ? <span className="text-fg-muted">({t("warehouse.receivedQty")}: {formatQtyMilli(line.receivedQtyMilli)})</span> : null}
											{transfer.status === "sent" && canWrite ? (
												<input value={receivedQty[line.id] ?? formatQtyMilli(line.qtyMilli)} inputMode="decimal"
													aria-label={`${t("warehouse.receivedQty")} ${line.sku}`}
													onChange={(e) => setReceivedQty({ ...receivedQty, [line.id]: e.target.value })}
													className={`${inputClass} w-28`} />
											) : null}
										</li>
									))}
								</ul>
								{canWrite && (transfer.status === "draft" || transfer.status === "sent") ? (
									<div className="mt-3 flex gap-2">
										{transfer.status === "draft" ? (
											<button type="button" disabled={busy} className={buttonClass}
												onClick={() => void act(async () => { await api(`/api/warehouse/transfers/${transfer.id}`, { method: "POST", body: JSON.stringify({ action: "send" }) }); }, t("warehouse.saved"))}>
												{t("warehouse.send")}
											</button>
										) : (
											<button type="button" disabled={busy} className={buttonClass}
												onClick={() => void act(async () => {
													await api(`/api/warehouse/transfers/${transfer.id}`, {
														method: "POST",
														body: JSON.stringify({ action: "receive", received: transfer.lines.map((line) => ({ lineId: line.id, qty: receivedQty[line.id] ?? formatQtyMilli(line.qtyMilli) })) }),
													});
												}, t("warehouse.saved"))}>
												{t("warehouse.receive")}
											</button>
										)}
										<button type="button" disabled={busy} className={ghostClass}
											onClick={() => void act(async () => { await api(`/api/warehouse/transfers/${transfer.id}`, { method: "POST", body: JSON.stringify({ action: "cancel" }) }); }, t("warehouse.saved"))}>
											{t("warehouse.cancel")}
										</button>
									</div>
								) : null}
							</article>
						))}
					</section>
				) : null}

				{tab === "stocktakes" && loaded ? (
					<section className="mt-6 space-y-6">
						{canWrite ? (
							<form className={cardClass} onSubmit={(e) => {
								e.preventDefault();
								void act(async () => {
									await api("/api/warehouse/stocktakes", { method: "POST", body: JSON.stringify(stocktakeForm) });
									setStocktakeForm({ warehouseId: "", locationId: "", note: "" });
								}, t("warehouse.saved"));
							}}>
								<h2 className="text-sm font-semibold">{t("warehouse.newStocktake")}</h2>
								<div className="mt-3 flex flex-wrap gap-2">
									<select required value={stocktakeForm.warehouseId} aria-label={t("warehouse.warehouse")}
										onChange={(e) => setStocktakeForm({ ...stocktakeForm, warehouseId: e.target.value, locationId: "" })} className={inputClass}>
										<option value="">—</option>
										{activeWarehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} — {warehouse.name}</option>)}
									</select>
									<select value={stocktakeForm.locationId} aria-label={t("warehouse.location")}
										onChange={(e) => setStocktakeForm({ ...stocktakeForm, locationId: e.target.value })} className={inputClass}>
										<option value="">{t("warehouse.allWarehouses")} / {t("warehouse.location")}</option>
										{locationsOf(stocktakeForm.warehouseId).map((location) => <option key={location.id} value={location.id}>{location.label}</option>)}
									</select>
									<input value={stocktakeForm.note} onChange={(e) => setStocktakeForm({ ...stocktakeForm, note: e.target.value })} placeholder={t("warehouse.note")} className={`${inputClass} flex-1`} />
									<button type="submit" disabled={busy} className={buttonClass}>{t("warehouse.create")}</button>
								</div>
							</form>
						) : null}
						{stocktakes.length === 0 ? <p className="text-sm text-fg-muted">{t("warehouse.noStocktakes")}</p> : stocktakes.map((stocktake) => (
							<article key={stocktake.id} className={cardClass}>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<h3 className="text-sm font-semibold">{stocktake.warehouseCode}{stocktake.locationCode ? ` / ${stocktake.locationCode}` : ""}</h3>
									<span className="rounded-full bg-surface-muted px-3 py-1 text-xs">{t(`warehouse.stocktakeStatus.${stocktake.status}` as WarehouseStringKey)}</span>
								</div>
								<p className="mt-1 text-xs text-fg-muted">{new Date(stocktake.createdAt).toLocaleString(locale)}{stocktake.note ? ` · ${stocktake.note}` : ""}</p>
								{stocktake.lines.length === 0 ? <p className="mt-2 text-sm text-fg-muted">{t("warehouse.empty")}</p> : (
									<div className="mt-2 overflow-x-auto">
										<table className="w-full text-left text-sm">
											<thead><tr className="text-xs text-fg-muted">
												<th className="py-1 pr-3">{t("warehouse.sku")}</th><th className="py-1 pr-3">{t("warehouse.location")}</th>
												<th className="py-1 pr-3">{t("warehouse.batch")}</th><th className="py-1 pr-3">{t("warehouse.expected")}</th>
												<th className="py-1 pr-3">{t("warehouse.counted")}</th><th className="py-1">{t("warehouse.difference")}</th>
											</tr></thead>
											<tbody>
												{stocktake.lines.map((line) => {
													const countedText = counts[line.id] ?? (line.countedMilli !== null ? formatQtyMilli(line.countedMilli) : "");
													const countedNumber = countedText === "" ? null : Number(countedText.replace(",", "."));
													const diffMilli = countedNumber === null || Number.isNaN(countedNumber) ? null : Math.round(countedNumber * 1000) - line.expectedMilli;
													return (
														<tr key={line.id} className="border-t border-line">
															<td className="py-1 pr-3 font-mono">{line.sku}</td>
															<td className="py-1 pr-3">{line.locationCode || "—"}</td>
															<td className="py-1 pr-3">{line.batch || "—"}</td>
															<td className="py-1 pr-3">{formatQtyMilli(line.expectedMilli)} {line.unit}</td>
															<td className="py-1 pr-3">
																{stocktake.status === "counting" && canWrite ? (
																	<input value={countedText} inputMode="decimal" aria-label={`${t("warehouse.counted")} ${line.sku}`}
																		onChange={(e) => setCounts({ ...counts, [line.id]: e.target.value })}
																		className={`${inputClass} w-28`} />
																) : line.countedMilli !== null ? formatQtyMilli(line.countedMilli) : "—"}
															</td>
															<td className={`py-1 font-semibold ${diffMilli !== null && diffMilli !== 0 ? "text-red-600" : ""}`}>
																{diffMilli === null ? "—" : `${diffMilli > 0 ? "+" : ""}${formatQtyMilli(diffMilli)}`}
															</td>
														</tr>
													);
												})}
											</tbody>
										</table>
									</div>
								)}
								{stocktake.status === "counting" ? (
									<div className="mt-3 flex flex-wrap gap-2">
										{canWrite ? (
											<button type="button" disabled={busy} className={buttonClass}
												onClick={() => void act(async () => {
													await api(`/api/warehouse/stocktakes/${stocktake.id}`, {
														method: "POST",
														body: JSON.stringify({
															action: "count",
															counts: stocktake.lines
																.filter((line) => (counts[line.id] ?? "") !== "")
																.map((line) => ({ lineId: line.id, qty: counts[line.id] })),
														}),
													});
												}, t("warehouse.saved"))}>
												{t("warehouse.saveCounts")}
											</button>
										) : null}
										{canManage ? (
											<>
												<button type="button" disabled={busy} className={ghostClass}
													onClick={() => void act(async () => { await api(`/api/warehouse/stocktakes/${stocktake.id}`, { method: "POST", body: JSON.stringify({ action: "approve" }) }); }, t("warehouse.saved"))}>
													{t("warehouse.approve")}
												</button>
												<button type="button" disabled={busy} className={ghostClass}
													onClick={() => void act(async () => { await api(`/api/warehouse/stocktakes/${stocktake.id}`, { method: "POST", body: JSON.stringify({ action: "cancel" }) }); }, t("warehouse.saved"))}>
													{t("warehouse.cancel")}
												</button>
											</>
										) : null}
									</div>
								) : null}
							</article>
						))}
					</section>
				) : null}

				{tab === "warehouses" && loaded ? (
					<section className="mt-6 space-y-6">
						{canManage ? (
							<form className={cardClass} onSubmit={(e) => {
								e.preventDefault();
								void act(async () => {
									await api("/api/warehouse/warehouses", { method: "POST", body: JSON.stringify(warehouseForm) });
									setWarehouseForm({ code: "", name: "", description: "", address: "" });
								}, t("warehouse.saved"));
							}}>
								<h2 className="text-sm font-semibold">{t("warehouse.newWarehouse")}</h2>
								<div className="mt-3 grid gap-2 sm:grid-cols-2">
									<label className="text-xs">{t("warehouse.code")}<input required value={warehouseForm.code} onChange={(e) => setWarehouseForm({ ...warehouseForm, code: e.target.value })} placeholder="MAIN" className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.name")}<input required value={warehouseForm.name} onChange={(e) => setWarehouseForm({ ...warehouseForm, name: e.target.value })} className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.description")}<input value={warehouseForm.description} onChange={(e) => setWarehouseForm({ ...warehouseForm, description: e.target.value })} className={`${inputClass} mt-1 w-full`} /></label>
									<label className="text-xs">{t("warehouse.address")}<input value={warehouseForm.address} onChange={(e) => setWarehouseForm({ ...warehouseForm, address: e.target.value })} className={`${inputClass} mt-1 w-full`} /></label>
								</div>
								<button type="submit" disabled={busy} className={`${buttonClass} mt-3`}>{t("warehouse.create")}</button>
							</form>
						) : null}
						{warehouses.length === 0 ? <p className="text-sm text-fg-muted">{t("warehouse.empty")}</p> : warehouses.map((warehouse) => {
							const form = locationForms[warehouse.id] ?? { code: "", zone: "", rack: "", shelf: "", bin: "" };
							return (
								<article key={warehouse.id} className={`${cardClass} ${warehouse.archived ? "opacity-60" : ""}`}>
									<div className="flex flex-wrap items-center justify-between gap-2">
										<h3 className="text-sm font-semibold"><span className="font-mono">{warehouse.code}</span> — {warehouse.name}{warehouse.archived ? ` (${t("warehouse.archived")})` : ""}</h3>
										{canManage && warehouse.archived ? (
											<button type="button" disabled={busy} className={ghostClass} onClick={() => restoreArchived(`/api/warehouse/warehouses/${warehouse.id}`)}>{t("warehouse.restore")}</button>
										) : canManage && !warehouse.archived ? (
											<button type="button" disabled={busy} className={ghostClass} onClick={() => {
												if (!window.confirm(t("warehouse.confirmDelete", { name: warehouse.code }))) return;
												deleteArchivable(`/api/warehouse/warehouses/${warehouse.id}`);
											}}>{t("warehouse.delete")}</button>
										) : null}
									</div>
									{warehouse.description || warehouse.address ? <p className="mt-1 text-xs text-fg-muted">{[warehouse.description, warehouse.address].filter(Boolean).join(" · ")}</p> : null}
									<h4 className="mt-4 text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("warehouse.locations")}</h4>
									{allLocationsOf(warehouse.id).length === 0 ? <p className="mt-1 text-sm text-fg-muted">{t("warehouse.noLocations")}</p> : (
										<ul className="mt-2 flex flex-wrap gap-2">
											{allLocationsOf(warehouse.id).map((location) => (
												<li key={location.id} className={`flex items-center gap-1 rounded-full bg-surface-muted px-3 py-1 text-sm ${location.archived ? "opacity-60" : ""}`}>
													<span className="font-mono">{location.code}</span>{location.archived ? <span className="text-fg-muted">({t("warehouse.archived")})</span> : null}
													{location.zone || location.rack || location.shelf || location.bin ? <span className="text-fg-muted">({[location.zone, location.rack, location.shelf, location.bin].filter(Boolean).join(" / ")})</span> : null}
													{canManage ? (
														location.archived ? (
															<button type="button" disabled={busy} className="text-xs font-medium text-teal-700 hover:underline" onClick={() => restoreArchived(`/api/warehouse/locations/${location.id}`)}>{t("warehouse.restore")}</button>
														) : (
															<button type="button" disabled={busy} aria-label={`${t("warehouse.delete")} ${location.code}`} className="text-fg-muted hover:text-red-600"
																onClick={() => {
																	if (!window.confirm(t("warehouse.confirmDelete", { name: location.code }))) return;
																	deleteArchivable(`/api/warehouse/locations/${location.id}`);
																}}>
																×
															</button>
														)
													) : null}
												</li>
											))}
										</ul>
									)}
									{canManage && !warehouse.archived ? (
										<form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => {
											e.preventDefault();
											void act(async () => {
												await api(`/api/warehouse/warehouses/${warehouse.id}/locations`, { method: "POST", body: JSON.stringify(form) });
												setLocationForms({ ...locationForms, [warehouse.id]: { code: "", zone: "", rack: "", shelf: "", bin: "" } });
											}, t("warehouse.saved"));
										}}>
											<input required value={form.code} placeholder={t("warehouse.locationCode")} aria-label={t("warehouse.locationCode")}
												onChange={(e) => setLocationForms({ ...locationForms, [warehouse.id]: { ...form, code: e.target.value } })} className={inputClass} />
											{(["zone", "rack", "shelf", "bin"] as const).map((part) => (
												<input key={part} value={form[part]} placeholder={t(`warehouse.${part}` as WarehouseStringKey)} aria-label={t(`warehouse.${part}` as WarehouseStringKey)}
													onChange={(e) => setLocationForms({ ...locationForms, [warehouse.id]: { ...form, [part]: e.target.value } })}
													className={`${inputClass} w-24`} />
											))}
											<button type="submit" disabled={busy} className={ghostClass}>{t("warehouse.newLocation")}</button>
										</form>
									) : null}
								</article>
							);
						})}
					</section>
				) : null}

				{tab === "members" && loaded && canManage ? (
					<section className="mt-6 space-y-6">
						<p className="max-w-2xl text-sm text-fg-muted">{t("warehouse.membersHint")}</p>
						{access === "admin" ? (
							<form className={cardClass} onSubmit={(e) => {
								e.preventDefault();
								void act(async () => {
									await api("/api/warehouse/members", { method: "POST", body: JSON.stringify(memberForm) });
									setMemberForm({ email: "", role: "keeper" });
								}, t("warehouse.saved"));
							}}>
								<div className="flex flex-wrap gap-2">
									<input required type="email" value={memberForm.email} placeholder={t("warehouse.memberEmail")} aria-label={t("warehouse.memberEmail")}
										onChange={(e) => setMemberForm({ ...memberForm, email: e.target.value })} className={`${inputClass} min-w-56 flex-1`} />
									<select value={memberForm.role} aria-label={t("warehouse.memberRole")}
										onChange={(e) => setMemberForm({ ...memberForm, role: e.target.value })} className={inputClass}>
										<option value="keeper">{t("warehouse.role.keeper")}</option>
										<option value="manager">{t("warehouse.role.manager")}</option>
									</select>
									<button type="submit" disabled={busy} className={buttonClass}>{t("warehouse.grant")}</button>
								</div>
							</form>
						) : null}
						{members.length === 0 ? <p className="text-sm text-fg-muted">{t("warehouse.noMembers")}</p> : (
							<ul className="space-y-2">
								{members.map((member) => (
									<li key={member.userId} className={`${cardClass} flex flex-wrap items-center justify-between gap-2 !p-4`}>
										<span className="text-sm">{member.name} <span className="text-fg-muted">{member.email}</span></span>
										<span className="flex items-center gap-2">
											<span className="rounded-full bg-surface-muted px-3 py-1 text-xs">{t(`warehouse.role.${member.role}` as WarehouseStringKey)}</span>
											{access === "admin" ? (
												<button type="button" disabled={busy} className={ghostClass}
													onClick={() => {
												if (!window.confirm(t("warehouse.confirmRemoveMember"))) return;
												void act(async () => { await api(`/api/warehouse/members/${member.userId}`, { method: "DELETE" }); }, t("warehouse.saved"));
											}}>
													{t("warehouse.remove")}
												</button>
											) : null}
										</span>
									</li>
								))}
							</ul>
						)}
					</section>
				) : null}

				{detail ? (
					<section className={`${cardClass} mt-6`} aria-label={t("warehouse.itemDetail")}>
						<div className="flex flex-wrap items-start justify-between gap-3">
							<div>
								<h2 className="text-base font-semibold"><span className="font-mono">{detail.item.sku}</span> — {detail.item.name}</h2>
								<p className="mt-1 text-sm text-fg-muted">
									{t("warehouse.total")}: {formatQtyMilli(detail.item.totalMilli)} {detail.item.unit}
									{detail.item.ean ? ` · EAN ${detail.item.ean}` : ""}
									{detail.item.externalRef ? ` · ${detail.item.externalRef}` : ""}
								</p>
								{detail.item.description ? <p className="mt-1 text-sm">{detail.item.description}</p> : null}
							</div>
							<Barcode item={detail.item} />
						</div>
						{detail.stock.length ? (
							<ul className="mt-3 space-y-1 text-sm">
								{detail.stock.map((row, index) => (
									<li key={index}>{row.warehouseCode}{row.locationLabel ? ` / ${row.locationLabel}` : ""}{row.batch ? ` · ${row.batch}` : ""}{row.expiryDate ? ` · ${row.expiryDate}` : ""}: <strong>{formatQtyMilli(row.qtyMilli)} {row.unit}</strong></li>
								))}
							</ul>
						) : <p className="mt-3 text-sm text-fg-muted">{t("warehouse.empty")}</p>}
						{detail.movements.length ? (
							<ul className="mt-3 space-y-1 border-t border-line pt-3 text-xs text-fg-muted">
								{detail.movements.slice(0, 10).map((movement) => (
									<li key={movement.id}>
										{new Date(movement.createdAt).toLocaleString(locale)} · {t(`warehouse.movement.${movement.kind}` as WarehouseStringKey)} {movement.qtyDeltaMilli > 0 ? "+" : ""}{formatQtyMilli(movement.qtyDeltaMilli)} {movement.unit} @ {movement.warehouseCode}{movement.locationCode ? `/${movement.locationCode}` : ""}{movement.reason ? ` — ${movement.reason}` : ""}
									</li>
								))}
							</ul>
						) : null}
						<div className="mt-4 flex gap-2">
							<button type="button" className={ghostClass} onClick={() => setLabelItem(detail.item)}>{t("warehouse.label")}</button>
							<button type="button" className={ghostClass} onClick={() => setDetail(null)}>{t("warehouse.close")}</button>
						</div>
					</section>
				) : null}

				{labelItem ? (
					<section className={`${cardClass} mt-6`}>
						<style>{`@media print { body * { visibility: hidden; } #warehouse-label, #warehouse-label * { visibility: visible; } #warehouse-label { position: absolute; inset: 0 auto auto 0; } }`}</style>
						<div id="warehouse-label">
							<Barcode item={labelItem} />
						</div>
						<div className="mt-3 flex gap-2">
							<button type="button" className={buttonClass} onClick={() => window.print()}>{t("warehouse.printLabel")}</button>
							<button type="button" className={ghostClass} onClick={() => setLabelItem(null)}>{t("warehouse.close")}</button>
						</div>
					</section>
				) : null}
			</main>
		</div>
	);
}
