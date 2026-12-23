"use client";

/*
 * CRM record detail: full edit form for every field the API accepts, the
 * activity timeline (note/call/email/meeting/task, done toggle, delete) and,
 * for companies/deals, warehouse items linked through the CRM<->Warehouse
 * seam. Read-level viewers see everything but cannot save — the API also
 * refuses their writes.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import { Badge, Button, Checkbox, Input, Select, Textarea } from "@/design-system";
import { confirmDestructive } from "@/components/ui/confirm-dialog";
import { authFetch } from "@/lib/auth/client";
import {
	ACTIVITY_KINDS, DEAL_STAGES, TICKET_PRIORITIES, TICKET_STATUSES,
	type Activity, type Company, type CrmContact, type CrmEntity, type Deal, type Ticket,
} from "@/lib/crm/core";

export type CrmRecord = Company | CrmContact | Deal | Ticket;
type Option = { id: string; label: string };
type WarehouseLink = { linkId: string; itemId: string; sku: string; name: string; unit: string; totalMilli: number };

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await authFetch(path, { cache: "no-store", ...init });
	const data = (await response.json().catch(() => ({}))) as { error?: string } & T;
	if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
	return data;
}
const jsonInit = (method: string, body: unknown): RequestInit => ({
	method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

const ENTITY_TYPE: Record<CrmEntity, string> = {
	companies: "company", contacts: "contact", deals: "deal", tickets: "ticket",
};
const ACTIVITY_LABEL: Record<string, [string, string]> = {
	note: ["Poznámka", "Note"], call: ["Hovor", "Call"], email: ["E-mail", "Email"],
	meeting: ["Schůzka", "Meeting"], task: ["Úkol", "Task"],
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<label className="block">
			<span className="mb-1 block text-xs font-medium text-fg-muted">{label}</span>
			{children}
		</label>
	);
}

export function CrmRecordDetail({
	entity, record, isCs, canWrite, onClose, onSaved,
}: {
	entity: CrmEntity;
	record: CrmRecord;
	isCs: boolean;
	canWrite: boolean;
	onClose: () => void;
	onSaved: () => void;
}) {
	const r = record as unknown as Record<string, unknown>;
	const str = (key: string) => (typeof r[key] === "string" ? (r[key] as string) : "");
	const [form, setForm] = useState<Record<string, string>>(() => ({
		name: str("name"), domain: str("domain"), website: str("website"), industry: str("industry"),
		email: str("email"), phone: str("phone"), address: str("address"), notes: str("notes"),
		title: str("title"), subject: str("subject"), description: str("description"),
		companyId: str("companyId"), contactId: entity === "contacts" ? "" : str("contactId"),
		ownerId: str("ownerId"), assigneeId: str("assigneeId"),
		stage: str("stage") || "lead", status: str("status") || "open", priority: str("priority") || "normal",
		value: typeof r.valueMinor === "number" ? String(r.valueMinor / 100) : "",
		currency: str("currency") || "CZK",
		probability: typeof r.probability === "number" ? String(r.probability) : "",
		expectedCloseDate: str("expectedCloseDate"),
		dueAt: typeof r.dueAt === "number" ? new Date(r.dueAt).toISOString().slice(0, 16) : "",
		tags: Array.isArray(r.tags) ? (r.tags as string[]).join(", ") : "",
	}));
	const [companies, setCompanies] = useState<Option[]>([]);
	const [contacts, setContacts] = useState<Option[]>([]);
	const [members, setMembers] = useState<Option[]>([]);
	const [activities, setActivities] = useState<Activity[]>([]);
	const [activityOffset, setActivityOffset] = useState(0);
	const [warehouseLinks, setWarehouseLinks] = useState<WarehouseLink[]>([]);
	const [newActivity, setNewActivity] = useState({ kind: "note", title: "", body: "", dueAt: "" });
	const [saving, setSaving] = useState(false);

	const loadActivities = useCallback(async (offset: number, append: boolean) => {
		try {
			const params = new URLSearchParams({
				entityType: ENTITY_TYPE[entity], entityId: record.id,
				limit: "50", offset: String(offset),
			});
			const data = await apiJson<{ items: Activity[] }>(`/api/crm/activities?${params.toString()}`);
			setActivities((prev) => append ? [...prev, ...(data.items ?? [])] : (data.items ?? []));
		} catch { /* timeline is best-effort */ }
	}, [entity, record.id]);

	useEffect(() => {
		let active = true;
		void loadActivities(0, false);
		Promise.all([
			apiJson<{ items: { id: string; name: string }[] }>("/api/crm/companies?limit=200").catch(() => ({ items: [] })),
			apiJson<{ items: { id: string; name: string }[] }>("/api/crm/contacts?limit=200").catch(() => ({ items: [] })),
			apiJson<{ members: { id: string; name: string; email: string }[] }>("/api/crm/members").catch(() => ({ members: [] })),
		]).then(([co, ct, me]) => {
			if (!active) return;
			setCompanies((co.items ?? []).map((c) => ({ id: c.id, label: c.name })));
			setContacts((ct.items ?? []).map((c) => ({ id: c.id, label: c.name })));
			setMembers((me.members ?? []).map((m) => ({ id: m.id, label: m.name || m.email })));
		});
		if (entity === "companies" || entity === "deals") {
			apiJson<{ items: WarehouseLink[] }>(
				`/api/crm/warehouse-links?entityType=${ENTITY_TYPE[entity]}&entityId=${encodeURIComponent(record.id)}`,
			).then((data) => { if (active) setWarehouseLinks(data.items ?? []); }).catch(() => undefined);
		}
		return () => { active = false; };
	}, [entity, record.id, loadActivities]);

	const set = (key: string, value: string) => setForm((prev) => ({ ...prev, [key]: value }));
	const text = (key: string, label: string) => (
		<Field label={label}>
			<Input value={form[key]} disabled={!canWrite} onChange={(e) => set(key, e.target.value)} />
		</Field>
	);
	const picker = (key: string, label: string, options: Option[]) => (
		<Field label={label}>
			<Select value={form[key]} disabled={!canWrite} aria-label={label}
				onChange={(e) => set(key, e.target.value)}>
				<option value="">{isCs ? "— žádné —" : "— none —"}</option>
				{options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
			</Select>
		</Field>
	);
	const enumSelect = (key: string, label: string, values: readonly string[]) => (
		<Field label={label}>
			<Select value={form[key]} disabled={!canWrite} aria-label={label}
				onChange={(e) => set(key, e.target.value)}>
				{values.map((value) => <option key={value} value={value}>{value}</option>)}
			</Select>
		</Field>
	);

	async function save() {
		setSaving(true);
		try {
			const tags = form.tags.split(",").map((t) => t.trim()).filter(Boolean);
			const payload: Record<string, unknown> =
				entity === "companies" ? {
					name: form.name, domain: form.domain, website: form.website, industry: form.industry,
					email: form.email, phone: form.phone, address: form.address, notes: form.notes,
					tags, ownerId: form.ownerId || null,
				} : entity === "contacts" ? {
					companyId: form.companyId || null, name: form.name, email: form.email,
					phone: form.phone, title: form.title, notes: form.notes, tags,
					ownerId: form.ownerId || null,
				} : entity === "deals" ? {
					companyId: form.companyId || null, contactId: form.contactId || null,
					title: form.title, stage: form.stage,
					valueMinor: Math.round(Number(form.value.replace(",", ".")) * 100) || 0,
					currency: form.currency || "CZK",
					probability: Number(form.probability) || 0,
					expectedCloseDate: form.expectedCloseDate || null,
					ownerId: form.ownerId || null, assigneeId: form.assigneeId || null,
					notes: form.notes, tags,
				} : {
					companyId: form.companyId || null, contactId: form.contactId || null,
					subject: form.subject, description: form.description, status: form.status,
					priority: form.priority, assigneeId: form.assigneeId || null,
					dueAt: form.dueAt ? new Date(form.dueAt).getTime() : null, tags,
				};
			await apiJson(`/api/crm/${entity}/${record.id}`, jsonInit("PATCH", payload));
			toast.success(isCs ? "Uloženo" : "Saved");
			onSaved();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		} finally {
			setSaving(false);
		}
	}

	async function addActivity() {
		if (!newActivity.title.trim()) return;
		try {
			await apiJson("/api/crm/activities", jsonInit("POST", {
				entityType: ENTITY_TYPE[entity], entityId: record.id,
				kind: newActivity.kind, title: newActivity.title, body: newActivity.body,
				dueAt: newActivity.dueAt ? new Date(newActivity.dueAt).getTime() : undefined,
			}));
			setNewActivity({ kind: "note", title: "", body: "", dueAt: "" });
			setActivityOffset(0);
			await loadActivities(0, false);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		}
	}

	async function toggleActivityDone(activity: Activity) {
		try {
			await apiJson(`/api/crm/activities/${activity.id}`,
				jsonInit("PATCH", { doneAt: activity.doneAt ? null : Date.now() }));
			await loadActivities(0, false);
			setActivityOffset(0);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		}
	}

	async function removeActivity(activity: Activity) {
		const ok = await confirmDestructive({
			title: isCs ? "Smazat aktivitu?" : "Delete activity?",
			message: isCs ? "Tato akce je nevratná." : "This action cannot be undone.",
		});
		if (!ok) return;
		try {
			await apiJson(`/api/crm/activities/${activity.id}`, { method: "DELETE" });
			await loadActivities(0, false);
			setActivityOffset(0);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		}
	}

	const heading = "title" in record ? record.title : "subject" in record ? record.subject : record.name;

	return (
		<section className="mt-4 rounded-2xl border border-line bg-surface p-4 shadow-sm">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-base font-semibold text-fg">{heading}</h2>
				<div className="flex gap-2">
					{canWrite ? (
						<Button size="sm" disabled={saving} onClick={() => void save()}>
							{isCs ? "Uložit změny" : "Save changes"}
						</Button>
					) : (
						<Badge variant="secondary">{isCs ? "Jen pro čtení" : "Read only"}</Badge>
					)}
					<Button variant="ghost" size="sm" onClick={onClose}>{isCs ? "Zavřít" : "Close"}</Button>
				</div>
			</div>

			<div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
				{entity === "companies" ? (<>
					{text("name", isCs ? "Název" : "Name")}
					{text("domain", isCs ? "Doména" : "Domain")}
					{text("website", "Web")}
					{text("industry", isCs ? "Odvětví" : "Industry")}
					{text("email", "E-mail")}
					{text("phone", isCs ? "Telefon" : "Phone")}
					{text("address", isCs ? "Adresa" : "Address")}
					{picker("ownerId", isCs ? "Vlastník" : "Owner", members)}
				</>) : null}
				{entity === "contacts" ? (<>
					{text("name", isCs ? "Jméno" : "Name")}
					{picker("companyId", isCs ? "Firma" : "Company", companies)}
					{text("email", "E-mail")}
					{text("phone", isCs ? "Telefon" : "Phone")}
					{text("title", isCs ? "Pozice" : "Title")}
					{picker("ownerId", isCs ? "Vlastník" : "Owner", members)}
				</>) : null}
				{entity === "deals" ? (<>
					{text("title", isCs ? "Název obchodu" : "Deal title")}
					{picker("companyId", isCs ? "Firma" : "Company", companies)}
					{picker("contactId", isCs ? "Kontakt" : "Contact", contacts)}
					{enumSelect("stage", isCs ? "Fáze" : "Stage", DEAL_STAGES)}
					{text("value", isCs ? "Hodnota" : "Value")}
					{text("currency", isCs ? "Měna" : "Currency")}
					{text("probability", isCs ? "Pravděpodobnost %" : "Probability %")}
					<Field label={isCs ? "Očekávané uzavření" : "Expected close"}>
						<Input type="date" value={form.expectedCloseDate} disabled={!canWrite}
							onChange={(e) => set("expectedCloseDate", e.target.value)} />
					</Field>
					{picker("ownerId", isCs ? "Vlastník" : "Owner", members)}
					{picker("assigneeId", isCs ? "Řešitel" : "Assignee", members)}
				</>) : null}
				{entity === "tickets" ? (<>
					{text("subject", isCs ? "Předmět" : "Subject")}
					{picker("companyId", isCs ? "Firma" : "Company", companies)}
					{picker("contactId", isCs ? "Kontakt" : "Contact", contacts)}
					{enumSelect("status", isCs ? "Stav" : "Status", TICKET_STATUSES)}
					{enumSelect("priority", isCs ? "Priorita" : "Priority", TICKET_PRIORITIES)}
					{picker("assigneeId", isCs ? "Řešitel" : "Assignee", members)}
					<Field label={isCs ? "Termín" : "Due"}>
						<Input type="datetime-local" value={form.dueAt} disabled={!canWrite}
							onChange={(e) => set("dueAt", e.target.value)} />
					</Field>
				</>) : null}
				{text("tags", isCs ? "Štítky (čárkou)" : "Tags (comma separated)")}
			</div>
			<Field label={entity === "tickets" ? (isCs ? "Popis" : "Description") : (isCs ? "Poznámky" : "Notes")}>
				<Textarea rows={3} disabled={!canWrite}
					value={entity === "tickets" ? form.description : form.notes}
					onChange={(e) => set(entity === "tickets" ? "description" : "notes", e.target.value)} />
			</Field>

			{warehouseLinks.length > 0 ? (
				<div className="mt-4 border-t border-line pt-3">
					<h3 className="text-xs font-semibold uppercase text-fg-muted">
						{isCs ? "Propojené skladové položky" : "Linked warehouse items"}
					</h3>
					<div className="mt-2 flex flex-wrap gap-2">
						{warehouseLinks.map((link) => (
							<Link key={link.linkId} href="/warehouse/items"
								className="rounded-full border border-line px-3 py-1 text-xs hover:bg-surface-muted">
								{link.sku} — {link.name} · {(link.totalMilli / 1000).toLocaleString()} {link.unit}
							</Link>
						))}
					</div>
				</div>
			) : null}

			<div className="mt-5 border-t border-line pt-4">
				<h3 className="text-sm font-semibold text-fg">{isCs ? "Aktivity" : "Activities"}</h3>
				{canWrite ? (
					<div className="mt-3 grid gap-2 sm:grid-cols-[auto_1fr_auto]">
						<Select value={newActivity.kind} aria-label="Activity kind"
							onChange={(e) => setNewActivity({ ...newActivity, kind: e.target.value })}>
							{ACTIVITY_KINDS.map((kind) => (
								<option key={kind} value={kind}>{isCs ? ACTIVITY_LABEL[kind][0] : ACTIVITY_LABEL[kind][1]}</option>
							))}
						</Select>
						<Input value={newActivity.title} placeholder={isCs ? "Název aktivity…" : "Activity title…"}
							onChange={(e) => setNewActivity({ ...newActivity, title: e.target.value })} />
						<Button size="sm" disabled={!newActivity.title.trim()} onClick={() => void addActivity()}>
							{isCs ? "Přidat" : "Add"}
						</Button>
						<Textarea rows={2} className="sm:col-span-2" value={newActivity.body}
							placeholder={isCs ? "Detail (volitelně)…" : "Details (optional)…"}
							onChange={(e) => setNewActivity({ ...newActivity, body: e.target.value })} />
						<Input type="datetime-local" aria-label={isCs ? "Termín aktivity" : "Activity due"}
							value={newActivity.dueAt}
							onChange={(e) => setNewActivity({ ...newActivity, dueAt: e.target.value })} />
					</div>
				) : null}
				<div className="mt-3 divide-y divide-line">
					{activities.length === 0 ? (
						<p className="py-3 text-sm text-fg-muted">{isCs ? "Zatím žádné aktivity." : "No activities yet."}</p>
					) : activities.map((activity) => (
						<div key={activity.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5 text-sm">
							<div className="min-w-0">
								<div className={activity.doneAt ? "text-fg-muted line-through" : "font-medium text-fg"}>
									<Badge variant="secondary">
										{isCs ? (ACTIVITY_LABEL[activity.kind]?.[0] ?? activity.kind) : (ACTIVITY_LABEL[activity.kind]?.[1] ?? activity.kind)}
									</Badge>{" "}{activity.title}
								</div>
								{activity.body ? <p className="mt-0.5 whitespace-pre-wrap text-xs text-fg-muted">{activity.body}</p> : null}
								<div className="mt-0.5 text-xs text-fg-muted">
									{new Date(activity.createdAt).toLocaleString()}
									{activity.dueAt ? ` · ${isCs ? "termín" : "due"} ${new Date(activity.dueAt).toLocaleString()}` : ""}
									{activity.linkUrl ? <> · <Link className="text-teal-600 hover:underline" href={activity.linkUrl}>
										{isCs ? "otevřít odkaz" : "open link"}</Link></> : null}
								</div>
							</div>
							{canWrite ? (
								<div className="flex items-center gap-2">
									<label className="flex items-center gap-1 text-xs text-fg-muted">
										<Checkbox checked={Boolean(activity.doneAt)}
											onChange={() => void toggleActivityDone(activity)} />
										{isCs ? "Hotovo" : "Done"}
									</label>
									<Button variant="ghost" size="sm" onClick={() => void removeActivity(activity)}>
										{isCs ? "Smazat" : "Delete"}
									</Button>
								</div>
							) : null}
						</div>
					))}
				</div>
				{activities.length >= 50 && activities.length % 50 === 0 ? (
					<Button variant="ghost" size="sm" className="mt-2"
						onClick={() => {
							const next = activityOffset + 50;
							setActivityOffset(next);
							void loadActivities(next, true);
						}}>
						{isCs ? "Načíst starší" : "Load older"}
					</Button>
				) : null}
			</div>
		</section>
	);
}
