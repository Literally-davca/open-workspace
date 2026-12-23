"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Alert, Badge, Button, Input, Select, Textarea } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { warehouseText, type WarehouseStringKey } from "@/lib/warehouse/i18n";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";
import {
	canManageUi, canWriteStockUi, FieldLabel, jsonInit, warehouseApi,
	type WarehouseAccessLevel,
} from "@/components/warehouse/warehouse-ui";

type Warehouse = { id: string; code: string; name: string; address: string; archived: boolean };
type Location = { id: string; warehouseId: string; code: string; label: string };

export default function WarehouseSettingsPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const t = useCallback(
		(key: WarehouseStringKey, vars?: Record<string, string | number>) => warehouseText(locale, key, vars),
		[locale],
	);
	const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
	const [locations, setLocations] = useState<Location[]>([]);
	const [access, setAccess] = useState<WarehouseAccessLevel | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [newWarehouse, setNewWarehouse] = useState({ code: "", name: "", address: "" });
	const [newLocation, setNewLocation] = useState({ warehouseId: "", code: "", name: "", zone: "", rack: "", shelf: "", bin: "" });
	const [importKind, setImportKind] = useState<"items" | "stock">("items");
	const [importCsv, setImportCsv] = useState("");
	const [busy, setBusy] = useState(false);

	const load = useCallback(async () => {
		try {
			const [wh, loc] = await Promise.all([
				authFetch("/api/warehouse/warehouses", { cache: "no-store" }),
				authFetch("/api/warehouse/locations", { cache: "no-store" }),
			]);
			if (wh.ok) {
				const d = (await wh.json()) as { warehouses?: Warehouse[]; access?: WarehouseAccessLevel };
				setWarehouses(d.warehouses ?? []);
				setAccess(d.access ?? null);
			}
			if (loc.ok) {
				const d = (await loc.json()) as { locations?: Location[] };
				setLocations(d.locations ?? []);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load settings");
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	async function deleteWarehouse(warehouse: Warehouse) {
		if (!window.confirm(t("warehouse.confirmDelete", { name: warehouse.code }))) return;
		await authFetch(`/api/warehouse/warehouses/${warehouse.id}`, { method: "DELETE" });
		await load();
	}

	async function deleteLocation(location: Location) {
		if (!window.confirm(t("warehouse.confirmDelete", { name: location.code }))) return;
		await authFetch(`/api/warehouse/locations/${location.id}`, { method: "DELETE" });
		await load();
	}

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

	return (
		<WarehouseShell>
			<h1 className="text-xl font-semibold text-fg">{isCs ? "Nastavení skladu, lokace & CSV" : "Warehouse Settings, Locations & CSV"}</h1>
			{error ? <Alert tone="danger" className="mt-4">{error}</Alert> : null}

			<section className="mt-5 rounded-2xl border border-line bg-surface p-5 shadow-sm">
				<h2 className="text-sm font-semibold text-fg">{isCs ? "Sklady" : "Warehouses"} ({warehouses.length})</h2>
				<div className="mt-3 divide-y divide-line text-sm">
					{warehouses.map((w) => (
						<div key={w.id} className="flex items-center justify-between py-2">
							<div>
								<span className="font-mono text-xs text-fg-muted">{w.code}</span>{" "}
								<span className="font-medium text-fg">{w.name}</span>
								{w.address ? <span className="ml-2 text-xs text-fg-muted">{w.address}</span> : null}
							</div>
							<div className="flex items-center gap-2">
								{w.archived ? <Badge variant="secondary">archived</Badge> : null}
								<Button variant="ghost" size="sm" onClick={() => void deleteWarehouse(w)}>
									{isCs ? "Smazat" : "Delete"}
								</Button>
							</div>
						</div>
					))}
				</div>
			</section>

			{canManageUi(access) ? (
				<section className="mt-5 rounded-2xl border border-line bg-surface p-5 shadow-sm">
					<h2 className="text-sm font-semibold text-fg">{isCs ? "Nový sklad" : "New warehouse"}</h2>
					<div className="mt-3 grid gap-3 sm:grid-cols-3">
						<FieldLabel label={isCs ? "Kód" : "Code"}>
							<Input value={newWarehouse.code}
								onChange={(e) => setNewWarehouse({ ...newWarehouse, code: e.target.value })} placeholder="MAIN" />
						</FieldLabel>
						<FieldLabel label={isCs ? "Název" : "Name"}>
							<Input value={newWarehouse.name}
								onChange={(e) => setNewWarehouse({ ...newWarehouse, name: e.target.value })} />
						</FieldLabel>
						<FieldLabel label={isCs ? "Adresa" : "Address"}>
							<Input value={newWarehouse.address}
								onChange={(e) => setNewWarehouse({ ...newWarehouse, address: e.target.value })} />
						</FieldLabel>
					</div>
					<Button className="mt-3" disabled={busy || !newWarehouse.code.trim() || !newWarehouse.name.trim()}
						onClick={() => void act(async () => {
							await warehouseApi("/api/warehouse/warehouses", jsonInit("POST", newWarehouse));
							setNewWarehouse({ code: "", name: "", address: "" });
						}, isCs ? "Sklad vytvořen" : "Warehouse created")}>
						{isCs ? "Vytvořit sklad" : "Create warehouse"}
					</Button>

					<h2 className="mt-6 text-sm font-semibold text-fg">{isCs ? "Nová lokace" : "New location"}</h2>
					<div className="mt-3 grid gap-3 sm:grid-cols-3">
						<FieldLabel label={isCs ? "Sklad" : "Warehouse"}>
							<Select value={newLocation.warehouseId} aria-label="Warehouse"
								onChange={(e) => setNewLocation({ ...newLocation, warehouseId: e.target.value })}>
								<option value="">{isCs ? "Vyberte sklad…" : "Choose warehouse…"}</option>
								{warehouses.filter((w) => !w.archived).map((w) => (
									<option key={w.id} value={w.id}>{w.code} — {w.name}</option>
								))}
							</Select>
						</FieldLabel>
						<FieldLabel label={isCs ? "Kód lokace" : "Location code"}>
							<Input value={newLocation.code} placeholder="A-R3-S2"
								onChange={(e) => setNewLocation({ ...newLocation, code: e.target.value })} />
						</FieldLabel>
						<FieldLabel label={isCs ? "Název" : "Name"}>
							<Input value={newLocation.name}
								onChange={(e) => setNewLocation({ ...newLocation, name: e.target.value })} />
						</FieldLabel>
						{(["zone", "rack", "shelf", "bin"] as const).map((part) => (
							<FieldLabel key={part} label={part}>
								<Input value={newLocation[part]}
									onChange={(e) => setNewLocation({ ...newLocation, [part]: e.target.value })} />
							</FieldLabel>
						))}
					</div>
					<Button className="mt-3" disabled={busy || !newLocation.warehouseId || !newLocation.code.trim()}
						onClick={() => void act(async () => {
							const { warehouseId, ...body } = newLocation;
							await warehouseApi(`/api/warehouse/warehouses/${warehouseId}/locations`, jsonInit("POST", body));
							setNewLocation({ warehouseId: "", code: "", name: "", zone: "", rack: "", shelf: "", bin: "" });
						}, isCs ? "Lokace vytvořena" : "Location created")}>
						{isCs ? "Vytvořit lokaci" : "Create location"}
					</Button>
				</section>
			) : null}

			<section className="mt-5 rounded-2xl border border-line bg-surface p-5 shadow-sm">
				<h2 className="text-sm font-semibold text-fg">{isCs ? "Lokace" : "Locations"} ({locations.length})</h2>
				<div className="mt-3 flex flex-wrap gap-2">
					{locations.map((l) => (
						<span key={l.id} className="inline-flex items-center gap-1">
							<Badge variant="secondary">{l.code}{l.label ? ` · ${l.label}` : ""}</Badge>
							<button type="button" onClick={() => void deleteLocation(l)} className="text-xs text-fg-muted hover:text-red-600" aria-label="Delete location">×</button>
						</span>
					))}
				</div>
			</section>

			<section className="mt-5 rounded-2xl border border-line bg-surface p-5 shadow-sm">
				<h2 className="text-sm font-semibold text-fg">CSV Export</h2>
				<div className="mt-3 flex flex-wrap gap-2">
					<a href="/api/warehouse/export?kind=items" className="rounded-full border border-line px-4 py-2 text-xs font-medium hover:bg-surface-muted">
						{isCs ? "Export položek (CSV)" : "Export items (CSV)"}
					</a>
					<a href="/api/warehouse/export?kind=stock" className="rounded-full border border-line px-4 py-2 text-xs font-medium hover:bg-surface-muted">
						{isCs ? "Export stavu skladu (CSV)" : "Export stock (CSV)"}
					</a>
				</div>
			</section>

			{canWriteStockUi(access) ? (
				<section className="mt-5 rounded-2xl border border-line bg-surface p-5 shadow-sm">
					<h2 className="text-sm font-semibold text-fg">CSV Import</h2>
					<div className="mt-3 flex flex-wrap items-center gap-2">
						<Select value={importKind} aria-label="Import kind"
							onChange={(e) => setImportKind(e.target.value as "items" | "stock")}>
							<option value="items">{isCs ? "Položky" : "Items"}</option>
							<option value="stock">{isCs ? "Počáteční stav" : "Opening stock"}</option>
						</Select>
						<input type="file" accept=".csv,text/csv" className="text-xs text-fg-muted"
							onChange={(e) => {
								const file = e.target.files?.[0];
								if (file) void file.text().then(setImportCsv);
							}} />
					</div>
					<Textarea className="mt-3" rows={6} value={importCsv}
						placeholder={importKind === "items" ? "sku,name,unit\nWID-1,Widget,pcs" : "sku,warehouse_code,location_code,qty\nWID-1,MAIN,,10"}
						onChange={(e) => setImportCsv(e.target.value)} />
					<Button className="mt-3" disabled={busy || !importCsv.trim()}
						onClick={() => void act(async () => {
							const result = await warehouseApi<{ created?: number; updated?: number; applied?: number; errors?: unknown[] }>(
								"/api/warehouse/import", jsonInit("POST", { kind: importKind, csv: importCsv }));
							const done = result.applied ?? ((result.created ?? 0) + (result.updated ?? 0));
							toast.success(`${done} ${isCs ? "řádků" : "rows"} · ${result.errors?.length ?? 0} ${isCs ? "chyb" : "errors"}`);
							setImportCsv("");
						}, isCs ? "Import dokončen" : "Import finished")}>
						{isCs ? "Importovat" : "Import"}
					</Button>
				</section>
			) : null}

			<section className="mt-5 rounded-2xl border border-line bg-surface p-5 shadow-sm">
				<h2 className="text-sm font-semibold text-fg">{isCs ? "Přístupy a role" : "Access & Roles"}</h2>
				<p className="mt-1 text-xs text-fg-muted">
					{isCs
						? "Role skladu (čtení / skladník = zápis / správce) jsou napojené na centrální matici oprávnění v Admin → Plugins."
						: "Warehouse roles (Read / Keeper = Write / Manager) map onto the central Module Access Matrix in Admin → Plugins."}
				</p>
				<Link href="/plugins" className="mt-3 inline-block text-xs font-semibold text-teal-600 hover:underline">
					{isCs ? "Otevřít matici oprávnění →" : "Open Module Access Matrix →"}
				</Link>
			</section>
		</WarehouseShell>
	);
}
