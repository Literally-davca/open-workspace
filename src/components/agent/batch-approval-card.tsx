"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, Sparkles, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import type { AgentMessage } from "./types";
import { agentActionProposal } from "./utils";
import { buildSettingsUrl } from "@/lib/ui/highlight-registry";

/**
 * Groups 4+ similar pending approval actions (e.g. calendar events, tasks, email moves)
 * into a single interactive card with checkboxes and a 1-click "Approve selected (N)" button.
 */
export function AgentBatchApprovalCard({
	toolName,
	items,
	onApproveOne,
}: {
	toolName: string;
	items: AgentMessage[];
	onApproveOne: (item: AgentMessage, choice?: "always" | "deny") => Promise<void> | void;
}) {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(items.map((i) => i.id)));
	const [running, setRunning] = useState(false);
	const [doneCount, setDoneCount] = useState(0);

	const toggle = (id: string) => {
		setSelectedIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	const labelForItem = (item: AgentMessage): string => {
		const proposal = agentActionProposal(item.content) as Record<string, unknown> | null;
		const summary =
			(typeof proposal?.summary === "string" && proposal.summary) ||
			(typeof proposal?.title === "string" && proposal.title) ||
			(typeof proposal?.subject === "string" && proposal.subject) ||
			(typeof proposal?.detail === "string" && proposal.detail) ||
			item.detail ||
			toolName;
		return summary;
	};

	const approveSelected = async () => {
		if (running || selectedIds.size === 0) return;
		setRunning(true);
		setDoneCount(0);
		let count = 0;
		for (const item of items) {
			if (!selectedIds.has(item.id)) continue;
			await onApproveOne(item);
			count += 1;
			setDoneCount(count);
		}
		setRunning(false);
	};

	const denyAll = async () => {
		if (running) return;
		setRunning(true);
		for (const item of items) {
			await onApproveOne(item, "deny");
		}
		setRunning(false);
	};

	const friendlyGroupName = toolName.includes("calendar")
		? cs
			? "Vytvoření událostí v kalendáři"
			: "Calendar events"
		: toolName.includes("task")
			? cs
				? "Vytvoření úkolů"
				: "Tasks"
			: toolName.includes("email")
				? cs
					? "Akce nad e-maily"
					: "Email actions"
				: cs
					? `Hromadná akce (${toolName})`
					: `Batch action (${toolName})`;

	return (
		<div className="my-2 rounded-2xl border border-blue-500/30 bg-surface p-3.5 shadow-sm">
			<div className="mb-2 flex items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					<span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-500/15 text-blue-600">
						<Check size={13} />
					</span>
					<div>
						<p className="text-xs font-semibold text-fg">
							{friendlyGroupName} ({items.length})
						</p>
						<p className="text-[11px] text-fg-muted">
							{cs
								? "Vyberte položky, které chcete schválit najednou:"
								: "Select items to approve in one click:"}
						</p>
					</div>
				</div>
				<button
					type="button"
					onClick={() =>
						setSelectedIds((prev) =>
							prev.size === items.length ? new Set() : new Set(items.map((i) => i.id)),
						)
					}
					className="text-[11px] font-medium text-accent hover:underline"
				>
					{selectedIds.size === items.length
						? cs
							? "Odznačit vše"
							: "Unselect all"
						: cs
							? "Vybrat vše"
							: "Select all"}
				</button>
			</div>

			<div className="max-h-56 divide-y divide-line overflow-y-auto rounded-xl border border-line bg-surface-subtle">
				{items.map((item) => {
					const checked = selectedIds.has(item.id);
					return (
						<label
							key={item.id}
							className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-xs hover:bg-surface"
						>
							<input
								type="checkbox"
								checked={checked}
								disabled={running}
								onChange={() => toggle(item.id)}
								className="h-3.5 w-3.5 rounded accent-blue-600"
							/>
							<span className="min-w-0 flex-1 truncate text-fg">{labelForItem(item)}</span>
						</label>
					);
				})}
			</div>

			<div className="mt-3 flex flex-wrap items-center justify-between gap-2">
				<span className="text-[11px] text-fg-muted">
					{running
						? cs
							? `Schvaluji ${doneCount} / ${selectedIds.size}…`
							: `Approving ${doneCount} / ${selectedIds.size}…`
						: cs
							? `Vybráno ${selectedIds.size} z ${items.length}`
							: `${selectedIds.size} of ${items.length} selected`}
				</span>
				<div className="flex items-center gap-2">
					<button
						type="button"
						disabled={running}
						onClick={() => void denyAll()}
						className="inline-flex items-center gap-1 rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted hover:text-fg disabled:opacity-40"
					>
						<X size={12} />
						{cs ? "Zamítnout vše" : "Decline all"}
					</button>
					<button
						type="button"
						disabled={running || selectedIds.size === 0}
						onClick={() => void approveSelected()}
						className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
					>
						<Check size={12} />
						{cs ? `Schválit vybrané (${selectedIds.size})` : `Approve selected (${selectedIds.size})`}
					</button>
				</div>
			</div>
		</div>
	);
}

/** Subtle confirmation pill shown when the assistant stores a fact in AI Memory. */
export function AgentMemorySavedBadge({ item }: { item: AgentMessage }) {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	let parsed: { stored?: boolean; text?: string; settingsUrl?: string } | null = null;
	try {
		parsed = JSON.parse(item.content) as { stored?: boolean; text?: string; settingsUrl?: string };
	} catch {
		return null;
	}
	if (!parsed?.stored || !parsed.text) return null;
	return (
		<div className="mt-1.5 inline-flex flex-wrap items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-[11px] text-emerald-800 dark:text-emerald-200">
			<Sparkles size={12} className="shrink-0" />
			<span className="max-w-[260px] truncate">
				{cs ? `Uloženo do paměti: „${parsed.text}“` : `Saved to memory: “${parsed.text}”`}
			</span>
			<Link
				href={parsed.settingsUrl || buildSettingsUrl("ai-memory", "ai-memory")}
				className="font-semibold underline hover:opacity-80"
			>
				{cs ? "Upravit" : "Manage"}
			</Link>
		</div>
	);
}
