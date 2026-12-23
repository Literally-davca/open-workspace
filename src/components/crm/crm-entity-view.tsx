"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Alert, Badge, Button, Input, Select } from "@/design-system";
import { confirmDestructive } from "@/components/ui/confirm-dialog";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import {
	DEAL_STAGES,
	TICKET_PRIORITIES,
	TICKET_STATUSES,
	type Company,
	type CrmContact,
	type CrmEntity,
	type Deal,
	type Ticket,
} from "@/lib/crm/core";
import { CrmShell } from "./crm-shell";
import { CrmRecordDetail, type CrmRecord } from "./crm-record-detail";

type AnyRecord = Company | CrmContact | Deal | Ticket;
const PAGE_SIZE = 50;
const KANBAN_PER_STAGE = 200; // server cap per query; each stage is fetched separately

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await authFetch(path, { cache: "no-store", ...init });
	const data = (await response.json().catch(() => ({}))) as { error?: string } & T;
	if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
	return data;
}

export function CrmEntityView({ entity }: { entity: CrmEntity }) {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [items, setItems] = useState<AnyRecord[]>([]);
	const [total, setTotal] = useState(0);
	const [kanban, setKanban] = useState<{ deals: Deal[]; totals: Record<string, number> }>({ deals: [], totals: {} });
	const [selected, setSelected] = useState<CrmRecord | null>(null);
	const [canWrite, setCanWrite] = useState(true);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [q, setQ] = useState("");
	const [stage, setStage] = useState("");
	const [status, setStatus] = useState("");
	const [priority, setPriority] = useState("");
	const [offset, setOffset] = useState(0);
	const [viewMode, setViewMode] = useState<"list" | "kanban">(entity === "deals" ? "kanban" : "list");
	const [creating, setCreating] = useState(false);
	const [newTitle, setNewTitle] = useState("");
	const [newEmail, setNewEmail] = useState("");
	const [saving, setSaving] = useState(false);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			if (entity === "deals" && viewMode === "kanban") {
				// One capped query per stage instead of a single 50-row page
				// smeared across columns: a busy stage no longer hides the rest.
				const stages = stage ? [stage] : [...DEAL_STAGES];
				const results = await Promise.all(stages.map(async (oneStage) => {
					const params = new URLSearchParams({ limit: String(KANBAN_PER_STAGE), offset: "0", stage: oneStage });
					if (q.trim()) params.set("q", q.trim());
					const data = await apiJson<{ items: Deal[]; total: number }>(`/api/crm/deals?${params.toString()}`);
					return { stage: oneStage, items: data.items ?? [], total: data.total ?? 0 };
				}));
				setKanban({
					deals: results.flatMap((entry) => entry.items),
					totals: Object.fromEntries(results.map((entry) => [entry.stage, entry.total])),
				});
				setTotal(results.reduce((sum, entry) => sum + entry.total, 0));
				return;
			}
			const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
			if (q.trim()) params.set("q", q.trim());
			if (entity === "deals" && stage) params.set("stage", stage);
			if (entity === "tickets" && status) params.set("status", status);
			if (entity === "tickets" && priority) params.set("priority", priority);
			const data = await apiJson<{ items: AnyRecord[]; total: number }>(`/api/crm/${entity}?${params.toString()}`);
			setItems(data.items ?? []);
			setTotal(data.total ?? (data.items ?? []).length);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load");
		} finally {
			setLoading(false);
		}
	}, [entity, offset, q, stage, status, priority, viewMode]);
	useEffect(() => {
		void load();
	}, [load]);

	useEffect(() => {
		apiJson<{ accessLevel?: string }>("/api/crm/overview")
			.then((data) => setCanWrite(data.accessLevel !== "read"))
			.catch(() => undefined);
		const openId = new URLSearchParams(window.location.search).get("open");
		if (openId) {
			apiJson<{ item: CrmRecord }>(`/api/crm/${entity}/${encodeURIComponent(openId)}`)
				.then((data) => setSelected(data.item))
				.catch(() => undefined);
		}
	}, [entity]);

	async function createQuick() {
		const primary = newTitle.trim();
		if (!primary) return;
		setSaving(true);
		try {
			const payload: Record<string, unknown> =
				entity === "companies"
					? { name: primary, email: newEmail.trim() || undefined }
					: entity === "contacts"
						? { name: primary, email: newEmail.trim() || undefined }
						: entity === "deals"
							? { title: primary, stage: "lead" }
							: { subject: primary, status: "open", priority: "normal" };
			const created = await apiJson<{ item: CrmRecord }>(`/api/crm/${entity}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});
			if (created.item) setSelected(created.item);
			setNewTitle("");
			setNewEmail("");
			setCreating(false);
			toast.success(isCs ? "Uloženo" : "Saved");
			await load();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to create");
		} finally {
			setSaving(false);
		}
	}

	async function removeRecord(id: string) {
		const ok = await confirmDestructive({
			title: isCs ? "Smazat záznam?" : "Delete record?",
			message: isCs ? "Tato akce je nevratná." : "This action cannot be undone.",
		});
		if (!ok) return;
		try {
			await apiJson(`/api/crm/${entity}/${id}`, { method: "DELETE" });
			toast.success(isCs ? "Smazáno" : "Deleted");
			await load();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Delete failed");
		}
	}

	async function moveDealStage(dealId: string, nextStage: string) {
		try {
			await apiJson(`/api/crm/deals/${dealId}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ stage: nextStage }),
			});
			await load();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to move deal");
		}
	}

	const labelOf = (r: AnyRecord) =>
		"title" in r ? r.title : "subject" in r ? r.subject : r.name;

	const titleMap: Record<CrmEntity, string> = {
		companies: isCs ? "Firmy" : "Companies",
		contacts: isCs ? "Kontakty" : "Contacts",
		deals: isCs ? "Obchody" : "Deals",
		tickets: isCs ? "Tickety" : "Tickets",
	};

	return (
		<CrmShell>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div>
					<h1 className="text-xl font-semibold text-fg">{titleMap[entity]}</h1>
					<p className="text-xs text-fg-muted">
						{isCs ? `Stránka ${Math.floor(offset / PAGE_SIZE) + 1} · max ${PAGE_SIZE} záznamů na dotaz` : `Page ${Math.floor(offset / PAGE_SIZE) + 1} · server-paginated (${PAGE_SIZE}/page)`}
					</p>
				</div>
				<div className="flex items-center gap-2">
					{entity === "deals" ? (
						<Button variant="ghost" size="sm" onClick={() => setViewMode((m) => (m === "kanban" ? "list" : "kanban"))}>
							{viewMode === "kanban" ? (isCs ? "Seznam" : "List") : "Kanban"}
						</Button>
					) : null}
					{canWrite ? (<Button onClick={() => setCreating((v) => !v)}>
						{creating ? (isCs ? "Zavřít" : "Cancel") : (isCs ? "Nový záznam" : "New record")}
					</Button>) : null}
				</div>
			</div>

			{creating ? (
				<div className="mt-4 flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-surface p-4 shadow-sm">
					<Input
						value={newTitle}
						onChange={(e) => setNewTitle(e.target.value)}
						placeholder={entity === "tickets" ? (isCs ? "Předmět ticketu" : "Ticket subject") : entity === "deals" ? (isCs ? "Název obchodu" : "Deal title") : (isCs ? "Název / jméno" : "Name")}
						className="min-w-[220px] flex-1"
					/>
					{entity === "companies" || entity === "contacts" ? (
						<Input
							value={newEmail}
							onChange={(e) => setNewEmail(e.target.value)}
							placeholder="email@example.com"
							className="w-56"
						/>
					) : null}
					<Button onClick={() => void createQuick()} disabled={saving || !newTitle.trim()}>
						{isCs ? "Vytvořit" : "Create"}
					</Button>
				</div>
			) : null}

			{/* Server-side filter bar */}
			<div className="mt-4 flex flex-wrap items-center gap-2">
				<Input
					value={q}
					onChange={(e) => {
						setQ(e.target.value);
						setOffset(0);
					}}
					placeholder={isCs ? "Hledat na serveru…" : "Server search…"}
					className="w-64"
				/>
				{entity === "deals" ? (
					<Select value={stage} onChange={(e) => { setStage(e.target.value); setOffset(0); }} aria-label="Stage">
						<option value="">{isCs ? "Všechny fáze" : "All stages"}</option>
						{DEAL_STAGES.map((s) => (
							<option key={s} value={s}>{s}</option>
						))}
					</Select>
				) : null}
				{entity === "tickets" ? (
					<>
						<Select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }} aria-label="Status">
							<option value="">{isCs ? "Všechny stavy" : "All statuses"}</option>
							{TICKET_STATUSES.map((s) => (
								<option key={s} value={s}>{s}</option>
							))}
						</Select>
						<Select value={priority} onChange={(e) => { setPriority(e.target.value); setOffset(0); }} aria-label="Priority">
							<option value="">{isCs ? "Všechny priority" : "All priorities"}</option>
							{TICKET_PRIORITIES.map((p) => (
								<option key={p} value={p}>{p}</option>
							))}
						</Select>
					</>
				) : null}
			</div>

			{selected ? (
				<CrmRecordDetail
					key={selected.id}
					entity={entity}
					record={selected}
					isCs={isCs}
					canWrite={canWrite}
					onClose={() => setSelected(null)}
					onSaved={() => void load()}
				/>
			) : null}

			{error ? <Alert tone="danger" className="mt-4">{error}</Alert> : null}

			{loading ? (
				<p className="mt-6 text-sm text-fg-muted">…</p>
			) : entity === "deals" && viewMode === "kanban" ? (
				<div className="mt-5 grid gap-3 md:grid-cols-3 xl:grid-cols-6">
					{DEAL_STAGES.map((col) => {
						const colDeals = kanban.deals.filter((d) => d.stage === col);
						const colTotal = kanban.totals[col] ?? colDeals.length;
						return (
							<div key={col} className="rounded-2xl border border-line bg-surface p-3">
								<div className="mb-2 flex items-center justify-between text-xs font-semibold uppercase text-fg-muted">
									<span>{col}</span>
									<Badge variant="secondary">{colTotal}</Badge>
								</div>
								<div className="space-y-2">
									{colDeals.map((deal) => (
										<div key={deal.id} className="rounded-xl border border-line bg-canvas p-2.5 text-xs">
											<button type="button" className="text-left font-medium text-fg hover:underline" onClick={() => setSelected(deal)}>{deal.title}</button>
											<div className="mt-1 text-fg-muted">
												{(deal.valueMinor / 100).toLocaleString(locale)} {deal.currency}
											</div>
											<div className="mt-2">
												<Select
													value={deal.stage}
													disabled={!canWrite}
													onChange={(e) => void moveDealStage(deal.id, e.target.value)}
													aria-label="Move stage"
												>
													{DEAL_STAGES.map((s) => (
														<option key={s} value={s}>{s}</option>
													))}
												</Select>
											</div>
										</div>
									))}
									{colTotal > colDeals.length ? (
										<p className="text-[11px] text-fg-muted">
											{isCs ? `Zobrazeno ${colDeals.length} z ${colTotal} — zužte hledání` : `Showing ${colDeals.length} of ${colTotal} — narrow the search`}
										</p>
									) : null}
								</div>
							</div>
						);
					})}
				</div>
			) : (
				<div className="mt-5 divide-y divide-line rounded-2xl border border-line bg-surface shadow-sm">
					{items.length === 0 ? (
						<p className="p-6 text-sm text-fg-muted">{isCs ? "Žádné záznamy." : "No records found."}</p>
					) : (
						items.map((rec) => (
							<div key={rec.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
								<div className="min-w-0">
									<button type="button" className="block max-w-full truncate text-left font-medium text-fg hover:underline" onClick={() => setSelected(rec)}>{labelOf(rec)}</button>
									<div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
										{"email" in rec && rec.email ? <span>{rec.email}</span> : null}
										{"stage" in rec ? <Badge variant="default">{rec.stage}</Badge> : null}
										{"status" in rec ? <Badge variant="secondary">{rec.status}</Badge> : null}
										{"priority" in rec ? <Badge variant="secondary">{rec.priority}</Badge> : null}
									</div>
								</div>
								<div className="flex gap-1">
								<Button variant="ghost" size="sm" onClick={() => setSelected(rec)}>
									{isCs ? "Detail" : "Detail"}
								</Button>
								{canWrite ? (<Button variant="ghost" size="sm" onClick={() => void removeRecord(rec.id)}>
									{isCs ? "Smazat" : "Delete"}
								</Button>) : null}
							</div>
							</div>
						))
					)}
				</div>
			)}

			{/* Pagination footer (list mode; kanban pages per stage) */}
			{entity === "deals" && viewMode === "kanban" ? (
				<p className="mt-4 text-xs text-fg-muted">{total} {isCs ? "obchodů celkem" : "deals total"}</p>
			) : (
				<div className="mt-4 flex items-center justify-between text-xs text-fg-muted">
					<Button variant="ghost" size="sm" disabled={offset === 0} onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}>
						{isCs ? "← Předchozí" : "← Previous"}
					</Button>
					<span>{total === 0 ? 0 : offset + 1}–{Math.min(offset + items.length, total)} / {total}</span>
					<Button variant="ghost" size="sm" disabled={offset + items.length >= total}
						onClick={() => setOffset((o) => o + PAGE_SIZE)}>
						{isCs ? "Další →" : "Next →"}
					</Button>
				</div>
			)}
		</CrmShell>
	);
}
