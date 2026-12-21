"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Badge, Button, Input } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { formatQtyMilli } from "@/lib/warehouse/core";

export function CrmMiniView() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [q, setQ] = useState("");
	const [deals, setDeals] = useState<{ id: string; title: string; stage: string }[]>([]);
	const [tickets, setTickets] = useState<{ id: string; subject: string; priority: string }[]>([]);
	const [loading, setLoading] = useState(true);

	const load = useCallback(async () => {
		setLoading(true);
		try {
			const qs = q.trim() ? `&q=${encodeURIComponent(q.trim())}` : "";
			const [dRes, tRes] = await Promise.all([
				authFetch(`/api/crm/deals?limit=10${qs}`, { cache: "no-store" }),
				authFetch(`/api/crm/tickets?limit=10${qs}`, { cache: "no-store" }),
			]);
			if (dRes.ok) {
				const d = (await dRes.json()) as { items?: { id: string; title: string; stage: string }[] };
				setDeals(d.items ?? []);
			}
			if (tRes.ok) {
				const t = (await tRes.json()) as { items?: { id: string; subject: string; priority: string }[] };
				setTickets(t.items ?? []);
			}
		} finally {
			setLoading(false);
		}
	}, [q]);

	useEffect(() => {
		void load();
	}, [load]);

	return (
		<div className="space-y-3 p-3 text-xs">
			<Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={isCs ? "Hledat v CRM…" : "Search CRM…"} />
			{loading ? <p className="text-fg-muted">…</p> : null}
			<div>
				<div className="mb-1 flex items-center justify-between font-semibold text-fg-muted uppercase">
					<span>{isCs ? "Obchody" : "Deals"}</span>
					<Link href="/crm/deals" className="text-teal-600 hover:underline">→</Link>
				</div>
				<div className="space-y-1.5">
					{deals.slice(0, 5).map((d) => (
						<div key={d.id} className="flex items-center justify-between rounded-lg border border-line bg-canvas px-2.5 py-1.5">
							<span className="truncate font-medium text-fg">{d.title}</span>
							<Badge variant="default">{d.stage}</Badge>
						</div>
					))}
				</div>
			</div>
			<div>
				<div className="mb-1 flex items-center justify-between font-semibold text-fg-muted uppercase">
					<span>{isCs ? "Tickety" : "Tickets"}</span>
					<Link href="/crm/tickets" className="text-teal-600 hover:underline">→</Link>
				</div>
				<div className="space-y-1.5">
					{tickets.slice(0, 5).map((tk) => (
						<div key={tk.id} className="flex items-center justify-between rounded-lg border border-line bg-canvas px-2.5 py-1.5">
							<span className="truncate font-medium text-fg">{tk.subject}</span>
							<Badge variant="secondary">{tk.priority}</Badge>
						</div>
					))}
				</div>
			</div>
		</div>
	);
}

export function WarehouseMiniView() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [code, setCode] = useState("");
	const [items, setItems] = useState<{ id: string; sku: string; name: string; unit: string; totalMilli: number }[]>([]);
	const [alerts, setAlerts] = useState<{ kind: string; sku: string; name: string }[]>([]);

	const load = useCallback(async () => {
		const qs = code.trim() ? `&search=${encodeURIComponent(code.trim())}` : "";
		const [itRes, alRes] = await Promise.all([
			authFetch(`/api/warehouse/items?limit=15${qs}`, { cache: "no-store" }),
			authFetch("/api/warehouse/alerts", { cache: "no-store" }),
		]);
		if (itRes.ok) {
			const d = (await itRes.json()) as { items?: { id: string; sku: string; name: string; unit: string; totalMilli: number }[] };
			setItems(d.items ?? []);
		}
		if (alRes.ok) {
			const d = (await alRes.json()) as { alerts?: { kind: string; sku: string; name: string }[] };
			setAlerts(d.alerts ?? []);
		}
	}, [code]);

	useEffect(() => {
		void load();
	}, [load]);

	return (
		<div className="space-y-3 p-3 text-xs">
			<Input value={code} onChange={(e) => setCode(e.target.value)} placeholder={isCs ? "SKU / EAN / název…" : "Scan SKU / EAN / name…"} />
			{alerts.length > 0 ? (
				<div className="rounded-xl border border-amber-300/60 bg-amber-50/60 p-2 dark:border-amber-700/40 dark:bg-amber-950/30">
					<div className="font-semibold text-amber-800 dark:text-amber-300">
						{alerts.length} {isCs ? "skladových alertů" : "stock alerts"}
					</div>
					{alerts.slice(0, 3).map((a, i) => (
						<div key={`${a.sku}-${i}`} className="truncate text-fg-secondary">{a.sku} · {a.name} ({a.kind})</div>
					))}
				</div>
			) : null}
			<div className="space-y-1.5">
				{items.slice(0, 8).map((item) => (
					<div key={item.id} className="flex items-center justify-between rounded-lg border border-line bg-canvas px-2.5 py-1.5">
						<div className="min-w-0">
							<div className="truncate font-medium text-fg">{item.name}</div>
							<div className="font-mono text-[10px] text-fg-muted">{item.sku}</div>
						</div>
						<span className="shrink-0 font-semibold text-fg">{formatQtyMilli(item.totalMilli)} {item.unit}</span>
					</div>
				))}
			</div>
		</div>
	);
}

