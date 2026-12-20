"use client";

import { useMemo, useRef, useState } from "react";
import { confirmDestructive } from "@mailflare/plugin-sdk/host/components/ui/confirm-dialog";
import toast from "react-hot-toast";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import clsx from "clsx";
import { Check, Download, Folder, FolderInput, FolderPlus, HardDrive, Pencil, Plus, RotateCcw, Share2, Star, Tag, Trash2, X } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@mailflare/plugin-sdk/host/components/ui/dialog";
import { Input } from "@mailflare/plugin-sdk/host/components/ui/input";
import { Checkbox } from "@mailflare/plugin-sdk/host/design-system";
import { Select } from "@mailflare/plugin-sdk/host/components/ui/select";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { planBulkRename, type BulkRenameSpec } from "@mailflare/plugin-sdk/host/lib/drive/bulk-rename";
import type { DriveItemDto } from "@mailflare/plugin-sdk/host/lib/drive/types";
import { DriveAiOrganizeButton } from "./drive-ai-organize";

type FolderNode = { id: string; name: string; parentId: string | null };
type FolderRow = FolderNode & { depth: number; disabled: boolean };
type Label = { id: string; name: string; color: string; itemCount: number };

export type BulkOutcome = {
	count: number;
	failed: number;
	results: { id: string; ok: boolean; changed?: boolean; name?: string; error?: string }[];
};

export async function bulk(body: Record<string, unknown>, fallback: string): Promise<BulkOutcome | null> {
	try {
		const response = await authFetch("/api/drive/items/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
		const data = await response.json().catch(() => ({})) as Partial<BulkOutcome> & { error?: string };
		if (!response.ok) throw new Error(data.error);
		return { count: data.count ?? 0, failed: data.failed ?? 0, results: data.results ?? [] };
	} catch (error) {
		toast.error(error instanceof Error && error.message ? error.message : fallback);
		return null;
	}
}

/** A toast with an Undo button, for actions that can be taken back (moving to trash). */
export function showUndoToast(message: string, undoLabel: string, onUndo: () => void) {
	toast((toastItem) => (
		<span className="flex items-center gap-3 text-sm">
			{message}
			<button
				type="button"
				onClick={() => { toast.dismiss(toastItem.id); onUndo(); }}
				className="shrink-0 font-medium text-blue-600 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
			>
				{undoLabel}
			</button>
		</span>
	), { duration: 8000 });
}

export async function attachmentAction(action: "trash" | "restore" | "delete", ids: string[], fallback: string): Promise<number | null> {
	try {
		const response = await authFetch("/api/drive/attachments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ids }) });
		const data = await response.json().catch(() => ({})) as { count?: number; error?: string };
		if (!response.ok) throw new Error(data.error);
		return data.count ?? 0;
	} catch (error) {
		toast.error(error instanceof Error && error.message ? error.message : fallback);
		return null;
	}
}

/** Flattens the folder list depth-first. Folders being moved, and everything beneath them, cannot be targets. */
function buildRows(folders: FolderNode[], moving: Set<string>): FolderRow[] {
	const children = new Map<string | null, FolderNode[]>();
	const known = new Set(folders.map((folder) => folder.id));
	for (const folder of folders) {
		const key = folder.parentId && known.has(folder.parentId) ? folder.parentId : null;
		children.set(key, [...(children.get(key) ?? []), folder]);
	}
	const rows: FolderRow[] = [];
	const visit = (parent: string | null, depth: number, blocked: boolean) => {
		for (const folder of (children.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }))) {
			const disabled = blocked || moving.has(folder.id);
			rows.push({ ...folder, depth, disabled });
			visit(folder.id, depth + 1, disabled);
		}
	};
	visit(null, 0, false);
	return rows;
}

export const LABEL_COLOR_CLASSES: Record<string, string> = {
	gray: "bg-neutral-200 text-neutral-700",
	red: "bg-red-100 text-red-700",
	orange: "bg-orange-100 text-orange-700",
	amber: "bg-amber-100 text-amber-800",
	green: "bg-green-100 text-green-700",
	teal: "bg-teal-100 text-teal-700",
	blue: "bg-blue-100 text-blue-700",
	violet: "bg-violet-100 text-violet-700",
	pink: "bg-pink-100 text-pink-700",
};
const LABEL_COLOR_DOTS: Record<string, string> = {
	gray: "bg-neutral-400", red: "bg-red-500", orange: "bg-orange-500", amber: "bg-amber-500",
	green: "bg-green-500", teal: "bg-teal-500", blue: "bg-blue-500", violet: "bg-violet-500", pink: "bg-pink-500",
};

