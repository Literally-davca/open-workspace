"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import {
	WIDGET_CHARTS,
	WIDGET_KINDS,
	type DashboardWidget,
	type WidgetData,
} from "@/lib/dashboards/core";
import { dashboardsText, type DashboardsStringKey } from "@/lib/dashboards/i18n";
import { CHART_PALETTE, pieSlices } from "@/lib/workspace/sheets-charts";
import { Select } from "@/design-system";
import { formatStatValue } from "../ui";

type Detail = {
	dashboard: {
		id: string;
		name: string;
		description: string;
		scope: "personal" | "team" | "instance";
		role: "owner" | "editor" | "viewer";
	};
	widgets: DashboardWidget[];
	data: WidgetData[];
	members: { userId: string; email: string; name: string; role: "editor" | "viewer" }[];
};

type Report = {
	enabled: boolean;
	frequency: "daily" | "weekly" | "monthly";
	hourUtc: number;
	day: number;
	nextRunAt: number | null;
	lastSentAt: number | null;
};

const SCOPES = ["personal", "team", "instance"] as const;

function WidgetChartView({ widget, data, locale, t }: {
	widget: DashboardWidget;
	data: WidgetData | undefined;
	locale: string;
	t: (key: DashboardsStringKey, vars?: Record<string, string | number>) => string;
}) {
	if (!data || data.unavailable) {
		return (
			<p className="text-sm text-fg-muted">
				{t(`dashboards.unavailable.${data?.unavailable ?? "no_data"}` as DashboardsStringKey)}
			</p>
		);
	}
	const chart = widget.config.chart;
	const series = data.series.filter((point) => Number.isFinite(point.value));
	const max = Math.max(1, ...series.map((point) => point.value));
	return (
		<div>
			{data.stats.length ? (
				<dl className="flex flex-wrap gap-x-6 gap-y-2">
					{data.stats.map((stat) => (
						<div key={stat.key}>
							<dt className="text-xs text-fg-muted">
								{t(`dashboards.stat.${stat.key}` as DashboardsStringKey)}
							</dt>
							<dd className="text-xl font-semibold">{formatStatValue(stat.value, stat.unit, locale)}</dd>
						</div>
					))}
				</dl>
			) : null}
			{chart !== "stat" && series.length === 0 ? (
				<p className="mt-3 text-sm text-fg-muted">{t("dashboards.noData")}</p>
			) : null}
			{chart === "bar" && series.length ? (
				<svg viewBox={`0 0 320 ${Math.max(40, series.length * 26)}`} className="mt-4 w-full" role="img">
					{series.map((point, index) => (
						<g key={`${point.label}-${index}`}>
							<text x="0" y={index * 26 + 15} fontSize="11" className="fill-current">
								{point.label.length > 18 ? `${point.label.slice(0, 17)}…` : point.label}
							</text>
							<rect
								x="130"
								y={index * 26 + 4}
								width={Math.max(2, (point.value / max) * 140)}
								height="14"
								rx="4"
								fill={CHART_PALETTE[index % CHART_PALETTE.length]}
							/>
							<text x="276" y={index * 26 + 15} fontSize="11" className="fill-current">
								{new Intl.NumberFormat(locale).format(point.value)}
							</text>
						</g>
					))}
				</svg>
			) : null}
			{chart === "line" && series.length ? (
				<svg viewBox="0 0 320 120" className="mt-4 w-full" role="img">
					<polyline
						fill="none"
						stroke={CHART_PALETTE[0]}
						strokeWidth="2"
						points={series
							.map((point, index) => `${series.length === 1 ? 160 : (index / (series.length - 1)) * 300 + 10},${105 - (point.value / max) * 90}`)
							.join(" ")}
					/>
					{series.map((point, index) => (
						<circle
							key={`${point.label}-${index}`}
							cx={series.length === 1 ? 160 : (index / (series.length - 1)) * 300 + 10}
							cy={105 - (point.value / max) * 90}
							r="3"
							fill={CHART_PALETTE[0]}
						>
							<title>{`${point.label}: ${point.value}`}</title>
						</circle>
					))}
				</svg>
			) : null}
			{chart === "pie" && series.length ? (
				<div className="mt-4 flex items-center gap-4">
					<svg viewBox="0 0 100 100" className="h-28 w-28 shrink-0" role="img">
						{pieSlices(series.map((point) => point.value)).map((slice) => {
							const x1 = 50 + 46 * Math.cos(slice.start);
							const y1 = 50 + 46 * Math.sin(slice.start);
							const x2 = 50 + 46 * Math.cos(slice.end);
							const y2 = 50 + 46 * Math.sin(slice.end);
							const large = slice.fraction > 0.5 ? 1 : 0;
							return (
								<path
									key={slice.index}
									d={`M50 50 L${x1} ${y1} A46 46 0 ${large} 1 ${x2} ${y2} Z`}
									fill={CHART_PALETTE[slice.index % CHART_PALETTE.length]}
								>
									<title>{`${series[slice.index]?.label}: ${series[slice.index]?.value}`}</title>
								</path>
							);
						})}
					</svg>
					<ul className="min-w-0 text-sm">
						{series.map((point, index) => (
							<li key={`${point.label}-${index}`} className="flex items-center gap-2">
								<span
									aria-hidden
									className="h-3 w-3 shrink-0 rounded"
									style={{ background: CHART_PALETTE[index % CHART_PALETTE.length] }}
								/>
								<span className="truncate">{point.label}</span>
								<span className="text-fg-muted">{new Intl.NumberFormat(locale).format(point.value)}</span>
							</li>
						))}
					</ul>
				</div>
			) : null}
			{chart === "table" && data.rows.length ? (
				<table className="mt-4 w-full text-sm">
					<tbody>
						{data.rows.map((row, index) => (
							<tr key={`${row.label}-${index}`} className="border-t border-line">
								<td className="py-1 pr-3">{row.label}</td>
								<td className="py-1 text-right text-fg-muted">{row.value}</td>
							</tr>
						))}
					</tbody>
				</table>
			) : null}
		</div>
	);
}