export function DashboardsMiniView() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [dashboards, setDashboards] = useState<{ id: string; name: string; scope: string; widgetCount: number }[]>([]);

	useEffect(() => {
		authFetch("/api/dashboards", { cache: "no-store" })
			.then((r) => (r.ok ? (r.json() as Promise<{ dashboards?: { id: string; name: string; scope: string; widgetCount: number }[] }>) : null))
			.then((d) => {
				if (d?.dashboards) setDashboards(d.dashboards);
			})
			.catch(() => {});
	}, []);

	return (
		<div className="space-y-2 p-3 text-xs">
			<div className="font-semibold text-fg-muted uppercase">{isCs ? "Vaše dashboardy" : "Your Dashboards"}</div>
			{dashboards.length === 0 ? (
				<p className="text-fg-muted">{isCs ? "Zatím žádné dashboardy." : "No dashboards yet."}</p>
			) : (
				dashboards.slice(0, 8).map((db) => (
					<Link
						key={db.id}
						href={`/dashboards/${db.id}`}
						className="block rounded-xl border border-line bg-canvas px-3 py-2 transition hover:border-teal-500"
					>
						<div className="truncate font-medium text-fg">{db.name}</div>
						<div className="text-[11px] text-fg-muted">{db.scope} · {db.widgetCount} widgets</div>
					</Link>
				))
			)}
		</div>
	);
}

export function NotificationsMiniView() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [items, setItems] = useState<{ id: string; source: string; title: string; href: string }[]>([]);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		let active = true;
		Promise.allSettled([
			authFetch("/api/warehouse/alerts", { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<{ alerts?: { kind: string; sku: string; name: string }[] }>) : null)),
			authFetch("/api/crm/overview", { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<{ dueTickets?: { id: string; subject: string }[] }>) : null)),
		])
			.then(([wh, crm]) => {
				if (!active) return;
				const next: { id: string; source: string; title: string; href: string }[] = [];
				if (wh.status === "fulfilled" && wh.value?.alerts) {
					for (const a of wh.value.alerts.slice(0, 5)) {
						next.push({ id: `wh-${a.sku}-${a.kind}`, source: "Warehouse", title: `${a.sku} · ${a.name} (${a.kind})`, href: "/warehouse" });
					}
				}
				if (crm.status === "fulfilled" && crm.value?.dueTickets) {
					for (const tk of crm.value.dueTickets.slice(0, 5)) {
						next.push({ id: `crm-${tk.id}`, source: "CRM", title: tk.subject, href: "/crm/tickets" });
					}
				}
				setItems(next);
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, []);

	return (
		<div className="space-y-2 p-3 text-xs">
			<div className="font-semibold text-fg-muted uppercase">{isCs ? "Centrum notifikací" : "Notifications Center"}</div>
			{loading ? (
				<p className="text-fg-muted">…</p>
			) : items.length === 0 ? (
				<p className="text-fg-muted">{isCs ? "Žádná nová upozornění." : "All caught up — no active notifications."}</p>
			) : (
				items.map((n) => (
					<Link key={n.id} href={n.href} className="block rounded-xl border border-line bg-canvas px-3 py-2 hover:border-teal-500">
						<Badge variant="secondary">{n.source}</Badge>
						<div className="mt-1 truncate font-medium text-fg">{n.title}</div>
					</Link>
				))
			)}
		</div>
	);
}

export function QuickActionsMiniView() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [taskTitle, setTaskTitle] = useState("");
	const [noteTitle, setNoteTitle] = useState("");
	const [busy, setBusy] = useState(false);

	async function createTask() {
		if (!taskTitle.trim()) return;
		setBusy(true);
		try {
			const res = await authFetch("/api/workspace/tasks", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: taskTitle.trim() }),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			setTaskTitle("");
			toast.success(isCs ? "Úkol vytvořen" : "Task created");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		} finally {
			setBusy(false);
		}
	}

	async function createNote() {
		if (!noteTitle.trim()) return;
		setBusy(true);
		try {
			const res = await authFetch("/api/workspace/keep", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: noteTitle.trim(), content: "" }),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			setNoteTitle("");
			toast.success(isCs ? "Poznámka uložena" : "Note saved");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="space-y-4 p-3 text-xs">
			<div className="font-semibold text-fg-muted uppercase">{isCs ? "Rychlé akce" : "Quick Actions"}</div>
			<div className="space-y-1.5">
				<div className="font-medium text-fg">{isCs ? "Nový úkol" : "New Task"}</div>
				<div className="flex gap-1.5">
					<Input value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder={isCs ? "Název úkolu…" : "Task title…"} />
					<Button size="sm" onClick={() => void createTask()} disabled={busy || !taskTitle.trim()}>+</Button>
				</div>
			</div>
			<div className="space-y-1.5">
				<div className="font-medium text-fg">{isCs ? "Rychlá poznámka" : "Quick Note"}</div>
				<div className="flex gap-1.5">
					<Input value={noteTitle} onChange={(e) => setNoteTitle(e.target.value)} placeholder={isCs ? "Poznámka…" : "Note title…"} />
					<Button size="sm" onClick={() => void createNote()} disabled={busy || !noteTitle.trim()}>+</Button>
				</div>
			</div>
			<div className="flex flex-wrap gap-1.5 border-t border-line pt-3">
				<Link href="/crm/deals" className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-muted">+ CRM Deal</Link>
				<Link href="/warehouse/movements" className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-muted">+ Stock Move</Link>
				<Link href="/dashboards" className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-muted">+ Dashboard</Link>
			</div>
		</div>
	);
}