export function DriveBulkActions({ selected, trashView, starredIds, onBulkStar, onDone }: { selected: DriveItemDto[]; trashView: boolean; starredIds: Set<string>; onBulkStar: (ids: string[], star: boolean) => Promise<void>; onDone: (removedIds?: string[]) => void }) {
	const { t } = useLanguage();
	const [folders, setFolders] = useState<FolderNode[] | null>(null);
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [renameItems, setRenameItems] = useState<DriveItemDto[] | null>(null);
	const [shareOpen, setShareOpen] = useState(false);
	const [labels, setLabels] = useState<Label[] | null>(null);
	const [newLabelName, setNewLabelName] = useState("");
	const [newLabelColor, setNewLabelColor] = useState("blue");
	const inputRef = useRef<HTMLInputElement | null>(null);
	const ids = useMemo(() => selected.map((item) => item.id), [selected]);
	const rows = useMemo(() => buildRows(folders ?? [], new Set(ids)), [folders, ids]);
	const driveIds = useMemo(() => selected.filter((item) => !item.source).map((item) => item.id), [selected]);
	const attachmentIds = useMemo(() => selected.filter((item) => item.source).map((item) => item.id), [selected]);
	// Editors can trash/rename what is shared with them; moving, restoring, sharing and deleting forever are for the owner.
	const driveItems = selected.filter((item) => !item.source);
	const ownsAll = driveItems.every((item) => item.role === "owner");
	const ownsAny = driveItems.some((item) => item.role === "owner");
	const canTrash = driveItems.every((item) => item.role === "owner" || item.role === "edit");
	const canRenameAny = driveItems.some((item) => item.role === "owner" || item.role === "edit");
	const count = selected.length;

	function report(outcome: BulkOutcome, message: (count: number) => string) {
		if (outcome.count > 0 || outcome.failed === 0) toast.success(message(outcome.count));
		if (outcome.failed > 0) toast.error(t("drive.bulkPartialFailed", { count: outcome.failed }));
	}

	async function run(task: () => Promise<BulkOutcome | null>, message: (count: number) => string, removedIds?: string[]) {
		setBusy(true);
		const done = await task();
		setBusy(false);
		if (done === null) return;
		report(done, message);
		onDone(removedIds);
	}

	/** Applies a trash action to the Drive items and the email attachments in the selection. */
	async function act(action: "trash" | "restore" | "delete"): Promise<BulkOutcome | null> {
		let total: BulkOutcome = { count: 0, failed: 0, results: [] };
		if (driveIds.length) {
			const done = await bulk({ action, ids: driveIds }, t("drive.actionFailed"));
			if (done === null) return null;
			total = { count: total.count + done.count, failed: total.failed + done.failed, results: [...total.results, ...done.results] };
		}
		if (attachmentIds.length) {
			const done = await attachmentAction(action, attachmentIds, t("drive.actionFailed"));
			if (done === null) return null;
			total = { ...total, count: total.count + done };
		}
		return total;
	}

	async function loadFolders(open: boolean) {
		if (!open) return;
		setName("");
		try {
			const response = await authFetch("/api/drive/folders");
			if (!response.ok) throw new Error();
			setFolders((await response.json() as { folders: FolderNode[] }).folders);
		} catch { toast.error(t("drive.loadFailed")); }
	}

	async function loadLabels(open: boolean) {
		if (!open) return;
		try {
			const response = await authFetch("/api/drive/labels");
			if (!response.ok) throw new Error();
			setLabels((await response.json() as { labels: Label[] }).labels);
		} catch { toast.error(t("drive.loadFailed")); }
	}

	const move = (parentId: string | null) => run(() => bulk({ action: "move", ids, parentId }, t("drive.actionFailed")), (done) => t("drive.bulkMoved", { count: done }));

	async function createAndMove(event: React.FormEvent) {
		event.preventDefault();
		const folderName = name.trim();
		if (!folderName) return;
		setBusy(true);
		try {
			const response = await authFetch("/api/drive/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: folderName }) });
			const data = await response.json().catch(() => ({})) as { item?: { id: string }; error?: string };
			if (!response.ok || !data.item) throw new Error(data.error);
			setBusy(false);
			await move(data.item.id);
		} catch (error) {
			setBusy(false);
			toast.error(error instanceof Error && error.message ? error.message : t("drive.actionFailed"));
		}
	}

	async function downloadZip() {
		setBusy(true);
		try {
			const response = await authFetch("/api/drive/items/bulk", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "zip", ids: driveIds }),
			});
			if (!response.ok) {
				const data = await response.json().catch(() => ({})) as { error?: string };
				throw new Error(data.error);
			}
			const skipped = Number(response.headers.get("X-Drive-Zip-Skipped") ?? 0);
			const blob = await response.blob();
			const url = URL.createObjectURL(blob);
			const link = document.createElement("a");
			link.href = url;
			link.download = `drive-${new Date().toISOString().slice(0, 10)}.zip`;
			link.click();
			URL.revokeObjectURL(url);
			if (skipped > 0) toast.error(t("drive.bulkZipSkipped", { count: skipped }));
		} catch (error) {
			toast.error(error instanceof Error && error.message ? error.message : t("drive.actionFailed"));
		} finally {
			setBusy(false);
		}
	}

	async function toggleLabel(label: Label) {
		const allHave = driveItems.length > 0 && driveItems.every((item) => item.labels?.some((entry) => entry.id === label.id));
		await run(
			() => bulk({ action: allHave ? "unlabel" : "label", ids: driveIds, labelId: label.id }, t("drive.actionFailed")),
			(done) => t(allHave ? "drive.bulkUnlabeled" : "drive.bulkLabeled", { count: done }),
		);
	}

	async function createLabel(event: React.FormEvent) {
		event.preventDefault();
		const labelName = newLabelName.trim();
		if (!labelName) return;
		setBusy(true);
		try {
			const response = await authFetch("/api/drive/labels", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name: labelName, color: newLabelColor }),
			});
			const data = await response.json().catch(() => ({})) as { label?: Label; error?: string };
			if (!response.ok || !data.label) throw new Error(data.error);
			setNewLabelName("");
			setLabels((prev) => [...(prev ?? []), data.label!].sort((a, b) => a.name.localeCompare(b.name)));
			setBusy(false);
			await toggleLabel(data.label);
		} catch (error) {
			setBusy(false);
			toast.error(error instanceof Error && error.message ? error.message : t("drive.actionFailed"));
		}
	}

	const buttonClass = "h-9 gap-2 whitespace-nowrap rounded-full px-3 text-sm";
	const starrableIds = driveItems.map((item) => item.id);
	const allStarred = starrableIds.length > 0 && starrableIds.every((id) => starredIds.has(id));

	async function trashWithUndo() {
		setBusy(true);
		const done = await act("trash");
		setBusy(false);
		if (done === null) return;
		const removed = done.results.filter((result) => result.ok).map((result) => result.id);
		onDone(removed.length ? removed : ids);
		if (done.failed > 0) toast.error(t("drive.bulkPartialFailed", { count: done.failed }));
		showUndoToast(t("drive.bulkTrashed", { count: done.count }), t("drive.undo"), () => {
			void act("restore").then((restored) => {
				if (restored !== null) { report(restored, (restoredCount) => t("drive.bulkRestored", { count: restoredCount })); onDone(); }
			});
		});
	}
	return (
		<div className="flex min-w-0 flex-wrap items-center gap-1 text-sm [&>*]:shrink-0">
			{!trashView && canTrash && (
				<>
					<Button type="button" variant="ghost" className={buttonClass} disabled={busy} onClick={() => void trashWithUndo()}><Trash2 size={16} />{t("drive.moveToTrash")}</Button>
						{starrableIds.length > 0 && (
							<Button type="button" variant="ghost" className={buttonClass} disabled={busy} onClick={() => void onBulkStar(starrableIds, !allStarred)}>
								<Star size={16} className={allStarred ? "fill-amber-400 text-amber-500" : ""} />{allStarred ? t("drive.removeStar") : t("drive.addStar")}
							</Button>
						)}
					{attachmentIds.length === 0 && ownsAll && <DropdownMenu.Root onOpenChange={(open) => void loadFolders(open)}>
						<DropdownMenu.Trigger asChild>
							<Button type="button" variant="ghost" className={buttonClass} disabled={busy}><FolderInput size={16} />{t("drive.moveToFolder")}</Button>
						</DropdownMenu.Trigger>
						<DropdownMenu.Portal>
							<DropdownMenu.Content align="end" sideOffset={6} onCloseAutoFocus={(event) => event.preventDefault()} className="z-[200] w-72 rounded-xl border border-neutral-200 bg-white p-1.5 shadow-xl">
								<form onSubmit={(event) => void createAndMove(event)} onKeyDown={(event) => event.stopPropagation()} className="flex items-center gap-1 border-b border-neutral-100 p-1.5 pb-2">
									<FolderPlus size={16} className="shrink-0 text-neutral-500" />
									<input ref={inputRef} value={name} onChange={(event) => setName(event.target.value)} maxLength={255} placeholder={t("drive.newFolderPlaceholder")} aria-label={t("drive.newFolderPlaceholder")} className="h-8 min-w-0 flex-1 rounded-md border border-neutral-200 bg-transparent px-2 text-sm placeholder:text-neutral-500 focus:border-blue-600 focus:outline-none" />
									<Button type="submit" size="sm" disabled={busy || !name.trim()} title={t("drive.createAndMove")}>{t("drive.create")}</Button>
								</form>
								<div className="max-h-64 overflow-y-auto pt-1">
									<DropdownMenu.Item onSelect={() => void move(null)} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-neutral-700 outline-none data-[highlighted]:bg-neutral-100"><HardDrive size={16} className="shrink-0" />{t("drive.myDrive")}</DropdownMenu.Item>
									{rows.map((folder) => (
										<DropdownMenu.Item key={folder.id} disabled={folder.disabled} onSelect={() => void move(folder.id)} style={{ paddingLeft: 10 + folder.depth * 14 }} className={clsx("flex cursor-pointer items-center gap-2 rounded-lg py-2 pr-2.5 text-sm text-neutral-700 outline-none data-[disabled]:cursor-default data-[disabled]:opacity-40 data-[highlighted]:bg-neutral-100")}>
											<Folder size={16} className="shrink-0 text-amber-500" /><span className="truncate" title={folder.name}>{folder.name}</span>
										</DropdownMenu.Item>
									))}
									{folders && rows.length === 0 && <p className="px-2.5 py-2 text-xs text-neutral-500">{t("drive.noFolders")}</p>}
								</div>
							</DropdownMenu.Content>
						</DropdownMenu.Portal>
					</DropdownMenu.Root>}
				</>
			)}
			{!trashView && driveItems.length > 0 && (
				<>
					{canRenameAny && (
						<Button type="button" variant="ghost" className={buttonClass} disabled={busy} onClick={() => setRenameItems(driveItems)}><Pencil size={16} />{t("drive.bulkRename")}</Button>
					)}
					{ownsAny && (
						<Button type="button" variant="ghost" className={buttonClass} disabled={busy} onClick={() => setShareOpen(true)}><Share2 size={16} />{t("drive.bulkShare")}</Button>
					)}
					<DropdownMenu.Root onOpenChange={(open) => void loadLabels(open)}>
						<DropdownMenu.Trigger asChild>
							<Button type="button" variant="ghost" className={buttonClass} disabled={busy}><Tag size={16} />{t("drive.labels")}</Button>
						</DropdownMenu.Trigger>
						<DropdownMenu.Portal>
							<DropdownMenu.Content align="end" sideOffset={6} onCloseAutoFocus={(event) => event.preventDefault()} className="z-[200] w-64 rounded-xl border border-neutral-200 bg-white p-1.5 shadow-xl">
								<div className="max-h-56 overflow-y-auto">
									{(labels ?? []).map((label) => {
										const allHave = driveItems.every((item) => item.labels?.some((entry) => entry.id === label.id));
										const someHave = driveItems.some((item) => item.labels?.some((entry) => entry.id === label.id));
										return (
											<DropdownMenu.Item key={label.id} onSelect={() => void toggleLabel(label)} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-neutral-700 outline-none data-[highlighted]:bg-neutral-100">
												<span className={clsx("h-2.5 w-2.5 shrink-0 rounded-full", LABEL_COLOR_DOTS[label.color] ?? LABEL_COLOR_DOTS.gray)} />
												<span className="min-w-0 flex-1 truncate" title={label.name}>{label.name}</span>
												{allHave ? <Check size={15} className="shrink-0 text-blue-600" /> : someHave ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-600" /> : null}
											</DropdownMenu.Item>
										);
									})}
									{labels && labels.length === 0 && <p className="px-2.5 py-2 text-xs text-neutral-500">{t("drive.noLabels")}</p>}
								</div>
								<form onSubmit={(event) => void createLabel(event)} onKeyDown={(event) => event.stopPropagation()} className="border-t border-neutral-100 p-1.5 pt-2">
									<div className="mb-1.5 flex items-center gap-1">
										{Object.keys(LABEL_COLOR_DOTS).map((color) => (
											<button key={color} type="button" aria-label={color} onClick={() => setNewLabelColor(color)} className={clsx("h-4 w-4 rounded-full transition-transform hover:scale-110", LABEL_COLOR_DOTS[color], newLabelColor === color && "ring-2 ring-blue-600 ring-offset-1")} />
										))}
									</div>
									<div className="flex items-center gap-1">
										<Plus size={15} className="shrink-0 text-neutral-500" />
										<input value={newLabelName} onChange={(event) => setNewLabelName(event.target.value)} maxLength={60} placeholder={t("drive.labelNamePlaceholder")} aria-label={t("drive.newLabel")} className="h-8 min-w-0 flex-1 rounded-md border border-neutral-200 bg-transparent px-2 text-sm placeholder:text-neutral-500 focus:border-blue-600 focus:outline-none" />
										<Button type="submit" size="sm" disabled={busy || !newLabelName.trim()}>{t("drive.createLabel")}</Button>
									</div>
								</form>
							</DropdownMenu.Content>
						</DropdownMenu.Portal>
					</DropdownMenu.Root>
					<DriveAiOrganizeButton selected={driveItems} onDone={() => onDone()} />
					<Button type="button" variant="ghost" className={buttonClass} disabled={busy} onClick={() => void downloadZip()}><Download size={16} />{t("drive.bulkDownloadZip")}</Button>
				</>
			)}
			{ownsAll && trashView && (
				<>
					<Button type="button" variant="ghost" className={buttonClass} disabled={busy} onClick={() => void run(() => act("restore"), (done) => t("drive.bulkRestored", { count: done }), ids)}><RotateCcw size={16} />{t("drive.restore")}</Button>
					<Button type="button" variant="ghost" className={clsx(buttonClass, "text-red-600")} disabled={busy} onClick={async () => { if (await confirmDestructive(t("drive.confirmBulkDelete", { count }))) void run(() => act("delete"), (done) => t("drive.bulkDeleted", { count: done }), ids); }}><X size={16} />{t("drive.deleteForever")}</Button>
				</>
			)}
			<BulkRenameDialog
				open={renameItems !== null}
				items={renameItems ?? []}
				busy={busy}
				onClose={() => setRenameItems(null)}
				onApply={async (spec) => {
					const ids = (renameItems ?? []).map((item) => item.id);
					setRenameItems(null);
					await run(() => bulk({ action: "rename", ids, rename: spec }, t("drive.actionFailed")), (done) => t("drive.bulkRenamed", { count: done }));
				}}
			/>
			<BulkShareDialog
				open={shareOpen}
				count={driveItems.length}
				busy={busy}
				onClose={() => setShareOpen(false)}
				onApply={async (email, role) => {
					setShareOpen(false);
					await run(() => bulk({ action: "share", ids: driveIds, email, role }, t("drive.shareFailed")), (done) => t("drive.bulkShared", { count: done }));
				}}
			/>
		</div>
	);
}

