"use client";

/**
 * AI organization + AI label classification for the current selection.
 *
 * The server only returns proposals for the exact items selected here;
 * nothing changes until the user ticks proposals and confirms. Applying
 * goes through the existing bulk/label/folder endpoints, which re-check
 * permissions per item. Sensitive label proposals (health, finance, …)
 * start unticked and need their own explicit confirmation checkbox.
 */

import { useMemo, useState } from "react";
import toast from "react-hot-toast";
import { Sparkles, Tag, X } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@mailflare/plugin-sdk/host/components/ui/dialog";
import { Checkbox } from "@mailflare/plugin-sdk/host/design-system";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import type { DriveItemDto } from "@mailflare/plugin-sdk/host/lib/drive/types";

/** Same bulk endpoint the selection toolbar uses; kept local to avoid a circular import. */
async function bulk(body: Record<string, unknown>): Promise<{ count: number; failed: number } | null> {
	try {
		const response = await authFetch("/api/drive/items/bulk", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		const data = await response.json().catch(() => ({})) as { count?: number; failed?: number };
		if (!response.ok) return null;
		return { count: data.count ?? 0, failed: data.failed ?? 0 };
	} catch {
		return null;
	}
}

/** i18n fallback for wave-1 keys not yet in the catalogs: t() returns the key itself when missing. */
export function tf(
	t: (key: never, vars?: Record<string, string | number>) => string,
	key: string,
	fallback: string,
	vars?: Record<string, string | number>,
): string {
	const value = t(key as never, vars);
	return value === key
		? fallback.replace(/\{(\w+)\}/g, (whole, name: string) => String(vars?.[name] ?? whole))
		: value;
}

type OrganizeProposal = {
	itemId: string;
	targetFolderId: string | null;
	newFolderName: string | null;
	newName: string | null;
	reason: string;
};
type LabelProposal = {
	itemId: string;
	labels: { name: string; color: string; sensitive: boolean; reason: string }[];
};
type Folder = { id: string; name: string };
type Mode = "organize" | "labels";

export function DriveAiOrganizeButton({ selected, onDone }: { selected: DriveItemDto[]; onDone: () => void }) {
	const { t, locale } = useLanguage();
	const [open, setOpen] = useState(false);
	const [mode, setMode] = useState<Mode>("organize");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [organizeProposals, setOrganizeProposals] = useState<OrganizeProposal[] | null>(null);
	const [labelProposals, setLabelProposals] = useState<LabelProposal[] | null>(null);
	const [folders, setFolders] = useState<Folder[]>([]);
	const [checked, setChecked] = useState<Set<string>>(new Set());
	const [sensitiveConfirmed, setSensitiveConfirmed] = useState(false);
	const items = useMemo(() => selected.filter((item) => !item.source), [selected]);
	const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
	const hasSensitiveChecked = useMemo(
		() => (labelProposals ?? []).some((proposal) =>
			proposal.labels.some((label) => label.sensitive && checked.has(`${proposal.itemId}\n${label.name}`))),
		[labelProposals, checked],
	);

	function reset(nextMode: Mode) {
		setMode(nextMode);
		setError(null);
		setOrganizeProposals(null);
		setLabelProposals(null);
		setChecked(new Set());
		setSensitiveConfirmed(false);
	}

	async function propose(nextMode: Mode) {
		reset(nextMode);
		setBusy(true);
		try {
			const response = await authFetch("/api/drive/ai-organize", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode: nextMode, itemIds: items.map((item) => item.id), locale }),
			});
			const data = await response.json().catch(() => ({})) as {
				proposals?: OrganizeProposal[] | LabelProposal[];
				folders?: Folder[];
				error?: string;
			};
			if (!response.ok) throw new Error(data.error ?? "provider_failed");
			if (nextMode === "organize") {
				const proposals = (data.proposals ?? []) as OrganizeProposal[];
				setOrganizeProposals(proposals);
				setFolders(data.folders ?? []);
				setChecked(new Set(proposals.map((proposal) => proposal.itemId)));
			} else {
				const proposals = (data.proposals ?? []) as LabelProposal[];
				setLabelProposals(proposals);
				// Sensitive labels start unticked: attaching them is a
				// separate, deliberate decision.
				setChecked(new Set(proposals.flatMap((proposal) =>
					proposal.labels.filter((label) => !label.sensitive).map((label) => `${proposal.itemId}\n${label.name}`))));
			}
		} catch (caught) {
			const code = caught instanceof Error ? caught.message : "";
			setError(code === "disabled" || code === "not_configured"
				? tf(t, "drive.ai.notConfigured", "AI is not configured on this server.")
				: code === "rate_limited"
					? tf(t, "drive.ai.rateLimited", "Too many AI requests. Try again in a moment.")
					: tf(t, "drive.ai.failed", "AI could not create proposals. Try again."));
		} finally {
			setBusy(false);
		}
	}

	async function applyOrganize() {
		const chosen = (organizeProposals ?? []).filter((proposal) => checked.has(proposal.itemId));
		if (!chosen.length) return;
		setBusy(true);
		let applied = 0;
		let failed = 0;
		try {
			// Create each new folder once, then move in bulk per destination.
			const newFolderIds = new Map<string, string>();
			for (const proposal of chosen) {
				if (!proposal.newFolderName || newFolderIds.has(proposal.newFolderName)) continue;
				const response = await authFetch("/api/drive/items", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ name: proposal.newFolderName }),
				});
				const data = await response.json().catch(() => ({})) as { item?: { id: string } };
				if (response.ok && data.item) newFolderIds.set(proposal.newFolderName, data.item.id);
				else failed += 1;
			}
			const moves = new Map<string, string[]>();
			for (const proposal of chosen) {
				const destination = proposal.targetFolderId
					?? (proposal.newFolderName ? newFolderIds.get(proposal.newFolderName) : undefined);
				if (destination) moves.set(destination, [...(moves.get(destination) ?? []), proposal.itemId]);
				else if (proposal.newFolderName) failed += 1;
			}
			for (const [parentId, ids] of moves) {
				const outcome = await bulk({ action: "move", ids, parentId });
				if (outcome) { applied += outcome.count; failed += outcome.failed; } else failed += ids.length;
			}
			for (const proposal of chosen) {
				if (!proposal.newName) continue;
				const response = await authFetch(`/api/drive/items/${encodeURIComponent(proposal.itemId)}`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ name: proposal.newName }),
				});
				if (response.ok) applied += 1; else failed += 1;
			}
		} finally {
			setBusy(false);
		}
		if (applied) toast.success(tf(t, "drive.ai.applied", "Applied {count} AI proposal(s).", { count: applied }));
		if (failed) toast.error(t("drive.bulkPartialFailed", { count: failed }));
		setOpen(false);
		onDone();
	}

	async function applyLabels() {
		const chosen = (labelProposals ?? []).flatMap((proposal) =>
			proposal.labels
				.filter((label) => checked.has(`${proposal.itemId}\n${label.name}`))
				.map((label) => ({ itemId: proposal.itemId, ...label })));
		if (!chosen.length || (hasSensitiveChecked && !sensitiveConfirmed)) return;
		setBusy(true);
		let applied = 0;
		let failed = 0;
		try {
			const listResponse = await authFetch("/api/drive/labels");
			const existing = listResponse.ok
				? ((await listResponse.json().catch(() => ({}))) as { labels?: { id: string; name: string }[] }).labels ?? []
				: [];
			const labelIds = new Map(existing.map((label) => [label.name.toLowerCase(), label.id]));
			const byLabel = new Map<string, string[]>();
			for (const entry of chosen) {
				let labelId = labelIds.get(entry.name.toLowerCase());
				if (!labelId) {
					const response = await authFetch("/api/drive/labels", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ name: entry.name, color: entry.color }),
					});
					const data = await response.json().catch(() => ({})) as { label?: { id: string } };
					if (response.ok && data.label) {
						labelId = data.label.id;
						labelIds.set(entry.name.toLowerCase(), labelId);
					} else {
						failed += 1;
						continue;
					}
				}
				byLabel.set(labelId, [...(byLabel.get(labelId) ?? []), entry.itemId]);
			}
			for (const [labelId, ids] of byLabel) {
				const outcome = await bulk({ action: "label", ids, labelId });
				if (outcome) { applied += outcome.count; failed += outcome.failed; } else failed += ids.length;
			}
		} finally {
			setBusy(false);
		}
		if (applied) toast.success(tf(t, "drive.ai.labelsApplied", "Attached {count} label(s).", { count: applied }));
		if (failed) toast.error(t("drive.bulkPartialFailed", { count: failed }));
		setOpen(false);
		onDone();
	}

	const toggle = (key: string) => setChecked((previous) => {
		const next = new Set(previous);
		if (next.has(key)) next.delete(key); else next.add(key);
		return next;
	});
	const folderName = (id: string | null) => folders.find((folder) => folder.id === id)?.name ?? "";
	const proposalsEmpty = mode === "organize"
		? organizeProposals !== null && organizeProposals.length === 0
		: labelProposals !== null && labelProposals.length === 0;

	return (
		<>
			<Button
				type="button"
				variant="ghost"
				className="h-9 gap-2 whitespace-nowrap rounded-full px-3 text-sm"
				disabled={busy || items.length === 0}
				onClick={() => { setOpen(true); void propose("organize"); }}
			>
				<Sparkles size={16} />{tf(t, "drive.ai.organize", "AI organize")}
			</Button>
			<Dialog open={open} onOpenChange={(next) => { if (!next) setOpen(false); }}>
				<DialogContent className="max-w-xl">
					<DialogHeader>
						<DialogTitle>{tf(t, "drive.ai.title", "AI proposals for {count} selected item(s)", { count: items.length })}</DialogTitle>
					</DialogHeader>
					<p className="text-sm text-neutral-600">
						{tf(t, "drive.ai.onlySelected", "Only the items you selected are sent to the AI. Nothing changes until you confirm the proposals below.")}
					</p>
					<div className="flex gap-2">
						<Button type="button" size="sm" variant={mode === "organize" ? "default" : "ghost"} disabled={busy} onClick={() => void propose("organize")}>
							<Sparkles size={15} />{tf(t, "drive.ai.organize", "AI organize")}
						</Button>
						<Button type="button" size="sm" variant={mode === "labels" ? "default" : "ghost"} disabled={busy} onClick={() => void propose("labels")}>
							<Tag size={15} />{tf(t, "drive.ai.classifyLabels", "AI labels")}
						</Button>
					</div>
					{busy && <p className="py-6 text-center text-sm text-neutral-500">{tf(t, "drive.ai.thinking", "Asking the AI…")}</p>}
					{error && !busy && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
					{proposalsEmpty && !busy && (
						<p className="py-4 text-center text-sm text-neutral-500">
							{tf(t, "drive.ai.noProposals", "The AI has no changes to propose for this selection.")}
						</p>
					)}
					{mode === "organize" && organizeProposals && organizeProposals.length > 0 && (
						<ul className="max-h-80 space-y-2 overflow-y-auto">
							{organizeProposals.map((proposal) => (
								<li key={proposal.itemId} className="rounded-xl bg-neutral-50 p-3 text-sm">
									<label className="flex items-start gap-2">
										<Checkbox checked={checked.has(proposal.itemId)} onChange={() => toggle(proposal.itemId)} />
										<span className="min-w-0">
											<span className="block truncate font-medium text-neutral-900" title={byId.get(proposal.itemId)?.name}>
												{byId.get(proposal.itemId)?.name ?? proposal.itemId}
											</span>
											{proposal.newName && (
												<span className="block text-neutral-600">
													{tf(t, "drive.ai.renameTo", "Rename to “{name}”", { name: proposal.newName })}
												</span>
											)}
											{(proposal.targetFolderId || proposal.newFolderName) && (
												<span className="block text-neutral-600">
													{proposal.newFolderName
														? tf(t, "drive.ai.moveToNewFolder", "Move to new folder “{name}”", { name: proposal.newFolderName })
														: tf(t, "drive.ai.moveToFolder", "Move to folder “{name}”", { name: folderName(proposal.targetFolderId) })}
												</span>
											)}
											{proposal.reason && <span className="block text-xs text-neutral-500">{proposal.reason}</span>}
										</span>
									</label>
								</li>
							))}
						</ul>
					)}
					{mode === "labels" && labelProposals && labelProposals.length > 0 && (
						<ul className="max-h-80 space-y-2 overflow-y-auto">
							{labelProposals.map((proposal) => (
								<li key={proposal.itemId} className="rounded-xl bg-neutral-50 p-3 text-sm">
									<p className="truncate font-medium text-neutral-900" title={byId.get(proposal.itemId)?.name}>
										{byId.get(proposal.itemId)?.name ?? proposal.itemId}
									</p>
									<div className="mt-1.5 space-y-1">
										{proposal.labels.map((label) => (
											<label key={label.name} className="flex items-start gap-2">
												<Checkbox
													checked={checked.has(`${proposal.itemId}\n${label.name}`)}
													onChange={() => toggle(`${proposal.itemId}\n${label.name}`)}
												/>
												<span className="min-w-0">
													<span className="font-medium">{label.name}</span>
													{label.sensitive && (
														<span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
															{tf(t, "drive.ai.sensitiveLabel", "sensitive")}
														</span>
													)}
													{label.reason && <span className="block text-xs text-neutral-500">{label.reason}</span>}
												</span>
											</label>
										))}
									</div>
								</li>
							))}
						</ul>
					)}
					{mode === "labels" && hasSensitiveChecked && (
						<label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
							<Checkbox checked={sensitiveConfirmed} onChange={(event) => setSensitiveConfirmed(event.target.checked)} />
							<span>{tf(t, "drive.ai.sensitiveConfirm", "I understand some selected labels are sensitive (for example health or finance) and I want to attach them.")}</span>
						</label>
					)}
					<div className="flex justify-end gap-2">
						<Button type="button" variant="ghost" onClick={() => setOpen(false)}>
							<X size={15} />{t("common.cancel")}
						</Button>
						<Button
							type="button"
							disabled={busy || checked.size === 0 || (mode === "labels" && hasSensitiveChecked && !sensitiveConfirmed)}
							onClick={() => void (mode === "organize" ? applyOrganize() : applyLabels())}
						>
							{tf(t, "drive.ai.applySelected", "Apply selected ({count})", { count: checked.size })}
						</Button>
					</div>
				</DialogContent>
			</Dialog>
		</>
	);
}
