"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { DASHBOARD_STARTER_TEMPLATES, type DashboardStarterTemplate } from "@/lib/dashboards/core";
import { dashboardsText, type DashboardsStringKey } from "@/lib/dashboards/i18n";
import { useHideTemplates } from "@/hooks/use-hide-templates";
import { Dropdown } from "./ui";

type DashboardSummary = {
	id: string;
	name: string;
	description: string;
	scope: "personal" | "team" | "instance";
	role: "owner" | "editor" | "viewer";
	widgetCount: number;
	updatedAt: number;
};

const SCOPES = ["personal", "team", "instance"] as const;

export default function DashboardsPage() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const { hidden: templatesHidden } = useHideTemplates();
	const t = useCallback(
		(key: DashboardsStringKey, vars?: Record<string, string | number>) => dashboardsText(locale, key, vars),
		[locale],
	);
	const router = useRouter();
	const [dashboards, setDashboards] = useState<DashboardSummary[] | null>(null);
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [scope, setScope] = useState<(typeof SCOPES)[number]>("personal");
	const [withSuggestions, setWithSuggestions] = useState(true);
	const [creating, setCreating] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let active = true;
		authFetch("/api/dashboards", { cache: "no-store" })
			.then(async (response) => {
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const data = (await response.json()) as { dashboards: DashboardSummary[] };
				if (active) setDashboards(data.dashboards);
			})
			.catch(() => {
				if (active) setError(t("dashboards.loadFailed"));
			});
		async function createFromTemplate(tpl: DashboardStarterTemplate) {
		if (creating) return;
		setCreating(true);
		setError(null);
		try {
			const response = await authFetch("/api/dashboards", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: isCs ? tpl.nameCs : tpl.nameEn,
					description: isCs ? tpl.descriptionCs : tpl.descriptionEn,
					scope: tpl.scope,
					withSuggestedWidgets: false,
				}),
			});
			const data = (await response.json().catch(() => null)) as { dashboard?: { id: string }; error?: string } | null;
			if (!response.ok || !data?.dashboard) throw new Error(data?.error ?? `HTTP ${response.status}`);
			for (const w of tpl.widgets) {
				await authFetch(`/api/dashboards/${data.dashboard.id}/widgets`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ kind: w.kind, title: w.title, scope: tpl.scope, chart: w.chart, days: w.days }),
				}).catch(() => {});
			}
			router.push(`/dashboards/${data.dashboard.id}`);
		} catch (cause) {
			const message = cause instanceof Error && cause.message ? cause.message : t("dashboards.createFailed");
			setError(message);
			toast.error(message);
			setCreating(false);
		}
	}

	return () => {
			active = false;
		};
	}, [t]);

	async function create() {
		if (creating || !name.trim()) return;
		setCreating(true);
		setError(null);
		try {
			const response = await authFetch("/api/dashboards", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name: name.trim(), description: description.trim(), scope, withSuggestedWidgets: withSuggestions }),
			});
			const data = (await response.json().catch(() => null)) as { dashboard?: { id: string }; error?: string } | null;
			if (!response.ok || !data?.dashboard) throw new Error(data?.error ?? `HTTP ${response.status}`);
			router.push(`/dashboards/${data.dashboard.id}`);
		} catch (cause) {
			const message = cause instanceof Error && cause.message ? cause.message : t("dashboards.createFailed");
			setError(message);
			toast.error(message);
			setCreating(false);
		}
	}

	async function createFromTemplate(tpl: DashboardStarterTemplate) {
		if (creating) return;
		setCreating(true);
		setError(null);
		try {
			const response = await authFetch("/api/dashboards", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: isCs ? tpl.nameCs : tpl.nameEn,
					description: isCs ? tpl.descriptionCs : tpl.descriptionEn,
					scope: tpl.scope,
					withSuggestedWidgets: false,
				}),
			});
			const data = (await response.json().catch(() => null)) as { dashboard?: { id: string }; error?: string } | null;
			if (!response.ok || !data?.dashboard) throw new Error(data?.error ?? `HTTP ${response.status}`);
			for (const w of tpl.widgets) {
				await authFetch(`/api/dashboards/${data.dashboard.id}/widgets`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ kind: w.kind, title: w.title, scope: tpl.scope, chart: w.chart, days: w.days }),
				}).catch(() => {});
			}
			router.push(`/dashboards/${data.dashboard.id}`);
		} catch (cause) {
			const message = cause instanceof Error && cause.message ? cause.message : t("dashboards.createFailed");
			setError(message);
			toast.error(message);
			setCreating(false);
		}
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader sticky icon={WORKSPACE_APP_ICONS.dashboards} title={t("dashboards.title")} href="/dashboards" search={<HeaderPaletteSearch />} />
			<main className="mx-auto w-full max-w-5xl px-4 py-8 max-md:pb-24 sm:px-6">
				<p className="max-w-2xl text-sm text-fg-muted">{t("dashboards.subtitle")}</p>

				<section className="mt-6 rounded-2xl border border-line bg-surface p-5 shadow-sm">
					<h2 className="text-sm font-semibold">{t("dashboards.new")}</h2>
					<div className="mt-3 grid gap-3 sm:grid-cols-2">
						<input
							value={name}
							onChange={(event) => setName(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") void create();
							}}
							placeholder={t("dashboards.name")}
							maxLength={200}
							className="rounded-full border border-line bg-canvas px-4 py-2 text-sm outline-none focus:border-teal-500"
						/>
						<input
							value={description}
							onChange={(event) => setDescription(event.target.value)}
							placeholder={t("dashboards.description")}
							maxLength={1000}
							className="rounded-full border border-line bg-canvas px-4 py-2 text-sm outline-none focus:border-teal-500"
						/>
						<Dropdown
							label={t("dashboards.scope")}
							value={scope}
							options={SCOPES.map((value) => ({ value, label: t(`dashboards.scope.${value}` as DashboardsStringKey) }))}
							onChange={(value) => setScope(value as (typeof SCOPES)[number])}
						/>
						<label className="flex items-end gap-2 pb-2 text-sm">
							<input
								type="checkbox"
								checked={withSuggestions}
								onChange={(event) => setWithSuggestions(event.target.checked)}
								className="h-4 w-4 accent-teal-600"
							/>
							{t("dashboards.withSuggestions")}
						</label>
					</div>
					<p className="mt-2 text-xs text-fg-muted">{t(`dashboards.scopeHint.${scope}` as DashboardsStringKey)}</p>
					<button
						type="button"
						disabled={creating || !name.trim()}
						onClick={() => void create()}
						className="mt-4 rounded-full bg-teal-600 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60"
					>
						{t("dashboards.create")}
					</button>
					{error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
				</section>

				{!templatesHidden ? (
					<section className="mt-6">
						<h2 className="mb-3 text-xs font-semibold tracking-wide text-fg-muted uppercase">
							{isCs ? "Startovací šablony podle role" : "Role-based starter templates"}
						</h2>
						<div className="grid gap-3 sm:grid-cols-3">
							{DASHBOARD_STARTER_TEMPLATES.map((tpl) => (
								<button
									key={tpl.id}
									type="button"
									disabled={creating}
									onClick={() => void createFromTemplate(tpl)}
									className="rounded-2xl border border-line bg-surface p-4 text-left shadow-sm transition hover:border-teal-500 hover:bg-surface-muted disabled:opacity-60"
								>
									<div className="text-sm font-semibold text-fg">{isCs ? tpl.nameCs : tpl.nameEn}</div>
									<p className="mt-1 text-xs text-fg-muted">{isCs ? tpl.descriptionCs : tpl.descriptionEn}</p>
									<div className="mt-2 text-[11px] font-medium text-teal-600">
										{tpl.widgets.length} {isCs ? "widgety" : "widgets"} · {t(`dashboards.scope.${tpl.scope}` as DashboardsStringKey)}
									</div>
								</button>
							))}
						</div>
					</section>
				) : null}

				<section className="mt-8">
					{dashboards === null && !error ? (
						<p className="text-sm text-fg-muted">…</p>
					) : dashboards && dashboards.length === 0 ? (
						<p className="text-sm text-fg-muted">{t("dashboards.empty")}</p>
					) : (
						<ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
							{(dashboards ?? []).map((dashboard) => (
								<li key={dashboard.id}>
									<Link
										href={`/dashboards/${dashboard.id}`}
										className="flex items-start gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm transition hover:bg-surface-muted"
									>
										{/* eslint-disable-next-line @next/next/no-img-element */}
										<img src={WORKSPACE_APP_ICONS.dashboards} alt="" aria-hidden className="h-10 w-10 shrink-0" />
										<span className="min-w-0">
											<span className="block truncate text-sm font-medium">{dashboard.name}</span>
											<span className="mt-0.5 block text-xs text-fg-muted">
												{t(`dashboards.scope.${dashboard.scope}` as DashboardsStringKey)}
												{" · "}
												{t(`dashboards.role.${dashboard.role}` as DashboardsStringKey)}
												{dashboard.role !== "owner" ? ` · ${t("dashboards.shared")}` : ""}
												{" · "}
												{t("dashboards.widgetsCount", { count: dashboard.widgetCount })}
											</span>
											{dashboard.description ? (
												<span className="mt-1 block truncate text-xs text-fg-muted">{dashboard.description}</span>
											) : null}
										</span>
									</Link>
								</li>
							))}
						</ul>
					)}
				</section>
			</main>
		</div>
	);
}
