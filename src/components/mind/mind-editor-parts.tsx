"use client";

/**
 * OpenMind editor parts split out of the map page (patch46 segment C):
 * the floating bottom toolbar and the Map <-> Outline outline view.
 * Both are pure views over callbacks; ops still go through the page's sendOp.
 */

import { MIND_COLORS, type MindColor, type MindNode } from "@/lib/mind/model";
import type { MindStringKey } from "@/lib/mind/i18n";

export type MindTranslate = (key: MindStringKey, vars?: Record<string, string | number>) => string;

const COLOR_DOTS: Record<MindColor, string> = {
	default: "bg-white border-neutral-300",
	blue: "bg-blue-400 border-blue-500",
	green: "bg-emerald-400 border-emerald-500",
	amber: "bg-amber-400 border-amber-500",
	red: "bg-red-400 border-red-500",
	purple: "bg-purple-400 border-purple-500",
	pink: "bg-rose-400 border-rose-500",
	teal: "bg-teal-400 border-teal-500",
};

const toolButton =
	"rounded-full border border-line px-3 py-1 hover:bg-surface-muted disabled:opacity-50";

export function MindFloatingToolbar({
	t,
	canWrite,
	selected,
	onAddChild,
	onAddSibling,
	onToggleCollapse,
	onColor,
	onConvert,
	onZoomOut,
	onZoomIn,
	onFit,
}: {
	t: MindTranslate;
	canWrite: boolean;
	selected: MindNode | null;
	onAddChild: () => void;
	onAddSibling: () => void;
	onToggleCollapse: () => void;
	onColor: (color: MindColor) => void;
	onConvert: (target: "tasks" | "doc") => void;
	onZoomOut: () => void;
	onZoomIn: () => void;
	onFit: () => void;
}) {
	return (
		<div className="absolute bottom-4 left-1/2 z-10 flex max-w-[calc(100%-2rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-full border border-line bg-surface/95 px-3 py-2 text-sm shadow-lg backdrop-blur">
			<button type="button" disabled={!canWrite || !selected} onClick={onAddChild} className={toolButton}>
				+ {t("mind.addChild")}
			</button>
			<button type="button" disabled={!canWrite || !selected} onClick={onAddSibling} className={toolButton}>
				+ {t("mind.addSibling")}
			</button>
			<button
				type="button"
				disabled={!canWrite || !selected || selected.children.length === 0}
				onClick={onToggleCollapse}
				className={toolButton}
			>
				{selected?.collapsed ? t("mind.expand") : t("mind.collapse")}
			</button>
			<span className="flex items-center gap-1" aria-label={t("mind.color")}>
				{MIND_COLORS.map((color) => (
					<button
						key={color}
						type="button"
						disabled={!canWrite || !selected}
						aria-label={`${t("mind.color")}: ${color}`}
						onClick={() => onColor(color)}
						className={`h-5 w-5 rounded-full border ${COLOR_DOTS[color]} disabled:opacity-50`}
					/>
				))}
			</span>
			<span className="mx-1 h-5 w-px bg-line" aria-hidden />
			<button type="button" disabled={!selected} onClick={() => onConvert("tasks")} className={toolButton}>
				{t("mind.toTasks")}
			</button>
			<button type="button" disabled={!selected} onClick={() => onConvert("doc")} className={toolButton}>
				{t("mind.toDoc")}
			</button>
			<span className="mx-1 h-5 w-px bg-line" aria-hidden />
			<button type="button" aria-label={t("mind.zoomOut")} onClick={onZoomOut} className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-muted">−</button>
			<button type="button" aria-label={t("mind.zoomIn")} onClick={onZoomIn} className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-muted">+</button>
			<button type="button" onClick={onFit} className={toolButton}>
				{t("mind.fit")}
			</button>
		</div>
	);
}

