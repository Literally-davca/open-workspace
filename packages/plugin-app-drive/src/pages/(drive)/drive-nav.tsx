"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import clsx from "clsx";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import toast from "react-hot-toast";
import { ChevronRight, Clock, ExternalLink, Folder, FolderPlus, Pencil, Server, Link2, Paperclip, Plus, RefreshCw, Star, Trash2, UploadCloud, UsersRound, Wrench } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { openContextMenu } from "@mailflare/plugin-sdk/host/components/context-menu";
import type { ContextMenuItem } from "@mailflare/plugin-sdk/host/components/context-menu";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@mailflare/plugin-sdk/host/components/ui/dialog";
import { Input } from "@mailflare/plugin-sdk/host/components/ui/input";
import { Select } from "@mailflare/plugin-sdk/host/design-system";
import { PoweredBy } from "@mailflare/plugin-sdk/host/components/sidebar-footer";
import { useSidebar } from "@mailflare/plugin-sdk/host/components/sidebar-state";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { formatDriveSize } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { DRIVE_FOLDERS_EVENT, DRIVE_NEW_FOLDER_EVENT, DRIVE_REFRESH_EVENT, DRIVE_STORAGE_EVENT, DRIVE_UPLOAD_EVENT } from "./drive-events";
import type { DriveStorageDetail } from "./drive-events";
import { canDropDrive, driveDropHandlers } from "./drive-drag";
import type { DriveDropTarget } from "./drive-drag";

const itemClass = "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm text-neutral-700 outline-none data-[highlighted]:bg-neutral-100";
const FOLDERS_OPEN_KEY = "mailflare-drive-folders-open";
const SHARED_DRIVES_OPEN_KEY = "mailflare-drive-shared-open";

type FolderNode = { id: string; name: string; parentId: string | null };
type SharedDriveMemberDto = { userId: string; email?: string; name?: string; role: "manager" | "editor" | "viewer" };
type SharedDriveDto = { id: string; name: string; description: string | null; members: SharedDriveMemberDto[] };

function flattenFolders(folders: FolderNode[]): (FolderNode & { depth: number })[] {
	const known = new Set(folders.map((folder) => folder.id));
	const children = new Map<string | null, FolderNode[]>();
	for (const folder of folders) {
		const key = folder.parentId && known.has(folder.parentId) ? folder.parentId : null;
		children.set(key, [...(children.get(key) ?? []), folder]);
	}
	const rows: (FolderNode & { depth: number })[] = [];
	const visit = (parent: string | null, depth: number) => {
		for (const folder of (children.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }))) {
			rows.push({ ...folder, depth });
			visit(folder.id, depth + 1);
		}
	};
	visit(null, 0);
	return rows;
}

