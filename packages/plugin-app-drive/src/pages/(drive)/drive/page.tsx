"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { confirmDestructive } from "@mailflare/plugin-sdk/host/components/ui/confirm-dialog";
import type { DragEvent, MouseEvent } from "react";
import { createPortal } from "react-dom";
import { HeaderSearch } from "@mailflare/plugin-sdk/host/components/header-search";
import { useRouter, useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import { openContextMenu } from "@mailflare/plugin-sdk/host/components/context-menu";
import type { ContextMenuItem } from "@mailflare/plugin-sdk/host/components/context-menu";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import clsx from "clsx";
import { ArrowDown, ArrowUp, ChevronRight, Copy, Download, ExternalLink, FolderPlus, Info, Link2, Mail, MoreVertical, Pencil, Plus, RefreshCw, RotateCcw, Share2, Star, Trash2, UploadCloud, X } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@mailflare/plugin-sdk/host/components/ui/dialog";
import { Input } from "@mailflare/plugin-sdk/host/components/ui/input";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { canEditDrive, DRIVE_MAX_FILE_BYTES, formatDriveSize } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import type { DriveItemDto } from "@mailflare/plugin-sdk/host/lib/drive/types";
import { DRIVE_FOLDERS_EVENT, DRIVE_NEW_FOLDER_EVENT, DRIVE_REFRESH_EVENT, DRIVE_STORAGE_EVENT, DRIVE_UPLOAD_EVENT } from "../drive-events";
import { DrivePreviewBody } from "../drive-preview";
import { DriveShareDialog } from "../drive-share-dialog";
import { DriveConvertDialog } from "../drive-convert-dialog";
import { isConvertible } from "../drive-convert";
import { downloadDriveExport, driveDisplayName, driveEditorTarget, driveExportExtension, driveFileUrl, DriveFileIcon, driveTypeLabelKey, emailUrl, formatDriveDate, formatDriveDateTime, sortDriveItems } from "../drive-utils";
import { useVisibleApps } from "@mailflare/plugin-sdk/host/plugins/use-visible-apps";
import type { DriveSortKey } from "../drive-utils";
import { attachmentAction, bulk, DriveBulkActions, LABEL_COLOR_CLASSES, showUndoToast } from "../drive-bulk-actions";
import { DriveDetailsDrawer } from "../drive-details-drawer";
import { DriveStorageView } from "../drive-storage-view";
import { DriveExternalView } from "../drive-external-view";
import { DriveLinksView } from "../drive-links-view";
import { Checkbox } from "@mailflare/plugin-sdk/host/components/ui/checkbox";
import { Select } from "@mailflare/plugin-sdk/host/design-system";
import { DriveOwnerAvatar } from "../drive-owner-avatar";
import { ColumnResizeHandle, useDriveColumns } from "../drive-columns";
import { DriveTypeFilter } from "../drive-type-filter";
import { isDriveCategory } from "../../../system/lib/drive/category-names";
import type { DriveCategory } from "../../../system/lib/drive/category-names";
import { uploadDriveFile } from "@mailflare/plugin-sdk/host/lib/drive-client/drive-upload";
import type { DriveUploadEntry } from "../drive-upload-types";
import { DriveUploadPanel } from "../drive-upload-panel";
import { DrivePendingUploads } from "../drive-pending-uploads";
import { clearDriveListings, readDriveListing, saveDriveListing } from "../drive-cache";
import type { DriveListing } from "../drive-cache";
import { Skeleton } from "@mailflare/plugin-sdk/host/components/ui/skeleton";
import { canDropDrive, driveDropHandlers, endDriveDrag, isDriveDraggable, startDriveDrag } from "../drive-drag";

const menuItemClass = "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm text-neutral-700 outline-none data-[highlighted]:bg-neutral-100";

// View mode and sorting are preferences (localStorage, like the column widths);
// the Modified/People filters only survive navigation within the tab session
// (sessionStorage), so a fresh visit never starts with files silently hidden.
type DriveViewPrefs = { viewMode: "list" | "grid"; sortKey: DriveSortKey; ascending: boolean };
type DriveFilterPrefs = { modified: "any" | "today" | "week" | "month"; owner: "any" | "me" | "others" };
function readDrivePrefs<T>(storage: "local" | "session", key: string): Partial<T> {
	try {
		const raw = (storage === "local" ? localStorage : sessionStorage).getItem(key);
		return raw ? (JSON.parse(raw) as Partial<T>) : {};
	} catch { return {}; }
}
function writeDrivePrefs(storage: "local" | "session", key: string, value: unknown) {
	try { (storage === "local" ? localStorage : sessionStorage).setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}
// The header slot is a node in the layout; it never changes once mounted, so there is nothing to subscribe to.
const subscribeToHeaderSlot = () => () => { };
const getHeaderSlot = () => document.getElementById("drive-header-slot");
const getServerHeaderSlot = () => null;

export default function DrivePage() {
	const { t, locale } = useLanguage();
	const router = useRouter();
	// The apps this account may open; /api/apps already filters out modules an admin turned off.
	const visibleApps = useVisibleApps();
	const params = useSearchParams();
	const view = params.get("view") ?? "my";
	const folder = params.get("folder");
	const query = params.get("q") ?? "";
	const typesParam = params.get("types") ?? "";
	const types = useMemo(() => typesParam.split(",").filter((entry): entry is DriveCategory => isDriveCategory(entry)), [typesParam]);
	const [listing, setListing] = useState<{ key: string; data: DriveListing } | null>(null);
	const [failedKey, setFailedKey] = useState<string | null>(null);
	const [uploads, setUploads] = useState<DriveUploadEntry[]>([]);
	const uploadSeq = useRef(0);
	const [sortKey, setSortKey] = useState<DriveSortKey>(() => {
		const saved = readDrivePrefs<DriveViewPrefs>("local", "mailflare-drive-view").sortKey;
		return saved === "owner" || saved === "updatedAt" || saved === "size" ? saved : "name";
	});
	const columns = useDriveColumns();
	const [ascending, setAscending] = useState(() => readDrivePrefs<DriveViewPrefs>("local", "mailflare-drive-view").ascending !== false);
	const [dragging, setDragging] = useState(false);
	const [search, setSearch] = useState(query);
	const headerTarget = useSyncExternalStore(subscribeToHeaderSlot, getHeaderSlot, getServerHeaderSlot);
	const [preview, setPreview] = useState<DriveItemDto | null>(null);
	const [sharing, setSharing] = useState<DriveItemDto | null>(null);
	const [converting, setConverting] = useState<DriveItemDto | null>(null);
	const [naming, setNaming] = useState<{ mode: "create" | "rename"; item?: DriveItemDto; value: string } | null>(null);
	const [viewMode, setViewMode] = useState<"list" | "grid">(() => (readDrivePrefs<DriveViewPrefs>("local", "mailflare-drive-view").viewMode === "grid" ? "grid" : "list"));
	const [modifiedFilter, setModifiedFilter] = useState<"any" | "today" | "week" | "month">(() => {
		const saved = readDrivePrefs<DriveFilterPrefs>("session", "mailflare-drive-filters").modified;
		return saved === "today" || saved === "week" || saved === "month" ? saved : "any";
	});
	const [ownerFilter, setOwnerFilter] = useState<"any" | "me" | "others">(() => {
		const saved = readDrivePrefs<DriveFilterPrefs>("session", "mailflare-drive-filters").owner;
		return saved === "me" || saved === "others" ? saved : "any";
	});
	useEffect(() => { writeDrivePrefs("local", "mailflare-drive-view", { viewMode, sortKey, ascending }); }, [viewMode, sortKey, ascending]);
	useEffect(() => { writeDrivePrefs("session", "mailflare-drive-filters", { modified: modifiedFilter, owner: ownerFilter }); }, [modifiedFilter, ownerFilter]);
	const [starredIds, setStarredIds] = useState<Set<string>>(new Set());
	const [inspecting, setInspecting] = useState<DriveItemDto | null>(null);
	const [dropCrumb, setDropCrumb] = useState<string | null>(null);

	const loadStarred = useCallback(() => {
		void authFetch("/api/drive/starred", { redirectOnUnauthorized: false })
			.then(async (res) => {
				if (!res.ok) return;
				const data = (await res.json()) as { itemIds?: string[] };
				setStarredIds(new Set(data.itemIds ?? []));
			})
			.catch(() => undefined);
	}, []);

	useEffect(() => {
		loadStarred();
	}, [loadStarred]);

	const toggleStar = useCallback(async (item: DriveItemDto) => {
		const currentlyStarred = starredIds.has(item.id);
		const res = currentlyStarred
			? await authFetch(`/api/drive/starred?itemId=${encodeURIComponent(item.id)}`, { method: "DELETE" })
			: await authFetch("/api/drive/starred", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ itemId: item.id }),
				});
		if (res.ok) {
			setStarredIds((prev) => {
				const next = new Set(prev);
				if (currentlyStarred) next.delete(item.id);
				else next.add(item.id);
				return next;
			});
			toast.success(currentlyStarred ? t("drive.starredRemoved") : t("drive.starredAdded"));
			if (view === "starred") window.dispatchEvent(new Event(DRIVE_REFRESH_EVENT));
		}
	}, [starredIds, view, t]);

	const bulkStar = useCallback(async (ids: string[], star: boolean) => {
		const outcome = await bulk({ action: star ? "star" : "unstar", ids }, t("drive.actionFailed"));
		if (!outcome) return;
		const doneIds = outcome.results.filter((result) => result.ok).map((result) => result.id);
		if (doneIds.length) {
			setStarredIds((prev) => {
				const next = new Set(prev);
				for (const id of doneIds) { if (star) next.add(id); else next.delete(id); }
				return next;
			});
			toast.success(t(star ? "drive.bulkStarred" : "drive.bulkUnstarred", { count: outcome.count }));
			if (view === "starred") window.dispatchEvent(new Event(DRIVE_REFRESH_EVENT));
		}
		if (outcome.failed > 0) toast.error(t("drive.bulkPartialFailed", { count: outcome.failed }));
	}, [t, view]);

	const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
	const selectAllRef = useRef<HTMLInputElement | null>(null);
	const fileInput = useRef<HTMLInputElement | null>(null);
	const dragDepth = useRef(0);
	// Rows being dragged to another folder or the trash, and the folder row under the pointer.
	const [movingIds, setMovingIds] = useState<Set<string>>(new Set());
	const [dropFolder, setDropFolder] = useState<string | null>(null);

	const requestKey = `${view}|${folder ?? ""}|${query}|${typesParam}`;
	// A listing seen before renders straight from memory while it is refetched; only a new one shows the skeleton.
	const current = listing?.key === requestKey ? listing.data : readDriveListing(requestKey);
	const items = useMemo(() => {
		const seen = new Set<string>();
		return (current?.items ?? []).filter((item) => !seen.has(item.id) && seen.add(item.id));
	}, [current]);
	const sharedDrive = current?.sharedDrive ?? null;
	const path = current?.path ?? [];
	const role = current?.role ?? "owner";
	const loading = !current;
	const failed = failedKey === requestKey && !current;
	const canWrite = view !== "trash" && (folder ? canEditDrive(role) : view === "my");
	// The key of the listing the page currently wants, so a slow response for a folder we already left is dropped.
	const requestRef = useRef(requestKey);
	useEffect(() => { requestRef.current = requestKey; }, [requestKey]);

	const load = useCallback(() => {
		const key = requestKey;
		const search = new URLSearchParams({ view });
		if (folder) search.set("parent", folder);
		if (query) search.set("q", query);
		if (typesParam) search.set("types", typesParam);
		return authFetch(`/api/drive/items?${search}`).then(async (response) => {
			if (!response.ok) throw new Error();
			const data = await response.json() as DriveListing;
			saveDriveListing(key, data);
			if (key !== requestRef.current) return;
			setListing({ key, data }); setFailedKey(null);
			window.dispatchEvent(new CustomEvent(DRIVE_STORAGE_EVENT, { detail: { used: data.storageUsed, limit: data.storageLimit } }));
			window.dispatchEvent(new Event(DRIVE_FOLDERS_EVENT));
		}).catch(() => {
			if (key === requestRef.current) setFailedKey(key);
		});
	}, [view, folder, query, typesParam, requestKey]);
	// Reload after a change; other cached listings may be stale now, so they are dropped.
	const refresh = useCallback(() => { clearDriveListings(); return load(); }, [load]);
	// Items that just left this listing (trashed, restored, deleted) disappear at
	// once instead of lingering until the refetch lands — or forever if it fails.
	const removeFromListing = useCallback((ids: string[]) => {
		if (!ids.length) return;
		const gone = new Set(ids);
		setListing((current) => current && current.data.items.some((item) => gone.has(item.id))
			? { ...current, data: { ...current.data, items: current.data.items.filter((item) => !gone.has(item.id)) } }
			: current);
		setSelectedIds((current) => { const next = new Set([...current].filter((id) => !gone.has(id))); return next.size === current.size ? current : next; });
	}, []);

	useEffect(() => { void load(); }, [load]);
	// The search box follows the URL whenever the query in it changes.
	const [syncedQuery, setSyncedQuery] = useState(query);
	if (syncedQuery !== query) { setSyncedQuery(query); setSearch(query); }
	useEffect(() => {
		const onRefresh = (event: Event) => {
			const removedIds = (event as CustomEvent<{ removedIds?: string[] }>).detail?.removedIds;
			if (removedIds?.length) removeFromListing(removedIds);
			void refresh();
		};
		window.addEventListener(DRIVE_REFRESH_EVENT, onRefresh);
		return () => window.removeEventListener(DRIVE_REFRESH_EVENT, onRefresh);
	}, [refresh, removeFromListing]);
	// A new listing starts with nothing selected; otherwise keep only selected items that are still listed (after a move, trash, upload or reload).
	// The details panel belongs to the listing it was opened from; navigating
	// to another section/folder closes it instead of leaving it over the new list.
	const [inspectingFor, setInspectingFor] = useState(requestKey);
	if (inspectingFor !== requestKey) { setInspectingFor(requestKey); setInspecting(null); }
	const [selectionFor, setSelectionFor] = useState({ requestKey, items });
	if (selectionFor.requestKey !== requestKey) {
		setSelectionFor({ requestKey, items });
		setSelectedIds(new Set());
	} else if (selectionFor.items !== items) {
		setSelectionFor({ requestKey, items });
		setSelectedIds((current) => { const present = new Set(items.map((item) => item.id)); const next = new Set([...current].filter((id) => present.has(id))); return next.size === current.size ? current : next; });
	}

	// Stable identity: the panel auto-close timer keys off it.
	const closeUploadPanel = useCallback(() => setUploads((list) => list.filter((entry) => entry.status === "queued" || entry.status === "uploading")), []);
	const patchUpload = useCallback((id: string, patch: Partial<DriveUploadEntry>) => setUploads((list) => list.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry))), []);

	const upload = useCallback(async (files: File[]) => {
		if (!canWrite || !files.length) return;
		const accepted: { id: string; file: File }[] = [];
		for (const file of files) {
			if (file.size > DRIVE_MAX_FILE_BYTES) toast.error(t("drive.tooLarge", { name: file.name, size: formatDriveSize(DRIVE_MAX_FILE_BYTES) }));
			else accepted.push({ id: `upload-${(uploadSeq.current += 1)}`, file });
		}
		if (!accepted.length) return;
		setUploads((list) => [...list, ...accepted.map(({ id, file }) => ({ id, name: file.name, percent: 0, resumed: false, status: "queued" as const }))]);
		let done = 0;
		for (const { id, file } of accepted) {
			patchUpload(id, { status: "uploading" });
			try {
				await uploadDriveFile(file, folder, (percent, resumed) => patchUpload(id, { percent, resumed }));
				done += 1;
				patchUpload(id, { status: "done", percent: 100 });
			} catch (error) {
				patchUpload(id, { status: "failed", error: error instanceof Error && error.message ? error.message : t("drive.uploadFailed", { name: file.name }) });
			}
		}
		if (done) await refresh();
	}, [canWrite, folder, refresh, patchUpload, t]);

	const canWriteRef = useRef(canWrite);
	useEffect(() => { canWriteRef.current = canWrite; }, [canWrite]);
	useEffect(() => {
		const onUpload = () => { if (canWriteRef.current) fileInput.current?.click(); };
		const onFolder = () => { if (canWriteRef.current) setNaming({ mode: "create", value: t("drive.untitledFolder") }); };
		window.addEventListener(DRIVE_UPLOAD_EVENT, onUpload);
		window.addEventListener(DRIVE_NEW_FOLDER_EVENT, onFolder);
		return () => { window.removeEventListener(DRIVE_UPLOAD_EVENT, onUpload); window.removeEventListener(DRIVE_NEW_FOLDER_EVENT, onFolder); };
	}, [t]);

	async function mutate(url: string, init: RequestInit, successMessage?: string, removedIds?: string[]) {
		try {
			const response = await authFetch(url, init);
			if (!response.ok) {
				const data = await response.json().catch(() => ({})) as { error?: string };
				throw new Error(data.error);
			}
			if (successMessage) toast.success(successMessage);
			if (removedIds?.length) removeFromListing(removedIds);
			await refresh();
			return true;
		} catch (error) {
			toast.error(error instanceof Error && error.message ? error.message : t("drive.actionFailed"));
			return false;
		}
	}

	const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

	/** Moves one item to the trash and offers Undo (restore) in the toast. */
	async function trashItem(item: DriveItemDto) {
		const ok = item.source
			? await mutate("/api/drive/attachments", json("POST", { action: "trash", ids: [item.id] }), undefined, [item.id])
			: await mutate(`/api/drive/items/${item.id}`, json("PATCH", { trashed: true }), undefined, [item.id]);
		if (!ok) return;
		showUndoToast(t("drive.trashed"), t("drive.undo"), () => {
			void (item.source
				? mutate("/api/drive/attachments", json("POST", { action: "restore", ids: [item.id] }), t("drive.restored"))
				: mutate(`/api/drive/items/${item.id}`, json("PATCH", { trashed: false }), t("drive.restored")));
		});
	}

	async function makeCopy(item: DriveItemDto) {
		try {
			const response = await authFetch(`/api/drive/items/${encodeURIComponent(item.id)}/copy`, json("POST", { name: t("drive.copyOf", { name: item.name }) }));
			const data = await response.json().catch(() => ({})) as { item?: DriveItemDto; error?: string };
			if (!response.ok || !data.item) throw new Error(data.error);
			toast.success(t("drive.copyCreated", { name: data.item.name }));
			await refresh();
		} catch (error) {
			toast.error(error instanceof Error && error.message ? error.message : t("drive.copyFailed"));
		}
	}

	async function emptyTrash() {
		if (!await confirmDestructive(t("drive.confirmEmptyTrash"))) return;
		try {
			const response = await authFetch("/api/drive/trash", { method: "POST" });
			const data = await response.json().catch(() => ({})) as { count?: number; error?: string };
			if (!response.ok) throw new Error(data.error);
			toast.success(t("drive.trashEmptied", { count: data.count ?? 0 }));
			removeFromListing(sorted.map((item) => item.id));
			await refresh();
		} catch (error) {
			toast.error(error instanceof Error && error.message ? error.message : t("drive.actionFailed"));
		}
	}

	async function submitName(event: React.FormEvent) {
		event.preventDefault();
		if (!naming || !naming.value.trim()) return;
		const ok = naming.mode === "create"
			? await mutate("/api/drive/items", json("POST", { name: naming.value, parentId: folder }))
			: await mutate(`/api/drive/items/${naming.item!.id}`, json("PATCH", { name: naming.value }));
		if (ok) setNaming(null);
	}

	// Folder navigation only changes search params and the listing is fetched
	// client-side, so pushState updates useSearchParams (and the skeleton)
	// immediately instead of waiting for an RSC round-trip via router.push.
	async function open(item: DriveItemDto) {
		if (item.trashedAt) return;
		if (item.kind === "folder") {
			window.history.pushState(null, "", `/drive?folder=${encodeURIComponent(item.id)}${view === "shared" ? "&view=shared" : ""}`);
			return;
		}
		// Documents, spreadsheets and presentations open in their editor instead of a
		// "no preview" dialog — unless that module is turned off, when the preview (with
		// its download) is the fallback rather than the module-disabled page.
		const editor = driveEditorTarget(item);
		if (editor) {
			let apps: { id: string }[] | null = visibleApps;
			if (apps === null) {
				// Clicked before /api/apps answered: ask now instead of guessing, so a
				// disabled editor module is never navigated to.
				apps = await authFetch("/api/apps", { redirectOnUnauthorized: false })
					.then(async (response) => (response.ok ? ((await response.json()) as { apps: { id: string }[] }).apps : null))
					.catch(() => null);
			}
			if (apps?.some((app) => app.id === editor.appId)) {
				router.push(editor.url);
				return;
			}
			if (apps !== null) toast(t("drive.editorModuleDisabled"));
		}
		setPreview(item);
	}

	/** An email attachment that is flagged downloads only after a confirmation. */
	async function downloadAttachment(event: MouseEvent | null, item: DriveItemDto) {
		if (!item.source) return;
		event?.preventDefault();
		const url = driveFileUrl(item, true);
		try {
			const response = await authFetch(url, { method: "HEAD" });
			if (response.status === 409 && !await confirmDestructive(t("attachment.risk.blocked"))) return;
			window.location.assign(response.status === 409 ? `${url}&acknowledge=1` : url);
		} catch {
			window.location.assign(url);
		}
	}

	function onDragEnter(event: DragEvent) {
		if (!canWrite || !event.dataTransfer.types.includes("Files")) return;
		event.preventDefault();
		dragDepth.current += 1;
		setDragging(true);
	}
	function onDragLeave() {
		dragDepth.current = Math.max(0, dragDepth.current - 1);
		if (dragDepth.current === 0) setDragging(false);
	}
	function onDrop(event: DragEvent) {
		if (!canWrite || !event.dataTransfer.types.includes("Files")) return;
		event.preventDefault();
		dragDepth.current = 0;
		setDragging(false);
		void upload([...event.dataTransfer.files]);
	}

	// Dragging a selected row carries the whole selection; any other row goes alone.
	function onItemDragStart(event: DragEvent, item: DriveItemDto) {
		const group = selectedIds.has(item.id) ? selectedItems.filter(isDriveDraggable) : [item];
		startDriveDrag(event, group, t("drive.selected", { count: group.length }));
		setMovingIds(new Set(group.map((entry) => entry.id)));
	}
	function onItemDragEnd() {
		endDriveDrag();
		setMovingIds(new Set());
		setDropFolder(null);
	}

	function setTypes(next: DriveCategory[]) {
		const search = new URLSearchParams(params.toString());
		if (next.length) search.set("types", next.join(",")); else search.delete("types");
		router.push(`/drive${search.size ? `?${search}` : ""}`);
	}

	const filteredItems = useMemo(() => {
		const now = Date.now();
		return items.filter((item) => {
			if (ownerFilter === "me" && item.role !== "owner") return false;
			if (ownerFilter === "others" && item.role === "owner") return false;
			if (modifiedFilter !== "any") {
				const ageMs = now - new Date(item.updatedAt).getTime();
				if (modifiedFilter === "today" && ageMs > 24 * 60 * 60 * 1000) return false;
				if (modifiedFilter === "week" && ageMs > 7 * 24 * 60 * 60 * 1000) return false;
				if (modifiedFilter === "month" && ageMs > 30 * 24 * 60 * 60 * 1000) return false;
			}
			return true;
		});
	}, [items, modifiedFilter, ownerFilter]);
	const sorted = useMemo(() => sortDriveItems(filteredItems, sortKey, ascending), [filteredItems, sortKey, ascending]);
	// Render at most a page of rows at a time: a 1000-item listing otherwise mounts 1000
	// dropdown menus and checkboxes up front. Selection/sort still cover the whole listing.
	const RENDER_PAGE = 200;
	const [renderState, setRenderState] = useState({ key: requestKey, count: RENDER_PAGE });
	if (renderState.key !== requestKey) setRenderState({ key: requestKey, count: RENDER_PAGE });
	const visibleItems = sorted.slice(0, renderState.count);
	// Attachments can only be selected when the user may delete them.
	const selectable = useMemo(() => sorted.filter((item) => (item.source ? item.source.canDelete : canEditDrive(item.role))), [sorted]);
	const selectableIds = useMemo(() => new Set(selectable.map((item) => item.id)), [selectable]);
	const selectedItems = selectable.filter((item) => selectedIds.has(item.id));
	const allSelected = selectable.length > 0 && selectedItems.length === selectable.length;
	useEffect(() => { if (selectAllRef.current) selectAllRef.current.indeterminate = selectedItems.length > 0 && !allSelected; }, [selectedItems.length, allSelected]);
	const toggleItem = (id: string) => setSelectedIds((current) => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });
	const attachmentsView = view === "attachments" && !folder;
	const title = view === "links" ? t("drive.linksTitle") : view === "external" ? (locale.toLowerCase().startsWith("cs") ? "Externí úložiště" : "External storage") : view === "storage" ? t("drive.storage") : view === "attachments" ? t("drive.attachments") : view === "trash" ? t("drive.trash") : view === "shared" ? t("drive.sharedWithMe") : query ? t("drive.search") : t("drive.myDrive");
	const rootHref = view === "shared" ? "/drive?view=shared" : "/drive";
	const filtersActive = types.length > 0 || modifiedFilter !== "any" || ownerFilter !== "any";
	const emptyText = filtersActive && items.length > 0 ? t("drive.emptyFiltered") : view === "attachments" ? t("drive.emptyAttachments") : view === "trash" ? t("drive.emptyTrash") : view === "shared" ? t("drive.emptyShared") : query ? t("drive.emptySearch") : t("drive.empty");

	// Right-click on a row/card gets the same actions as its ⋯ menu (the
	// app-wide generic menu would otherwise show, or the native one on
	// surfaces the generic host skips).
	function itemUrl(item: DriveItemDto): string {
		if (item.kind === "folder") return `/drive?folder=${encodeURIComponent(item.id)}`;
		if (item.source) return emailUrl(item.source);
		return driveEditorTarget(item)?.url ?? driveFileUrl(item);
	}
	function itemContextItems(item: DriveItemDto): ContextMenuItem[] {
		const items: ContextMenuItem[] = [];
		if (!item.trashedAt) items.push({ label: t("drive.open"), onSelect: () => void open(item) });
		if (!item.trashedAt) items.push(
			{ label: t("contextMenu.openInNewTab"), icon: <ExternalLink size={16} />, onSelect: () => window.open(itemUrl(item), "_blank", "noopener") },
			{ label: t("contextMenu.copyLink"), icon: <Link2 size={16} />, onSelect: () => void navigator.clipboard?.writeText(new URL(itemUrl(item), window.location.origin).href).catch(() => undefined) },
		);
		if (item.kind === "file" && !(item.source && item.trashedAt)) {
			items.push({
				label: driveExportExtension(item) ? t("drive.downloadOriginal") : t("drive.download"),
				icon: <Download size={16} />,
				onSelect: () => {
					if (item.source) { void downloadAttachment(null, item); return; }
					const link = document.createElement("a");
					link.href = driveFileUrl(item, true);
					link.click();
				},
			});
		}
		if (driveExportExtension(item) && !item.trashedAt) items.push({ label: t("drive.exportAs", { format: driveExportExtension(item)! }), icon: <Download size={16} />, onSelect: () => void downloadDriveExport(item).catch(() => toast.error(t("drive.exportFailed"))) });
		if (item.kind === "file" && !item.trashedAt && isConvertible(item.name, item.contentType)) items.push({ label: t("drive.convert.menu"), icon: <RefreshCw size={16} />, onSelect: () => setConverting(item) });
		if (item.source && !item.trashedAt) items.push({ label: t("drive.openEmail"), icon: <Mail size={16} />, onSelect: () => window.open(emailUrl(item.source!), "_blank", "noopener,noreferrer") });
		if (!item.trashedAt && !item.source) items.push({ label: starredIds.has(item.id) ? t("drive.removeStar") : t("drive.addStar"), icon: <Star size={16} className={starredIds.has(item.id) ? "fill-amber-400 text-amber-500" : ""} />, onSelect: () => void toggleStar(item) });
		if (!item.trashedAt && !item.source) items.push({ label: t("drive.details"), icon: <Info size={16} />, onSelect: () => setInspecting(item) });
		if (item.kind === "file" && !item.trashedAt && !item.source) items.push({ label: t("drive.makeCopy"), icon: <Copy size={16} />, onSelect: () => void makeCopy(item) });
		if (item.role === "owner" && !item.trashedAt) items.push({ label: t("drive.share"), icon: <Share2 size={16} />, onSelect: () => setSharing(item) });
		if (canEditDrive(item.role) && !item.trashedAt) items.push({ label: t("drive.rename"), icon: <Pencil size={16} />, onSelect: () => setNaming({ mode: "rename", item, value: item.name || driveDisplayName(item) }) });
		if (((item.source?.canDelete) || (canEditDrive(item.role) && !item.source)) && !item.trashedAt) items.push({ separator: true }, { label: t("drive.moveToTrash"), icon: <Trash2 size={16} />, danger: true, onSelect: () => void trashItem(item) });
		if (item.trashedAt) items.push({ label: t("drive.restore"), icon: <RotateCcw size={16} />, onSelect: () => void (item.source ? mutate("/api/drive/attachments", json("POST", { action: "restore", ids: [item.id] }), t("drive.restored"), [item.id]) : mutate(`/api/drive/items/${item.id}`, json("PATCH", { trashed: false }), t("drive.restored"), [item.id])) });
		if (item.trashedAt) items.push({ label: t("drive.deleteForever"), icon: <X size={16} />, danger: true, onSelect: () => void confirmDestructive(t("drive.confirmDelete", { name: item.name })).then((confirmed) => { if (confirmed) void (item.source ? mutate("/api/drive/attachments", json("POST", { action: "delete", ids: [item.id] }), t("drive.deleted"), [item.id]) : mutate(`/api/drive/items/${item.id}`, { method: "DELETE" }, t("drive.deleted"), [item.id])); }) });
		return items;
	}
	/** Bulk trash/restore/delete for the context menu, mirroring DriveBulkActions. */
	async function bulkAct(action: "trash" | "restore" | "delete", group: DriveItemDto[]) {
		const driveIds = group.filter((entry) => !entry.source).map((entry) => entry.id);
		const attachmentIds = group.filter((entry) => entry.source).map((entry) => entry.id);
		let count = 0;
		let failed = 0;
		const removed: string[] = [];
		if (driveIds.length) {
			const done = await bulk({ action, ids: driveIds }, t("drive.actionFailed"));
			if (done === null) return null;
			count += done.count; failed += done.failed;
			removed.push(...done.results.filter((result) => result.ok).map((result) => result.id));
		}
		if (attachmentIds.length) {
			const done = await attachmentAction(action, attachmentIds, t("drive.actionFailed"));
			if (done === null) return null;
			count += done;
			removed.push(...attachmentIds);
		}
		return { count, failed, removed };
	}
	function selectionContextItems(group: DriveItemDto[]): ContextMenuItem[] {
		const items: ContextMenuItem[] = [];
		const driveItems = group.filter((entry) => !entry.source);
		const ownsAll = driveItems.every((entry) => entry.role === "owner");
		const canTrash = driveItems.every((entry) => entry.role === "owner" || entry.role === "edit");
		const finish = (removed: string[]) => { removeFromListing(removed); setSelectedIds(new Set()); void refresh(); };
		if (view !== "trash" && driveItems.length > 0) {
			const allStarred = driveItems.every((entry) => starredIds.has(entry.id));
			items.push({ label: allStarred ? t("drive.removeStar") : t("drive.addStar"), icon: <Star size={16} />, onSelect: () => void bulkStar(driveItems.map((entry) => entry.id), !allStarred) });
			items.push({
				label: t("drive.bulkDownloadZip"), icon: <Download size={16} />,
				onSelect: () => void (async () => {
					try {
						const response = await authFetch("/api/drive/items/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "zip", ids: driveItems.map((entry) => entry.id) }) });
						if (!response.ok) throw new Error();
						const url = URL.createObjectURL(await response.blob());
						const link = document.createElement("a");
						link.href = url;
						link.download = `drive-${new Date().toISOString().slice(0, 10)}.zip`;
						link.click();
						URL.revokeObjectURL(url);
					} catch { toast.error(t("drive.actionFailed")); }
				})(),
			});
		}
		items.push({ label: t("common.clearSelection"), icon: <X size={16} />, onSelect: () => setSelectedIds(new Set()) });
		if (view === "trash" && ownsAll) {
			items.push({ separator: true });
			items.push({ label: t("drive.restore"), icon: <RotateCcw size={16} />, onSelect: () => void bulkAct("restore", group).then((done) => { if (done) { toast.success(t("drive.bulkRestored", { count: done.count })); finish(done.removed); } }) });
			items.push({ label: t("drive.deleteForever"), icon: <X size={16} />, danger: true, onSelect: () => void confirmDestructive(t("drive.confirmBulkDelete", { count: group.length })).then(async (confirmed) => { if (!confirmed) return; const done = await bulkAct("delete", group); if (done) { toast.success(t("drive.bulkDeleted", { count: done.count })); finish(done.removed); } }) });
		} else if (view !== "trash" && canTrash) {
			items.push({ separator: true }, {
				label: t("drive.moveToTrash"), icon: <Trash2 size={16} />, danger: true,
				onSelect: () => void bulkAct("trash", group).then((done) => {
					if (!done) return;
					finish(done.removed.length ? done.removed : group.map((entry) => entry.id));
					if (done.failed > 0) toast.error(t("drive.bulkPartialFailed", { count: done.failed }));
					showUndoToast(t("drive.bulkTrashed", { count: done.count }), t("drive.undo"), () => {
						void bulkAct("restore", group).then((restored) => { if (restored) { toast.success(t("drive.bulkRestored", { count: restored.count })); void refresh(); } });
					});
				}),
			});
		}
		return items;
	}
	function onItemContextMenu(event: MouseEvent, item: DriveItemDto) {
		event.preventDefault();
		event.stopPropagation();
		// Right-clicking inside a multi-selection acts on the whole selection;
		// right-clicking anything else selects just that item first (Windows-style).
		if (selectedIds.has(item.id) && selectedItems.length > 1) {
			openContextMenu({ x: event.clientX, y: event.clientY, items: selectionContextItems(selectedItems), label: t("drive.selected", { count: selectedItems.length }) });
			return;
		}
		setSelectedIds(selectableIds.has(item.id) ? new Set([item.id]) : new Set());
		openContextMenu({ x: event.clientX, y: event.clientY, items: itemContextItems(item), label: driveDisplayName(item) });
	}
	// Right-click on empty listing space: create/upload/select-all instead of
	// the generic page menu.
	function onListingContextMenu(event: MouseEvent) {
		if ((event.target as Element).closest("[data-drive-item]")) return;
		const items: ContextMenuItem[] = [];
		if (canWrite) {
			items.push(
				{ label: t("drive.newFolder"), icon: <FolderPlus size={16} />, onSelect: () => setNaming({ mode: "create", value: t("drive.untitledFolder") }) },
				{ label: t("drive.fileUpload"), icon: <UploadCloud size={16} />, onSelect: () => fileInput.current?.click() },
			);
		}
		if (selectable.length > 0 && !allSelected) items.push({ label: t("drive.selectAll"), shortcut: "Ctrl+A", onSelect: () => setSelectedIds(new Set(selectable.map((item) => item.id))) });
		if (selectedItems.length > 0) items.push({ label: t("common.clearSelection"), onSelect: () => setSelectedIds(new Set()) });
		if (items.length) items.push({ separator: true });
		items.push(
			{ label: t("drive.listView"), shortcut: viewMode === "list" ? "✓" : undefined, onSelect: () => setViewMode("list") },
			{ label: t("drive.gridView"), shortcut: viewMode === "grid" ? "✓" : undefined, onSelect: () => setViewMode("grid") },
			{ separator: true },
			{ label: `${t("drive.sortBy")}: ${t("drive.name")}`, shortcut: sortKey === "name" ? "✓" : undefined, onSelect: () => toggleSort("name") },
			{ label: `${t("drive.sortBy")}: ${t("drive.modified")}`, shortcut: sortKey === "updatedAt" ? "✓" : undefined, onSelect: () => toggleSort("updatedAt") },
			{ label: `${t("drive.sortBy")}: ${t("drive.fileSize")}`, shortcut: sortKey === "size" ? "✓" : undefined, onSelect: () => toggleSort("size") },
			{ separator: true },
			{ label: t("contextMenu.reload"), icon: <RefreshCw size={16} />, onSelect: () => void refresh() },
		);
		if (view === "trash" && sorted.length > 0) items.push({ label: t("drive.emptyTrashAction"), icon: <Trash2 size={16} />, danger: true, onSelect: () => void emptyTrash() });
		if (!items.length) return;
		event.preventDefault();
		event.stopPropagation();
		openContextMenu({ x: event.clientX, y: event.clientY, items, label: title });
	}

	function toggleSort(key: DriveSortKey) {
		if (key === sortKey) setAscending((value) => !value);
		else { setSortKey(key); setAscending(true); }
	}
	const SortIcon = ascending ? ArrowUp : ArrowDown;
	const headerButton = (key: DriveSortKey, label: string) => (
		<button type="button" onClick={() => toggleSort(key)} className="flex min-w-0 items-center gap-1 font-medium text-neutral-600 hover:text-neutral-900"><span className="truncate">{label}</span>{sortKey === key && <SortIcon size={12} className="shrink-0" />}</button>
	);
	const gridStyle = { "--drive-columns": columns.template } as React.CSSProperties;

	return (
		<div className="relative flex h-full min-h-0 flex-col" onDragEnter={onDragEnter} onDragOver={(event) => { if (canWrite && event.dataTransfer.types.includes("Files")) event.preventDefault(); }} onDragLeave={onDragLeave} onDrop={onDrop}>
			{headerTarget && createPortal(
				<HeaderSearch value={search} onChange={setSearch} label={t("drive.search")} onSubmit={() => router.push(search.trim() ? `/drive?q=${encodeURIComponent(search.trim())}` : "/drive")} />,
				headerTarget,
			)}
			<input ref={fileInput} type="file" multiple hidden onChange={(event) => { void upload([...(event.target.files ?? [])]); event.target.value = ""; }} />
			<div className="flex min-h-0 flex-1">
			<div className="flex min-h-0 min-w-0 flex-1 flex-col rounded-t-3xl bg-white">
				<div className="flex min-h-[4.25rem] shrink-0 items-center justify-between gap-3 border-b border-neutral-200 px-5 py-3 max-lg:flex-col max-lg:items-stretch max-lg:gap-2 max-md:px-4">
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
						<nav aria-label={title} className="flex min-w-0 flex-wrap items-center gap-1 text-xl text-neutral-800 max-md:text-lg">
							{loading && folder ? <Skeleton className="h-7 w-48" /> : path.length === 0 ? <h1 className="whitespace-nowrap font-normal">{title}</h1> : (
								<>
									{sharedDrive
										? <span className="px-2 py-1 text-neutral-500">{t("drive.sharedDrives")}</span>
										: <button type="button" onClick={() => window.history.pushState(null, "", rootHref)} {...(role === "owner" ? driveDropHandlers({ kind: "folder", id: null }, () => canDropDrive({ kind: "folder", id: null }), t, (over) => setDropCrumb(over ? "root" : null)) : {})} className={clsx("rounded-full px-2 py-1 hover:bg-neutral-100", dropCrumb === "root" && "bg-blue-100 ring-2 ring-inset ring-blue-500")}>{view === "shared" || role !== "owner" ? t("drive.sharedWithMe") : t("drive.myDrive")}</button>}
									{path.map((crumb, index) => (
										<span key={crumb.id} className="flex items-center gap-1">
											<ChevronRight size={18} className="text-neutral-500" />
											{index === path.length - 1 ? <h1 title={crumb.name} className="max-w-[40vw] truncate px-2 py-1 font-normal">{crumb.name}</h1> : <button type="button" onClick={() => window.history.pushState(null, "", `/drive?folder=${encodeURIComponent(crumb.id)}${view === "shared" ? "&view=shared" : ""}`)} {...(role === "owner" ? driveDropHandlers({ kind: "folder", id: crumb.id }, () => canDropDrive({ kind: "folder", id: crumb.id }), t, (over) => setDropCrumb(over ? crumb.id : null)) : {})} title={crumb.name} className={clsx("max-w-[32vw] truncate rounded-full px-2 py-1 hover:bg-neutral-100", dropCrumb === crumb.id && "bg-blue-100 ring-2 ring-inset ring-blue-500")}>{crumb.name}</button>}
										</span>
									))}
								</>
							)}
						</nav>
					</div>
					{/* All dropdowns here render in portals, so the sideways scroll on phones cannot clip them. */}
					<div className="flex flex-wrap items-center gap-2 max-lg:flex-nowrap max-lg:overflow-x-auto max-lg:pb-1 max-lg:[&>*]:shrink-0">
						{view !== "storage" && <DriveTypeFilter value={types} onChange={setTypes} />}
						{view !== "storage" && !loading && <span className="text-xs text-neutral-500">{t("drive.itemCount", { count: sorted.length })}</span>}
						{filtersActive && view !== "storage" && (
							<button type="button" onClick={() => { setTypes([]); setModifiedFilter("any"); setOwnerFilter("any"); }} className="h-8 rounded-full px-3 text-xs font-medium text-blue-700 hover:bg-blue-50">
								{t("drive.clearAllFilters")}
							</button>
						)}
						{view !== "storage" && (<>
						<Select
							aria-label={t("drive.filterModified")}
							value={modifiedFilter}
							onChange={(e) => setModifiedFilter(e.target.value as "any" | "today" | "week" | "month")}
							containerClassName="h-8 rounded-full bg-white hover:bg-neutral-50" className="h-full px-1 text-xs font-medium text-neutral-700"
						>
							<option value="any">{t("drive.filterModified")}</option>
							<option value="today">{t("drive.filterToday")}</option>
							<option value="week">{t("drive.filterWeek")}</option>
							<option value="month">{t("drive.filterMonth")}</option>
						</Select>
						<Select
							aria-label={t("drive.filterPeople")}
							value={ownerFilter}
							onChange={(e) => setOwnerFilter(e.target.value as "any" | "me" | "others")}
							containerClassName="h-8 rounded-full bg-white hover:bg-neutral-50" className="h-full px-1 text-xs font-medium text-neutral-700"
						>
							<option value="any">{t("drive.filterPeople")}</option>
							<option value="me">{t("drive.filterOwnedByMe")}</option>
							<option value="others">{t("drive.filterSharedByOthers")}</option>
						</Select>
						{viewMode === "grid" && view !== "storage" && (
							<span className="inline-flex items-center gap-1">
								<Select
									aria-label={t("drive.sortBy")}
									value={sortKey}
									onChange={(e) => setSortKey(e.target.value as DriveSortKey)}
									containerClassName="h-8 rounded-full bg-white hover:bg-neutral-50" className="h-full px-1 text-xs font-medium text-neutral-700"
								>
									<option value="name">{t("drive.name")}</option>
									<option value="owner">{attachmentsView ? t("drive.from") : t("drive.owner")}</option>
									<option value="updatedAt">{t("drive.modified")}</option>
									<option value="size">{t("drive.fileSize")}</option>
								</Select>
								<button type="button" onClick={() => setAscending((value) => !value)} aria-label={t("drive.sortDirection")} title={t("drive.sortDirection")} aria-pressed={!ascending} className="flex h-8 w-8 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-100">
									<SortIcon size={14} />
								</button>
							</span>
						)}
						<div className="inline-flex items-center overflow-hidden rounded-full border border-neutral-200 bg-white text-xs font-medium">
							<button
								type="button"
								onClick={() => setViewMode("list")}
								aria-pressed={viewMode === "list"}
								className={`px-3 py-1 transition-colors ${viewMode === "list" ? "bg-blue-100 text-blue-900" : "text-neutral-600 hover:bg-neutral-100"}`}
							>
								{t("drive.listView")}
							</button>
							<button
								type="button"
								onClick={() => setViewMode("grid")}
								aria-pressed={viewMode === "grid"}
								className={`px-3 py-1 transition-colors ${viewMode === "grid" ? "bg-blue-100 text-blue-900" : "text-neutral-600 hover:bg-neutral-100"}`}
							>
								{t("drive.gridView")}
							</button>
						</div>
						<button
							type="button"
							title={t("drive.viewDetails")}
							aria-label={t("drive.viewDetails")}
							aria-pressed={!!inspecting}
							onClick={() => {
								if (inspecting) setInspecting(null);
								else if (selectedItems[0]) setInspecting(selectedItems[0]);
								else toast(t("drive.selectForDetails"));
							}}
							className={clsx("flex h-8 w-8 items-center justify-center rounded-full border text-neutral-700 hover:bg-neutral-100", inspecting ? "border-blue-300 bg-blue-50" : "border-neutral-200 bg-white")}
						>
							<Info size={16} />
						</button>
						</>)}
					</div>
				</div>
				{selectedItems.length > 0 && view !== "storage" && (
					// Own strip under the header: in the header toolbar the nowrap bulk
					// buttons overflowed over the title on narrower windows.
					<div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-neutral-200 bg-blue-50/60 px-5 py-1.5 max-md:px-4">
						<span className="flex shrink-0 items-center gap-1 text-sm font-medium text-neutral-700">
							<button type="button" onClick={() => setSelectedIds(new Set())} aria-label={t("navigation.close")} className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-blue-100"><X size={16} /></button>
							{t("drive.selected", { count: selectedItems.length })}
						</span>
						<DriveBulkActions selected={selectedItems} trashView={view === "trash"} starredIds={starredIds} onBulkStar={bulkStar} onDone={(removedIds) => { if (removedIds?.length) removeFromListing(removedIds); setSelectedIds(new Set()); void refresh(); }} />
					</div>
				)}
				{view === "my" && !folder && !query && <DrivePendingUploads onChanged={() => void refresh()} />}
				{view === "trash" && !folder && (
					<div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-neutral-200 bg-neutral-50 px-5 py-2">
						<p className="text-xs text-neutral-600">{t("drive.trashNotice", { days: 30 })}</p>
						<Button type="button" variant="outline" size="sm" disabled={sorted.length === 0} onClick={() => void emptyTrash()} className="text-red-600 hover:text-red-700">
							<Trash2 size={14} />{t("drive.emptyTrashAction")}
						</Button>
					</div>
				)}
				{view === "external" ? (
					<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><DriveExternalView /></div>
				) : view === "links" ? (
					<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><DriveLinksView /></div>
				) : view === "storage" ? (
					<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><DriveStorageView onOpen={(item) => void open(item)} /></div>
				) : (<>
				{viewMode === "list" && (loading || sorted.length > 0) && (
				<div style={gridStyle} className="grid shrink-0 grid-cols-[2rem_minmax(0,1fr)_2.5rem] items-center gap-x-4 border-b border-neutral-200 px-5 py-2 text-sm md:grid-cols-[2rem_minmax(0,1fr)_9rem_2.5rem] lg:grid-cols-[var(--drive-columns)]">
					<Checkbox ref={selectAllRef} checked={allSelected} onChange={() => setSelectedIds(allSelected ? new Set() : new Set(selectable.map((item) => item.id)))} disabled={selectable.length === 0} aria-label={t("drive.selectAll")} className="ml-1" />
					<span className="min-w-0 pl-7">{headerButton("name", t("drive.name"))}</span>
					<span className="relative hidden min-w-0 lg:block">{headerButton("owner", attachmentsView ? t("drive.from") : t("drive.owner"))}<ColumnResizeHandle column="owner" width={columns.widths.owner} onResize={columns.resize} label={t("drive.owner")} /></span>
					<span className="relative hidden min-w-0 md:block">{headerButton("updatedAt", t("drive.modified"))}<ColumnResizeHandle column="updatedAt" width={columns.widths.updatedAt} onResize={columns.resize} label={t("drive.modified")} /></span>
					<span className="relative hidden min-w-0 lg:block">{headerButton("size", t("drive.fileSize"))}<ColumnResizeHandle column="size" width={columns.widths.size} onResize={columns.resize} label={t("drive.fileSize")} /></span>
					<span />
				</div>
				)}
				<div role={!failed && !loading && sorted.length > 0 ? "list" : undefined} aria-label={!failed && !loading && sorted.length > 0 ? t("drive.title") : undefined} onContextMenu={onListingContextMenu} className={viewMode === "grid" ? "min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 max-md:pb-24" : "min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 space-y-px pt-px max-md:pb-24"}>
					{failed ? <p className="p-8 text-center text-sm text-neutral-500">{t("drive.loadFailed")}</p>
						: loading ? Array.from({ length: 8 }, (_, index) => (
							<div key={index} aria-hidden="true" style={gridStyle} className="grid grid-cols-[2rem_minmax(0,1fr)_2.5rem] items-center gap-x-4 px-3 py-3.5 md:grid-cols-[2rem_minmax(0,1fr)_9rem_2.5rem] lg:grid-cols-[var(--drive-columns)]">
								<Skeleton className="ml-1 h-4 w-4" />
								<span className="flex items-center gap-3"><Skeleton className="h-4 w-4 shrink-0" /><Skeleton className="h-4" style={{ width: `${45 + ((index * 17) % 40)}%` }} /></span>
								<Skeleton className="hidden h-6 w-6 rounded-full lg:block" />
								<Skeleton className="hidden h-4 w-24 md:block" />
								<Skeleton className="hidden h-4 w-14 lg:block" />
								<span />
							</div>
						))
							: sorted.length === 0 ? (
								<div className="p-12 text-center">
									<p className="text-sm text-neutral-500">{emptyText}</p>
									{filtersActive && items.length > 0 && (
										<button type="button" onClick={() => { setTypes([]); setModifiedFilter("any"); setOwnerFilter("any"); }} className="mt-3 h-8 rounded-full px-3 text-xs font-medium text-blue-700 hover:bg-blue-50">
											{t("drive.clearAllFilters")}
										</button>
									)}
								</div>
							)
								: viewMode === "grid" ? (
									<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
										{visibleItems.map((item) => {
											return (
												<div
													key={item.id}
													role="listitem"
													data-drive-item={item.id}
													onContextMenu={(event) => onItemContextMenu(event, item)}
													onClick={() => open(item)}
													className={clsx(
														"group flex cursor-pointer flex-col justify-between rounded-2xl border p-3.5 transition-[transform,box-shadow,border-color] duration-150 ease-[var(--ep-ease-out)] [@media(hover:hover)]:hover:-translate-y-0.5 [@media(hover:hover)]:hover:shadow-md",
														selectedIds.has(item.id) ? "border-blue-500 bg-blue-50" : "border-neutral-200 bg-white hover:border-neutral-300",
													)}
												>
													<div className="flex items-center justify-between gap-2">
														<DriveFileIcon item={item} size={20} />
														<div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
															{starredIds.has(item.id) && <Star size={12} className="fill-amber-400 text-amber-500" />}
															<Checkbox checked={selectedIds.has(item.id)} onChange={() => toggleItem(item.id)} disabled={!selectableIds.has(item.id)} aria-label={t("drive.selectItem", { name: item.name })} />
														</div>
													</div>
													<div className="mt-4">
														<p className="truncate text-sm font-medium text-neutral-900" title={item.name}>{driveDisplayName(item)}</p>
										{item.contentSnippet && <p className="mt-1 line-clamp-2 text-[11px] text-neutral-500" title={item.contentSnippet}>{item.contentSnippet}</p>}
								{item.labels && item.labels.length > 0 && (
									<p className="mt-1 flex flex-wrap gap-1">
										{item.labels.slice(0, 3).map((label) => (
											<span key={label.id} className={clsx("rounded-full px-1.5 py-0.5 text-[10px] font-medium", LABEL_COLOR_CLASSES[label.color] ?? LABEL_COLOR_CLASSES.gray)}>{label.name}</span>
										))}
									</p>
								)}
														<p className="mt-0.5 truncate text-[11px] text-neutral-500">
															{driveTypeLabelKey(item) ? `${t(driveTypeLabelKey(item)!)} · ` : ""}
															<span title={formatDriveDateTime(locale, item.updatedAt)}>{formatDriveDate(locale, item.updatedAt)}</span> {item.kind === "file" ? `· ${formatDriveSize(item.size)}` : ""}
														</p>
													</div>
												</div>
											);
										})}
									</div>
								)
								: visibleItems.map((item) => {
									// Only the owner's own folders take drops, matching what the move endpoint allows.
									const dropTarget = item.kind === "folder" && item.role === "owner" && !item.trashedAt && !item.source
										? driveDropHandlers({ kind: "folder", id: item.id }, () => canDropDrive({ kind: "folder", id: item.id }), t, (over) => setDropFolder((current) => (over ? item.id : current === item.id ? null : current)))
										: {};
									return (
										<div key={item.id} role="listitem" data-drive-item={item.id} onContextMenu={(event) => onItemContextMenu(event, item)} style={gridStyle} draggable={isDriveDraggable(item)} onDragStart={(event) => onItemDragStart(event, item)} onDragEnd={onItemDragEnd} {...dropTarget} className={clsx("group grid grid-cols-[2rem_minmax(0,1fr)_2.5rem] items-center gap-x-4 rounded-lg px-3 text-sm md:grid-cols-[2rem_minmax(0,1fr)_9rem_2.5rem] lg:grid-cols-[var(--drive-columns)]", dropFolder === item.id ? "bg-blue-100 ring-2 ring-inset ring-blue-500" : selectedIds.has(item.id) ? "bg-blue-50" : "hover:bg-neutral-50", movingIds.has(item.id) && "opacity-50")}>
											<Checkbox checked={selectedIds.has(item.id)} onChange={() => toggleItem(item.id)} disabled={!selectableIds.has(item.id)} aria-label={t("drive.selectItem", { name: item.name })} className={clsx("ml-1", !selectableIds.has(item.id) && "invisible")} />
											<span className="flex min-w-0 items-center gap-1">
												<button type="button" onClick={() => open(item)} aria-disabled={item.trashedAt ? true : undefined} className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left aria-disabled:cursor-default">
													<DriveFileIcon item={item} size={16} />
													<span className="min-w-0"><span className="block truncate text-neutral-900" title={item.name}>{driveDisplayName(item)}</span>{item.contentSnippet && <span className="block truncate text-xs text-neutral-500" title={item.contentSnippet}>{item.contentSnippet}</span>}</span>
													{driveTypeLabelKey(item) && <span className="hidden shrink-0 text-xs text-neutral-500 lg:inline">{t(driveTypeLabelKey(item)!)}</span>}
													{starredIds.has(item.id) && <Star size={12} className="shrink-0 fill-amber-400 text-amber-500" aria-label={t("drive.starredAdded")} />}
													{item.shared && item.role === "owner" && <Share2 size={12} className="shrink-0 text-neutral-500" aria-label={t("drive.share")} />}
												{item.labels?.slice(0, 3).map((label) => (
													<span key={label.id} className={clsx("hidden shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium sm:inline", LABEL_COLOR_CLASSES[label.color] ?? LABEL_COLOR_CLASSES.gray)}>{label.name}</span>
												))}
												</button>
												{!item.trashedAt && (
													<span className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex [@media(hover:none)]:hidden">
														{!item.source && (
															<button type="button" onClick={() => void toggleStar(item)} aria-label={starredIds.has(item.id) ? t("drive.removeStar") : t("drive.addStar")} title={starredIds.has(item.id) ? t("drive.removeStar") : t("drive.addStar")} className="flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 hover:bg-neutral-200">
																<Star size={15} className={starredIds.has(item.id) ? "fill-amber-400 text-amber-500" : ""} />
															</button>
														)}
														{item.role === "owner" && (
															<button type="button" onClick={() => setSharing(item)} aria-label={t("drive.share")} title={t("drive.share")} className="flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 hover:bg-neutral-200">
																<Share2 size={15} />
															</button>
														)}
														{!item.source && (
															<button type="button" onClick={() => setInspecting(item)} aria-label={t("drive.viewDetails")} title={t("drive.viewDetails")} className="flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 hover:bg-neutral-200">
																<Info size={15} />
															</button>
														)}
													</span>
												)}
											</span>
											<span className="hidden lg:block"><DriveOwnerAvatar item={item} /></span>
											<span className="hidden text-neutral-600 md:block" title={formatDriveDateTime(locale, item.updatedAt)}>{formatDriveDate(locale, item.updatedAt)}</span>
											<span className="hidden text-neutral-600 lg:block">{item.kind === "file" ? formatDriveSize(item.size) : "—"}</span>
											<DropdownMenu.Root modal={false}>
												<DropdownMenu.Trigger asChild>
													<button type="button" aria-label={t("drive.actions")} className="flex h-9 w-9 items-center justify-center rounded-full text-neutral-600 hover:bg-neutral-200"><MoreVertical size={16} /></button>
												</DropdownMenu.Trigger>
												<DropdownMenu.Portal>
													<DropdownMenu.Content align="end" sideOffset={4} className="z-[200] min-w-52 rounded-xl border border-neutral-200 bg-white p-1.5 shadow-xl">
														{!item.trashedAt && <DropdownMenu.Item className={menuItemClass} onSelect={() => open(item)}>{t("drive.open")}</DropdownMenu.Item>}
														{item.kind === "file" && !(item.source && item.trashedAt) && <DropdownMenu.Item asChild className={menuItemClass}><a href={driveFileUrl(item, true)} onClick={(event) => void downloadAttachment(event, item)}><Download size={16} />{driveExportExtension(item) ? t("drive.downloadOriginal") : t("drive.download")}</a></DropdownMenu.Item>}
														{driveExportExtension(item) && !item.trashedAt && <DropdownMenu.Item className={menuItemClass} onSelect={() => void downloadDriveExport(item).catch(() => toast.error(t("drive.exportFailed")))}><Download size={16} />{t("drive.exportAs", { format: driveExportExtension(item)! })}</DropdownMenu.Item>}
									{item.kind === "file" && !item.trashedAt && isConvertible(item.name, item.contentType) && <DropdownMenu.Item className={menuItemClass} onSelect={() => window.setTimeout(() => setConverting(item), 0)}><RefreshCw size={16} />{t("drive.convert.menu")}</DropdownMenu.Item>}
														{item.source && !item.trashedAt && <DropdownMenu.Item asChild className={menuItemClass}><a href={emailUrl(item.source)} target="_blank" rel="noopener noreferrer"><Mail size={16} />{t("drive.openEmail")}<span className="sr-only"> ({t("common.opensInNewTab")})</span></a></DropdownMenu.Item>}
														{!item.trashedAt && !item.source && <DropdownMenu.Item className={menuItemClass} onSelect={() => void toggleStar(item)}><Star size={16} className={starredIds.has(item.id) ? "fill-amber-400 text-amber-500" : ""} />{starredIds.has(item.id) ? t("drive.removeStar") : t("drive.addStar")}</DropdownMenu.Item>}
														{!item.trashedAt && !item.source && <DropdownMenu.Item className={menuItemClass} onSelect={() => window.setTimeout(() => setInspecting(item), 0)}><Info size={16} />{t("drive.details")}</DropdownMenu.Item>}
														{item.kind === "file" && !item.trashedAt && !item.source && <DropdownMenu.Item className={menuItemClass} onSelect={() => void makeCopy(item)}><Copy size={16} />{t("drive.makeCopy")}</DropdownMenu.Item>}
														{item.role === "owner" && !item.trashedAt && <DropdownMenu.Item className={menuItemClass} onSelect={() => window.setTimeout(() => setSharing(item), 0)}><Share2 size={16} />{t("drive.share")}</DropdownMenu.Item>}
														{canEditDrive(item.role) && !item.trashedAt && <DropdownMenu.Item className={menuItemClass} onSelect={() => window.setTimeout(() => setNaming({ mode: "rename", item, value: item.name || driveDisplayName(item) }), 0)}><Pencil size={16} />{t("drive.rename")}</DropdownMenu.Item>}
														{((item.source?.canDelete) || (canEditDrive(item.role) && !item.source)) && !item.trashedAt && <DropdownMenu.Item className={menuItemClass} onSelect={() => void trashItem(item)}><Trash2 size={16} />{t("drive.moveToTrash")}</DropdownMenu.Item>}
														{item.trashedAt && <DropdownMenu.Item className={menuItemClass} onSelect={() => void (item.source ? mutate("/api/drive/attachments", json("POST", { action: "restore", ids: [item.id] }), t("drive.restored"), [item.id]) : mutate(`/api/drive/items/${item.id}`, json("PATCH", { trashed: false }), t("drive.restored"), [item.id]))}><RotateCcw size={16} />{t("drive.restore")}</DropdownMenu.Item>}
														{item.trashedAt && <DropdownMenu.Item className={clsx(menuItemClass, "text-red-600")} onSelect={async () => { if (await confirmDestructive(t("drive.confirmDelete", { name: item.name }))) void (item.source ? mutate("/api/drive/attachments", json("POST", { action: "delete", ids: [item.id] }), t("drive.deleted"), [item.id]) : mutate(`/api/drive/items/${item.id}`, { method: "DELETE" }, t("drive.deleted"), [item.id])); }}><X size={16} />{t("drive.deleteForever")}</DropdownMenu.Item>}
													</DropdownMenu.Content>
												</DropdownMenu.Portal>
											</DropdownMenu.Root>
										</div>
									);
								})}
					{!loading && !failed && sorted.length > visibleItems.length && (
						<div className="flex justify-center p-4">
							<button type="button" onClick={() => setRenderState((state) => ({ ...state, count: state.count + RENDER_PAGE }))} className="h-9 rounded-full border border-neutral-300 px-4 text-sm font-medium text-neutral-700 hover:bg-neutral-50">
								{t("drive.showMoreItems", { count: sorted.length - visibleItems.length })}
							</button>
						</div>
					)}
					{!loading && !failed && sorted.length <= visibleItems.length && current?.hasMore && (
						<p className="p-4 text-center text-sm text-neutral-500">{t("drive.moreItemsOnServer")}</p>
					)}
				</div>
				</>)}
			</div>
			<DriveDetailsDrawer
				item={inspecting}
				location={path.length ? path.map((crumb) => crumb.name).join(" / ") : title}
				onClose={() => setInspecting(null)}
				onShare={(item) => setSharing(item)}
				onChanged={() => void refresh()}
			/>
			</div>
			{dragging && <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-blue-500 bg-blue-50/80 text-blue-700"><UploadCloud size={28} /><span className="ml-3 text-base font-medium">{t("drive.fileUpload")}</span></div>}

			<Dialog open={!!naming} onOpenChange={(openState) => { if (!openState) setNaming(null); }}>
				<DialogContent>
					<DialogHeader><DialogTitle>{naming?.mode === "create" ? t("drive.newFolder") : t("drive.renameTitle")}</DialogTitle></DialogHeader>
					<form onSubmit={submitName} className="space-y-5">
						<Input autoFocus value={naming?.value ?? ""} onChange={(event) => setNaming((current) => current && { ...current, value: event.target.value })} onFocus={(event) => event.currentTarget.select()} aria-label={t("drive.folderName")} maxLength={255} />
						<div className="flex justify-end gap-2">
							<Button type="button" variant="ghost" onClick={() => setNaming(null)}>{t("common.cancel")}</Button>
							<Button type="submit" disabled={!naming?.value.trim()}>{naming?.mode === "create" ? t("drive.create") : t("drive.save")}</Button>
						</div>
					</form>
				</DialogContent>
			</Dialog>

			<Dialog open={!!preview} onOpenChange={(openState) => { if (!openState) setPreview(null); }}>
				<DialogContent overlayClassName="bg-black/65 backdrop-blur-sm" closeClassName="text-white hover:bg-[rgb(255_255_255/0.15)] hover:text-white" className="h-[min(85vh,900px)] w-[min(1100px,calc(100vw-32px))] max-w-none overflow-hidden bg-transparent p-0 shadow-none">
					{preview && (
						<div className="flex h-full flex-col">
							<DialogTitle className="flex h-14 shrink-0 items-center justify-between gap-3 pl-5 pr-14 text-white">
								<span title={preview.name} className="truncate text-base font-medium">{preview.name}</span>
								<span className="flex shrink-0 items-center gap-1">
									{preview.source && <a href={emailUrl(preview.source)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 rounded-full px-3 py-2 text-sm hover:bg-[rgb(255_255_255/0.15)]"><Mail size={16} />{t("drive.openEmail")}<ExternalLink size={12} aria-hidden="true" /><span className="sr-only"> ({t("common.opensInNewTab")})</span></a>}
									<a href={driveFileUrl(preview, true)} onClick={(event) => void downloadAttachment(event, preview)} aria-label={t("drive.download")} className="rounded-full p-2 hover:bg-[rgb(255_255_255/0.15)]"><Download size={18} /></a>
								</span>
							</DialogTitle>
							<div className="min-h-0 flex-1 p-3 pt-0"><DrivePreviewBody src={driveFileUrl(preview)} downloadHref={driveFileUrl(preview, true)} onDownload={(event) => void downloadAttachment(event, preview)} contentType={preview.contentType} name={preview.name} /></div>
						</div>
					)}
				</DialogContent>
			</Dialog>

			{canWrite && (
				<div className="fixed left-4 bottom-5 z-30 md:hidden">
					<DropdownMenu.Root modal={false}>
						<DropdownMenu.Trigger asChild>
							<button
								type="button"
								aria-label={t("drive.new")}
								className="ep-fab flex h-14 w-14 items-center justify-center rounded-2xl shadow-lg"
							>
								<Plus size={24} />
							</button>
						</DropdownMenu.Trigger>
						<DropdownMenu.Portal>
							<DropdownMenu.Content align="start" side="top" sideOffset={8} className="z-[200] min-w-52 rounded-xl border border-neutral-200 bg-white p-1.5 shadow-xl">
								<DropdownMenu.Item className={menuItemClass} onSelect={() => window.setTimeout(() => setNaming({ mode: "create", value: "" }), 0)}>
									<FolderPlus size={18} />{t("drive.newFolder")}
								</DropdownMenu.Item>
								<DropdownMenu.Item className={menuItemClass} onSelect={() => fileInput.current?.click()}>
									<UploadCloud size={18} />{t("drive.fileUpload")}
								</DropdownMenu.Item>
							</DropdownMenu.Content>
						</DropdownMenu.Portal>
					</DropdownMenu.Root>
				</div>
			)}

			<DriveUploadPanel uploads={uploads} onClose={closeUploadPanel} />

			<DriveShareDialog item={sharing} onClose={() => setSharing(null)} onChanged={() => void refresh()} />
			<DriveConvertDialog item={converting} onClose={() => setConverting(null)} onSaved={() => void refresh()} />
		</div>
	);
}
