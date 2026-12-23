"use client";

/**
 * Admin -> Backups off-site copy (patch46 segment C): copy a finished backup
 * to an S3/WebDAV external-storage mount. This is where the old OpenMarket
 * "backups-s3-webdav" entry lives now; mounts themselves are connected in
 * Drive -> External storage.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { authFetch } from "@/lib/auth/client";
import type { BackupItem } from "@/app/(admin)/backups/types";

type Mount = { id: string; name: string; kind: string; readOnly: boolean; enabled: boolean; implemented: boolean };

const STRINGS = {
	en: {
		title: "Off-site copy (S3 / WebDAV)",
		description:
			"Copy a finished backup to an external storage you connected in Drive. The backup stays in the instance bucket too; the external-upload size limit applies.",
		backup: "Backup",
		storage: "External storage",
		folder: "Folder on the storage",
		copy: "Copy backup",
		copying: "Copying…",
		done: "Copied to {path} ({size} bytes).",
		failed: "Copy failed.",
		noMounts: "No writable S3/WebDAV storage is connected yet.",
		connect: "Connect external storage in Drive",
		noBackups: "No finished backup to copy yet — run a backup first.",
	},
	cs: {
		title: "Kopie mimo server (S3 / WebDAV)",
		description:
			"Zkopírujte hotovou zálohu na externí úložiště připojené v Drive. Záloha zůstane i v bucketu instance; platí limit velikosti externího uploadu.",
		backup: "Záloha",
		storage: "Externí úložiště",
		folder: "Složka na úložišti",
		copy: "Kopírovat zálohu",
		copying: "Kopíruji…",
		done: "Zkopírováno do {path} ({size} B).",
		failed: "Kopírování selhalo.",
		noMounts: "Zatím není připojené žádné zapisovatelné S3/WebDAV úložiště.",
		connect: "Připojit externí úložiště v Drive",
		noBackups: "Zatím není žádná hotová záloha ke kopírování — nejdřív zálohu spusťte.",
	},
} as const;

export function ExternalCopyCard({ backups }: { backups: BackupItem[] }) {
	const { locale } = useLanguage();
	const t = STRINGS[locale.toLocaleLowerCase().startsWith("cs") ? "cs" : "en"];
	const [mounts, setMounts] = useState<Mount[] | null>(null);
	const [mountId, setMountId] = useState("");
	const [backupId, setBackupId] = useState("");
	const [folder, setFolder] = useState("open-workspace-backups");
	const [busy, setBusy] = useState(false);
	const [result, setResult] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const finished = backups.filter((backup) => backup.status === "completed");

	useEffect(() => {
		authFetch("/api/drive/external", { cache: "no-store" })
			.then(async (response) => {
				if (!response.ok) return;
				const data = (await response.json()) as { mounts?: Mount[] };
				const writable = (data.mounts ?? []).filter(
					(mount) => mount.enabled && mount.implemented && !mount.readOnly && (mount.kind === "s3" || mount.kind === "webdav"),
				);
				setMounts(writable);
				setMountId((current) => current || writable[0]?.id || "");
			})
			.catch(() => setMounts([]));
	}, []);

	useEffect(() => {
		setBackupId((current) => current || finished[0]?.id || "");
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [backups.length]);

	async function copy() {
		if (!mountId || !backupId) return;
		setBusy(true);
		setResult(null);
		setError(null);
		try {
			const response = await authFetch(`/api/backups/${encodeURIComponent(backupId)}/external-copy`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mountId, folder }),
			});
			const data = (await response.json().catch(() => ({}))) as { path?: string; size?: number; error?: string };
			if (!response.ok) throw new Error(data.error ?? t.failed);
			setResult(t.done.replace("{path}", data.path ?? "").replace("{size}", String(data.size ?? 0)));
		} catch (e) {
			setError(e instanceof Error ? e.message : t.failed);
		} finally {
			setBusy(false);
		}
	}

	return (
		<Card className="rounded-3xl p-6">
			<CardHeader className="py-0">
				<CardTitle>{t.title}</CardTitle>
				<CardDescription className="mt-1">{t.description}</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4 pt-5">
				{mounts !== null && mounts.length === 0 ? (
					<p className="text-sm text-neutral-500">
						{t.noMounts}{" "}
						<Link href="/drive" className="font-medium text-blue-700 hover:underline dark:text-blue-300">
							{t.connect}
						</Link>
					</p>
				) : finished.length === 0 ? (
					<p className="text-sm text-neutral-500">{t.noBackups}</p>
				) : (
					<div className="flex flex-wrap items-end gap-3">
						<div className="min-w-56 flex-1">
							<Label htmlFor="external-copy-backup">{t.backup}</Label>
							<Select
								id="external-copy-backup"
								value={backupId}
								onChange={(event) => setBackupId(event.target.value)}
								className="mt-1 h-10 w-full px-2 text-sm"
							>
								{finished.map((backup) => (
									<option key={backup.id} value={backup.id}>
										{backup.filename ?? backup.id}
									</option>
								))}
							</Select>
						</div>
						<div className="min-w-56 flex-1">
							<Label htmlFor="external-copy-mount">{t.storage}</Label>
							<Select
								id="external-copy-mount"
								value={mountId}
								onChange={(event) => setMountId(event.target.value)}
								className="mt-1 h-10 w-full px-2 text-sm"
							>
								{(mounts ?? []).map((mount) => (
									<option key={mount.id} value={mount.id}>
										{mount.name} ({mount.kind})
									</option>
								))}
							</Select>
						</div>
						<div className="min-w-48 flex-1">
							<Label htmlFor="external-copy-folder">{t.folder}</Label>
							<Input
								id="external-copy-folder"
								value={folder}
								onChange={(event) => setFolder(event.target.value)}
								className="mt-1"
							/>
						</div>
						<Button onClick={() => void copy()} disabled={busy || !mountId || !backupId}>
							{busy ? t.copying : t.copy}
						</Button>
					</div>
				)}
				{result && <p role="status" className="text-sm text-green-700 dark:text-green-300">{result}</p>}
				{error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
			</CardContent>
		</Card>
	);
}
