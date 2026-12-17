import { authFetch } from "@/lib/auth/client";
import { formatUserDate } from "@/lib/time/utils";
import type { AuditFilters, AuditLogPage } from "./types";

export function auditQuery(filters: AuditFilters, extra: Record<string, string> = {}): string {
	const params = new URLSearchParams();
	if (filters.user) params.set("user", filters.user);
	if (filters.category) params.set("category", filters.category);
	if (filters.action) params.set("action", filters.action);
	if (filters.from) params.set("from", new Date(`${filters.from}T00:00:00`).toISOString());
	if (filters.to) params.set("to", new Date(`${filters.to}T23:59:59`).toISOString());
	params.set("page", String(filters.page));
	for (const [key, value] of Object.entries(extra)) params.set(key, value);
	return params.toString();
}

export async function fetchAuditLogs(filters: AuditFilters): Promise<AuditLogPage> {
	const res = await authFetch(`/api/audit-logs?${auditQuery(filters)}`);
	const json = (await res.json()) as Partial<AuditLogPage> & { error?: string };
	if (!res.ok) throw new Error(json.error ?? "Failed to load audit log");
	return {
		auditLogs: json.auditLogs ?? [],
		total: json.total ?? 0,
		page: json.page ?? 1,
		pageSize: json.pageSize ?? 50,
		actions: json.actions ?? [],
		retentionDays: json.retentionDays ?? 365,
	};
}

/** Downloads the filtered export (CSV or JSON) through the authenticated fetch, so no token rides in a URL. */
export async function downloadAuditExport(filters: AuditFilters, format: "csv" | "json"): Promise<void> {
	const res = await authFetch(`/api/audit-logs?${auditQuery(filters, { export: format })}`);
	if (!res.ok) throw new Error("Export failed");
	const blob = await res.blob();
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = `audit-log.${format}`;
	link.click();
	URL.revokeObjectURL(url);
}

export async function saveAuditRetention(days: number): Promise<void> {
	const res = await authFetch("/api/audit-logs", {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ retentionDays: days }),
	});
	if (!res.ok) throw new Error("Failed to save retention");
}

export function formatAuditDate(value: string): string {
	return formatUserDate(value, { dateStyle: "medium", timeStyle: "short" });
}

/** Short human summary of the metadata; ids and addresses stay available in the export. */
export function summarizeMetadata(metadata: AuditLogPage["auditLogs"][number]["metadata"]): string {
	const parts: string[] = [];
	for (const [key, value] of Object.entries(metadata)) {
		if (value === null || key === "userAgent") continue;
		parts.push(`${key}: ${Array.isArray(value) ? value.join(", ") : String(value)}`);
	}
	return parts.join(" · ");
}
