"use client";

import type { AccountingSettings, Invoice, PartnerSnapshot } from "@/lib/accounting/core";
import { authFetch } from "@/lib/auth/client";

export type InvoiceListItem = Invoice & { effectiveStatus: string; outstandingMinor: number };
export type PartnerOption = PartnerSnapshot & { id: string };
export type { AccountingSettings };

/** Download an authenticated export (CSV/ISDOC) as a file. */
export async function downloadExport(path: string, filename: string): Promise<void> {
	const response = await authFetch(path, { cache: "no-store" });
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	const blob = await response.blob();
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	link.click();
	URL.revokeObjectURL(url);
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await authFetch(path, {
		...init,
		headers: { "Content-Type": "application/json", ...init?.headers },
		cache: "no-store",
	});
	const data = (await response.json().catch(() => ({}))) as T & { error?: string };
	if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
	return data;
}

export const inputClass =
	"w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm outline-none focus:border-teal-500";
export const labelClass = "block text-xs font-medium text-fg-muted";
export const buttonClass =
	"rounded-full border border-line px-4 py-1.5 text-sm hover:bg-surface-muted disabled:opacity-60";
export const primaryClass =
	"rounded-full bg-teal-600 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60";