export function DriveNav({ onNavigate }: { onNavigate?: () => void }) {
	const { t, locale } = useLanguage();
	const { minimal, mobile } = useSidebar();
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const view = params.get("view") ?? "my";
	const activeFolder = params.get("folder");
	const [storage, setStorage] = useState<DriveStorageDetail | null>(null);
	const [foldersOpen, setFoldersOpen] = useState(() => {
		try { return localStorage.getItem(FOLDERS_OPEN_KEY) === "1"; } catch { /* storage unavailable */ return false; }
	});
	const [sharedDrivesOpen, setSharedDrivesOpen] = useState(() => {
		try { return localStorage.getItem(SHARED_DRIVES_OPEN_KEY) !== "0"; } catch { return true; }
	});
	const [folders, setFolders] = useState<FolderNode[]>([]);
	const [sharedDrives, setSharedDrives] = useState<SharedDriveDto[]>([]);
	const [canCreateSharedDrive, setCanCreateSharedDrive] = useState(false);
	const [creatingShared, setCreatingShared] = useState(false);
	const [sharedDriveName, setSharedDriveName] = useState("");
	const [sharedDriveDesc, setSharedDriveDesc] = useState("");
	const [savingShared, setSavingShared] = useState(false);
	const [managingDrive, setManagingDrive] = useState<SharedDriveDto | null>(null);
	const [memberEmail, setMemberEmail] = useState("");
	const [memberRole, setMemberRole] = useState<"manager" | "editor" | "viewer">("editor");
	const [creatingDocKind, setCreatingDocKind] = useState<string | null>(null);
	const compact = minimal && !mobile;
	const [creating, setCreating] = useState(false);
	const [folderParentId, setFolderParentId] = useState<string | null>(null);
	const [renamingFolder, setRenamingFolder] = useState<FolderNode | null>(null);
	const [folderName, setFolderName] = useState("");
	const [saving, setSaving] = useState(false);
	// The sidebar entry items are being dragged over: "my", "trash" or a folder id.
	const [dropKey, setDropKey] = useState<string | null>(null);

	useEffect(() => {
		const onStorage = (event: Event) => setStorage((event as CustomEvent<DriveStorageDetail>).detail);
		window.addEventListener(DRIVE_STORAGE_EVENT, onStorage);
		return () => window.removeEventListener(DRIVE_STORAGE_EVENT, onStorage);
	}, []);

	const loadFolders = useCallback(() => authFetch("/api/drive/folders", { redirectOnUnauthorized: false })
		.then(async (response) => { if (response.ok) setFolders((await response.json() as { folders: FolderNode[] }).folders); })
		.catch(() => { /* the list stays as it was */ }), []);

	const loadSharedDrives = useCallback(() => authFetch("/api/drive/shared-drives", { redirectOnUnauthorized: false })
		.then(async (response) => {
			if (!response.ok) return;
			const data = (await response.json()) as { sharedDrives?: SharedDriveDto[]; canCreate?: boolean };
			if (data.sharedDrives) {
				setSharedDrives(data.sharedDrives);
				setManagingDrive((prev) => (prev ? data.sharedDrives?.find((d) => d.id === prev.id) ?? null : null));
			}
			if (typeof data.canCreate === "boolean") setCanCreateSharedDrive(data.canCreate);
		})
		.catch(() => { /* keep previous state */ }), []);

	useEffect(() => {
		void loadSharedDrives();
	}, [loadSharedDrives]);

	function toggleSharedDrives() {
		setSharedDrivesOpen((open) => {
			try { localStorage.setItem(SHARED_DRIVES_OPEN_KEY, open ? "0" : "1"); } catch { /* ignore */ }
			return !open;
		});
	}

	async function createWorkspaceFile(kind: "doc" | "sheet" | "slide") {
		if (creatingDocKind) return;
		setCreatingDocKind(kind);
		try {
			const res = await authFetch("/api/workspace/files", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ kind, parentId: activeFolder || null }),
			});
			const data = (await res.json().catch(() => ({}))) as { file?: { id: string; url: string }; error?: string };
			if (!res.ok || !data.file) throw new Error(data.error || t("drive.actionFailed"));
			window.dispatchEvent(new Event(DRIVE_REFRESH_EVENT));
			onNavigate?.();
			router.push(data.file.url);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : t("drive.actionFailed"));
		} finally {
			setCreatingDocKind(null);
		}
	}

	async function createSharedDriveSubmit(event: React.FormEvent) {
		event.preventDefault();
		const name = sharedDriveName.trim();
		if (!name || savingShared) return;
		setSavingShared(true);
		try {
			const res = await authFetch("/api/drive/shared-drives", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name, description: sharedDriveDesc.trim() || undefined }),
			});
			const data = (await res.json().catch(() => ({}))) as { sharedDrive?: SharedDriveDto; error?: string };
			if (!res.ok || !data.sharedDrive) throw new Error(data.error || t("drive.actionFailed"));
			setCreatingShared(false);
			setSharedDriveName("");
			setSharedDriveDesc("");
			setSharedDrivesOpen(true);
			await loadSharedDrives();
			window.dispatchEvent(new Event(DRIVE_REFRESH_EVENT));
			router.push(`/drive?folder=${encodeURIComponent(data.sharedDrive.id)}`);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : t("drive.actionFailed"));
		} finally {
			setSavingShared(false);
		}
	}

	async function addSharedMember(driveId: string) {
		const target = memberEmail.trim();
		if (!target) return;
		const res = await authFetch(`/api/drive/shared-drives/${driveId}/members`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userId: target, role: memberRole }),
		});
		const data = (await res.json().catch(() => ({}))) as { error?: string };
		if (!res.ok) {
			toast.error(data.error || t("drive.actionFailed"));
			return;
		}
		setMemberEmail("");
		await loadSharedDrives();
	}

	async function removeSharedMember(driveId: string, userId: string) {
		await authFetch(`/api/drive/shared-drives/${driveId}/members?userId=${encodeURIComponent(userId)}`, { method: "DELETE" });
		await loadSharedDrives();
	}

	async function deleteSharedDriveById(driveId: string) {
		await authFetch(`/api/drive/shared-drives/${driveId}`, { method: "DELETE" });
		setManagingDrive(null);
		await loadSharedDrives();
		if (activeFolder === driveId) router.push("/drive");
	}

	useEffect(() => {
		if (!foldersOpen) return;
		void loadFolders();
		window.addEventListener(DRIVE_FOLDERS_EVENT, loadFolders);
		return () => window.removeEventListener(DRIVE_FOLDERS_EVENT, loadFolders);
	}, [foldersOpen, loadFolders]);

	function toggleFolders() {
		setFoldersOpen((open) => {
			try { localStorage.setItem(FOLDERS_OPEN_KEY, open ? "0" : "1"); } catch { /* ignore */ }
			return !open;
		});
	}

	async function createFolder(event: React.FormEvent) {
		event.preventDefault();
		const name = folderName.trim();
		if (!name || saving) return;
		setSaving(true);
		try {
			const response = renamingFolder
				? await authFetch(`/api/drive/items/${renamingFolder.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) })
				: await authFetch("/api/drive/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, parentId: folderParentId }) });
			const data = await response.json().catch(() => ({})) as { error?: string };
			if (!response.ok) throw new Error(data.error);
			if (!renamingFolder) toast.success(t("drive.folderCreated"));
			setCreating(false);
			setRenamingFolder(null);
			setFolderParentId(null);
			setFolderName("");
			if (!foldersOpen) toggleFolders();
			void loadFolders();
			window.dispatchEvent(new Event(DRIVE_REFRESH_EVENT));
		} catch (error) {
			toast.error(error instanceof Error && error.message ? error.message : t("drive.actionFailed"));
		} finally { setSaving(false); }
	}

	const rows = useMemo(() => flattenFolders(folders), [folders]);
	const parents = useMemo(() => new Map(folders.map((folder) => [folder.id, folder.parentId])), [folders]);
	// True when `folderId` is one of `ancestorIds` or sits somewhere beneath one of them.
	const isInside = useCallback((folderId: string, ancestorIds: Set<string>) => {
		for (let current: string | null | undefined = folderId, steps = 0; current && steps < 1000; current = parents.get(current), steps += 1) {
			if (ancestorIds.has(current)) return true;
		}
		return false;
	}, [parents]);
	const dropProps = (key: string, target: DriveDropTarget) => driveDropHandlers(target, () => canDropDrive(target, isInside), t, (over) => setDropKey((current) => (over ? key : current === key ? null : current)));
	const dropHighlight = "bg-blue-100 text-blue-900 ring-2 ring-inset ring-blue-500";
	const links = [
		{ key: "my", href: "/drive", label: t("drive.myDrive"), icon: Server },
		{ key: "recent", href: "/drive?view=recent", label: "Recent", icon: Clock },
		{ key: "starred", href: "/drive?view=starred", label: "Starred", icon: Star },
		{ key: "shared", href: "/drive?view=shared", label: t("drive.sharedWithMe"), icon: UsersRound },
		{ key: "attachments", href: "/drive?view=attachments", label: t("drive.attachments"), icon: Paperclip },
		{ key: "links", href: "/drive?view=links", label: t("drive.linksTitle"), icon: Link2 },
		{ key: "external", href: "/drive?view=external", label: locale.toLowerCase().startsWith("cs") ? "Externí úložiště" : "External storage", icon: Server },
		{ key: "trash", href: "/drive?view=trash", label: t("drive.trash"), icon: Trash2 },
	];
	const percent = storage?.limit ? Math.min(100, Math.round((storage.used / storage.limit) * 100)) : 0;

	// Right-click menus for the sidebar: open / new tab / copy link everywhere,
	// plus the actions each entry already has (manage members, rename, …).
	const linkMenu = (href: string, label: string, extra: ContextMenuItem[] = []) => (event: React.MouseEvent) => {
		event.preventDefault();
		event.stopPropagation();
		openContextMenu({
			x: event.clientX, y: event.clientY, label,
			items: [
				{ label: t("contextMenu.open"), onSelect: () => { onNavigate?.(); router.push(href); } },
				{ label: t("contextMenu.openInNewTab"), icon: <ExternalLink size={16} />, onSelect: () => window.open(href, "_blank", "noopener") },
				{ label: t("contextMenu.copyLink"), icon: <Link2 size={16} />, onSelect: () => void navigator.clipboard?.writeText(new URL(href, window.location.origin).href).catch(() => undefined) },
				...(extra.length ? [{ separator: true } as ContextMenuItem, ...extra] : []),
			],
		});
	};
	const openFolderDialog = (parentId: string | null) => { setRenamingFolder(null); setFolderParentId(parentId); setFolderName(""); setCreating(true); };

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="min-h-0 flex-1 overflow-y-auto px-3 pt-1">
				<DropdownMenu.Root modal={false}>
					<DropdownMenu.Trigger asChild>
						<button type="button" aria-label={t("drive.new")} className={clsx("mb-4 flex h-14 items-center gap-3 rounded-2xl [@media(max-height:640px)]:mb-2 [@media(max-height:640px)]:h-11 bg-white text-sm font-medium text-neutral-800 shadow-md transition-shadow hover:shadow-lg", compact ? "w-14 justify-center" : "w-fit px-5")}>
							<Plus size={22} />{!compact && t("drive.new")}
						</button>
					</DropdownMenu.Trigger>
					<DropdownMenu.Portal>
						<DropdownMenu.Content align="start" sideOffset={6} className="z-[200] min-w-56 rounded-xl border border-neutral-200 bg-white p-1.5 shadow-xl">
							<DropdownMenu.Item className={itemClass} onSelect={() => { window.setTimeout(() => { window.dispatchEvent(new Event(DRIVE_NEW_FOLDER_EVENT)); onNavigate?.(); }, 0); }}><FolderPlus size={18} />{t("drive.newFolder")}</DropdownMenu.Item>
							<DropdownMenu.Item className={itemClass} onSelect={() => { window.dispatchEvent(new Event(DRIVE_UPLOAD_EVENT)); onNavigate?.(); }}><UploadCloud size={18} />{t("drive.fileUpload")}</DropdownMenu.Item>
							<DropdownMenu.Separator className="my-1 h-px bg-neutral-100" />
							<DropdownMenu.Item className={itemClass} disabled={!!creatingDocKind} onSelect={() => { void createWorkspaceFile("doc"); }}>
								<img src="/icons/apps/docs.svg" alt="" className="h-4 w-4" />{t("drive.newDocument")}
							</DropdownMenu.Item>
							<DropdownMenu.Item className={itemClass} disabled={!!creatingDocKind} onSelect={() => { void createWorkspaceFile("sheet"); }}>
								<img src="/icons/apps/sheets.svg" alt="" className="h-4 w-4" />{t("drive.newSpreadsheet")}
							</DropdownMenu.Item>
							<DropdownMenu.Item className={itemClass} disabled={!!creatingDocKind} onSelect={() => { void createWorkspaceFile("slide"); }}>
								<img src="/icons/apps/slides.svg" alt="" className="h-4 w-4" />{t("drive.newPresentation")}
							</DropdownMenu.Item>
							{canCreateSharedDrive && (
								<>
									<DropdownMenu.Separator className="my-1 h-px bg-neutral-100" />
									<DropdownMenu.Item className={itemClass} onSelect={() => { window.setTimeout(() => { setSharedDriveName(""); setSharedDriveDesc(""); setCreatingShared(true); }, 0); }}>
										<img src="/icons/apps/shared-drives.svg" alt="" className="h-4 w-4" />{t("drive.newSharedDrive")}
									</DropdownMenu.Item>
								</>
							)}
						</DropdownMenu.Content>
					</DropdownMenu.Portal>
				</DropdownMenu.Root>
				<nav aria-label={t("drive.sections")} className="space-y-0.5">
					{links.map(({ key, href, label, icon: Icon }) => {
						const active = pathname === "/drive" && view === key && !activeFolder;
						// My Drive takes items to its root (restoring them from the trash), Trash trashes them, and
						// Attachments takes trashed attachments back.
						const target: DriveDropTarget | null = key === "my" ? { kind: "folder", id: null } : key === "trash" ? { kind: "trash" } : key === "attachments" ? { kind: "attachments" } : null;
						return (
							<Link key={key} href={href} onClick={onNavigate} onContextMenu={linkMenu(href, label, key === "my" ? [{ label: t("drive.newFolder"), icon: <FolderPlus size={16} />, onSelect: () => openFolderDialog(null) }, { label: t("drive.fileUpload"), icon: <UploadCloud size={16} />, onSelect: () => window.dispatchEvent(new Event(DRIVE_UPLOAD_EVENT)) }] : [])} {...(target ? dropProps(key, target) : {})} aria-current={active ? "page" : undefined} title={compact ? label : undefined} className={clsx("flex h-10 items-center gap-3 rounded-full text-sm [@media(max-height:640px)]:h-9", compact ? "w-10 justify-center" : "px-4", dropKey === key ? dropHighlight : active ? "bg-blue-100 font-medium text-blue-900" : "text-neutral-700 hover:bg-neutral-200/60")}>
								<Icon size={16} />{!compact && label}
							</Link>
						);
					})}
				</nav>
				<Link
					href="/drive/pdf-tools"
					onClick={onNavigate}
					onContextMenu={linkMenu("/drive/pdf-tools", t("pdfTools.title"))}
					aria-current={pathname === "/drive/pdf-tools" ? "page" : undefined}
					title={compact ? t("pdfTools.title") : undefined}
					className={clsx("mt-1 flex h-10 items-center gap-3 rounded-full text-sm [@media(max-height:640px)]:h-9", compact ? "w-10 justify-center" : "px-4", pathname === "/drive/pdf-tools" ? "bg-blue-100 font-medium text-blue-900" : "text-neutral-700 hover:bg-neutral-200/60")}
				>
					<Wrench size={16} />{!compact && t("pdfTools.title")}
				</Link>
				{!compact && (
					<div className="mt-3">
						<div className="flex items-center gap-1">
							<button type="button" onClick={toggleSharedDrives} onContextMenu={(event) => { if (!canCreateSharedDrive) return; event.preventDefault(); openContextMenu({ x: event.clientX, y: event.clientY, label: t("drive.sharedDrives"), items: [{ label: t("drive.newSharedDrive"), icon: <Plus size={16} />, onSelect: () => { setSharedDriveName(""); setSharedDriveDesc(""); setCreatingShared(true); } }] }); }} aria-expanded={sharedDrivesOpen} className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full px-4 text-xs font-semibold uppercase tracking-wide text-neutral-500 hover:bg-neutral-200/60">
								<ChevronRight size={14} className={clsx("transition-transform", sharedDrivesOpen && "rotate-90")} />{t("drive.sharedDrives")}
							</button>
							{canCreateSharedDrive && (
								<button type="button" onClick={() => { setSharedDriveName(""); setSharedDriveDesc(""); setCreatingShared(true); }} aria-label={t("drive.newSharedDrive")} title={t("drive.newSharedDrive")} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800"><Plus size={16} /></button>
							)}
						</div>
						{sharedDrivesOpen && (
							<ul className="mt-0.5 space-y-0.5">
								{sharedDrives.length === 0 && <li className="px-4 py-1.5 text-xs text-neutral-500">{t("drive.noSharedDrives")}</li>}
								{sharedDrives.map((drive) => (
									<li key={drive.id} className="group flex items-center gap-1 pr-1">
										<Link
											href={`/drive?folder=${encodeURIComponent(drive.id)}`}
											onClick={onNavigate}
											onContextMenu={linkMenu(`/drive?folder=${encodeURIComponent(drive.id)}`, drive.name, canCreateSharedDrive ? [
												{ label: t("drive.manageMembers"), icon: <UsersRound size={16} />, onSelect: () => setManagingDrive(drive) },
												{ separator: true },
												{ label: t("common.delete"), icon: <Trash2 size={16} />, danger: true, onSelect: () => void deleteSharedDriveById(drive.id) },
											] : [])}
											aria-current={activeFolder === drive.id ? "page" : undefined}
											className={clsx("flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full pl-4 pr-2 text-sm", activeFolder === drive.id ? "bg-blue-100 font-medium text-blue-900" : "text-neutral-700 hover:bg-neutral-200/60")}
										>
											<img src="/icons/apps/shared-drives.svg" alt="" className="h-4 w-4 shrink-0" />
											<span className="truncate">{drive.name}</span>
										</Link>
										{canCreateSharedDrive && (
											<button
												type="button"
												onClick={() => setManagingDrive(drive)}
												title={t("drive.manageMembers")}
												aria-label={t("drive.manageMembers")}
												className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-neutral-400 opacity-0 transition-opacity hover:bg-neutral-200/80 hover:text-neutral-700 group-hover:opacity-100 focus:opacity-100"
											>
												<UsersRound size={14} />
											</button>
										)}
									</li>
								))}
							</ul>
						)}
					</div>
				)}
				{!compact && (
					<div className="mt-3">
						<div className="flex items-center gap-1">
							<button type="button" onClick={toggleFolders} onContextMenu={(event) => { event.preventDefault(); openContextMenu({ x: event.clientX, y: event.clientY, label: t("drive.folders"), items: [{ label: t("drive.newFolder"), icon: <FolderPlus size={16} />, onSelect: () => openFolderDialog(null) }, { label: t("contextMenu.reload"), icon: <RefreshCw size={16} />, onSelect: () => void loadFolders() }] }); }} aria-expanded={foldersOpen} aria-label={t("drive.foldersToggle")} className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full px-4 text-xs font-semibold uppercase tracking-wide text-neutral-500 hover:bg-neutral-200/60">
								<ChevronRight size={14} className={clsx("transition-transform", foldersOpen && "rotate-90")} />{t("drive.folders")}
							</button>
							<button type="button" onClick={() => openFolderDialog(null)} aria-label={t("drive.newFolder")} title={t("drive.newFolder")} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800"><Plus size={16} /></button>
						</div>
						{foldersOpen && (
							<ul className="mt-0.5 space-y-0.5">
								{rows.length === 0 && <li className="px-4 py-1.5 text-xs text-neutral-500">{t("drive.noFolders")}</li>}
								{rows.map((folder) => (
									<li key={folder.id}>
										<Link href={`/drive?folder=${encodeURIComponent(folder.id)}`} onClick={onNavigate} onContextMenu={linkMenu(`/drive?folder=${encodeURIComponent(folder.id)}`, folder.name, [{ label: t("drive.newFolder"), icon: <FolderPlus size={16} />, onSelect: () => openFolderDialog(folder.id) }, { label: t("drive.rename"), icon: <Pencil size={16} />, onSelect: () => { setFolderParentId(null); setRenamingFolder(folder); setFolderName(folder.name); setCreating(true); } }])} {...dropProps(folder.id, { kind: "folder", id: folder.id })} aria-current={activeFolder === folder.id ? "page" : undefined} style={{ paddingLeft: 16 + folder.depth * 14 }} className={clsx("flex h-8 items-center gap-2 rounded-full pr-3 text-sm", dropKey === folder.id ? dropHighlight : activeFolder === folder.id ? "bg-blue-100 font-medium text-blue-900" : "text-neutral-700 hover:bg-neutral-200/60")}>
											<Folder size={14} className="shrink-0 text-amber-500" /><span className="truncate">{folder.name}</span>
										</Link>
									</li>
								))}
							</ul>
						)}
					</div>
				)}
			</div>
			{!compact && (
				<div className="shrink-0 border-t border-neutral-200/70 px-4 py-3 [@media(max-height:640px)]:py-2">
					<Link href="/drive?view=storage" onClick={onNavigate} onContextMenu={linkMenu("/drive?view=storage", t("drive.storage"))} aria-current={view === "storage" ? "page" : undefined} className="mb-1 block rounded-lg px-1 py-1 hover:bg-neutral-200/60">
						<span className="mb-1 block text-xs font-medium text-neutral-700">{t("drive.storage")}</span>
					{storage && (
						storage.limit ? (
							<div className="mb-2">
								<div role="progressbar" aria-label={t("drive.storageBar")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mb-1.5 h-1.5 overflow-hidden rounded-full bg-neutral-200">
									<div className={clsx("h-full rounded-full transition-[width]", percent >= 90 ? "bg-red-500" : "bg-blue-600")} style={{ width: `${percent}%` }} />
								</div>
								<p className="text-xs text-neutral-600">{t("drive.storageOf", { used: formatDriveSize(storage.used), total: formatDriveSize(storage.limit) })}</p>
							</div>
						) : <p className="mb-2 text-xs text-neutral-600">{t("drive.storageUsed", { size: formatDriveSize(storage.used) })}</p>
					)}
					</Link>
					<PoweredBy className="[@media(max-height:640px)]:hidden" />
				</div>
			)}
			<Dialog open={creating} onOpenChange={(open) => { if (!saving) { setCreating(open); if (!open) { setRenamingFolder(null); setFolderParentId(null); } } }}>
				<DialogContent>
					<DialogHeader><DialogTitle>{renamingFolder ? t("drive.renameTitle") : t("drive.newFolder")}</DialogTitle></DialogHeader>
					<form onSubmit={(event) => void createFolder(event)} className="space-y-5">
						<Input autoFocus value={folderName} onChange={(event) => setFolderName(event.target.value)} placeholder={t("drive.folderName")} aria-label={t("drive.folderName")} maxLength={255} />
						<div className="flex justify-end gap-2">
							<Button type="button" variant="ghost" onClick={() => setCreating(false)} disabled={saving}>{t("common.cancel")}</Button>
							<Button type="submit" disabled={saving || !folderName.trim()}>{t("drive.create")}</Button>
						</div>
					</form>
				</DialogContent>
			</Dialog>
			<Dialog open={creatingShared} onOpenChange={(open) => { if (!savingShared) setCreatingShared(open); }}>
				<DialogContent>
					<DialogHeader><DialogTitle>{t("drive.newSharedDrive")}</DialogTitle></DialogHeader>
					<form onSubmit={(event) => void createSharedDriveSubmit(event)} className="space-y-4">
						<Input autoFocus value={sharedDriveName} onChange={(event) => setSharedDriveName(event.target.value)} placeholder="Shared drive name" maxLength={120} />
						<Input value={sharedDriveDesc} onChange={(event) => setSharedDriveDesc(event.target.value)} placeholder="Description (optional)" maxLength={500} />
						<div className="flex justify-end gap-2">
							<Button type="button" variant="ghost" onClick={() => setCreatingShared(false)} disabled={savingShared}>{t("common.cancel")}</Button>
							<Button type="submit" disabled={savingShared || !sharedDriveName.trim()}>{t("drive.create")}</Button>
						</div>
					</form>
				</DialogContent>
			</Dialog>
			<Dialog open={!!managingDrive} onOpenChange={(open) => { if (!open) setManagingDrive(null); }}>
				<DialogContent>
					<DialogHeader><DialogTitle>{managingDrive?.name} — {t("drive.manageMembers")}</DialogTitle></DialogHeader>
					{managingDrive && (
						<div className="space-y-4">
							<div className="max-h-56 space-y-1.5 overflow-y-auto">
								{managingDrive.members.map((m) => (
									<div key={m.userId} className="flex items-center justify-between rounded-lg bg-neutral-100 px-3 py-2 text-xs">
										<span className="truncate font-medium">{m.email ?? m.userId}</span>
										<div className="flex items-center gap-2">
											<span className="rounded-full bg-blue-100 px-2 py-0.5 font-medium text-blue-800">{m.role}</span>
											<button type="button" onClick={() => void removeSharedMember(managingDrive.id, m.userId)} className="text-neutral-500 hover:text-red-600">×</button>
										</div>
									</div>
								))}
							</div>
							<div className="flex gap-2">
								<Input value={memberEmail} onChange={(e) => setMemberEmail(e.target.value)} placeholder="User email" className="flex-1" />
								<Select value={memberRole} onChange={(e) => setMemberRole(e.target.value as "manager" | "editor" | "viewer")} className="py-1 text-xs">
									<option value="manager">Manager</option>
									<option value="editor">Editor</option>
									<option value="viewer">Viewer</option>
								</Select>
								<Button type="button" onClick={() => void addSharedMember(managingDrive.id)}>Add</Button>
							</div>
							<div className="flex justify-between border-t border-neutral-200 pt-3">
								<Button type="button" variant="ghost" className="text-red-600 hover:text-red-700" onClick={() => void deleteSharedDriveById(managingDrive.id)}>Delete shared drive</Button>
								<Button type="button" variant="outline" onClick={() => setManagingDrive(null)}>Done</Button>
							</div>
						</div>
					)}
				</DialogContent>
			</Dialog>
		</div>
	);
}