export default function DashboardDetailPage() {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: DashboardsStringKey, vars?: Record<string, string | number>) => dashboardsText(locale, key, vars),
		[locale],
	);
	const params = useParams<{ dashboardId: string }>();
	const dashboardId = params.dashboardId;
	const router = useRouter();
	const [detail, setDetail] = useState<Detail | null>(null);
	const [report, setReport] = useState<Report | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	// Widget form (add or edit).
	const [editingId, setEditingId] = useState<string | null>(null);
	const [kind, setKind] = useState<string>("tasks");
	const [title, setTitle] = useState("");
	const [scope, setScope] = useState<string>("personal");
	const [chart, setChart] = useState<string>("bar");
	const [days, setDays] = useState("30");
	const [sourceId, setSourceId] = useState("");

	const [shareEmail, setShareEmail] = useState("");
	const [shareRole, setShareRole] = useState("viewer");

	const load = useCallback(async () => {
		const [detailResponse, reportResponse] = await Promise.all([
			authFetch(`/api/dashboards/${dashboardId}`, { cache: "no-store" }),
			authFetch(`/api/dashboards/${dashboardId}/report`, { cache: "no-store" }),
		]);
		if (!detailResponse.ok) throw new Error(`HTTP ${detailResponse.status}`);
		setDetail((await detailResponse.json()) as Detail);
		if (reportResponse.ok) {
			setReport(((await reportResponse.json()) as { report: Report }).report);
		}
	}, [dashboardId]);

	useEffect(() => {
		load().catch(() => setError(t("dashboards.notFound")));
	}, [load, t]);

	async function mutate(run: () => Promise<Response>) {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const response = await run();
			const data = (await response.json().catch(() => null)) as { error?: string } | null;
			if (!response.ok) throw new Error(data?.error ?? `HTTP ${response.status}`);
			await load();
			toast.success(t("dashboards.saved"));
		} catch (cause) {
			const message = cause instanceof Error && cause.message ? cause.message : t("dashboards.saveFailed");
			setError(message);
			toast.error(message);
		} finally {
			setBusy(false);
		}
	}

	const jsonInit = (method: string, body: unknown): RequestInit => ({
		method,
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

	function startEdit(widget: DashboardWidget) {
		setEditingId(widget.id);
		setKind(widget.kind);
		setTitle(widget.title);
		setScope(widget.config.scope);
		setChart(widget.config.chart);
		setDays(String(widget.config.days));
		setSourceId(widget.config.sourceId ?? "");
	}

	function saveWidget() {
		const body = {
			kind,
			title: title.trim(),
			config: {
				scope: kind === "instance" ? "instance" : scope,
				chart,
				days: Number(days),
				sourceId: sourceId.trim() || null,
			},
		};
		void mutate(() =>
			editingId
				? authFetch(`/api/dashboards/${dashboardId}/widgets/${editingId}`, jsonInit("PATCH", body))
				: authFetch(`/api/dashboards/${dashboardId}/widgets`, jsonInit("POST", body)),
		).then(() => {
			setEditingId(null);
			setTitle("");
			setSourceId("");
		});
	}

	if (!detail) {
		return (
			<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width)">
				<AppHeader sticky icon={WORKSPACE_APP_ICONS.dashboards} title={t("dashboards.title")} href="/dashboards" search={<HeaderPaletteSearch />} />
				<main className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
					{error ? <p className="text-sm text-red-600">{error}</p> : <p className="text-sm text-fg-muted">…</p>}
					<Link href="/dashboards" className="mt-4 inline-block text-sm text-teal-700 hover:underline">
						{t("dashboards.back")}
					</Link>
				</main>
			</div>
		);
	}

	const canEdit = detail.dashboard.role !== "viewer";
	const isOwner = detail.dashboard.role === "owner";
	const dataById = new Map(detail.data.map((entry) => [entry.widgetId, entry]));

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader sticky icon={WORKSPACE_APP_ICONS.dashboards} title={detail.dashboard.name} href="/dashboards" search={<HeaderPaletteSearch />} />
			<main className="mx-auto w-full max-w-6xl px-4 py-8 max-md:pb-24 sm:px-6">
				<Link href="/dashboards" className="text-sm text-teal-700 hover:underline">
					← {t("dashboards.back")}
				</Link>
				<p className="mt-2 text-sm text-fg-muted">
					{t(`dashboards.scope.${detail.dashboard.scope}` as DashboardsStringKey)}
					{" · "}
					{t(`dashboards.role.${detail.dashboard.role}` as DashboardsStringKey)}
					{detail.dashboard.description ? ` · ${detail.dashboard.description}` : ""}
				</p>
				{!canEdit ? <p className="mt-1 text-sm text-fg-muted">{t("dashboards.readOnly")}</p> : null}
				{error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}

				<div className="mt-4 flex flex-wrap gap-2">
					<a
						href={`/api/dashboards/${dashboardId}/export?format=csv`}
						className="rounded-full border border-line bg-surface px-4 py-2 text-sm font-medium hover:bg-surface-muted"
					>
						{t("dashboards.exportCsv")}
					</a>
					<a
						href={`/api/dashboards/${dashboardId}/export?format=pdf`}
						className="rounded-full border border-line bg-surface px-4 py-2 text-sm font-medium hover:bg-surface-muted"
					>
						{t("dashboards.exportPdf")}
					</a>
					{isOwner ? (
						<button
							type="button"
							disabled={busy}
							onClick={() => {
								if (window.confirm(t("dashboards.confirmDelete"))) {
									void mutate(() => authFetch(`/api/dashboards/${dashboardId}`, { method: "DELETE" })).then(() =>
										router.push("/dashboards"),
									);
								}
							}}
							className="rounded-full border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-60"
						>
							{t("dashboards.deleteDashboard")}
						</button>
					) : null}
				</div>

				{detail.widgets.length === 0 ? (
					<p className="mt-8 text-sm text-fg-muted">{t("dashboards.noWidgets")}</p>
				) : (
					<section className="mt-6 grid gap-4 md:grid-cols-2">
						{detail.widgets.map((widget, index) => (
							<article key={widget.id} className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
								<header className="flex items-start justify-between gap-3">
									<div className="min-w-0">
										<h2 className="truncate text-sm font-semibold">
											{widget.title || t(`dashboards.kind.${widget.kind}` as DashboardsStringKey)}
										</h2>
										<p className="text-xs text-fg-muted">
											{t(`dashboards.kind.${widget.kind}` as DashboardsStringKey)}
											{" · "}
											{t(`dashboards.scope.${widget.config.scope}` as DashboardsStringKey)}
											{" · "}
											{t("dashboards.days")}: {widget.config.days}
										</p>
									</div>
									{canEdit ? (
										<div className="flex shrink-0 gap-1 text-xs">
											<button type="button" disabled={busy || index === 0} aria-label={t("dashboards.moveUp")}
												onClick={() => {
													const prev = detail.widgets[index - 1];
													if (!prev) return;
													void mutate(async () => {
														await authFetch(`/api/dashboards/${dashboardId}/widgets/${prev.id}`, jsonInit("PATCH", { sortOrder: widget.sortOrder }));
														return authFetch(`/api/dashboards/${dashboardId}/widgets/${widget.id}`, jsonInit("PATCH", { sortOrder: prev.sortOrder }));
													});
												}}
												className="rounded-full border border-line px-2 py-1 hover:bg-surface-muted disabled:opacity-50">↑</button>
											<button type="button" disabled={busy || index === detail.widgets.length - 1} aria-label={t("dashboards.moveDown")}
												onClick={() => {
													const next = detail.widgets[index + 1];
													if (!next) return;
													void mutate(async () => {
														await authFetch(`/api/dashboards/${dashboardId}/widgets/${next.id}`, jsonInit("PATCH", { sortOrder: widget.sortOrder }));
														return authFetch(`/api/dashboards/${dashboardId}/widgets/${widget.id}`, jsonInit("PATCH", { sortOrder: next.sortOrder }));
													});
												}}
												className="rounded-full border border-line px-2 py-1 hover:bg-surface-muted disabled:opacity-50">↓</button>
											<button type="button" disabled={busy} onClick={() => startEdit(widget)}
												className="rounded-full border border-line px-2 py-1 hover:bg-surface-muted disabled:opacity-50">
												{t("dashboards.edit")}
											</button>
											<button type="button" disabled={busy}
												onClick={() => {
													if (window.confirm(t("dashboards.confirmRemoveWidget"))) {
														void mutate(() => authFetch(`/api/dashboards/${dashboardId}/widgets/${widget.id}`, { method: "DELETE" }));
													}
												}}
												className="rounded-full border border-line px-2 py-1 text-red-700 hover:bg-red-50 disabled:opacity-50">
												{t("dashboards.remove")}
											</button>
										</div>
									) : null}
								</header>
								<div className="mt-3">
									<WidgetChartView widget={widget} data={dataById.get(widget.id)} locale={locale} t={t} />
								</div>
							</article>
						))}
					</section>
				)}

				{canEdit ? (
					<section className="mt-8 rounded-2xl border border-line bg-surface p-5 shadow-sm">
						<h2 className="text-sm font-semibold">
							{editingId ? t("dashboards.edit") : t("dashboards.addWidget")}
						</h2>
						<div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
							<label className="block">
								<span className="mb-1 block text-xs font-medium text-fg-muted">{t("dashboards.widgetKind")}</span>
								<Select aria-label={t("dashboards.widgetKind")} value={kind} onChange={(event) => (setKind)(event.target.value)}>
									{WIDGET_KINDS.map((value) => (
										<option key={value} value={value}>{t(`dashboards.kind.${value}` as DashboardsStringKey)}</option>
									))}
								</Select>
							</label>
							<label className="block">
								<span className="mb-1 block text-xs font-medium text-fg-muted">{t("dashboards.scope")}</span>
								<Select aria-label={t("dashboards.scope")} value={kind === "instance" ? "instance" : scope} disabled={kind === "instance"} onChange={(event) => (setScope)(event.target.value)}>
									{SCOPES.map((value) => (
										<option key={value} value={value}>{t(`dashboards.scope.${value}` as DashboardsStringKey)}</option>
									))}
								</Select>
							</label>
							<label className="block">
								<span className="mb-1 block text-xs font-medium text-fg-muted">{t("dashboards.chart")}</span>
								<Select aria-label={t("dashboards.chart")} value={chart} onChange={(event) => (setChart)(event.target.value)}>
									{WIDGET_CHARTS.map((value) => (
										<option key={value} value={value}>{t(`dashboards.chart.${value}` as DashboardsStringKey)}</option>
									))}
								</Select>
							</label>
							<label className="block">
								<span className="mb-1 block text-xs font-medium text-fg-muted">{t("dashboards.widgetTitle")}</span>
								<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200}
									className="w-full rounded-full border border-line bg-canvas px-4 py-2 text-sm outline-none focus:border-teal-500" />
							</label>
							<label className="block">
								<span className="mb-1 block text-xs font-medium text-fg-muted">{t("dashboards.days")}</span>
								<input value={days} onChange={(event) => setDays(event.target.value)} inputMode="numeric" min={1} max={366}
									className="w-full rounded-full border border-line bg-canvas px-4 py-2 text-sm outline-none focus:border-teal-500" />
							</label>
							<label className="block">
								<span className="mb-1 block text-xs font-medium text-fg-muted">{t("dashboards.sourceId")}</span>
								<input value={sourceId} onChange={(event) => setSourceId(event.target.value)} maxLength={191}
									disabled={kind !== "forms" && kind !== "tables"}
									className="w-full rounded-full border border-line bg-canvas px-4 py-2 text-sm outline-none focus:border-teal-500 disabled:opacity-60" />
							</label>
						</div>
						<p className="mt-2 text-xs text-fg-muted">
							{t(`dashboards.scopeHint.${kind === "instance" ? "instance" : scope}` as DashboardsStringKey)}
						</p>
						<div className="mt-4 flex gap-2">
							<button type="button" disabled={busy} onClick={saveWidget}
								className="rounded-full bg-teal-600 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60">
								{editingId ? t("dashboards.save") : t("dashboards.addWidget")}
							</button>
							{editingId ? (
								<button type="button" disabled={busy} onClick={() => setEditingId(null)}
									className="rounded-full border border-line px-5 py-2 text-sm font-medium hover:bg-surface-muted disabled:opacity-60">
									{t("dashboards.cancel")}
								</button>
							) : null}
						</div>
					</section>
				) : null}

				{isOwner ? (
					<section className="mt-6 rounded-2xl border border-line bg-surface p-5 shadow-sm">
						<h2 className="text-sm font-semibold">{t("dashboards.share")}</h2>
						{detail.members.length ? (
							<ul className="mt-3 space-y-2 text-sm">
								{detail.members.map((member) => (
									<li key={member.userId} className="flex items-center justify-between gap-3">
										<span className="min-w-0 truncate">
											{member.name} · {member.email} · {t(`dashboards.role.${member.role}` as DashboardsStringKey)}
										</span>
										<button type="button" disabled={busy}
											onClick={() => {
												if (!window.confirm(t("dashboards.confirmRemoveMember"))) return;
												void mutate(() => authFetch(`/api/dashboards/${dashboardId}/members`, jsonInit("DELETE", { userId: member.userId })));
											}}
											className="shrink-0 rounded-full border border-line px-3 py-1 text-xs hover:bg-surface-muted disabled:opacity-50">
											{t("dashboards.shareRemove")}
										</button>
									</li>
								))}
							</ul>
						) : null}
						<div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
							<input value={shareEmail} onChange={(event) => setShareEmail(event.target.value)}
								placeholder={t("dashboards.shareEmail")} type="email"
								className="rounded-full border border-line bg-canvas px-4 py-2 text-sm outline-none focus:border-teal-500" />
							<label className="block">
								<span className="mb-1 block text-xs font-medium text-fg-muted">{t("dashboards.share")}</span>
								<Select aria-label={t("dashboards.share")} value={shareRole} onChange={(event) => (setShareRole)(event.target.value)}>
									<option value="viewer">{t("dashboards.role.viewer")}</option>
									<option value="editor">{t("dashboards.role.editor")}</option>
								</Select>
							</label>
							<button type="button" disabled={busy || !shareEmail.trim()}
								onClick={() => void mutate(() => authFetch(`/api/dashboards/${dashboardId}/members`, jsonInit("POST", { email: shareEmail.trim(), role: shareRole }))).then(() => setShareEmail(""))}
								className="rounded-full bg-teal-600 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60">
								{t("dashboards.shareAdd")}
							</button>
						</div>
					</section>
				) : null}

				{report ? (
					<section className="mt-6 rounded-2xl border border-line bg-surface p-5 shadow-sm">
						<h2 className="text-sm font-semibold">{t("dashboards.report")}</h2>
						<p className="mt-1 text-xs text-fg-muted">{t("dashboards.reportHint")}</p>
						<label className="mt-3 flex items-center gap-2 text-sm">
							<input type="checkbox" checked={report.enabled}
								onChange={(event) => setReport({ ...report, enabled: event.target.checked })}
								className="h-4 w-4 accent-teal-600" />
							{t("dashboards.reportEnabled")}
						</label>
						<div className="mt-3 grid gap-3 sm:grid-cols-3">
							<label className="block">
								<span className="mb-1 block text-xs font-medium text-fg-muted">{t("dashboards.reportFrequency")}</span>
								<Select aria-label={t("dashboards.reportFrequency")} value={report.frequency} onChange={(event) => ((value: string) => setReport({ ...report, frequency: value as Report["frequency"] }))(event.target.value)}>
									{(["daily", "weekly", "monthly"] as const).map((value) => (
										<option key={value} value={value}>{t(`dashboards.frequency.${value}` as DashboardsStringKey)}</option>
									))}
								</Select>
							</label>
							<label className="block">
								<span className="mb-1 block text-xs font-medium text-fg-muted">{t("dashboards.reportHour")}</span>
								<input value={report.hourUtc} inputMode="numeric" min={0} max={23}
									onChange={(event) => setReport({ ...report, hourUtc: Number(event.target.value) })}
									className="w-full rounded-full border border-line bg-canvas px-4 py-2 text-sm outline-none focus:border-teal-500" />
							</label>
							{report.frequency !== "daily" ? (
								<label className="block">
									<span className="mb-1 block text-xs font-medium text-fg-muted">
										{t(report.frequency === "monthly" ? "dashboards.reportDayMonthly" : "dashboards.reportDayWeekly")}
									</span>
									<input value={report.day} inputMode="numeric"
										onChange={(event) => setReport({ ...report, day: Number(event.target.value) })}
										className="w-full rounded-full border border-line bg-canvas px-4 py-2 text-sm outline-none focus:border-teal-500" />
								</label>
							) : null}
						</div>
						{report.nextRunAt ? (
							<p className="mt-2 text-xs text-fg-muted">
								{t("dashboards.reportNext", { date: new Date(report.nextRunAt).toLocaleString(locale) })}
							</p>
						) : null}
						{report.lastSentAt ? (
							<p className="mt-1 text-xs text-fg-muted">
								{t("dashboards.reportLast", { date: new Date(report.lastSentAt).toLocaleString(locale) })}
							</p>
						) : null}
						<button type="button" disabled={busy}
							onClick={() => void mutate(() => authFetch(`/api/dashboards/${dashboardId}/report`, jsonInit("PUT", {
								enabled: report.enabled,
								frequency: report.frequency,
								hourUtc: report.hourUtc,
								day: report.day,
							})))}
							className="mt-4 rounded-full bg-teal-600 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60">
							{t("dashboards.reportSave")}
						</button>
					</section>
				) : null}
			</main>
		</div>
	);
}
