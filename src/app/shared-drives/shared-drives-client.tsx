"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { Select } from "@/design-system";

type SharedDriveMember = { userId: string; role: "manager" | "editor" | "viewer"; addedAt: number; email?: string; name?: string };
type SharedDrive = {
	id: string;
	name: string;
	description: string | null;
	members: SharedDriveMember[];
	myRole: "manager" | "editor" | "viewer" | null;
};

export function SharedDrivesClient() {
	const [drives, setDrives] = useState<SharedDrive[]>([]);
	const [loading, setLoading] = useState(true);
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [memberUserId, setMemberUserId] = useState<Record<string, string>>({});
	const [memberRole, setMemberRole] = useState<Record<string, "manager" | "editor" | "viewer">>({});
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [canCreate, setCanCreate] = useState(false);
	const [backupBusy, setBackupBusy] = useState<string | null>(null);
	const restoreInputRef = useRef<HTMLInputElement | null>(null);
	const restoreTargetRef = useRef<string>("new");

	async function reload() {
		setLoading(true);
		try {
			const res = await authFetch("/api/drive/shared-drives");
			const data = (await res.json()) as { sharedDrives?: SharedDrive[]; canCreate?: boolean; error?: string };
			if (res.ok && data.sharedDrives) { setDrives(data.sharedDrives); setCanCreate(!!data.canCreate); }
			else setError(data.error ?? "Nepodařilo se načíst sdílené disky.");
		} catch {
			setError("Server neodpovídá.");
		} finally {
			setLoading(false);
		}
	}

	useEffect(() => {
		void reload();
	}, []);

	async function onCreate(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		if (!name.trim()) return;
		setError(null);
		const res = await authFetch("/api/drive/shared-drives", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: name.trim(), description: description.trim() || undefined }),
		});
		if (!res.ok) {
			const data = (await res.json().catch(() => ({}))) as { error?: string };
			setError(data.error ?? "Vytvoření disku selhalo.");
			return;
		}
		setName("");
		setDescription("");
		await reload();
	}

	async function onAddMember(driveId: string) {
		const uid = (memberUserId[driveId] ?? "").trim();
		if (!uid) return;
		const res = await authFetch(`/api/drive/shared-drives/${driveId}/members`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userId: uid, role: memberRole[driveId] ?? "editor" }),
		});
		if (res.ok) {
			setMemberUserId((prev) => ({ ...prev, [driveId]: "" }));
			await reload();
		}
	}

	async function onRemoveMember(driveId: string, userId: string) {
		await authFetch(`/api/drive/shared-drives/${driveId}/members?userId=${encodeURIComponent(userId)}`, { method: "DELETE" });
		await reload();
	}

	async function onDeleteDrive(driveId: string) {
		await authFetch(`/api/drive/shared-drives/${driveId}`, { method: "DELETE" });
		await reload();
	}

	async function onDownloadBackup(drive: SharedDrive) {
		setError(null);
		setNotice(null);
		setBackupBusy(drive.id);
		try {
			const res = await authFetch(`/api/drive/shared-drives/${drive.id}/backup`);
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				setError(data.error ?? "Zálohu se nepodařilo vytvořit.");
				return;
			}
			const blob = await res.blob();
			const disposition = res.headers.get("content-disposition") ?? "";
			const filename = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1]
				? decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(disposition)![1]!)
				: `${drive.name}-backup.zip`;
			const url = URL.createObjectURL(blob);
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download = filename;
			anchor.click();
			URL.revokeObjectURL(url);
			const skipped = Number(res.headers.get("x-backup-skipped") ?? 0);
			setNotice(skipped > 0
				? `Záloha disku ${drive.name} stažena; ${skipped} položek bylo vynecháno (viz skipped-files.txt v archivu).`
				: `Záloha disku ${drive.name} stažena.`);
		} catch {
			setError("Server neodpovídá.");
		} finally {
			setBackupBusy(null);
		}
	}

	function onPickRestore(targetDriveId: string) {
		restoreTargetRef.current = targetDriveId;
		restoreInputRef.current?.click();
	}

	async function onRestoreFile(file: File) {
		const target = restoreTargetRef.current;
		setError(null);
		setNotice(null);
		setBackupBusy(target);
		try {
			const res = await authFetch(`/api/drive/shared-drives/${target}/backup`, {
				method: "POST",
				headers: { "Content-Type": "application/zip" },
				body: file,
			});
			const data = (await res.json().catch(() => ({}))) as {
				error?: string; drive?: { name: string }; files?: number; folders?: number; renamed?: number; skipped?: string[];
			};
			if (!res.ok) {
				setError(data.error ?? "Obnova ze zálohy selhala.");
				return;
			}
			setNotice(
				`Obnoveno do disku ${data.drive?.name ?? ""}: ${data.files ?? 0} souborů, ${data.folders ?? 0} složek`
				+ `${data.renamed ? `, ${data.renamed} přejmenováno kvůli kolizi názvů` : ""}`
				+ `${data.skipped?.length ? `, ${data.skipped.length} vynecháno` : ""}.`,
			);
			await reload();
		} catch {
			setError("Server neodpovídá.");
		} finally {
			setBackupBusy(null);
		}
	}

	return (
		<div className="min-h-dvh overflow-x-clip bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader
				sticky
				icon={WORKSPACE_APP_ICONS.sharedDrives}
				title="Sdílené disky"
				href="/shared-drives"
				search={<HeaderPaletteSearch />}
				actions={(
					<>
						<Link href="/drive" className="hidden whitespace-nowrap rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted sm:inline-flex">
							Můj disk
						</Link>
						<Link href="/editor" className="ep-fab whitespace-nowrap px-3.5 py-1.5 text-xs font-semibold max-sm:hidden">
							Nový dokument / tabulka
						</Link>
					</>
				)}
			/>
			<div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
				<div>
					<h1 className="sr-only">Sdílené disky</h1>
					<p className="text-sm text-fg-muted">Týmové prostory vlastněné organizací — soubory zůstávají i po odchodu člena.</p>
				</div>

				<form onSubmit={onCreate} className="grid gap-3 rounded-[var(--ep-radius-canvas)] border border-[var(--ep-border-subtle)] bg-[var(--ep-bg-canvas)] p-4 sm:grid-cols-[1fr_1.4fr_auto]">
					<input
						value={name}
						onChange={(e) => setName(e.target.value)}
						placeholder="Název sdíleného disku (např. Marketing, Vývoj)"
						required
						className="rounded-[var(--ep-radius-ctl)] border border-[var(--ep-border-strong)] bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-[var(--ep-accent)]"
					/>
					<input
						value={description}
						onChange={(e) => setDescription(e.target.value)}
						placeholder="Krátký popis (volitelné)"
						className="rounded-[var(--ep-radius-ctl)] border border-[var(--ep-border-strong)] bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-[var(--ep-accent)]"
					/>
					<button type="submit" className="ep-fab px-4 py-2 text-sm font-semibold">
						+ Vytvořit disk
					</button>
				</form>

				{error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{error}</p>}
				{notice && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{notice}</p>}
				<input
					ref={restoreInputRef}
					type="file"
					accept=".zip,application/zip"
					className="hidden"
					aria-label="Vybrat zálohu sdíleného disku (zip)"
					onChange={(e) => {
						const file = e.target.files?.[0];
						e.target.value = "";
						if (file) void onRestoreFile(file);
					}}
				/>
				{canCreate && (
					<div className="flex flex-wrap items-center gap-3">
						<button
							type="button"
							disabled={backupBusy !== null}
							onClick={() => onPickRestore("new")}
							className="rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted disabled:opacity-50"
						>
							{backupBusy === "new" ? "Obnovuji…" : "Obnovit zálohu jako nový disk"}
						</button>
						<span className="text-xs text-[var(--ep-ink-muted)]">Zip záloha celého disku včetně struktury složek.</span>
					</div>
				)}

				{loading ? (
					<p className="text-sm text-[var(--ep-ink-muted)]">Načítám sdílené disky…</p>
				) : drives.length === 0 ? (
					<div className="rounded-[var(--ep-radius-canvas)] border border-dashed border-[var(--ep-border-strong)] p-10 text-center text-sm text-[var(--ep-ink-muted)]">
						Zatím nemáte žádný sdílený disk. Vytvořte první nahoře.
					</div>
				) : (
					<div className="grid gap-4 md:grid-cols-2">
						{drives.map((drive) => (
							<section key={drive.id} className="flex flex-col justify-between gap-4 rounded-[var(--ep-radius-canvas)] border border-[var(--ep-border-subtle)] bg-[var(--ep-bg-canvas)] p-5">
								<div className="space-y-2">
									<div className="flex items-start justify-between gap-2">
										<div className="flex items-center gap-2.5">
											<img src="/icons/apps/shared-drives.svg" alt="" className="h-7 w-7" />
											<div>
												<h2 className="text-base font-semibold">{drive.name}</h2>
												{drive.description && <p className="text-xs text-[var(--ep-ink-muted)]">{drive.description}</p>}
											</div>
										</div>
										<button
											type="button"
											onClick={() => void onDeleteDrive(drive.id)}
											className="text-xs text-[var(--ep-ink-muted)] hover:text-red-600"
										>
											Smazat
										</button>
									</div>

									<div className="space-y-1.5 pt-2">
										<p className="text-xs font-semibold uppercase tracking-wide text-[var(--ep-ink-muted)]">Členové ({drive.members.length})</p>
										{drive.members.map((m) => (
											<div key={m.userId} className="flex items-center justify-between rounded-lg bg-[var(--ep-surface-1)] px-3 py-1.5 text-xs">
												<span className="truncate" title={m.email ?? m.userId}>{m.name || m.email || m.userId}</span>
												<div className="flex items-center gap-2">
													<span className="rounded-full bg-[var(--ep-accent-soft)] px-2 py-0.5 font-medium">{m.role}</span>
													<button type="button" onClick={() => void onRemoveMember(drive.id, m.userId)} className="text-[var(--ep-ink-muted)] hover:text-red-600">
														×
													</button>
												</div>
											</div>
										))}
									</div>
								</div>

								<div className="flex flex-wrap gap-2 border-t border-[var(--ep-border-subtle)] pt-3">
									<button
										type="button"
										disabled={backupBusy !== null}
										onClick={() => void onDownloadBackup(drive)}
										className="rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted disabled:opacity-50"
									>
										{backupBusy === drive.id ? "Připravuji zálohu…" : "Stáhnout zálohu (zip)"}
									</button>
									{drive.myRole === "manager" && (
										<button
											type="button"
											disabled={backupBusy !== null}
											onClick={() => onPickRestore(drive.id)}
											className="rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted disabled:opacity-50"
										>
											Obnovit ze zálohy
										</button>
									)}
								</div>

								<div className="flex gap-2 border-t border-[var(--ep-border-subtle)] pt-3">
									<input
										value={memberUserId[drive.id] ?? ""}
										onChange={(e) => setMemberUserId((prev) => ({ ...prev, [drive.id]: e.target.value }))}
										placeholder="User ID člena"
										className="min-w-0 flex-1 rounded-[var(--ep-radius-ctl)] border border-[var(--ep-border-strong)] bg-transparent px-2.5 py-1.5 text-xs outline-none"
									/>
									<Select
										value={memberRole[drive.id] ?? "editor"}
										onChange={(e) => setMemberRole((prev) => ({ ...prev, [drive.id]: e.target.value as "manager" | "editor" | "viewer" }))}
										containerClassName="rounded-[var(--ep-radius-ctl)] border-[var(--ep-border-strong)] bg-[var(--ep-bg-canvas)]" className="py-1.5 text-xs"
									>
										<option value="manager">Správce</option>
										<option value="editor">Editor</option>
										<option value="viewer">Čtenář</option>
									</Select>
									<button type="button" onClick={() => void onAddMember(drive.id)} className="rounded-[var(--ep-radius-ctl)] bg-[var(--ep-accent)] px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap">
										Přidat
									</button>
								</div>
							</section>
						))}
					</div>
				)}
			</div>
		</div>
	);
}
