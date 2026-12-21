"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Alert, Badge, Button } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { warehouseText, type WarehouseStringKey } from "@/lib/warehouse/i18n";
import { WarehouseShell } from "@/components/warehouse/warehouse-shell";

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
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const [wh, loc] = await Promise.all([
				authFetch("/api/warehouse/warehouses", { cache: "no-store" }),
				authFetch("/api/warehouse/locations", { cache: "no-store" }),
			]);
			if (wh.ok) {
				const d = (await wh.json()) as { warehouses?: Warehouse[] };
				setWarehouses(d.warehouses ?? []);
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
					<a href="/api/warehouse/export?entity=items" className="rounded-full border border-line px-4 py-2 text-xs font-medium hover:bg-surface-muted">
						{isCs ? "Export položek (CSV)" : "Export items (CSV)"}
					</a>
					<a href="/api/warehouse/export?entity=stock" className="rounded-full border border-line px-4 py-2 text-xs font-medium hover:bg-surface-muted">
						{isCs ? "Export stavu skladu (CSV)" : "Export stock (CSV)"}
					</a>
				</div>
			</section>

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
