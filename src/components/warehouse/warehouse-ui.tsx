"use client";

/* Shared bits for the OpenWarehouse sub-pages: API helper, pager, pickers. */

import { useEffect, useState } from "react";
import { Button } from "@/design-system";
import { authFetch } from "@/lib/auth/client";

export async function warehouseApi<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await authFetch(path, { cache: "no-store", ...init });
	const data = (await response.json().catch(() => ({}))) as { error?: string } & T;
	if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
	return data;
}

export const jsonInit = (method: string, body: unknown): RequestInit => ({
	method,
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(body),
});

export type WarehouseOption = { id: string; code: string; name: string; archived?: boolean };
export type LocationOption = { id: string; warehouseId: string; code: string; label: string; archived?: boolean };
export type ItemOption = { id: string; sku: string; name: string; unit: string; archived?: boolean };
export type WarehouseAccessLevel = "admin" | "manager" | "keeper" | "reader";

export const canWriteStockUi = (access: WarehouseAccessLevel | null) =>
	access === "admin" || access === "manager" || access === "keeper";
export const canManageUi = (access: WarehouseAccessLevel | null) =>
	access === "admin" || access === "manager";

/** Warehouses + locations + the viewer's access level, for forms and gating. */
export function useWarehouseMeta() {
	const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
	const [locations, setLocations] = useState<LocationOption[]>([]);
	const [access, setAccess] = useState<WarehouseAccessLevel | null>(null);
	useEffect(() => {
		let active = true;
		Promise.all([
			warehouseApi<{ warehouses: WarehouseOption[]; access: WarehouseAccessLevel }>("/api/warehouse/warehouses"),
			warehouseApi<{ locations: LocationOption[] }>("/api/warehouse/locations"),
		])
			.then(([wh, loc]) => {
				if (!active) return;
				setWarehouses((wh.warehouses ?? []).filter((w) => !w.archived));
				setAccess(wh.access ?? null);
				setLocations((loc.locations ?? []).filter((l) => !l.archived));
			})
			.catch(() => undefined);
		return () => { active = false; };
	}, []);
	return { warehouses, locations, access };
}

export function useItemOptions(search: string) {
	const [items, setItems] = useState<ItemOption[]>([]);
	useEffect(() => {
		let active = true;
		const params = new URLSearchParams({ limit: "200" });
		if (search.trim()) params.set("search", search.trim());
		warehouseApi<{ items: ItemOption[] }>(`/api/warehouse/items?${params.toString()}`)
			.then((data) => { if (active) setItems(data.items ?? []); })
			.catch(() => undefined);
		return () => { active = false; };
	}, [search]);
	return items;
}

export function WarehousePager({
	offset, pageSize, count, isCs, onOffset,
}: {
	offset: number; pageSize: number; count: number; isCs: boolean;
	onOffset: (offset: number) => void;
}) {
	return (
		<div className="mt-4 flex items-center justify-between text-xs text-fg-muted">
			<Button variant="ghost" size="sm" disabled={offset === 0}
				onClick={() => onOffset(Math.max(0, offset - pageSize))}>
				{isCs ? "← Předchozí" : "← Previous"}
			</Button>
			<span>{offset + 1}–{offset + count}</span>
			<Button variant="ghost" size="sm" disabled={count < pageSize}
				onClick={() => onOffset(offset + pageSize)}>
				{isCs ? "Další →" : "Next →"}
			</Button>
		</div>
	);
}

export function FieldLabel({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<label className="block">
			<span className="mb-1 block text-xs font-medium text-fg-muted">{label}</span>
			{children}
		</label>
	);
}
