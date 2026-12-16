"use client";

import { Checkbox } from "@/design-system";
import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { AlertTriangle, DatabaseBackup, Download, Upload } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	downloadFullBackup,
	previewFullRestore,
	restoreFullBackup,
	type FullBackupPreviewResult,
} from "@/app/(admin)/backups/utils";

/**
 * Full-workspace backup: one archive with the database, every referenced blob and a
 * checksum manifest — enough to restore a fresh installation. Restore always goes
 * through a verified preview and an explicit confirmation; the database restore
 * itself keeps its pre-restore safety backup.
 */
export function FullBackupCard() {
	const { t } = useLanguage();
	const fileInput = useRef<HTMLInputElement | null>(null);
	const [password, setPassword] = useState("");
	const [file, setFile] = useState<File | null>(null);
	const [preview, setPreview] = useState<FullBackupPreviewResult | null>(null);
	const [confirmed, setConfirmed] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);

	const create = useMutation({
		mutationFn: () => downloadFullBackup(password),
		onSuccess: ({ missing }) => setNotice(missing ? t("backup.full.missingBlobs", { count: missing }) : t("backup.full.created")),
	});
	const previewMutation = useMutation({
		mutationFn: (selected: File) => previewFullRestore(selected, password),
		onSuccess: (result) => { setPreview(result); setConfirmed(false); setNotice(null); },
	});
	const restore = useMutation({
		mutationFn: () => restoreFullBackup(file as File, password, { token: preview?.preview.token }),
		onSuccess: (result) => {
			setNotice(t("backup.full.restored", { count: result.blobsRestored }));
			setPreview(null);
			setFile(null);
			setConfirmed(false);
		},
	});
	const error = create.error || previewMutation.error || restore.error;

	return (
		<Card className="rounded-3xl border-0 bg-white p-6 dark:bg-neutral-900">
			<CardHeader className="py-0">
				<CardTitle className="flex items-center gap-2">
					<DatabaseBackup className="h-5 w-5 text-neutral-500" />
					{t("backup.full.title")}
				</CardTitle>
				<CardDescription>{t("backup.full.description")}</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4 pt-5">
				<div className="max-w-md space-y-2">
					<Label htmlFor="full-backup-password">{t("backup.full.password")}</Label>
					<Input
						id="full-backup-password"
						type="password"
						autoComplete="new-password"
						value={password}
						onChange={(event) => setPassword(event.target.value)}
						placeholder={t("backup.full.passwordPlaceholder")}
					/>
					<p className="text-xs text-neutral-500">{t("backup.full.passwordHint")}</p>
				</div>
				<div className="flex flex-wrap gap-2">
					<Button onClick={() => create.mutate()} disabled={create.isPending}>
						<Download className="h-4 w-4" />
						{create.isPending ? t("backup.full.creating") : t("backup.full.create")}
					</Button>
					<Input
						ref={fileInput}
						type="file"
						accept=".gz,.enc,application/gzip,application/octet-stream"
						className="hidden"
						onChange={(event) => {
							const selected = event.target.files?.[0] ?? null;
							event.target.value = "";
							setFile(selected);
							setPreview(null);
							if (selected) previewMutation.mutate(selected);
						}}
					/>
					<Button type="button" variant="outline" onClick={() => fileInput.current?.click()} disabled={previewMutation.isPending}>
						<Upload className="h-4 w-4" />
						{previewMutation.isPending ? t("backup.full.checking") : t("backup.full.restore")}
					</Button>
				</div>

				{preview && file && (
					<div className="space-y-3 rounded-2xl border border-neutral-200 p-4 text-sm dark:border-neutral-800">
						<p className="font-medium text-neutral-900 dark:text-neutral-100">
							{t("backup.full.previewTitle", { file: file.name })}
						</p>
						<ul className="list-disc space-y-1 pl-5 text-neutral-600 dark:text-neutral-300">
							<li>{t("backup.full.previewMade", { date: new Date(preview.manifest.createdAt).toLocaleString(), version: preview.manifest.appVersion ?? "?" })}</li>
							<li>{t("backup.full.previewDatabase", { tables: preview.manifest.database.tables, rows: preview.manifest.database.rows })}</li>
							<li>{t("backup.full.previewBlobs", { count: preview.manifest.blobs.count })}</li>
							{preview.manifest.blobs.missing.length > 0 && (
								<li className="text-amber-700 dark:text-amber-400">{t("backup.full.missingBlobs", { count: preview.manifest.blobs.missing.length })}</li>
							)}
							{!preview.driveKeyMatches && (
								<li className="text-amber-700 dark:text-amber-400">{t("backup.full.keyMismatch")}</li>
							)}
						</ul>
						<p className="flex items-start gap-2 text-amber-800 dark:text-amber-300">
							<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
							{t("backup.full.restoreWarning")}
						</p>
						<label className="flex items-center gap-2 text-neutral-700 dark:text-neutral-200">
							<Checkbox  checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
							{t("backup.full.confirm")}
						</label>
						<Button variant="destructive" disabled={!confirmed || restore.isPending} onClick={() => restore.mutate()}>
							{restore.isPending ? t("backups.restoring") : t("backup.full.restoreNow")}
						</Button>
					</div>
				)}

				{notice && <p role="status" className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200">{notice}</p>}
				{error && (
					<p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
						{error instanceof Error ? error.message : t("backups.operationFailed")}
					</p>
				)}
			</CardContent>
		</Card>
	);
}
