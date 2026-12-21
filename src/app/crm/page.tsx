"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { confirmDestructive } from "@/components/ui/confirm-dialog";
import { Select } from "@/design-system";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import {
	ACTIVITY_KINDS,
	DEAL_STAGES,
	TICKET_PRIORITIES,
	TICKET_STATUSES,
	type Activity,
	type Company,
	type CrmContact,
	type CrmEntity,
	type Deal,
	type Ticket,
} from "@/lib/crm/core";
import { crmText, type CrmStringKey } from "@/lib/crm/i18n";

type Member = { id: string; name: string; email: string };
type Overview = {
	counts: Record<string, number>;
	pipeline: { stage: string; currency: string; count: number; totalMinor: number }[];
	openTickets: { priority: string; count: number }[];
	recentActivities: Activity[];
	dueTickets: Ticket[];
};
type LinkOption = { linkType: string; linkId: string; label: string; detail: string };
type Tab = "overview" | CrmEntity;
type AnyRecord = Company | CrmContact | Deal | Ticket;

const ENTITY_TYPE: Record<CrmEntity, string> = {
	companies: "company",
	contacts: "contact",
	deals: "deal",
	tickets: "ticket",
};

const inputClass =
	"w-full rounded-xl border border-line bg-canvas px-3 py-2 text-sm outline-none focus:border-teal-500";
const labelClass = "block text-xs font-medium text-fg-muted";
const primaryButton =
	"rounded-full bg-teal-600 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60";
const ghostButton =
	"rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:bg-surface-muted disabled:opacity-60";

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await authFetch(path, { cache: "no-store", ...init });
	const data = (await response.json().catch(() => ({}))) as { error?: string } & T;
	if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
	return data;
}

