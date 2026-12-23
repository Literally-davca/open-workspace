"use client";

/* Item create/edit form + optional CRM link picker (manager only upstream). */

import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Badge, Button, Checkbox, Input, Select, Textarea } from "@/design-system";
import { formatPriceCents, formatQtyMilli, WAREHOUSE_UNITS } from "@/lib/warehouse/core";
import { FieldLabel, jsonInit, warehouseApi } from "./warehouse-ui";

export type EditableItem = {
	id: string; sku: string; name: string; description?: string; ean: string | null;
	barcode: string; unit: string; minStockMilli: number; priceCents: number | null;
	currency: string; trackBatch: boolean; externalRef: string;
};

type CrmLink = { id: string; crmEntityType: "company" | "deal"; crmEntityId: string; label: string };
type CrmOption = { id: string; label: string };

export function WarehouseItemForm({
	item, isCs, onClose, onSaved,
}: {
	/** null = create a new item. */
	item: EditableItem | null;
	isCs: boolean;
	onClose: () => void;
	onSaved: () => void;
}) {
	const [form, setForm] = useState({
		sku: item?.sku ?? "", name: item?.name ?? "", description: item?.description ?? "",
		ean: item?.ean ?? "", barcode: item?.barcode ?? "", unit: item?.unit ?? "pcs",
		minStock: item ? formatQtyMilli(item.minStockMilli) : "",
		price: item ? formatPriceCents(item.priceCents) : "",
		currency: item?.currency ?? "CZK", trackBatch: item?.trackBatch ?? false,
		externalRef: item?.externalRef ?? "",
	});
	const [saving, setSaving] = useState(false);
	const [crmLinks, setCrmLinks] = useState<CrmLink[]>([]);
	const [crmOptions, setCrmOptions] = useState<{ companies: CrmOption[]; deals: CrmOption[] } | null>(null);
	const [linkType, setLinkType] = useState<"company" | "deal">("company");
	const [linkTarget, setLinkTarget] = useState("");

	useEffect(() => {
		if (!item) return;
		let active = true;
		warehouseApi<{ links: CrmLink[] }>(`/api/warehouse/items/${item.id}/crm-links`)
			.then((data) => { if (active) setCrmLinks(data.links ?? []); })
			.catch(() => undefined);
		// Picker only when CRM is reachable for this viewer; otherwise existing
		// links still render as plain labels and nothing else changes.
		Promise.all([
			warehouseApi<{ items: { id: string; name: string }[] }>("/api/crm/companies?limit=200"),
			warehouseApi<{ items: { id: string; title: string }[] }>("/api/crm/deals?limit=200"),
		])
			.then(([companies, deals]) => {
				if (!active) return;
				setCrmOptions({
					companies: (companies.items ?? []).map((c) => ({ id: c.id, label: c.name })),
					deals: (deals.items ?? []).map((d) => ({ id: d.id, label: d.title })),
				});
			})
			.catch(() => { if (active) setCrmOptions({ companies: [], deals: [] }); });
		return () => { active = false; };
	}, [item]);

	async function save() {
		setSaving(true);
		try {
			const payload = {
				sku: form.sku, name: form.name, description: form.description,
				ean: form.ean || undefined, barcode: form.barcode, unit: form.unit,
				minStock: form.minStock || undefined, price: form.price || undefined,
				currency: form.currency, trackBatch: form.trackBatch, externalRef: form.externalRef,
			};
			if (item) await warehouseApi(`/api/warehouse/items/${item.id}`, jsonInit("PATCH", payload));
			else await warehouseApi("/api/warehouse/items", jsonInit("POST", payload));
			toast.success(isCs ? "Položka uložena" : "Item saved");
			onSaved();
			onClose();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		} finally {
			setSaving(false);
		}
	}

	async function addLink() {
		if (!item || !linkTarget) return;
		try {
			const data = await warehouseApi<{ links: CrmLink[] }>(
				`/api/warehouse/items/${item.id}/crm-links`,
				jsonInit("POST", { crmEntityType: linkType, crmEntityId: linkTarget }));
			setCrmLinks(data.links ?? []);
			setLinkTarget("");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		}
	}

	async function removeLink(linkId: string) {
		if (!item) return;
		try {
			const data = await warehouseApi<{ links: CrmLink[] }>(
				`/api/warehouse/items/${item.id}/crm-links?linkId=${encodeURIComponent(linkId)}`,
				{ method: "DELETE" });
			setCrmLinks(data.links ?? []);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		}
	}

	return (
		<section className="mt-4 rounded-2xl border border-line bg-surface p-4 shadow-sm">
			<h2 className="text-sm font-semibold text-fg">
				{item ? (isCs ? "Upravit položku" : "Edit item") : (isCs ? "Nová položka" : "New item")}
			</h2>
			<div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
				<FieldLabel label="SKU">
					<Input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />
				</FieldLabel>
				<FieldLabel label={isCs ? "Název" : "Name"}>
					<Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
				</FieldLabel>
				<FieldLabel label={isCs ? "Jednotka" : "Unit"}>
					<Select value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} aria-label="Unit">
						{WAREHOUSE_UNITS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
					</Select>
				</FieldLabel>
				<FieldLabel label="EAN-13">
					<Input value={form.ean} onChange={(e) => setForm({ ...form, ean: e.target.value })} />
				</FieldLabel>
				<FieldLabel label={isCs ? "Další čárový kód" : "Extra barcode"}>
					<Input value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} />
				</FieldLabel>
				<FieldLabel label={isCs ? "Minimální zásoba" : "Minimum stock"}>
					<Input value={form.minStock} inputMode="decimal"
						onChange={(e) => setForm({ ...form, minStock: e.target.value })} />
				</FieldLabel>
				<FieldLabel label={isCs ? "Cena" : "Price"}>
					<Input value={form.price} inputMode="decimal"
						onChange={(e) => setForm({ ...form, price: e.target.value })} />
				</FieldLabel>
				<FieldLabel label={isCs ? "Měna" : "Currency"}>
					<Input value={form.currency} maxLength={3}
						onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} />
				</FieldLabel>
				<FieldLabel label={isCs ? "Externí reference" : "External reference"}>
					<Input value={form.externalRef} onChange={(e) => setForm({ ...form, externalRef: e.target.value })} />
				</FieldLabel>
			</div>
			<FieldLabel label={isCs ? "Popis" : "Description"}>
				<Textarea value={form.description} rows={2}
					onChange={(e) => setForm({ ...form, description: e.target.value })} />
			</FieldLabel>
			<label className="mt-3 flex items-center gap-2 text-sm text-fg">
				<Checkbox checked={form.trackBatch}
					onChange={(event) => setForm({ ...form, trackBatch: event.target.checked })} />
				{isCs ? "Sledovat šarže" : "Track batches"}
			</label>
			<div className="mt-4 flex gap-2">
				<Button disabled={saving || !form.sku.trim() || !form.name.trim()} onClick={() => void save()}>
					{isCs ? "Uložit" : "Save"}
				</Button>
				<Button variant="ghost" onClick={onClose}>{isCs ? "Zavřít" : "Close"}</Button>
			</div>

			{item ? (
				<div className="mt-5 border-t border-line pt-4">
					<h3 className="text-xs font-semibold uppercase text-fg-muted">
						{isCs ? "Propojení s CRM" : "CRM links"}
					</h3>
					{crmLinks.length === 0 ? (
						<p className="mt-2 text-xs text-fg-muted">
							{isCs ? "Žádná propojení na firmu ani obchod." : "Not linked to any company or deal."}
						</p>
					) : (
						<div className="mt-2 flex flex-wrap gap-2">
							{crmLinks.map((link) => (
								<span key={link.id} className="inline-flex items-center gap-1">
									<Badge variant="secondary">
										{link.crmEntityType === "company" ? (isCs ? "Firma" : "Company") : (isCs ? "Obchod" : "Deal")}
										{": "}{link.label || link.crmEntityId}
									</Badge>
									<button type="button" onClick={() => void removeLink(link.id)}
										className="text-xs text-fg-muted hover:text-red-600" aria-label="Remove link">×</button>
								</span>
							))}
						</div>
					)}
					{crmOptions && (crmOptions.companies.length > 0 || crmOptions.deals.length > 0) ? (
						<div className="mt-3 flex flex-wrap items-center gap-2">
							<Select value={linkType} aria-label="CRM link type"
								onChange={(e) => { setLinkType(e.target.value as "company" | "deal"); setLinkTarget(""); }}>
								<option value="company">{isCs ? "Firma" : "Company"}</option>
								<option value="deal">{isCs ? "Obchod" : "Deal"}</option>
							</Select>
							<Select value={linkTarget} onChange={(e) => setLinkTarget(e.target.value)} aria-label="CRM record">
								<option value="">{isCs ? "Vyberte záznam…" : "Choose record…"}</option>
								{(linkType === "company" ? crmOptions.companies : crmOptions.deals).map((option) => (
									<option key={option.id} value={option.id}>{option.label}</option>
								))}
							</Select>
							<Button size="sm" disabled={!linkTarget} onClick={() => void addLink()}>
								{isCs ? "Propojit" : "Link"}
							</Button>
						</div>
					) : null}
				</div>
			) : null}
		</section>
	);
}