function OutlineRow({
	node,
	depth,
	t,
	canWrite,
	selectedId,
	editingId,
	draft,
	onSelect,
	onStartEdit,
	onDraftChange,
	onCommitEdit,
	onCancelEdit,
	onToggleCollapse,
	onAddChild,
}: {
	node: MindNode;
	depth: number;
	t: MindTranslate;
	canWrite: boolean;
	selectedId: string | null;
	editingId: string | null;
	draft: string;
	onSelect: (id: string) => void;
	onStartEdit: (node: MindNode) => void;
	onDraftChange: (value: string) => void;
	onCommitEdit: () => void;
	onCancelEdit: () => void;
	onToggleCollapse: (node: MindNode) => void;
	onAddChild: (id: string) => void;
}) {
	const isSelected = node.id === selectedId;
	return (
		<li>
			<div
				className={`group flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${isSelected ? "bg-purple-600/10 font-medium" : "hover:bg-surface-muted"}`}
				style={{ marginLeft: depth * 20 }}
			>
				{node.children.length > 0 ? (
					<button
						type="button"
						aria-label={node.collapsed ? t("mind.expand") : t("mind.collapse")}
						onClick={() => onToggleCollapse(node)}
						className="shrink-0 rounded-full border border-line bg-surface px-1.5 text-xs leading-5"
					>
						{node.collapsed ? `+${node.children.length}` : "−"}
					</button>
				) : (
					<span className="w-6 shrink-0 text-center text-fg-muted" aria-hidden>·</span>
				)}
				{editingId === node.id ? (
					<input
						autoFocus
						value={draft}
						maxLength={500}
						onChange={(event) => onDraftChange(event.target.value)}
						onBlur={onCommitEdit}
						onKeyDown={(event) => {
							if (event.key === "Enter") onCommitEdit();
							if (event.key === "Escape") onCancelEdit();
							event.stopPropagation();
						}}
						className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2 py-0.5 outline-none focus:border-purple-400"
					/>
				) : (
					<button
						type="button"
						onClick={() => onSelect(node.id)}
						onDoubleClick={() => canWrite && onStartEdit(node)}
						className="min-w-0 flex-1 truncate text-left"
						title={node.note || undefined}
					>
						{node.text || "…"}
						{node.note ? <span aria-label={t("mind.note")} className="ml-2 text-xs text-fg-muted">✎</span> : null}
					</button>
				)}
				{canWrite ? (
					<button
						type="button"
						onClick={() => onAddChild(node.id)}
						className="shrink-0 rounded-full border border-line px-2 py-0.5 text-xs opacity-0 hover:bg-surface-muted focus:opacity-100 group-hover:opacity-100"
					>
						+ {t("mind.addChild")}
					</button>
				) : null}
			</div>
			{!node.collapsed && node.children.length > 0 ? (
				<ul>
					{node.children.map((child) => (
						<OutlineRow
							key={child.id}
							node={child}
							depth={depth + 1}
							t={t}
							canWrite={canWrite}
							selectedId={selectedId}
							editingId={editingId}
							draft={draft}
							onSelect={onSelect}
							onStartEdit={onStartEdit}
							onDraftChange={onDraftChange}
							onCommitEdit={onCommitEdit}
							onCancelEdit={onCancelEdit}
							onToggleCollapse={onToggleCollapse}
							onAddChild={onAddChild}
						/>
					))}
				</ul>
			) : null}
		</li>
	);
}

/** Outline (tree list) alternative to the canvas; same selection/editing state. */
export function MindOutline(props: {
	root: MindNode;
	t: MindTranslate;
	canWrite: boolean;
	selectedId: string | null;
	editingId: string | null;
	draft: string;
	onSelect: (id: string) => void;
	onStartEdit: (node: MindNode) => void;
	onDraftChange: (value: string) => void;
	onCommitEdit: () => void;
	onCancelEdit: () => void;
	onToggleCollapse: (node: MindNode) => void;
	onAddChild: (id: string) => void;
}) {
	return (
		<div className="absolute inset-0 overflow-y-auto px-4 py-6 pb-24">
			<ul className="mx-auto w-full max-w-3xl">
				<OutlineRow {...props} node={props.root} depth={0} />
			</ul>
		</div>
	);
}
