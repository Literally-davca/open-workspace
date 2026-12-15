import { authFetch } from "@/lib/auth/client";
import { formatUserDate } from "@/lib/time/utils";
import type { BackupItem, BackupsResponse, BackupSettings } from "./types";
import { prepareUpload } from "@/lib/uploads/client";
import type { RestorePreview } from "@/lib/backups/preview";

export const WEEKDAYS = [
	{ value: 0, labelKey: "weekday.0" as const },
	{ value: 1, labelKey: "weekday.1" as const },
	{ value: 2, labelKey: "weekday.2" as const },
	{ value: 3, labelKey: "weekday.3" as const },
	{ value: 4, labelKey: "weekday.4" as const },
	{ value: 5, labelKey: "weekday.5" as const },
	{ value: 6, labelKey: "weekday.6" as const },
];

export async function fetchBackups(): Promise<BackupsResponse> {
	const response = await authFetch("/api/backups");
	const data = (await response.json()) as BackupsResponse & { error?: string };
	if (!response.ok) throw new Error(data.error ?? "Failed to load backups");
	return data;
}

export async function saveBackupSettings(settings: BackupSettings): Promise<void> {
	const response = await authFetch("/api/backups", {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(settings),
	});
	const data = (await response.json()) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? "Failed to save backup settings");
}

export async function startBackup(): Promise<void> {
	const response = await authFetch("/api/backups", { method: "POST" });
	const data = (await response.json()) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? "Failed to run backup");
}

export async function removeBackup(id: string): Promise<void> {
	const response = await authFetch(`/api/backups/${id}`, { method: "DELETE" });
	const data = (await response.json()) as { error?: string };
	if (!response.ok) throw new Error(data.error ?? "Failed to delete backup");
}

export async function previewRestore(file: File): Promise<RestorePreview> {
	const form = new FormData();
	form.set("backup", file);
	const upload = await prepareUpload(form);
	const response = await authFetch("/api/backups/restore/preview", { method: "POST", ...upload });
	const data = (await response.json()) as { error?: string; preview?: RestorePreview };
	if (!response.ok || !data.preview) throw new Error(data.error ?? "Failed to read the backup");
	return data.preview;
}

/** Restores after the preview: `choices` carries the preview's token and the answer to every conflict. */
export async function restoreBackup(file: File, choices: Record<string, unknown>): Promise<{ missingFiles: string[] }> {
	const form = new FormData();
	form.set("backup", file);
	form.set("choices", JSON.stringify(choices));
	const upload = await prepareUpload(form);
	const response = await authFetch("/api/backups/restore", { method: "POST", ...upload });
	const data = (await response.json()) as { error?: string; missingFiles?: string[] };
	if (!response.ok) throw new Error(data.error ?? "Failed to restore backup");
	// A full restore replaced the sessions too: sign in again. One app's restore leaves them.
	if (!choices.onlyApp) window.location.assign("/login");
	return { missingFiles: data.missingFiles ?? [] };
}

export async function downloadBackup(backup: BackupItem): Promise<void> {
	const response = await authFetch(`/api/backups/${backup.id}/download`);
	if (!response.ok) {
		const data = (await response.json()) as { error?: string };
		throw new Error(data.error ?? "Failed to download backup");
	}
	const blob = await response.blob();
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = backup.filename ?? `${backup.id}.sql`;
	document.body.appendChild(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}

export function formatBackupDate(value: string | null): string {
	if (!value) return "-";
	return formatUserDate(value, {
		dateStyle: "medium",
		timeStyle: "short",
	});
}

export function formatBackupSize(value: number | null): string {
	if (value === null) return "-";
	if (value < 1024) return `${value} B`;
	if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
	return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function getStatusClass(status: BackupItem["status"]): string {
	if (status === "completed") return "border-green-200 bg-green-50 text-green-700";
	if (status === "failed") return "border-red-200 bg-red-50 text-red-700";
	if (status === "running") return "border-blue-200 bg-blue-50 text-blue-700";
	return "border-amber-200 bg-amber-50 text-amber-700";
}

export type FullBackupPreviewResult = {
	manifest: { createdAt: string; appVersion: string | null; database: { tables: number; rows: number }; blobs: { count: number; bytes: number; missing: string[] } };
	preview: RestorePreview;
	driveKeyMatches: boolean;
};

/** Downloads a full-workspace archive; returns how many referenced blobs were missing from storage. */
export async function downloadFullBackup(password: string): Promise<{ missing: number }> {
	const response = await authFetch("/api/backups/full", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(password ? { password } : {}),
	});
	if (!response.ok) {
		const data = (await response.json().catch(() => ({}))) as { error?: string };
		throw new Error(data.error ?? "Failed to create full backup");
	}
	const blob = await response.blob();
	const disposition = response.headers.get("content-disposition") ?? "";
	const filename = disposition.match(/filename="([^"]+)"/)?.[1] ?? "open-workspace-full-backup.owbackup.tar.gz";
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	link.click();
	URL.revokeObjectURL(url);
	return { missing: Number(response.headers.get("x-backup-missing-blobs") ?? 0) };
}

export async function previewFullRestore(file: File, password: string): Promise<FullBackupPreviewResult> {
	const form = new FormData();
	form.set("backup", file);
	if (password) form.set("password", password);
	const upload = await prepareUpload(form);
	const response = await authFetch("/api/backups/full/preview", { method: "POST", ...upload });
	const data = (await response.json()) as FullBackupPreviewResult & { error?: string };
	if (!response.ok) throw new Error(data.error ?? "Failed to read the backup");
	return data;
}

export async function restoreFullBackup(file: File, password: string, choices: Record<string, unknown>): Promise<{ blobsRestored: number; driveKeyMatches: boolean }> {
	const form = new FormData();
	form.set("backup", file);
	form.set("confirm", "restore");
	form.set("choices", JSON.stringify(choices));
	if (password) form.set("password", password);
	const upload = await prepareUpload(form);
	const response = await authFetch("/api/backups/full/restore", { method: "POST", ...upload });
	const data = (await response.json()) as { error?: string; blobsRestored: number; driveKeyMatches: boolean };
	if (!response.ok) throw new Error(data.error ?? "Failed to restore backup");
	return data;
}