function BulkRenameDialog({ open, items, busy, onClose, onApply }: {
	open: boolean;
	items: DriveItemDto[];
	busy: boolean;
	onClose: () => void;
	onApply: (spec: BulkRenameSpec) => Promise<void>;
}) {
	const { t } = useLanguage();
	const [mode, setMode] = useState<"pattern" | "replace">("pattern");
	const [pattern, setPattern] = useState("{name} {n}");
	const [startAt, setStartAt] = useState(1);
	const [find, setFind] = useState("");
	const [replace, setReplace] = useState("");
	const [regex, setRegex] = useState(false);
	const spec: BulkRenameSpec = mode === "pattern"
		? { mode: "pattern", pattern, startAt }
		: { mode: "replace", find, replace, regex };
	const preview = useMemo(
		() => (open ? planBulkRename(items.map((item) => ({ id: item.id, name: item.name, kind: item.kind })), spec) : []),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[open, items, mode, pattern, startAt, find, replace, regex],
	);
	const changed = preview.filter((entry) => entry.to).length;
	const valid = (mode === "pattern" ? !!pattern.trim() : !!find) && changed > 0;
	const tabClass = (active: boolean) => clsx(
		"rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
		active ? "bg-blue-600 text-white" : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200",
	);
	return (
		<Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
			<DialogContent className="max-w-lg">
				<DialogHeader><DialogTitle>{t("drive.bulkRenameTitle", { count: items.length })}</DialogTitle></DialogHeader>
				<div className="flex gap-2">
					<button type="button" className={tabClass(mode === "pattern")} onClick={() => setMode("pattern")}>{t("drive.renameModePattern")}</button>
					<button type="button" className={tabClass(mode === "replace")} onClick={() => setMode("replace")}>{t("drive.renameModeReplace")}</button>
				</div>
				{mode === "pattern" ? (
					<div className="space-y-2">
						<Input value={pattern} onChange={(event) => setPattern(event.target.value)} maxLength={200} aria-label={t("drive.renameModePattern")} />
						<p className="text-xs text-neutral-500">{t("drive.bulkRenamePatternHint")}</p>
						<label className="flex items-center gap-2 text-sm text-neutral-700">
							{t("drive.bulkRenameStartAt")}
							<Input type="number" min={0} value={startAt} onChange={(event) => setStartAt(Math.max(0, Math.trunc(Number(event.target.value) || 0)))} className="w-24" />
						</label>
					</div>
				) : (
					<div className="space-y-2">
						<Input value={find} onChange={(event) => setFind(event.target.value)} maxLength={200} placeholder={t("drive.bulkRenameFind")} aria-label={t("drive.bulkRenameFind")} />
						<Input value={replace} onChange={(event) => setReplace(event.target.value)} maxLength={200} placeholder={t("drive.bulkRenameReplaceWith")} aria-label={t("drive.bulkRenameReplaceWith")} />
						<label className="flex items-center gap-2 text-sm text-neutral-700">
							<Checkbox checked={regex} onChange={(event) => setRegex(event.target.checked)} />
							{t("drive.bulkRenameRegex")}
						</label>
					</div>
				)}
				<div className="max-h-48 overflow-y-auto rounded-xl bg-neutral-50 p-3">
					<p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-neutral-500">{t("drive.bulkRenamePreview")}</p>
					{preview.length === 0 && <p className="text-sm text-neutral-500">{t("drive.bulkRenamePreview")}: —</p>}
					<ul className="space-y-1 text-sm">
						{preview.slice(0, 50).map((entry) => (
							<li key={entry.id} className="flex min-w-0 items-center gap-2">
								<span className="min-w-0 flex-1 truncate text-neutral-500" title={entry.from}>{entry.from}</span>
								<span aria-hidden="true" className="shrink-0 text-neutral-400">→</span>
								<span className={clsx("min-w-0 flex-1 truncate", entry.to ? "font-medium text-neutral-900" : "text-neutral-400")} title={entry.to ?? entry.from}>
									{entry.to ?? entry.from}
								</span>
							</li>
						))}
					</ul>
				</div>
				<div className="flex justify-end gap-2">
					<Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
					<Button type="button" disabled={busy || !valid} onClick={() => void onApply(spec)}>{t("drive.apply")}</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

function BulkShareDialog({ open, count, busy, onClose, onApply }: {
	open: boolean;
	count: number;
	busy: boolean;
	onClose: () => void;
	onApply: (email: string, role: string) => Promise<void>;
}) {
	const { t } = useLanguage();
	const [email, setEmail] = useState("");
	const [role, setRole] = useState("view");
	return (
		<Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
			<DialogContent className="max-w-md">
				<DialogHeader><DialogTitle>{t("drive.bulkShareTitle", { count })}</DialogTitle></DialogHeader>
				<form
					className="space-y-3"
					onSubmit={(event) => {
						event.preventDefault();
						if (email.trim()) void onApply(email.trim(), role);
					}}
				>
					<Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder={t("drive.shareEmail")} aria-label={t("drive.shareEmail")} />
					<Select value={role} onChange={(event) => setRole(event.target.value)} aria-label={t("drive.share")} className="h-10 w-full text-sm">
						<option value="view">{t("drive.roleView")}</option>
						<option value="comment">{t("drive.canComment")}</option>
						<option value="edit">{t("drive.roleEdit")}</option>
					</Select>
					<div className="flex justify-end gap-2">
						<Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
						<Button type="submit" disabled={busy || !email.trim()}>{t("drive.share")}</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}
