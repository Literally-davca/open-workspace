"use client";

/**
 * Planner presentation pieces for OpenTasks: plan glyphs/colours and the
 * progress charts. Charts are hand-drawn SVG coloured from the design-system
 * tokens (var(--color-*)), so they follow light/dark and module themes.
 */

import { Briefcase, Columns2, Heart, Home, ListChecks, Rocket, Star, Target } from "@/components/icons";
import type { Translator } from "@/lib/i18n/utils";
import { memberLabel } from "@/lib/workspace/member-utils";
import { planStats, type PlanColor, type PlanIcon, type TaskPlan } from "@/lib/workspace/planner-utils";

/** Categorical plan/label colours, as palette variables the dark theme remaps. */
export const PLAN_COLOR_VAR: Record<PlanColor, string> = {
	blue: "var(--color-blue-500)",
	green: "var(--color-green-500)",
	amber: "var(--color-amber-500)",
	red: "var(--color-red-500)",
	purple: "var(--color-purple-500)",
	teal: "var(--color-teal-500)",
	pink: "var(--color-pink-500)",
	slate: "var(--color-slate-500)",
};

export function PlanGlyph({ icon, size = 16 }: { icon: PlanIcon; size?: number }) {
	switch (icon) {
		case "rocket":
			return <Rocket size={size} className="shrink-0" />;
		case "briefcase":
			return <Briefcase size={size} className="shrink-0" />;
		case "home":
			return <Home size={size} className="shrink-0" />;
		case "heart":
			return <Heart size={size} className="shrink-0" />;
		case "star":
			return <Star size={size} className="shrink-0" />;
		case "target":
			return <Target size={size} className="shrink-0" />;
		case "list":
			return <ListChecks size={size} className="shrink-0" />;
		default:
			return <Columns2 size={size} className="shrink-0" />;
	}
}

export type ChartTask = {
	completed: boolean;
	dueDate: string | null;
	assigneeId: string | null;
	labelIds: string[];
};

function Donut({ completed, total, label }: { completed: number; total: number; label: string }) {
	const radius = 34;
	const circumference = 2 * Math.PI * radius;
	const fraction = total > 0 ? completed / total : 0;
	return (
		<svg viewBox="0 0 84 84" className="h-24 w-24 shrink-0" role="img" aria-label={label}>
			<circle cx="42" cy="42" r={radius} fill="none" stroke="var(--color-surface-strong)" strokeWidth="10" />
			<circle
				cx="42"
				cy="42"
				r={radius}
				fill="none"
				stroke="var(--color-success-accent)"
				strokeWidth="10"
				strokeLinecap="round"
				strokeDasharray={`${fraction * circumference} ${circumference}`}
				transform="rotate(-90 42 42)"
				className="transition-[stroke-dasharray] duration-300 motion-reduce:transition-none"
			/>
			<text x="42" y="47" textAnchor="middle" fontSize="17" fontWeight="600" fill="var(--color-fg)">
				{Math.round(fraction * 100)}%
			</text>
		</svg>
	);
}

type BarRow = { key: string; label: string; completed: number; remaining: number; color?: string };

/** Stacked horizontal bars: done (success) + remaining (accent), scaled to the widest row. */
function StackedBars({ rows, t }: { rows: BarRow[]; t: Translator }) {
	const max = Math.max(1, ...rows.map((row) => row.completed + row.remaining));
	const rowHeight = 26;
	return (
		<svg
			viewBox={`0 0 320 ${rows.length * rowHeight}`}
			className="w-full"
			role="img"
			aria-label={rows.map((row) => `${row.label}: ${row.completed}/${row.completed + row.remaining}`).join(", ")}
		>
			{rows.map((row, index) => {
				const y = index * rowHeight;
				const total = row.completed + row.remaining;
				const width = (total / max) * 170;
				const doneWidth = total > 0 ? (row.completed / total) * width : 0;
				return (
					<g key={row.key}>
						<text x="0" y={y + 15} fontSize="11" fill="var(--color-fg-secondary)">
							{row.label.length > 16 ? `${row.label.slice(0, 15)}…` : row.label}
						</text>
						<rect x="118" y={y + 4} width="170" height="12" rx="6" fill="var(--color-surface-muted)" />
						{width > 0 && (
							<rect x="118" y={y + 4} width={width} height="12" rx="6" fill={row.color ?? "var(--color-accent)"} opacity="0.45" />
						)}
						{doneWidth > 0 && (
							<rect x="118" y={y + 4} width={doneWidth} height="12" rx="6" fill="var(--color-success-accent)" />
						)}
						<text x="294" y={y + 15} fontSize="11" fill="var(--color-fg-muted)">
							{row.completed}/{total}
						</text>
						<title>{`${row.label}: ${t("tasks.chartCompleted")} ${row.completed}, ${t("tasks.chartRemaining")} ${row.remaining}`}</title>
					</g>
				);
			})}
		</svg>
	);
}