export default function CrmPage() {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: CrmStringKey, vars?: Record<string, string | number>) => crmText(locale, key, vars),
		[locale],
	);
	const [tab, setTab] = useState<Tab>("overview");
	const [overview, setOverview] = useState<Overview | null>(null);
	const [companies, setCompanies] = useState<Company[]>([]);
	const [contacts, setContacts] = useState<CrmContact[]>([]);
	const [deals, setDeals] = useState<Deal[]>([]);
	const [tickets, setTickets] = useState<Ticket[]>([]);
	const [members, setMembers] = useState<Member[]>([]);
	const [query, setQuery] = useState("");
	const [tag, setTag] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [adminOnly, setAdminOnly] = useState(false);
	const [loading, setLoading] = useState(true);
	const [dealView, setDealView] = useState<"kanban" | "list">("kanban");
	const [editing, setEditing] = useState<{ entity: CrmEntity; record: AnyRecord | null } | null>(null);
	const [selected, setSelected] = useState<{ entity: CrmEntity; record: AnyRecord } | null>(null);
	const importRef = useRef<HTMLInputElement>(null);

	const load = useCallback(async () => {
		try {
			const [overviewData, companiesData, contactsData, dealsData, ticketsData, membersData] =
				await Promise.all([
					apiJson<Overview>("/api/crm/overview"),
					apiJson<{ items: Company[] }>("/api/crm/companies?limit=200"),
					apiJson<{ items: CrmContact[] }>("/api/crm/contacts?limit=200"),
					apiJson<{ items: Deal[] }>("/api/crm/deals?limit=200"),
					apiJson<{ items: Ticket[] }>("/api/crm/tickets?limit=200"),
					apiJson<{ members: Member[] }>("/api/crm/members"),
				]);
			setOverview(overviewData);
			setCompanies(companiesData.items);
			setContacts(contactsData.items);
			setDeals(dealsData.items);
			setTickets(ticketsData.items);
			setMembers(membersData.members);
			setError(null);
			setAdminOnly(false);
		} catch (loadError) {
			const message = loadError instanceof Error ? loadError.message : t("crm.loadFailed");
			if (message.includes("administrators only")) setAdminOnly(true);
			else {
				setError(message);
				toast.error(t("crm.loadFailed"));
			}
		} finally {
			setLoading(false);
		}
	}, [t]);

	useEffect(() => {
		void load();
	}, [load]);

	const matches = useCallback(
		(record: AnyRecord, text: string) => {
			const q = query.trim().toLowerCase();
			const tagFilter = tag.trim().toLowerCase();
			if (tagFilter && !record.tags.includes(tagFilter)) return false;
			if (!q) return true;
			return `${text} ${record.tags.join(" ")}`.toLowerCase().includes(q);
		},
		[query, tag],
	);

	const visibleCompanies = useMemo(
		() => companies.filter((c) => matches(c, `${c.name} ${c.domain} ${c.email} ${c.industry} ${c.notes}`)),
		[companies, matches],
	);
	const visibleContacts = useMemo(
		() => contacts.filter((c) => matches(c, `${c.name} ${c.email} ${c.companyName ?? ""} ${c.title} ${c.notes}`)),
		[contacts, matches],
	);
	const visibleDeals = useMemo(
		() => deals.filter((d) => matches(d, `${d.title} ${d.companyName ?? ""} ${d.contactName ?? ""} ${d.notes}`)),
		[deals, matches],
	);
	const visibleTickets = useMemo(
		() => tickets.filter((ticket) => matches(ticket, `${ticket.subject} ${ticket.companyName ?? ""} ${ticket.description}`)),
		[tickets, matches],
	);

	const memberName = useCallback(
		(id: string | null) => members.find((member) => member.id === id)?.name ?? t("crm.unassigned"),
		[members, t],
	);
	const money = useCallback(
		(minor: number, currency: string) => {
			try {
				return new Intl.NumberFormat(locale, { style: "currency", currency }).format(minor / 100);
			} catch {
				return `${(minor / 100).toFixed(2)} ${currency}`;
			}
		},
		[locale],
	);

	async function remove(entity: CrmEntity, record: AnyRecord) {
		if (!(await confirmDestructive(t("crm.confirmDelete")))) return;
		try {
			await apiJson(`/api/crm/${entity}/${record.id}`, { method: "DELETE" });
			toast.success(t("crm.deleted"));
			if (selected?.record.id === record.id) setSelected(null);
			await load();
		} catch (deleteError) {
			const message = deleteError instanceof Error ? deleteError.message : t("crm.deleteFailed");
			setError(message);
			toast.error(message);
		}
	}

	async function patch(entity: CrmEntity, id: string, body: Record<string, unknown>) {
		try {
			await apiJson(`/api/crm/${entity}/${id}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			await load();
		} catch (patchError) {
			const message = patchError instanceof Error ? patchError.message : t("crm.saveFailed");
			setError(message);
			toast.error(message);
			await load();
		}
	}

	async function exportCsv(entity: CrmEntity) {
		try {
			const response = await authFetch(`/api/crm/export?entity=${entity}`, { cache: "no-store" });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const blob = await response.blob();
			const url = URL.createObjectURL(blob);
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download = `opencrm-${entity}.csv`;
			anchor.click();
			URL.revokeObjectURL(url);
		} catch {
			toast.error(t("crm.saveFailed"));
		}
	}

	async function importCsv(entity: CrmEntity, file: File) {
		try {
			const csv = await file.text();
			const result = await apiJson<{ imported: number; errors: unknown[] }>("/api/crm/import", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ entity, csv }),
			});
			toast.success(t("crm.importDone", { count: result.imported, errors: result.errors.length }));
			await load();
		} catch (importError) {
			const message = importError instanceof Error ? importError.message : t("crm.saveFailed");
			setError(message);
			toast.error(message);
		}
	}

	const tabs: { id: Tab; label: string }[] = [
		{ id: "overview", label: t("crm.tab.overview") },
		{ id: "companies", label: t("crm.tab.companies") },
		{ id: "contacts", label: t("crm.tab.contacts") },
		{ id: "deals", label: t("crm.tab.deals") },
		{ id: "tickets", label: t("crm.tab.tickets") },
	];

	const tagChips = (record: AnyRecord) =>
		record.tags.length ? (
			<span className="mt-1 flex flex-wrap gap-1">
				{record.tags.map((recordTag) => (
					<button
						key={recordTag}
						type="button"
						onClick={() => setTag(recordTag)}
						className="rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-800 hover:bg-teal-100"
					>
						{recordTag}
					</button>
				))}
			</span>
		) : null;

	const recordActions = (entity: CrmEntity, record: AnyRecord) => (
		<span className="flex shrink-0 flex-wrap gap-1.5">
			<button type="button" className={ghostButton} onClick={() => setSelected({ entity, record })}>
				{t("crm.detail")}
			</button>
			<button type="button" className={ghostButton} onClick={() => setEditing({ entity, record })}>
				{t("crm.edit")}
			</button>
			<button type="button" className={ghostButton} onClick={() => void remove(entity, record)}>
				{t("crm.delete")}
			</button>
		</span>
	);

	const emptyState = (entity: CrmEntity, count: number) =>
		count === 0 ? (
			<p className="rounded-2xl border border-dashed border-line bg-surface p-6 text-center text-sm text-fg-muted">
				{query || tag ? t("crm.empty.search") : t(`crm.empty.${entity}` as CrmStringKey)}
			</p>
		) : null;

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader sticky icon={WORKSPACE_APP_ICONS.crm} title={t("crm.title")} href="/crm" search={<HeaderPaletteSearch />} />
			<main className="mx-auto w-full max-w-6xl px-4 py-6 max-md:pb-24 sm:px-6">
				<p className="max-w-3xl text-sm text-fg-muted">{t("crm.subtitle")}</p>

				{adminOnly ? (
					<p role="alert" className="mt-6 rounded-2xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-900">
						{t("crm.adminOnly")}
					</p>
				) : (
					<>
						<div className="mt-5 flex flex-wrap items-center gap-2">
							<input
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								placeholder={t("crm.search")}
								className={`${inputClass} min-w-56 flex-1`}
								aria-label={t("crm.search")}
							/>
							<input
								value={tag}
								onChange={(event) => setTag(event.target.value)}
								placeholder={t("crm.tagFilter")}
								className={`${inputClass} w-44`}
								aria-label={t("crm.tagFilter")}
							/>
							{query || tag ? (
								<button
									type="button"
									className={ghostButton}
									onClick={() => {
										setQuery("");
										setTag("");
									}}
								>
									{t("crm.clearFilters")}
								</button>
							) : null}
						</div>

						<nav className="mt-4 flex flex-wrap gap-1.5" aria-label={t("crm.title")}>
							{tabs.map((item) => (
								<button
									key={item.id}
									type="button"
									onClick={() => setTab(item.id)}
									className={`rounded-full px-4 py-2 text-sm font-medium transition ${
										tab === item.id ? "bg-teal-600 text-white" : "border border-line bg-surface hover:bg-surface-muted"
									}`}
								>
									{item.label}
								</button>
							))}
							{tab !== "overview" ? (
								<span className="ml-auto flex flex-wrap gap-1.5">
									<button type="button" className={primaryButton} onClick={() => setEditing({ entity: tab, record: null })}>
										{t("crm.new")}
									</button>
									<button type="button" className={ghostButton} onClick={() => void exportCsv(tab)}>
										{t("crm.exportCsv")}
									</button>
									<button type="button" className={ghostButton} onClick={() => importRef.current?.click()}>
										{t("crm.importCsv")}
									</button>
									<input
										ref={importRef}
										type="file"
										accept=".csv,text/csv"
										className="hidden"
										onChange={(event) => {
											const file = event.target.files?.[0];
											event.target.value = "";
											if (file) void importCsv(tab, file);
										}}
									/>
								</span>
							) : null}
						</nav>

						{error ? (
							<p role="alert" className="mt-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
								{error}
							</p>
						) : null}
						{loading ? <p className="mt-6 text-sm text-fg-muted">…</p> : null}

						{tab === "overview" && overview ? (
							<section className="mt-6 grid gap-4 md:grid-cols-2">
								<div className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
									<h2 className="text-sm font-semibold">{t("crm.tab.overview")}</h2>
									<p className="mt-2 text-sm text-fg-muted">
										{t("crm.counts", {
											companies: overview.counts.companies ?? 0,
											contacts: overview.counts.contacts ?? 0,
											deals: overview.counts.deals ?? 0,
											tickets: overview.counts.tickets ?? 0,
										})}
									</p>
									<h3 className="mt-4 text-xs font-semibold tracking-wide text-fg-muted uppercase">{t("crm.pipeline")}</h3>
									{overview.pipeline.length === 0 ? (
										<p className="mt-1 text-sm text-fg-muted">{t("crm.empty.deals")}</p>
									) : (
										<ul className="mt-1 space-y-1 text-sm">
											{overview.pipeline.map((row) => (
												<li key={`${row.stage}-${row.currency}`} className="flex justify-between gap-3">
													<span>{t(`crm.stage.${row.stage}` as CrmStringKey)} · {row.count}</span>
													<strong>{money(row.totalMinor, row.currency)}</strong>
												</li>
											))}
										</ul>
									)}
									<h3 className="mt-4 text-xs font-semibold tracking-wide text-fg-muted uppercase">{t("crm.openTickets")}</h3>
									{overview.openTickets.length === 0 ? (
										<p className="mt-1 text-sm text-fg-muted">{t("crm.empty.tickets")}</p>
									) : (
										<ul className="mt-1 space-y-1 text-sm">
											{overview.openTickets.map((row) => (
												<li key={row.priority} className="flex justify-between gap-3">
													<span>{t(`crm.priority.${row.priority}` as CrmStringKey)}</span>
													<strong>{row.count}</strong>
												</li>
											))}
										</ul>
									)}
								</div>
								<div className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
									<h2 className="text-sm font-semibold">{t("crm.dueTickets")}</h2>
									{overview.dueTickets.length === 0 ? (
										<p className="mt-2 text-sm text-fg-muted">{t("crm.empty.tickets")}</p>
									) : (
										<ul className="mt-2 space-y-2 text-sm">
											{overview.dueTickets.map((ticket) => (
												<li key={ticket.id} className="flex justify-between gap-3">
													<span className="min-w-0 truncate">{ticket.subject}</span>
													<span className="shrink-0 text-fg-muted">
														{ticket.dueAt ? new Date(ticket.dueAt).toLocaleDateString(locale) : ""}
													</span>
												</li>
											))}
										</ul>
									)}
									<h2 className="mt-5 text-sm font-semibold">{t("crm.recent")}</h2>
									{overview.recentActivities.length === 0 ? (
										<p className="mt-2 text-sm text-fg-muted">{t("crm.empty.activities")}</p>
									) : (
										<ul className="mt-2 space-y-2 text-sm">
											{overview.recentActivities.map((activity) => (
												<li key={activity.id}>
													<span className="font-medium">{activity.title}</span>{" "}
													<span className="text-fg-muted">
														· {t(`crm.kind.${activity.kind}` as CrmStringKey)} ·{" "}
														{new Date(activity.createdAt).toLocaleDateString(locale)}
													</span>
												</li>
											))}
										</ul>
									)}
								</div>
							</section>
						) : null}

						{tab === "companies" ? (
							<section className="mt-6 space-y-3">
								{emptyState("companies", visibleCompanies.length)}
								{visibleCompanies.map((company) => (
									<article key={company.id} className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm">
										<div className="min-w-0">
											<h3 className="text-sm font-semibold">{company.name}</h3>
											<p className="mt-0.5 text-xs text-fg-muted">
												{[company.domain, company.industry, company.email, company.phone].filter(Boolean).join(" · ")}
											</p>
											{company.notes ? <p className="mt-1 line-clamp-2 text-sm text-fg-muted">{company.notes}</p> : null}
											{tagChips(company)}
										</div>
										{recordActions("companies", company)}
									</article>
								))}
							</section>
						) : null}

						{tab === "contacts" ? (
							<section className="mt-6 space-y-3">
								{emptyState("contacts", visibleContacts.length)}
								{visibleContacts.map((contact) => (
									<article key={contact.id} className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm">
										<div className="min-w-0">
											<h3 className="text-sm font-semibold">{contact.name}</h3>
											<p className="mt-0.5 text-xs text-fg-muted">
												{[contact.companyName, contact.title, contact.email, contact.phone].filter(Boolean).join(" · ")}
											</p>
											{contact.notes ? <p className="mt-1 line-clamp-2 text-sm text-fg-muted">{contact.notes}</p> : null}
											{tagChips(contact)}
										</div>
										{recordActions("contacts", contact)}
									</article>
								))}
							</section>
						) : null}

						{tab === "deals" ? (
							<section className="mt-6">
								<div className="mb-3 flex gap-1.5">
									{(["kanban", "list"] as const).map((view) => (
										<button
											key={view}
											type="button"
											onClick={() => setDealView(view)}
											className={`rounded-full px-3 py-1.5 text-xs font-medium ${
												dealView === view ? "bg-teal-600 text-white" : "border border-line bg-surface hover:bg-surface-muted"
											}`}
										>
											{t(`crm.view.${view}` as CrmStringKey)}
										</button>
									))}
								</div>
								{emptyState("deals", visibleDeals.length)}
								{dealView === "kanban" && visibleDeals.length > 0 ? (
									<div className="grid gap-3 overflow-x-auto pb-2 md:grid-cols-3 xl:grid-cols-6">
										{DEAL_STAGES.map((stage) => (
											<div
												key={stage}
												className="min-w-44 rounded-2xl border border-line bg-surface-muted/60 p-2"
												onDragOver={(event) => event.preventDefault()}
												onDrop={(event) => {
													const dealId = event.dataTransfer.getData("text/crm-deal");
													if (dealId) void patch("deals", dealId, { stage });
												}}
											>
												<h3 className="px-1 py-1 text-xs font-semibold tracking-wide uppercase">
													{t(`crm.stage.${stage}` as CrmStringKey)} ·{" "}
													{visibleDeals.filter((deal) => deal.stage === stage).length}
												</h3>
												<div className="space-y-2">
													{visibleDeals
														.filter((deal) => deal.stage === stage)
														.map((deal) => (
															<article
																key={deal.id}
																draggable
																onDragStart={(event) => event.dataTransfer.setData("text/crm-deal", deal.id)}
																className="cursor-grab rounded-xl border border-line bg-surface p-3 shadow-sm active:cursor-grabbing"
															>
																<h4 className="text-sm font-medium">{deal.title}</h4>
																<p className="mt-0.5 text-xs text-fg-muted">
																	{[deal.companyName, money(deal.valueMinor, deal.currency), `${deal.probability} %`]
																		.filter(Boolean)
																		.join(" · ")}
																</p>
																{tagChips(deal)}
																<div className="mt-2">{recordActions("deals", deal)}</div>
															</article>
														))}
												</div>
											</div>
										))}
									</div>
								) : null}
								{dealView === "list" ? (
									<div className="space-y-3">
										{visibleDeals.map((deal) => (
											<article key={deal.id} className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm">
												<div className="min-w-0">
													<h3 className="text-sm font-semibold">{deal.title}</h3>
													<p className="mt-0.5 text-xs text-fg-muted">
														{[
															deal.companyName,
															t(`crm.stage.${deal.stage}` as CrmStringKey),
															money(deal.valueMinor, deal.currency),
															`${deal.probability} %`,
															deal.expectedCloseDate,
															memberName(deal.assigneeId),
														]
															.filter(Boolean)
															.join(" · ")}
													</p>
													{tagChips(deal)}
												</div>
												{recordActions("deals", deal)}
											</article>
										))}
									</div>
								) : null}
							</section>
						) : null}

						{tab === "tickets" ? (
							<section className="mt-6 space-y-3">
								{emptyState("tickets", visibleTickets.length)}
								{visibleTickets.map((ticket) => (
									<article key={ticket.id} className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm">
										<div className="min-w-0 flex-1">
											<h3 className="text-sm font-semibold">{ticket.subject}</h3>
											<p className="mt-0.5 text-xs text-fg-muted">
												{[
													ticket.companyName,
													ticket.contactName,
													memberName(ticket.assigneeId),
													ticket.dueAt ? new Date(ticket.dueAt).toLocaleString(locale) : null,
												]
													.filter(Boolean)
													.join(" · ")}
											</p>
											{ticket.description ? (
												<p className="mt-1 line-clamp-2 text-sm text-fg-muted">{ticket.description}</p>
											) : null}
											{tagChips(ticket)}
											<div className="mt-2 flex flex-wrap gap-2">
												<Select
													aria-label={t("crm.field.status")}
													value={ticket.status}
													onChange={(event) => void patch("tickets", ticket.id, { status: event.target.value })}
													className="text-xs"
												>
													{TICKET_STATUSES.map((status) => (
														<option key={status} value={status}>
															{t(`crm.status.${status}` as CrmStringKey)}
														</option>
													))}
												</Select>
												<Select
													aria-label={t("crm.field.priority")}
													value={ticket.priority}
													onChange={(event) => void patch("tickets", ticket.id, { priority: event.target.value })}
													className="text-xs"
												>
													{TICKET_PRIORITIES.map((priority) => (
														<option key={priority} value={priority}>
															{t(`crm.priority.${priority}` as CrmStringKey)}
														</option>
													))}
												</Select>
											</div>
										</div>
										{recordActions("tickets", ticket)}
									</article>
								))}
							</section>
						) : null}

						{editing ? (
							<RecordForm
								key={`${editing.entity}-${editing.record?.id ?? "new"}`}
								entity={editing.entity}
								record={editing.record}
								companies={companies}
								contacts={contacts}
								members={members}
								t={t}
								onClose={() => setEditing(null)}
								onSaved={async () => {
									setEditing(null);
									toast.success(t("crm.saved"));
									await load();
								}}
							/>
						) : null}

						{selected ? (
							<DetailPanel
								key={`${selected.entity}-${selected.record.id}`}
								entity={selected.entity}
								record={selected.record}
								t={t}
								locale={locale}
								onClose={() => setSelected(null)}
							/>
						) : null}
					</>
				)}
			</main>
		</div>
	);
}

function RecordForm({
	entity,
	record,
	companies,
	contacts,
	members,
	t,
	onClose,
	onSaved,
}: {
	entity: CrmEntity;
	record: AnyRecord | null;
	companies: Company[];
	contacts: CrmContact[];
	members: Member[];
	t: (key: CrmStringKey, vars?: Record<string, string | number>) => string;
	onClose: () => void;
	onSaved: () => Promise<void>;
}) {
	const initial = (record ?? {}) as Record<string, unknown>;
	const [values, setValues] = useState<Record<string, string>>(() => {
		const out: Record<string, string> = {};
		for (const [key, value] of Object.entries(initial)) {
			if (key === "tags" && Array.isArray(value)) out.tags = value.join(", ");
			else if (key === "valueMinor" && typeof value === "number") out.value = String(value / 100);
			else if (key === "dueAt" && typeof value === "number") out.dueAt = new Date(value).toISOString().slice(0, 16);
			else if (typeof value === "string" || typeof value === "number") out[key] = String(value);
		}
		if (!record) {
			out.stage = "lead";
			out.currency = "CZK";
			out.probability = "10";
			out.status = "open";
			out.priority = "normal";
		}
		return out;
	});
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const set = (key: string, value: string) => setValues((current) => ({ ...current, [key]: value }));

	const field = (key: string, label: CrmStringKey, type = "text") => (
		<label key={key} className="block">
			<span className={labelClass}>{t(label)}</span>
			<input
				type={type}
				value={values[key] ?? ""}
				onChange={(event) => set(key, event.target.value)}
				className={`${inputClass} mt-1`}
			/>
		</label>
	);
	const area = (key: string, label: CrmStringKey) => (
		<label key={key} className="block sm:col-span-2">
			<span className={labelClass}>{t(label)}</span>
			<textarea
				value={values[key] ?? ""}
				onChange={(event) => set(key, event.target.value)}
				rows={3}
				className={`${inputClass} mt-1`}
			/>
		</label>
	);
	const select = (
		key: string,
		label: CrmStringKey,
		options: { value: string; label: string }[],
	) => (
		<label key={key} className="block">
			<span className={labelClass}>{t(label)}</span>
			<Select
				value={values[key] ?? ""}
				onChange={(event) => set(key, event.target.value)}
				className="mt-1 w-full text-sm"
				aria-label={t(label)}
			>
				{options.map((option) => (
					<option key={option.value} value={option.value}>
						{option.label}
					</option>
				))}
			</Select>
		</label>
	);
	const companyOptions = [
		{ value: "", label: t("crm.none") },
		...companies.map((company) => ({ value: company.id, label: company.name })),
	];
	const contactOptions = [
		{ value: "", label: t("crm.none") },
		...contacts.map((contact) => ({ value: contact.id, label: contact.name })),
	];
	const memberOptions = [
		{ value: "", label: t("crm.unassigned") },
		...members.map((member) => ({ value: member.id, label: `${member.name} (${member.email})` })),
	];

	async function save() {
		const requiredKey = entity === "deals" ? "title" : entity === "tickets" ? "subject" : "name";
		if (!values[requiredKey]?.trim()) {
			setError(t("crm.required"));
			return;
		}
		if (values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email.trim())) {
			setError(t("crm.invalidEmail"));
			return;
		}
		const body: Record<string, unknown> = { tags: values.tags ?? "" };
		const copy = (keys: string[]) => {
			for (const key of keys) if (values[key] !== undefined) body[key] = values[key];
		};
		if (entity === "companies") copy(["name", "domain", "website", "industry", "email", "phone", "address", "notes", "ownerId"]);
		if (entity === "contacts") copy(["companyId", "name", "email", "phone", "title", "notes", "ownerId"]);
		if (entity === "deals") {
			copy(["companyId", "contactId", "title", "stage", "currency", "expectedCloseDate", "ownerId", "assigneeId", "notes"]);
			body.valueMinor = Math.round((Number(values.value?.replace(",", ".")) || 0) * 100);
			body.probability = Number(values.probability) || 0;
			if (!body.stage) body.stage = "lead";
			if (!body.currency) body.currency = "CZK";
		}
		if (entity === "tickets") {
			copy(["companyId", "contactId", "subject", "description", "status", "priority", "assigneeId"]);
			body.dueAt = values.dueAt ? new Date(values.dueAt).getTime() : null;
			if (!body.status) body.status = "open";
			if (!body.priority) body.priority = "normal";
		}
		setSaving(true);
		setError(null);
		try {
			await apiJson(record ? `/api/crm/${entity}/${record.id}` : `/api/crm/${entity}`, {
				method: record ? "PATCH" : "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			await onSaved();
		} catch (saveError) {
			const message = saveError instanceof Error ? saveError.message : t("crm.saveFailed");
			setError(message);
			toast.error(message);
			setSaving(false);
		}
	}

	return (
		<section className="mt-6 rounded-2xl border border-teal-200 bg-surface p-5 shadow-sm">
			<h2 className="text-sm font-semibold">
				{record ? t("crm.edit") : t("crm.new")} · {t(`crm.tab.${entity}` as CrmStringKey)}
			</h2>
			<div className="mt-4 grid gap-3 sm:grid-cols-2">
				{entity === "companies" ? (
					<>
						{field("name", "crm.field.name")}
						{field("domain", "crm.field.domain")}
						{field("website", "crm.field.website", "url")}
						{field("industry", "crm.field.industry")}
						{field("email", "crm.field.email", "email")}
						{field("phone", "crm.field.phone", "tel")}
						{field("address", "crm.field.address")}
						{select("ownerId", "crm.field.owner", memberOptions)}
						{area("notes", "crm.field.notes")}
					</>
				) : null}
				{entity === "contacts" ? (
					<>
						{field("name", "crm.field.name")}
						{select("companyId", "crm.field.company", companyOptions)}
						{field("email", "crm.field.email", "email")}
						{field("phone", "crm.field.phone", "tel")}
						{field("title", "crm.field.jobTitle")}
						{select("ownerId", "crm.field.owner", memberOptions)}
						{area("notes", "crm.field.notes")}
					</>
				) : null}
				{entity === "deals" ? (
					<>
						{field("title", "crm.field.title")}
						{select("companyId", "crm.field.company", companyOptions)}
						{select("contactId", "crm.field.contact", contactOptions)}
						{select(
							"stage",
							"crm.field.stage",
							DEAL_STAGES.map((stage) => ({ value: stage, label: t(`crm.stage.${stage}` as CrmStringKey) })),
						)}
						{field("value", "crm.field.value", "number")}
						{field("currency", "crm.field.currency")}
						{field("probability", "crm.field.probability", "number")}
						{field("expectedCloseDate", "crm.field.expectedClose", "date")}
						{select("ownerId", "crm.field.owner", memberOptions)}
						{select("assigneeId", "crm.field.assignee", memberOptions)}
						{area("notes", "crm.field.notes")}
					</>
				) : null}
				{entity === "tickets" ? (
					<>
						{field("subject", "crm.field.subject")}
						{select("companyId", "crm.field.company", companyOptions)}
						{select("contactId", "crm.field.contact", contactOptions)}
						{select(
							"status",
							"crm.field.status",
							TICKET_STATUSES.map((status) => ({ value: status, label: t(`crm.status.${status}` as CrmStringKey) })),
						)}
						{select(
							"priority",
							"crm.field.priority",
							TICKET_PRIORITIES.map((priority) => ({
								value: priority,
								label: t(`crm.priority.${priority}` as CrmStringKey),
							})),
						)}
						{select("assigneeId", "crm.field.assignee", memberOptions)}
						{field("dueAt", "crm.field.due", "datetime-local")}
						{area("description", "crm.field.description")}
					</>
				) : null}
				{field("tags", "crm.field.tags")}
			</div>
			{error ? (
				<p role="alert" className="mt-3 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
					{error}
				</p>
			) : null}
			<div className="mt-4 flex gap-2">
				<button type="button" className={primaryButton} disabled={saving} onClick={() => void save()}>
					{t("crm.save")}
				</button>
				<button type="button" className={ghostButton} onClick={onClose}>
					{t("crm.cancel")}
				</button>
			</div>
		</section>
	);
}

function DetailPanel({
	entity,
	record,
	t,
	locale,
	onClose,
}: {
	entity: CrmEntity;
	record: AnyRecord;
	t: (key: CrmStringKey, vars?: Record<string, string | number>) => string;
	locale: string;
	onClose: () => void;
}) {
	const [activities, setActivities] = useState<Activity[]>([]);
	const [kind, setKind] = useState<string>("note");
	const [title, setTitle] = useState("");
	const [body, setBody] = useState("");
	const [linkQuery, setLinkQuery] = useState("");
	const [linkOptions, setLinkOptions] = useState<LinkOption[]>([]);
	const [link, setLink] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	const loadActivities = useCallback(async () => {
		try {
			const data = await apiJson<{ items: Activity[] }>(
				`/api/crm/activities?entityType=${ENTITY_TYPE[entity]}&entityId=${encodeURIComponent(record.id)}&limit=100`,
			);
			setActivities(data.items);
		} catch (loadError) {
			setError(loadError instanceof Error ? loadError.message : t("crm.loadFailed"));
		}
	}, [entity, record.id, t]);

	useEffect(() => {
		void loadActivities();
	}, [loadActivities]);

	useEffect(() => {
		if (linkQuery.trim().length < 2) {
			setLinkOptions([]);
			return;
		}
		const timer = setTimeout(() => {
			apiJson<{ options: LinkOption[] }>(`/api/crm/link-options?q=${encodeURIComponent(linkQuery.trim())}`)
				.then((data) => setLinkOptions(data.options))
				.catch(() => setLinkOptions([]));
		}, 300);
		return () => clearTimeout(timer);
	}, [linkQuery]);

	async function addActivity() {
		if (!title.trim()) {
			setError(t("crm.required"));
			return;
		}
		const linkSep = link.indexOf(":");
		const linkType = linkSep > 0 ? link.slice(0, linkSep) : undefined;
		const linkId = linkSep > 0 ? link.slice(linkSep + 1) : undefined;
		setSaving(true);
		setError(null);
		try {
			await apiJson("/api/crm/activities", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					entityType: ENTITY_TYPE[entity],
					entityId: record.id,
					kind,
					title: title.trim(),
					body,
					...(linkType ? { linkType, linkId } : {}),
				}),
			});
			setTitle("");
			setBody("");
			setLink("");
			setLinkQuery("");
			toast.success(t("crm.saved"));
			await loadActivities();
		} catch (saveError) {
			const message = saveError instanceof Error ? saveError.message : t("crm.saveFailed");
			setError(message);
			toast.error(message);
		} finally {
			setSaving(false);
		}
	}

	const heading =
		"name" in record ? record.name : "title" in record ? record.title : record.subject;

	return (
		<section className="mt-6 rounded-2xl border border-line bg-surface p-5 shadow-sm">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h2 className="text-base font-semibold">{heading}</h2>
					<p className="mt-0.5 text-xs text-fg-muted">
						{t("crm.updated", { date: new Date(record.updatedAt).toLocaleString(locale) })}
					</p>
				</div>
				<button type="button" className={ghostButton} onClick={onClose}>
					{t("crm.close")}
				</button>
			</div>

			<h3 className="mt-5 text-sm font-semibold">{t("crm.activities")}</h3>
			{activities.length === 0 ? (
				<p className="mt-2 text-sm text-fg-muted">{t("crm.empty.activities")}</p>
			) : (
				<ul className="mt-2 space-y-2">
					{activities.map((activity) => (
						<li key={activity.id} className="rounded-xl border border-line bg-canvas px-3 py-2 text-sm">
							<span className="font-medium">{activity.title}</span>{" "}
							<span className="text-xs text-fg-muted">
								· {t(`crm.kind.${activity.kind}` as CrmStringKey)} ·{" "}
								{new Date(activity.createdAt).toLocaleString(locale)}
							</span>
							{activity.body ? <p className="mt-1 whitespace-pre-wrap text-fg-muted">{activity.body}</p> : null}
							{activity.linkType && activity.linkUrl ? (
								<a href={activity.linkUrl} className="mt-1 inline-block text-xs font-medium text-teal-700 underline">
									{t(`crm.link.${activity.linkType}` as CrmStringKey)}
								</a>
							) : null}
							<button
								type="button"
								className="ml-3 text-xs text-red-700 underline"
								onClick={async () => {
									if (!(await confirmDestructive(t("crm.confirmDelete")))) return;
									try {
										await apiJson(`/api/crm/activities/${activity.id}`, { method: "DELETE" });
										await loadActivities();
									} catch {
										toast.error(t("crm.deleteFailed"));
									}
								}}
							>
								{t("crm.delete")}
							</button>
						</li>
					))}
				</ul>
			)}

			<div className="mt-4 grid gap-3 sm:grid-cols-2">
				<label className="block">
					<span className={labelClass}>{t("crm.activity.kind")}</span>
					<Select value={kind} onChange={(event) => setKind(event.target.value)} className="mt-1 w-full text-sm" aria-label={t("crm.activity.kind")}>
						{ACTIVITY_KINDS.map((activityKind) => (
							<option key={activityKind} value={activityKind}>
								{t(`crm.kind.${activityKind}` as CrmStringKey)}
							</option>
						))}
					</Select>
				</label>
				<label className="block">
					<span className={labelClass}>{t("crm.activity.title")}</span>
					<input value={title} onChange={(event) => setTitle(event.target.value)} className={`${inputClass} mt-1`} />
				</label>
				<label className="block sm:col-span-2">
					<span className={labelClass}>{t("crm.activity.body")}</span>
					<textarea value={body} onChange={(event) => setBody(event.target.value)} rows={3} className={`${inputClass} mt-1`} />
				</label>
				<label className="block">
					<span className={labelClass}>{t("crm.activity.link")}</span>
					<input
						value={linkQuery}
						onChange={(event) => setLinkQuery(event.target.value)}
						placeholder={t("crm.activity.linkSearch")}
						className={`${inputClass} mt-1`}
					/>
				</label>
				<label className="block">
					<span className={labelClass}>{t("crm.activity.link")}</span>
					<Select value={link} onChange={(event) => setLink(event.target.value)} className="mt-1 w-full text-sm" aria-label={t("crm.activity.link")}>
						<option value="">{t("crm.activity.linkNone")}</option>
						{linkOptions.map((option) => (
							<option key={`${option.linkType}:${option.linkId}`} value={`${option.linkType}:${option.linkId}`}>
								{t(`crm.link.${option.linkType}` as CrmStringKey)}: {option.label}
								{option.detail ? ` (${option.detail})` : ""}
							</option>
						))}
					</Select>
				</label>
			</div>
			{error ? (
				<p role="alert" className="mt-3 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
					{error}
				</p>
			) : null}
			<button type="button" className={`${primaryButton} mt-4`} disabled={saving} onClick={() => void addActivity()}>
				{t("crm.activity.add")}
			</button>
		</section>
	);
}
