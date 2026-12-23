"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Alert, Badge, Button, Input, Select } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { formatQtyMilli } from "@/lib/warehouse/core";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";
import {
	canWriteStockUi, FieldLabel, jsonInit, useItemOptions, useWarehouseMeta,
	warehouseApi, WarehousePager,
} from "@/components/warehouse/warehouse-ui";

type TransferLine = {
	id: string; itemId: string; sku: string; itemName: string; unit: string;
	batch: string; expiryDate: string; qtyMilli: number; receivedQtyMilli: number | null;
};
type Transfer = {
	id: string; fromWarehouseCode: string; toWarehouseCode: string;
	fromLocationCode: string; toLocationCode: string;
	status: string; note: string; createdAt: number; lines: TransferLine[];
};
type DraftLine = { itemId: string; qty: string; batch: string; expiryDate: string };

const PAGE_SIZE = 25;
const STATUSES = ["draft", "sent", "received", "cancelled"] as const;
const STATUS_LABEL: Record<string, [string, string]> = {
	draft: ["Koncept", "Draft"], sent: ["Odesláno", "Sent"],
	received: ["Přijato", "Received"], cancelled: ["Zrušeno", "Cancelled"],
};

export default function WarehouseTransfersPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const { warehouses, locations, access } = useWarehouseMeta();
	const [transfers, setTransfers] = useState<Transfer[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [offset, setOffset] = useState(0);
	const [statusFilter, setStatusFilter] = useState("");
	const [creating, setCreating] = useState(false);
	const [busy, setBusy] = useState(false);
	const [itemSearch, setItemSearch] = useState("");
	const itemOptions = useItemOptions(itemSearch);
	const [fromWarehouseId, setFromWarehouseId] = useState("");
	const [fromLocationId, setFromLocationId] = useState("");
	const [toWarehouseId, setToWarehouseId] = useState("");
	const [toLocationId, setToLocationId] = useState("");
	const [note, setNote] = useState("");
	const [lines, setLines] = useState<DraftLine[]>([{ itemId: "", qty: "", batch: "", expiryDate: "" }]);
	const [receivedQty, setReceivedQty] = useState<Record<string, string>>({});

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
			if (statusFilter) params.set("status", statusFilter);
			const data = await warehouseApi<{ transfers: Transfer[] }>(`/api/warehouse/transfers?${params.toString()}`);
			setTransfers(data.transfers ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load transfers");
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

	async function create() {
		await act(async () => {
			await warehouseApi("/api/warehouse/transfers", jsonInit("POST", {
				fromWarehouseId, fromLocationId: fromLocationId || undefined,
				toWarehouseId, toLocationId: toLocationId || undefined,
				note: note || undefined,
				lines: lines.filter((l) => l.itemId && l.qty.trim()).map((l) => ({
					itemId: l.itemId, qty: l.qty, batch: l.batch || undefined, expiryDate: l.expiryDate || undefined,
				})),
			}));
			setCreating(false);
			setLines([{ itemId: "", qty: "", batch: "", expiryDate: "" }]);
			setNote("");
			setOffset(0);
		}, isCs ? "Převodka vytvořena" : "Transfer created");
	}

	const warehouseSelect = (
		label: string, value: string, onChange: (v: string) => void,
		locationValue: string, onLocation: (v: string) => void,
	) => (
		<>
			<FieldLabel label={label}>
				<Select value={value} onChange={(e) => { onChange(e.target.value); onLocation(""); }} aria-label={label}>
					<option value="">{isCs ? "Vyberte sklad…" : "Choose warehouse…"}</option>
					{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
				</Select>
			</FieldLabel>
			<FieldLabel label={`${label} — ${isCs ? "lokace" : "location"}`}>
				<Select value={locationValue} onChange={(e) => onLocation(e.target.value)} aria-label={`${label} location`}>
					<option value="">{isCs ? "Bez lokace" : "No location"}</option>
					{locations.filter((l) => l.warehouseId === value).map((l) => (
						<option key={l.id} value={l.id}>{l.label}</option>
					))}
				</Select>
			</FieldLabel>
		</>
	);

	return (
		<WarehouseShell>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="text-xl font-semibold text-fg">{isCs ? "Převodky mezi sklady" : "Warehouse Transfers"}</h1>
				{canWriteStockUi(access) ? (
					<Button onClick={() => setCreating((v) => !v)}>
						{creating ? (isCs ? "Zavřít" : "Cancel") : (isCs ? "Nová převodka" : "New transfer")}
					</Button>
				) : null}
			</div>

			{creating ? (
				<section className="mt-4 rounded-2xl border border-line bg-surface p-4 shadow-sm">
					<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
						{warehouseSelect(isCs ? "Ze skladu" : "From", fromWarehouseId, setFromWarehouseId, fromLocationId, setFromLocationId)}
						{warehouseSelect(isCs ? "Do skladu" : "To", toWarehouseId, setToWarehouseId, toLocationId, setToLocationId)}
					</div>
					<div className="mt-3 grid gap-3 sm:grid-cols-2">
						<FieldLabel label={isCs ? "Hledat položku" : "Search item"}>
							<Input value={itemSearch} onChange={(e) => setItemSearch(e.target.value)} placeholder="SKU / EAN" />
						</FieldLabel>
						<FieldLabel label={isCs ? "Poznámka" : "Note"}>
							<Input value={note} onChange={(e) => setNote(e.target.value)} />
						</FieldLabel>
					</div>
					<div className="mt-3 space-y-2">
						{lines.map((line, index) => (
							<div key={index} className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr_1fr_auto]">
								<Select value={line.itemId} aria-label="Item"
									onChange={(e) => setLines(lines.map((l, i) => i === index ? { ...l, itemId: e.target.value } : l))}>
									<option value="">{isCs ? "Položka…" : "Item…"}</option>
									{itemOptions.map((item) => (
										<option key={item.id} value={item.id}>{item.sku} — {item.name} ({item.unit})</option>
									))}
								</Select>
								<Input value={line.qty} placeholder={isCs ? "Množství" : "Qty"} inputMode="decimal"
									onChange={(e) => setLines(lines.map((l, i) => i === index ? { ...l, qty: e.target.value } : l))} />
								<Input value={line.batch} placeholder={isCs ? "Šarže" : "Batch"}
									onChange={(e) => setLines(lines.map((l, i) => i === index ? { ...l, batch: e.target.value } : l))} />
								<Input type="date" value={line.expiryDate} aria-label="Expiry"
									onChange={(e) => setLines(lines.map((l, i) => i === index ? { ...l, expiryDate: e.target.value } : l))} />
								<Button variant="ghost" size="sm" disabled={lines.length === 1}
									onClick={() => setLines(lines.filter((_, i) => i !== index))}>×</Button>
							</div>
						))}
					</div>
					<div className="mt-3 flex flex-wrap gap-2">
						<Button variant="ghost" size="sm"
							onClick={() => setLines([...lines, { itemId: "", qty: "", batch: "", expiryDate: "" }])}>
							{isCs ? "+ Řádek" : "+ Line"}
						</Button>
						<Button disabled={busy || !fromWarehouseId || !toWarehouseId || !lines.some((l) => l.itemId && l.qty.trim())}
							onClick={() => void create()}>
							{isCs ? "Vytvořit převodku" : "Create transfer"}
						</Button>
					</div>
				</section>
			) : null}

			<div className="mt-4">
				<Select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setOffset(0); }} aria-label="Status filter">
					<option value="">{isCs ? "Všechny stavy" : "All statuses"}</option>
					{STATUSES.map((status) => (
						<option key={status} value={status}>{isCs ? STATUS_LABEL[status][0] : STATUS_LABEL[status][1]}</option>
					))}
				</Select>
			</div>

			{error ? <Alert tone="danger" className="mt-4">{error}</Alert> : null}
			{loading ? (
				<p className="mt-6 text-sm text-fg-muted">…</p>
			) : (
				<div className="mt-5 space-y-3">
					{transfers.length === 0 ? (
						<p className="rounded-2xl border border-line bg-surface p-6 text-sm text-fg-muted">
							{isCs ? "Žádné převodky." : "No transfers yet."}
						</p>
					) : transfers.map((tr) => (
						<section key={tr.id} className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
							<div className="flex flex-wrap items-center justify-between gap-2 text-sm">
								<div className="font-medium text-fg">
									{tr.fromWarehouseCode}{tr.fromLocationCode ? ` / ${tr.fromLocationCode}` : ""}
									{" → "}
									{tr.toWarehouseCode}{tr.toLocationCode ? ` / ${tr.toLocationCode}` : ""}
									<span className="ml-2 text-xs font-normal text-fg-muted">
										{new Date(tr.createdAt).toLocaleString(locale)}
									</span>
								</div>
								<Badge variant="default">{isCs ? (STATUS_LABEL[tr.status]?.[0] ?? tr.status) : (STATUS_LABEL[tr.status]?.[1] ?? tr.status)}</Badge>
							</div>
							{tr.note ? <p className="mt-1 text-xs text-fg-muted">{tr.note}</p> : null}
							<div className="mt-2 divide-y divide-line text-sm">
								{tr.lines.map((line) => (
									<div key={line.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
										<span>
											<span className="font-mono text-xs text-fg-muted">{line.sku}</span>{" "}
											{line.itemName}
											{line.batch ? <span className="text-xs text-fg-muted"> · {line.batch}</span> : null}
										</span>
										<span className="flex items-center gap-2 text-xs text-fg-muted">
											{formatQtyMilli(line.qtyMilli)} {line.unit}
											{line.receivedQtyMilli !== null
												? ` · ${isCs ? "přijato" : "received"} ${formatQtyMilli(line.receivedQtyMilli)}`
												: null}
											{tr.status === "sent" && canWriteStockUi(access) ? (
												<Input className="w-24" inputMode="decimal"
													aria-label={isCs ? "Přijaté množství" : "Received qty"}
													placeholder={formatQtyMilli(line.qtyMilli)}
													value={receivedQty[line.id] ?? ""}
													onChange={(e) => setReceivedQty({ ...receivedQty, [line.id]: e.target.value })} />
											) : null}
										</span>
									</div>
								))}
							</div>
							{canWriteStockUi(access) && (tr.status === "draft" || tr.status === "sent") ? (
								<div className="mt-3 flex flex-wrap gap-2">
									{tr.status === "draft" ? (
										<Button size="sm" disabled={busy}
											onClick={() => void act(
												() => warehouseApi(`/api/warehouse/transfers/${tr.id}`, jsonInit("POST", { action: "send" })),
												isCs ? "Převodka odeslána" : "Transfer sent")}>
											{isCs ? "Odeslat" : "Send"}
										</Button>
									) : (
										<Button size="sm" disabled={busy}
											onClick={() => void act(
												() => warehouseApi(`/api/warehouse/transfers/${tr.id}`, jsonInit("POST", {
													action: "receive",
													received: tr.lines
														.filter((line) => (receivedQty[line.id] ?? "").trim() !== "")
														.map((line) => ({ lineId: line.id, qty: receivedQty[line.id] })),
												})),
												isCs ? "Převodka přijata" : "Transfer received")}>
											{isCs ? "Přijmout" : "Receive"}
										</Button>
									)}
									<Button variant="ghost" size="sm" disabled={busy}
										onClick={() => {
											if (!window.confirm(isCs ? "Zrušit převodku?" : "Cancel this transfer?")) return;
											void act(
												() => warehouseApi(`/api/warehouse/transfers/${tr.id}`, jsonInit("POST", { action: "cancel" })),
												isCs ? "Převodka zrušena" : "Transfer cancelled");
										}}>
										{isCs ? "Zrušit" : "Cancel"}
									</Button>
								</div>
							) : null}
						</section>
					))}
				</div>
			)}
			<WarehousePager offset={offset} pageSize={PAGE_SIZE} count={transfers.length} isCs={isCs} onOffset={setOffset} />
		</WarehouseShell>
	);
}