export function PlanCharts({
	plan,
	tasks,
	today,
	t,
}: {
	plan: TaskPlan;
	tasks: ChartTask[];
	today: string;
	t: Translator;
}) {
	const stats = planStats(tasks, today);
	if (stats.total === 0) {
		return <p className="py-8 text-center text-sm text-fg-muted">{t("tasks.chartNoData")}</p>;
	}
	const memberName = (id: string | null) => {
		if (!id) return t("tasks.unassigned");
		const member = plan.members.find((item) => item.id === id);
		return member ? memberLabel(member) : id;
	};
	const labelRows: BarRow[] = stats.byLabel.map((slice) => {
		const label = plan.labels.find((item) => item.id === slice.labelId);
		return {
			key: slice.labelId,
			label: label?.name ?? slice.labelId,
			completed: slice.completed,
			remaining: slice.remaining,
			color: label ? PLAN_COLOR_VAR[label.color] : undefined,
		};
	});

	return (
		<div className="grid gap-6 md:grid-cols-2">
			<section aria-label={t("tasks.planProgress", { completed: stats.completed, total: stats.total })}>
				<div className="flex items-center gap-4">
					<Donut
						completed={stats.completed}
						total={stats.total}
						label={t("tasks.planProgress", { completed: stats.completed, total: stats.total })}
					/>
					<ul className="space-y-1.5 text-sm">
						<li className="flex items-center gap-2">
							<span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: "var(--color-success-accent)" }} />
							{t("tasks.chartCompleted")}: <strong>{stats.completed}</strong>
						</li>
						<li className="flex items-center gap-2">
							<span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-surface-strong" />
							{t("tasks.chartRemaining")}: <strong>{stats.remaining}</strong>
						</li>
						<li className="flex items-center gap-2">
							<span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: "var(--color-danger)" }} />
							{t("tasks.chartOverdue")}: <strong>{stats.overdue}</strong>
						</li>
					</ul>
				</div>
				{/* Overdue share of the remaining work, as one proportional bar. */}
				<svg viewBox="0 0 320 18" className="mt-4 w-full" role="img" aria-label={`${t("tasks.chartOverdue")}: ${stats.overdue}`}>
					<rect x="0" y="3" width="320" height="12" rx="6" fill="var(--color-surface-muted)" />
					{stats.remaining > 0 && stats.overdue > 0 && (
						<rect
							x="0"
							y="3"
							width={(stats.overdue / Math.max(1, stats.total)) * 320}
							height="12"
							rx="6"
							fill="var(--color-danger)"
						/>
					)}
				</svg>
			</section>

			<section>
				<h3 className="mb-2 text-sm font-medium text-fg">{t("tasks.chartByAssignee")}</h3>
				<StackedBars
					t={t}
					rows={stats.byAssignee.map((slice) => ({
						key: slice.assigneeId ?? "unassigned",
						label: memberName(slice.assigneeId),
						completed: slice.completed,
						remaining: slice.remaining,
					}))}
				/>
				{labelRows.length > 0 && (
					<>
						<h3 className="mb-2 mt-5 text-sm font-medium text-fg">{t("tasks.chartByLabel")}</h3>
						<StackedBars t={t} rows={labelRows} />
					</>
				)}
			</section>
		</div>
	);
}
