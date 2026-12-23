"use client";

/*
 * Phase-5 right-rail mini-views: OpenCRM, OpenWarehouse, OpenDashboards,
 * the cross-module Notifications Center and Global Quick Actions.
 *
 * Each view talks only to the module APIs (which re-check module toggles and
 * the central access matrix server-side); the cross-module views additionally
 * receive the visible-app set so they never fetch — or offer — a source the
 * account cannot open. Quick-create forms (CRM activity, warehouse movement)
 * are shared between their module view and Quick Actions.
 */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { Badge, Button, Input, Select, Textarea } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { useCurrentUser } from "@/hooks/use-current-user";
import { authFetch } from "@/lib/auth/client";
import { dashboardsText, type DashboardsStringKey } from "@/lib/dashboards/i18n";
import { formatQtyMilli } from "@/lib/warehouse/core";

async function errorMessage(res: Response): Promise<string> {
	const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
	return typeof data?.error === "string" && data.error ? data.error : `HTTP ${res.status}`;
}

function SectionTitle({ children, href }: { children: React.ReactNode; href?: string }) {
	return (
		<div className="mb-1.5 flex items-center justify-between font-semibold tracking-wide text-fg-muted uppercase">
			<span>{children}</span>
			{href ? (
				<Link href={href} className="text-teal-600 normal-case hover:underline">
					→
				</Link>
			) : null}
		</div>
	);
}

/* ------------------------------------------------------------------ CRM */

type CrmEntityType = "company" | "contact" | "deal" | "ticket";
type CrmRef = { type: CrmEntityType; id: string; label: string; detail: string };

const CRM_ENTITY_HREF: Record<CrmEntityType, string> = {
	company: "/crm/companies",
	contact: "/crm/contacts",
	deal: "/crm/deals",
	ticket: "/crm/tickets",
};

type CrmSearchResults = {
	companies?: { id: string; name: string; domain?: string; email?: string }[];
	contacts?: { id: string; name: string; email?: string }[];
	deals?: { id: string; title: string; stage: string }[];
	tickets?: { id: string; subject: string; priority: string; status: string }[];
};

function flattenCrmSearch(data: CrmSearchResults): CrmRef[] {
	return [
		...(data.companies ?? []).map((c) => ({ type: "company" as const, id: c.id, label: c.name, detail: c.domain || c.email || "" })),
		...(data.contacts ?? []).map((c) => ({ type: "contact" as const, id: c.id, label: c.name, detail: c.email || "" })),
		...(data.deals ?? []).map((d) => ({ type: "deal" as const, id: d.id, label: d.title, detail: d.stage })),
		...(data.tickets ?? []).map((t) => ({ type: "ticket" as const, id: t.id, label: t.subject, detail: `${t.status} · ${t.priority}` })),
	];
}

const ACTIVITY_KINDS = ["note", "call", "email", "meeting", "task"] as const;

/** Add a note/activity to a CRM record, found via the cross-entity CRM search. */
export function CrmActivityQuickForm({ preset, onDone }: { preset?: CrmRef | null; onDone?: () => void }) {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<CrmRef[]>([]);
	const [selected, setSelected] = useState<CrmRef | null>(preset ?? null);
	const [kind, setKind] = useState<(typeof ACTIVITY_KINDS)[number]>("note");
	const [title, setTitle] = useState("");
	const [body, setBody] = useState("");
	const [busy, setBusy] = useState(false);
	const seq = useRef(0);

	useEffect(() => {
		const q = query.trim();
		if (selected || q.length < 2) {
			seq.current += 1;
			setResults([]);
			return;
		}
		const mine = ++seq.current;
		const timer = setTimeout(() => {
			void authFetch(`/api/crm/search?q=${encodeURIComponent(q)}`, { cache: "no-store" })
				.then(async (res) => {
					if (seq.current !== mine) return;
					setResults(res.ok ? flattenCrmSearch((await res.json()) as CrmSearchResults).slice(0, 8) : []);
				})
				.catch(() => undefined);
		}, 300);
		return () => clearTimeout(timer);
	}, [query, selected]);

	async function submit() {
		if (!selected || !title.trim()) return;
		setBusy(true);
		try {
			const res = await authFetch("/api/crm/activities", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ entityType: selected.type, entityId: selected.id, kind, title: title.trim(), body: body.trim() }),
			});
			if (!res.ok) throw new Error(await errorMessage(res));
			setTitle("");
			setBody("");
			toast.success(isCs ? "Aktivita uložena" : "Activity saved");
			onDone?.();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		} finally {
			setBusy(false);
		}
	}

	const kindLabel = (k: (typeof ACTIVITY_KINDS)[number]) =>
		isCs ? { note: "Poznámka", call: "Hovor", email: "E-mail", meeting: "Schůzka", task: "Úkol" }[k] : k[0]!.toUpperCase() + k.slice(1);

	return (
		<div className="space-y-2">
			{selected ? (
				<div className="flex items-center justify-between gap-2 rounded-lg border border-teal-500/50 bg-canvas px-2.5 py-1.5">
					<span className="min-w-0 truncate font-medium text-fg">
						<Badge variant="secondary">{selected.type}</Badge> {selected.label}
					</span>
					<button type="button" className="shrink-0 text-fg-muted hover:text-fg" onClick={() => setSelected(null)} aria-label={isCs ? "Změnit záznam" : "Change record"}>
						✕
					</button>
				</div>
			) : (
				<>
					<Input
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder={isCs ? "Firma, kontakt, obchod, ticket…" : "Company, contact, deal, ticket…"}
						aria-label={isCs ? "Hledat záznam CRM" : "Search CRM record"}
					/>
					{results.length > 0 ? (
						<div className="space-y-1">
							{results.map((r) => (
								<button
									key={`${r.type}-${r.id}`}
									type="button"
									onClick={() => setSelected(r)}
									className="flex w-full items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-left hover:border-teal-500"
								>
									<span className="min-w-0 truncate font-medium text-fg">{r.label}</span>
									<span className="shrink-0 text-[10px] text-fg-muted">
										{r.type}
										{r.detail ? ` · ${r.detail}` : ""}
									</span>
								</button>
							))}
						</div>
					) : query.trim().length >= 2 ? (
						<p className="text-fg-muted">{isCs ? "Nic nenalezeno." : "No matches."}</p>
					) : null}
				</>
			)}
			<div className="flex gap-1.5">
				<Select aria-label={isCs ? "Typ aktivity" : "Activity kind"} value={kind} onChange={(e) => setKind(e.target.value as (typeof ACTIVITY_KINDS)[number])}>
					{ACTIVITY_KINDS.map((k) => (
						<option key={k} value={k}>
							{kindLabel(k)}
						</option>
					))}
				</Select>
				<Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={isCs ? "Titulek aktivity…" : "Activity title…"} />
			</div>
			<Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={2} placeholder={isCs ? "Poznámka (volitelné)…" : "Note (optional)…"} />
			<Button size="sm" className="w-full" onClick={() => void submit()} disabled={busy || !selected || !title.trim()}>
				{isCs ? "Uložit aktivitu" : "Save activity"}
			</Button>
		</div>
	);
}

type CrmDeal = { id: string; title: string; stage: string; valueMinor?: number; currency?: string; expectedCloseDate?: string | null };
type CrmTicket = { id: string; subject: string; priority: string; status: string; assigneeId?: string | null; dueAt?: number | null };

export function CrmMiniView() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const me = useCurrentUser();
	const [q, setQ] = useState("");
	const [search, setSearch] = useState<CrmRef[] | null>(null);
	const [deals, setDeals] = useState<CrmDeal[]>([]);
	const [tickets, setTickets] = useState<CrmTicket[]>([]);
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState(false);
	const [activityFor, setActivityFor] = useState<CrmRef | null | undefined>(undefined);
	const seq = useRef(0);

	const loadDefault = useCallback(async () => {
		const [dRes, tRes] = await Promise.all([
			authFetch("/api/crm/deals?limit=50", { cache: "no-store" }),
			authFetch("/api/crm/tickets?limit=50", { cache: "no-store" }),
		]);
		if (!dRes.ok && !tRes.ok) throw new Error("crm");
		if (dRes.ok) {
			const d = (await dRes.json()) as { items?: CrmDeal[] };
			setDeals((d.items ?? []).filter((deal) => deal.stage !== "won" && deal.stage !== "lost"));
		}
		if (tRes.ok) {
			const t = (await tRes.json()) as { items?: CrmTicket[] };
			setTickets((t.items ?? []).filter((tk) => tk.status === "open" || tk.status === "pending"));
		}
	}, []);

	useEffect(() => {
		loadDefault()
			.catch(() => setFailed(true))
			.finally(() => setLoading(false));
	}, [loadDefault]);

	useEffect(() => {
		const query = q.trim();
		if (query.length < 2) {
			seq.current += 1;
			setSearch(null);
			return;
		}
		const mine = ++seq.current;
		const timer = setTimeout(() => {
			void authFetch(`/api/crm/search?q=${encodeURIComponent(query)}`, { cache: "no-store" })
				.then(async (res) => {
					if (seq.current !== mine) return;
					setSearch(res.ok ? flattenCrmSearch((await res.json()) as CrmSearchResults) : []);
				})
				.catch(() => {
					if (seq.current === mine) setSearch([]);
				});
		}, 300);
		return () => clearTimeout(timer);
	}, [q]);

	const myTickets = me ? tickets.filter((t) => t.assigneeId === me.id) : [];
	const shownTickets = (myTickets.length > 0 ? myTickets : tickets).slice(0, 5);
	const money = (deal: CrmDeal) =>
		typeof deal.valueMinor === "number" && deal.valueMinor > 0
			? new Intl.NumberFormat(locale, { style: "currency", currency: deal.currency || "CZK", maximumFractionDigits: 0 }).format(deal.valueMinor / 100)
			: "";

	return (
		<div className="space-y-3 p-3 text-xs">
			<Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={isCs ? "Hledat firmy, kontakty, obchody…" : "Search companies, contacts, deals…"} />
			{failed ? <p className="text-fg-muted">{isCs ? "CRM se nepodařilo načíst." : "Could not load CRM."}</p> : null}
			{search !== null ? (
				<div>
					<SectionTitle>{isCs ? "Výsledky" : "Results"}</SectionTitle>
					{search.length === 0 ? (
						<p className="text-fg-muted">{isCs ? "Nic nenalezeno." : "No matches."}</p>
					) : (
						<div className="space-y-1.5">
							{search.slice(0, 12).map((r) => (
								<div key={`${r.type}-${r.id}`} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-2.5 py-1.5">
									<Link href={CRM_ENTITY_HREF[r.type]} className="min-w-0 truncate font-medium text-fg hover:underline">
										{r.label}
										{r.detail ? <span className="ml-1.5 font-normal text-fg-muted">{r.detail}</span> : null}
									</Link>
									<span className="flex shrink-0 items-center gap-1.5">
										<Badge variant="secondary">{r.type}</Badge>
										<button
											type="button"
											title={isCs ? "Přidat aktivitu" : "Add activity"}
											aria-label={`${isCs ? "Přidat aktivitu" : "Add activity"}: ${r.label}`}
											className="rounded-full border border-line px-1.5 leading-4 hover:border-teal-500"
											onClick={() => setActivityFor(r)}
										>
											+
										</button>
									</span>
								</div>
							))}
						</div>
					)}
				</div>
			) : (
				<>
					<div>
						<SectionTitle href="/crm/deals">{isCs ? "Otevřené obchody" : "Open deals"}</SectionTitle>
						{loading ? (
							<p className="text-fg-muted">…</p>
						) : deals.length === 0 ? (
							<p className="text-fg-muted">{isCs ? "Žádné otevřené obchody." : "No open deals."}</p>
						) : (
							<div className="space-y-1.5">
								{deals.slice(0, 5).map((d) => (
									<div key={d.id} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-2.5 py-1.5">
										<span className="min-w-0 truncate font-medium text-fg">
											{d.title}
											{money(d) ? <span className="ml-1.5 font-normal text-fg-muted">{money(d)}</span> : null}
										</span>
										<Badge variant="default">{d.stage}</Badge>
									</div>
								))}
							</div>
						)}
					</div>
					<div>
						<SectionTitle href="/crm/tickets">
							{myTickets.length > 0 ? (isCs ? "Moje tickety" : "My tickets") : isCs ? "Otevřené tickety" : "Open tickets"}
						</SectionTitle>
						{loading ? (
							<p className="text-fg-muted">…</p>
						) : shownTickets.length === 0 ? (
							<p className="text-fg-muted">{isCs ? "Žádné otevřené tickety." : "No open tickets."}</p>
						) : (
							<div className="space-y-1.5">
								{shownTickets.map((tk) => (
									<div key={tk.id} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-2.5 py-1.5">
										<span className="min-w-0 truncate font-medium text-fg">{tk.subject}</span>
										<Badge variant="secondary">{tk.priority}</Badge>
									</div>
								))}
							</div>
						)}
					</div>
				</>
			)}
			<div className="border-t border-line pt-3">
				{activityFor === undefined ? (
					<Button size="sm" variant="outline" className="w-full" onClick={() => setActivityFor(null)}>
						+ {isCs ? "Nová aktivita / poznámka" : "New activity / note"}
					</Button>
				) : (
					<>
						<SectionTitle>{isCs ? "Nová aktivita" : "New activity"}</SectionTitle>
						<CrmActivityQuickForm key={activityFor ? `${activityFor.type}-${activityFor.id}` : "blank"} preset={activityFor} onDone={() => setActivityFor(undefined)} />
					</>
				)}
			</div>
		</div>
	);
}

/* -------------------------------------------------------------- Warehouse */

type WarehouseItemRef = { id: string; sku: string; name: string; unit: string; ean?: string | null; totalMilli: number };
type WarehouseRef = { id: string; code: string; name: string; archived?: boolean };
type StockRowRef = {
	warehouseId: string;
	warehouseCode: string;
	warehouseName: string;
	locationLabel: string;
	batch: string;
	expiryDate: string;
	qtyMilli: number;
};

/** Quick receipt / issue for one item; keeper role and up (readers see why not). */
export function WarehouseQuickMove({ presetItem, onDone }: { presetItem?: WarehouseItemRef | null; onDone?: () => void }) {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<WarehouseItemRef[]>([]);
	const [item, setItem] = useState<WarehouseItemRef | null>(presetItem ?? null);
	const [warehouses, setWarehouses] = useState<WarehouseRef[]>([]);
	const [warehouseId, setWarehouseId] = useState("");
	const [access, setAccess] = useState<string | null>(null);
	const [kind, setKind] = useState<"receipt" | "issue">("receipt");
	const [qty, setQty] = useState("1");
	const [reason, setReason] = useState("");
	const [busy, setBusy] = useState(false);
	const seq = useRef(0);

	useEffect(() => {
		void authFetch("/api/warehouse/warehouses", { cache: "no-store" })
			.then(async (res) => {
				if (!res.ok) return;
				const data = (await res.json()) as { warehouses?: WarehouseRef[]; access?: string };
				const active = (data.warehouses ?? []).filter((w) => !w.archived);
				setWarehouses(active);
				setWarehouseId((cur) => cur || active[0]?.id || "");
				setAccess(data.access ?? null);
			})
			.catch(() => undefined);
	}, []);

	useEffect(() => {
		const q = query.trim();
		if (item || q.length < 2) {
			seq.current += 1;
			setResults([]);
			return;
		}
		const mine = ++seq.current;
		const timer = setTimeout(() => {
			void authFetch(`/api/warehouse/items?limit=8&search=${encodeURIComponent(q)}`, { cache: "no-store" })
				.then(async (res) => {
					if (seq.current !== mine) return;
					setResults(res.ok ? (((await res.json()) as { items?: WarehouseItemRef[] }).items ?? []) : []);
				})
				.catch(() => undefined);
		}, 300);
		return () => clearTimeout(timer);
	}, [query, item]);

	if (access === null) {
		return <p className="text-fg-muted">…</p>;
	}
	if (access === "reader") {
		return (
			<p className="text-fg-muted">
				{isCs ? "Pro příjem/výdej potřebujete roli skladníka (keeper)." : "Recording stock changes needs the warehouse keeper role."}
			</p>
		);
	}

	async function submit() {
		if (!item || !warehouseId || !qty.trim()) return;
		setBusy(true);
		try {
			const res = await authFetch("/api/warehouse/movements", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ itemId: item.id, warehouseId, kind, qty: qty.trim(), reason: reason.trim() }),
			});
			if (!res.ok) throw new Error(await errorMessage(res));
			toast.success(kind === "receipt" ? (isCs ? "Příjem uložen" : "Receipt saved") : isCs ? "Výdej uložen" : "Issue saved");
			setReason("");
			onDone?.();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="space-y-2">
			{item ? (
				<div className="flex items-center justify-between gap-2 rounded-lg border border-teal-500/50 bg-canvas px-2.5 py-1.5">
					<span className="min-w-0 truncate font-medium text-fg">
						{item.name} <span className="font-mono text-[10px] text-fg-muted">{item.sku}</span>
					</span>
					<button type="button" className="shrink-0 text-fg-muted hover:text-fg" onClick={() => setItem(null)} aria-label={isCs ? "Změnit položku" : "Change item"}>
						✕
					</button>
				</div>
			) : (
				<>
					<Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={isCs ? "SKU / EAN / název položky…" : "SKU / EAN / item name…"} />
					{results.length > 0 ? (
						<div className="space-y-1">
							{results.map((r) => (
								<button
									key={r.id}
									type="button"
									onClick={() => setItem(r)}
									className="flex w-full items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-left hover:border-teal-500"
								>
									<span className="min-w-0 truncate font-medium text-fg">{r.name}</span>
									<span className="shrink-0 font-mono text-[10px] text-fg-muted">
										{r.sku} · {formatQtyMilli(r.totalMilli)} {r.unit}
									</span>
								</button>
							))}
						</div>
					) : null}
				</>
			)}
			<div className="flex gap-1.5" role="group" aria-label={isCs ? "Typ pohybu" : "Movement kind"}>
				<Button size="sm" variant={kind === "receipt" ? "default" : "outline"} className="flex-1" onClick={() => setKind("receipt")}>
					{isCs ? "Příjem" : "Receipt"}
				</Button>
				<Button size="sm" variant={kind === "issue" ? "default" : "outline"} className="flex-1" onClick={() => setKind("issue")}>
					{isCs ? "Výdej" : "Issue"}
				</Button>
			</div>
			<div className="flex gap-1.5">
				<Input
					value={qty}
					onChange={(e) => setQty(e.target.value)}
					inputMode="decimal"
					aria-label={isCs ? "Množství" : "Quantity"}
					placeholder={item ? `${isCs ? "Množství" : "Qty"} (${item.unit})` : isCs ? "Množství" : "Qty"}
				/>
				<Select aria-label={isCs ? "Sklad" : "Warehouse"} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
					{warehouses.map((w) => (
						<option key={w.id} value={w.id}>
							{w.code} · {w.name}
						</option>
					))}
				</Select>
			</div>
			<Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={isCs ? "Důvod (volitelné)…" : "Reason (optional)…"} />
			<Button size="sm" className="w-full" onClick={() => void submit()} disabled={busy || !item || !warehouseId || !qty.trim()}>
				{kind === "receipt" ? (isCs ? "Uložit příjem" : "Save receipt") : isCs ? "Uložit výdej" : "Save issue"}
			</Button>
		</div>
	);
}

type StockAlertRef = { kind: string; sku: string; name: string };

export function WarehouseMiniView() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [code, setCode] = useState("");
	const [items, setItems] = useState<WarehouseItemRef[]>([]);
	const [alerts, setAlerts] = useState<StockAlertRef[]>([]);
	const [found, setFound] = useState<{ item: WarehouseItemRef; stock: StockRowRef[] } | null>(null);
	const [lookupMiss, setLookupMiss] = useState(false);
	const [showMove, setShowMove] = useState(false);
	const [scanning, setScanning] = useState(false);
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const seq = useRef(0);

	const load = useCallback(async (search: string) => {
		const mine = ++seq.current;
		const qs = search.trim() ? `&search=${encodeURIComponent(search.trim())}` : "";
		const [itRes, alRes] = await Promise.all([
			authFetch(`/api/warehouse/items?limit=15${qs}`, { cache: "no-store" }),
			authFetch("/api/warehouse/alerts", { cache: "no-store" }),
		]);
		if (seq.current !== mine) return;
		if (itRes.ok) setItems(((await itRes.json()) as { items?: WarehouseItemRef[] }).items ?? []);
		if (alRes.ok) setAlerts(((await alRes.json()) as { alerts?: StockAlertRef[] }).alerts ?? []);
	}, []);

	useEffect(() => {
		const timer = setTimeout(() => void load(code), code ? 300 : 0);
		return () => clearTimeout(timer);
	}, [code, load]);

	const stopScan = useCallback(() => {
		streamRef.current?.getTracks().forEach((track) => track.stop());
		streamRef.current = null;
		setScanning(false);
	}, []);

	useEffect(() => stopScan, [stopScan]);

	/** Exact SKU/EAN/barcode lookup — Enter (hardware scanner wedge) or camera scan. */
	const lookup = useCallback(
		async (raw: string) => {
			const cleaned = raw.trim();
			if (!cleaned) return;
			setLookupMiss(false);
			const res = await authFetch(`/api/warehouse/lookup?code=${encodeURIComponent(cleaned)}`, { cache: "no-store" }).catch(() => null);
			if (res?.ok) {
				setFound((await res.json()) as { item: WarehouseItemRef; stock: StockRowRef[] });
				setShowMove(false);
			} else {
				setFound(null);
				setLookupMiss(true);
			}
		},
		[],
	);

	async function startScan() {
		const Detector = (window as unknown as { BarcodeDetector?: new (opts?: object) => { detect: (src: CanvasImageSource) => Promise<{ rawValue?: string }[]> } }).BarcodeDetector;
		if (!Detector || !navigator.mediaDevices?.getUserMedia) {
			toast.error(isCs ? "Kamera/skener není v tomto prohlížeči dostupný — zadejte kód ručně." : "Camera scanning is not available in this browser — type the code instead.");
			return;
		}
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
			streamRef.current = stream;
			setScanning(true);
			// The <video> mounts with `scanning`; attach on the next frame.
			requestAnimationFrame(() => {
				if (videoRef.current) {
					videoRef.current.srcObject = stream;
					void videoRef.current.play().catch(() => undefined);
				}
			});
			const detector = new Detector({ formats: ["ean_13", "ean_8", "code_128", "code_39", "qr_code"] });
			const tick = async () => {
				if (!streamRef.current || !videoRef.current) return;
				try {
					const codes = await detector.detect(videoRef.current);
					const value = codes.find((c) => c.rawValue)?.rawValue;
					if (value) {
						stopScan();
						setCode(value);
						void lookup(value);
						return;
					}
				} catch {
					// frame not ready yet
				}
				if (streamRef.current) setTimeout(() => void tick(), 250);
			};
			setTimeout(() => void tick(), 400);
		} catch {
			stopScan();
			toast.error(isCs ? "Kameru se nepodařilo spustit." : "Could not start the camera.");
		}
	}

	return (
		<div className="space-y-3 p-3 text-xs">
			<div className="flex gap-1.5">
				<Input
					value={code}
					onChange={(e) => setCode(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") void lookup(code);
					}}
					placeholder={isCs ? "SKU / EAN / název… (Enter = přesný kód)" : "SKU / EAN / name… (Enter = exact code)"}
				/>
				<Button size="sm" variant="outline" onClick={() => (scanning ? stopScan() : void startScan())} aria-pressed={scanning}>
					{scanning ? (isCs ? "Stop" : "Stop") : isCs ? "Sken" : "Scan"}
				</Button>
			</div>
			{scanning ? <video ref={videoRef} className="aspect-video w-full rounded-xl border border-line object-cover" muted playsInline /> : null}
			{lookupMiss ? <p className="text-fg-muted">{isCs ? "Žádná položka s tímto kódem." : "No item with that code."}</p> : null}
			{found ? (
				<div className="space-y-2 rounded-xl border border-teal-500/50 bg-canvas p-2.5">
					<div className="flex items-start justify-between gap-2">
						<div className="min-w-0">
							<div className="truncate font-semibold text-fg">{found.item.name}</div>
							<div className="font-mono text-[10px] text-fg-muted">
								{found.item.sku}
								{found.item.ean ? ` · EAN ${found.item.ean}` : ""}
							</div>
						</div>
						<span className="shrink-0 font-semibold text-fg">
							{formatQtyMilli(found.item.totalMilli)} {found.item.unit}
						</span>
					</div>
					{found.stock.length === 0 ? (
						<p className="text-fg-muted">{isCs ? "Není skladem v žádném skladu." : "Not in stock anywhere."}</p>
					) : (
						found.stock.map((row, i) => (
							<div key={`${row.warehouseId}-${row.locationLabel}-${row.batch}-${i}`} className="flex items-center justify-between gap-2 text-fg-secondary">
								<span className="min-w-0 truncate">
									{row.warehouseCode}
									{row.locationLabel ? ` · ${row.locationLabel}` : ""}
									{row.batch ? ` · ${row.batch}` : ""}
									{row.expiryDate ? ` · ${row.expiryDate}` : ""}
								</span>
								<span className="shrink-0 font-medium text-fg">
									{formatQtyMilli(row.qtyMilli)} {found.item.unit}
								</span>
							</div>
						))
					)}
					{showMove ? (
						<WarehouseQuickMove
							key={found.item.id}
							presetItem={found.item}
							onDone={() => {
								void lookup(found.item.sku);
								void load(code);
							}}
						/>
					) : (
						<Button size="sm" variant="outline" className="w-full" onClick={() => setShowMove(true)}>
							+ {isCs ? "Rychlý příjem / výdej" : "Quick receipt / issue"}
						</Button>
					)}
				</div>
			) : null}
			{alerts.length > 0 ? (
				<div className="rounded-xl border border-amber-300/60 bg-amber-50/60 p-2 dark:border-amber-700/40 dark:bg-amber-950/30">
					<div className="font-semibold text-amber-800 dark:text-amber-300">
						{alerts.length} {isCs ? "skladových alertů" : "stock alerts"}
					</div>
					{alerts.slice(0, 3).map((a, i) => (
						<div key={`${a.sku}-${i}`} className="truncate text-fg-secondary">
							{a.sku} · {a.name} ({a.kind})
						</div>
					))}
				</div>
			) : null}
			<div className="space-y-1.5">
				{items.slice(0, 8).map((item) => (
					<button
						key={item.id}
						type="button"
						onClick={() => void lookup(item.sku)}
						className="flex w-full items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-left hover:border-teal-500"
					>
						<span className="min-w-0">
							<span className="block truncate font-medium text-fg">{item.name}</span>
							<span className="block font-mono text-[10px] text-fg-muted">{item.sku}</span>
						</span>
						<span className="shrink-0 font-semibold text-fg">
							{formatQtyMilli(item.totalMilli)} {item.unit}
						</span>
					</button>
				))}
			</div>
		</div>
	);
}

/* ------------------------------------------------------------- Dashboards */

type DashboardSummaryRef = { id: string; name: string; scope: string; widgetCount: number };
type WidgetRef = { id: string; dashboardId: string; kind: string; title: string };
type WidgetDataRef = {
	widgetId: string;
	stats: { key: string; value: number; unit?: "count" | "bytes" | "usd_micros" | "tokens" }[];
	unavailable?: string | null;
};
type DashboardDetailRef = { dashboard: DashboardSummaryRef; widgets: WidgetRef[]; data: WidgetDataRef[] };

function formatKpi(value: number, unit: WidgetDataRef["stats"][number]["unit"], locale: string): string {
	if (unit === "bytes") {
		const units = ["B", "KB", "MB", "GB", "TB"];
		let amount = value;
		let index = 0;
		while (amount >= 1024 && index < units.length - 1) {
			amount /= 1024;
			index += 1;
		}
		return `${new Intl.NumberFormat(locale, { maximumFractionDigits: index ? 1 : 0 }).format(amount)} ${units[index]}`;
	}
	if (unit === "usd_micros") {
		return new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(value / 1_000_000);
	}
	return new Intl.NumberFormat(locale).format(value);
}

export function DashboardsMiniView({
	pinnedKpiWidgetIds,
	onTogglePinnedKpi,
}: {
	/** "dashboardId:widgetId" entries pinned to the rail (synced side-panel prefs). */
	pinnedKpiWidgetIds: readonly string[];
	onTogglePinnedKpi: (pinId: string) => void;
}) {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [dashboards, setDashboards] = useState<DashboardSummaryRef[]>([]);
	const [details, setDetails] = useState<Record<string, DashboardDetailRef>>({});
	const [expanded, setExpanded] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState(false);

	const loadDetail = useCallback(async (dashboardId: string) => {
		const res = await authFetch(`/api/dashboards/${encodeURIComponent(dashboardId)}`, { cache: "no-store" }).catch(() => null);
		if (!res?.ok) return null;
		const detail = (await res.json()) as DashboardDetailRef;
		setDetails((cur) => ({ ...cur, [dashboardId]: detail }));
		return detail;
	}, []);

	useEffect(() => {
		authFetch("/api/dashboards", { cache: "no-store" })
			.then(async (res) => {
				if (!res.ok) throw new Error("dashboards");
				setDashboards(((await res.json()) as { dashboards?: DashboardSummaryRef[] }).dashboards ?? []);
			})
			.catch(() => setFailed(true))
			.finally(() => setLoading(false));
	}, []);

	// Pinned KPIs need the detail (widget data) of each dashboard they live on.
	const pinnedDashboardIds = [...new Set(pinnedKpiWidgetIds.map((pin) => pin.split(":")[0]).filter(Boolean))] as string[];
	const pinnedKey = pinnedDashboardIds.join(",");
	useEffect(() => {
		for (const id of pinnedKey ? pinnedKey.split(",") : []) {
			if (!details[id]) void loadDetail(id);
		}
		// details intentionally omitted: loadDetail fills it, re-running would loop.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [pinnedKey, loadDetail]);

	const pinned = pinnedKpiWidgetIds
		.map((pin) => {
			const [dashboardId, widgetId] = pin.split(":");
			const detail = dashboardId ? details[dashboardId] : undefined;
			const widget = detail?.widgets.find((w) => w.id === widgetId);
			const data = detail?.data.find((d) => d.widgetId === widgetId);
			return { pin, dashboardId: dashboardId ?? "", widget, data, dashboardName: detail?.dashboard.name };
		})
		.filter((entry) => entry.dashboardId);

	return (
		<div className="space-y-3 p-3 text-xs">
			<div>
				<SectionTitle>{isCs ? "Připnutá KPI" : "Pinned KPIs"}</SectionTitle>
				{pinned.length === 0 ? (
					<p className="text-fg-muted">
						{isCs
							? "Zatím nic připnutého — rozbalte dashboard níže a připněte widget 📌."
							: "Nothing pinned yet — expand a dashboard below and pin a widget 📌."}
					</p>
				) : (
					<div className="space-y-1.5">
						{pinned.map(({ pin, dashboardId, widget, data, dashboardName }) => (
							<div key={pin} className="rounded-xl border border-indigo-300/60 bg-canvas px-3 py-2 dark:border-indigo-700/40">
								<div className="flex items-start justify-between gap-2">
									<Link href={`/dashboards/${dashboardId}`} className="min-w-0 truncate font-medium text-fg hover:underline">
										{widget?.title || dashboardName || "…"}
										{dashboardName && widget?.title ? <span className="ml-1.5 font-normal text-fg-muted">{dashboardName}</span> : null}
									</Link>
									<button
										type="button"
										onClick={() => onTogglePinnedKpi(pin)}
										title={isCs ? "Odepnout" : "Unpin"}
										aria-label={`${isCs ? "Odepnout" : "Unpin"}: ${widget?.title ?? pin}`}
										className="shrink-0 text-fg-muted hover:text-fg"
									>
										📌
									</button>
								</div>
								{!widget ? (
									<p className="mt-1 text-fg-muted">…</p>
								) : data?.unavailable ? (
									<p className="mt-1 text-fg-muted">{dashboardsText(locale, `dashboards.unavailable.${data.unavailable}` as DashboardsStringKey)}</p>
								) : data && data.stats.length > 0 ? (
									<dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
										{data.stats.slice(0, 4).map((stat) => (
											<div key={stat.key}>
												<dt className="text-[10px] text-fg-muted">{dashboardsText(locale, `dashboards.stat.${stat.key}` as DashboardsStringKey)}</dt>
												<dd className="text-base font-semibold text-fg">{formatKpi(stat.value, stat.unit, locale)}</dd>
											</div>
										))}
									</dl>
								) : (
									<p className="mt-1 text-fg-muted">{isCs ? "Bez číselných dat." : "No numeric data."}</p>
								)}
							</div>
						))}
					</div>
				)}
			</div>
			<div>
				<SectionTitle href="/dashboards">{isCs ? "Vaše dashboardy" : "Your Dashboards"}</SectionTitle>
				{loading ? (
					<p className="text-fg-muted">…</p>
				) : failed ? (
					<p className="text-fg-muted">{isCs ? "Dashboardy se nepodařilo načíst." : "Could not load dashboards."}</p>
				) : dashboards.length === 0 ? (
					<p className="text-fg-muted">{isCs ? "Zatím žádné dashboardy." : "No dashboards yet."}</p>
				) : (
					<div className="space-y-1.5">
						{dashboards.slice(0, 8).map((db) => {
							const detail = details[db.id];
							const isOpen = expanded === db.id;
							return (
								<div key={db.id} className="rounded-xl border border-line bg-canvas px-3 py-2">
									<div className="flex items-center justify-between gap-2">
										<Link href={`/dashboards/${db.id}`} className="min-w-0 truncate font-medium text-fg hover:underline">
											{db.name}
										</Link>
										<button
											type="button"
											aria-expanded={isOpen}
											onClick={() => {
												setExpanded(isOpen ? null : db.id);
												if (!isOpen && !detail) void loadDetail(db.id);
											}}
											className="shrink-0 rounded-full border border-line px-2 py-0.5 text-[10px] hover:border-indigo-500"
										>
											{isOpen ? (isCs ? "Skrýt" : "Hide") : isCs ? "Widgety" : "Widgets"}
										</button>
									</div>
									<div className="text-[11px] text-fg-muted">
										{db.scope} · {db.widgetCount} widgets
									</div>
									{isOpen ? (
										detail ? (
											detail.widgets.length === 0 ? (
												<p className="mt-1.5 text-fg-muted">{isCs ? "Žádné widgety." : "No widgets."}</p>
											) : (
												<div className="mt-1.5 space-y-1 border-t border-line pt-1.5">
													{detail.widgets.map((widget) => {
														const pin = `${db.id}:${widget.id}`;
														const isPinned = pinnedKpiWidgetIds.includes(pin);
														return (
															<div key={widget.id} className="flex items-center justify-between gap-2">
																<span className="min-w-0 truncate text-fg">
																	{widget.title || widget.kind} <span className="text-fg-muted">({widget.kind})</span>
																</span>
																<button
																	type="button"
																	aria-pressed={isPinned}
																	onClick={() => onTogglePinnedKpi(pin)}
																	className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] ${isPinned ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40" : "border-line hover:border-indigo-500"}`}
																>
																	📌 {isPinned ? (isCs ? "Připnuto" : "Pinned") : isCs ? "Připnout" : "Pin"}
																</button>
															</div>
														);
													})}
												</div>
											)
										) : (
											<p className="mt-1.5 text-fg-muted">…</p>
										)
									) : null}
								</div>
							);
						})}
					</div>
				)}
			</div>
		</div>
	);
}

/* ----------------------------------------------------------- Notifications */

type ApprovalRef = { id: string; flowName: string; title: string; details: string; expiresAt: number };
type NoticeRef = { id: string; source: string; title: string; detail?: string; href: string; urgent?: boolean };

export function NotificationsMiniView({ enabledAppIds }: { enabledAppIds: ReadonlySet<string> }) {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [approvals, setApprovals] = useState<ApprovalRef[]>([]);
	const [items, setItems] = useState<NoticeRef[]>([]);
	const [loading, setLoading] = useState(true);
	const [deciding, setDeciding] = useState<string | null>(null);
	const enabledKey = [...enabledAppIds].sort().join(",");

	const load = useCallback(async () => {
		const enabled = new Set(enabledKey ? enabledKey.split(",") : []);
		const get = async <T,>(url: string): Promise<T | null> => {
			const res = await authFetch(url, { cache: "no-store" }).catch(() => null);
			return res?.ok ? ((await res.json().catch(() => null)) as T | null) : null;
		};
		const now = Date.now();
		const local = new Date(now);
		const today = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, "0")}-${String(local.getDate()).padStart(2, "0")}`;
		const [appr, wh, crm, crmActs, acc, tasks, cal] = await Promise.all([
			enabled.has("app-automate") ? get<{ approvals?: ApprovalRef[] }>("/api/workspace/automate/approvals") : null,
			enabled.has("app-warehouse") ? get<{ alerts?: StockAlertRef[] }>("/api/warehouse/alerts") : null,
			enabled.has("app-crm") ? get<{ dueTickets?: CrmTicket[] }>("/api/crm/overview") : null,
			enabled.has("app-crm")
				? get<{ items?: { id: string; title: string; dueAt: number | null; doneAt: number | null }[] }>("/api/crm/activities?limit=50")
				: null,
			enabled.has("app-accounting")
				? get<{ overview?: { overdueCount: number; dueSoonCount: number; currency: string } }>("/api/accounting/overview")
				: null,
			enabled.has("app-tasks")
				? get<{ tasks?: { id: string; title: string; dueDate: string | null; completed: boolean }[] }>("/api/workspace/tasks")
				: null,
			enabled.has("app-calendar")
				? get<{ events?: { id: string; title: string; startsAt: string }[] }>("/api/workspace/mini-calendar")
				: null,
		]);
		setApprovals(appr?.approvals ?? []);
		const next: NoticeRef[] = [];
		for (const a of (wh?.alerts ?? []).slice(0, 5)) {
			next.push({ id: `wh-${a.sku}-${a.kind}`, source: "Warehouse", title: `${a.sku} · ${a.name}`, detail: a.kind, href: "/warehouse", urgent: a.kind === "expired" || a.kind === "low_stock" });
		}
		for (const tk of (crm?.dueTickets ?? []).slice(0, 5)) {
			next.push({
				id: `crm-ticket-${tk.id}`,
				source: "CRM",
				title: tk.subject,
				detail: tk.dueAt ? new Date(tk.dueAt).toLocaleDateString(locale) : tk.priority,
				href: "/crm/tickets",
				urgent: !!tk.dueAt && tk.dueAt < now,
			});
		}
		for (const act of (crmActs?.items ?? []).filter((a) => a.dueAt && !a.doneAt && a.dueAt <= now + 7 * 86_400_000).slice(0, 5)) {
			next.push({
				id: `crm-activity-${act.id}`,
				source: "CRM",
				title: act.title,
				detail: act.dueAt ? new Date(act.dueAt).toLocaleDateString(locale) : undefined,
				href: "/crm",
				urgent: !!act.dueAt && act.dueAt < now,
			});
		}
		if (acc?.overview && (acc.overview.overdueCount > 0 || acc.overview.dueSoonCount > 0)) {
			next.push({
				id: "accounting-due",
				source: "Accounting",
				title: isCs
					? `${acc.overview.overdueCount} po splatnosti, ${acc.overview.dueSoonCount} brzy splatných faktur`
					: `${acc.overview.overdueCount} overdue, ${acc.overview.dueSoonCount} due-soon invoices`,
				href: "/accounting",
				urgent: acc.overview.overdueCount > 0,
			});
		}
		for (const task of (tasks?.tasks ?? []).filter((t) => !t.completed && t.dueDate && t.dueDate <= today).slice(0, 5)) {
			next.push({
				id: `task-${task.id}`,
				source: "Tasks",
				title: task.title,
				detail: task.dueDate ?? undefined,
				href: "/tasks",
				urgent: !!task.dueDate && task.dueDate < today,
			});
		}
		for (const ev of (cal?.events ?? []).filter((e) => Date.parse(e.startsAt) >= now - 3_600_000 && Date.parse(e.startsAt) <= now + 86_400_000).slice(0, 3)) {
			next.push({
				id: `cal-${ev.id}`,
				source: "Calendar",
				title: ev.title,
				detail: new Date(ev.startsAt).toLocaleString(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }),
				href: "/calendar",
			});
		}
		next.sort((a, b) => Number(b.urgent ?? false) - Number(a.urgent ?? false));
		setItems(next);
		setLoading(false);
	}, [enabledKey, isCs, locale]);

	useEffect(() => {
		void load();
	}, [load]);

	async function decide(approval: ApprovalRef, decision: "approved" | "rejected") {
		setDeciding(approval.id);
		try {
			const res = await authFetch("/api/workspace/automate/approvals", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ approvalId: approval.id, decision }),
			});
			if (!res.ok) throw new Error(await errorMessage(res));
			toast.success(decision === "approved" ? (isCs ? "Schváleno" : "Approved") : isCs ? "Zamítnuto" : "Rejected");
			await load();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		} finally {
			setDeciding(null);
		}
	}

	return (
		<div className="space-y-3 p-3 text-xs">
			<SectionTitle>{isCs ? "Centrum notifikací" : "Notifications Center"}</SectionTitle>
			{loading ? <p className="text-fg-muted">…</p> : null}
			{approvals.length > 0 ? (
				<div>
					<SectionTitle href="/automate">{isCs ? "Čeká na schválení" : "Awaiting approval"}</SectionTitle>
					<div className="space-y-1.5">
						{approvals.map((approval) => (
							<div key={approval.id} className="rounded-xl border border-amber-300/60 bg-amber-50/60 px-3 py-2 dark:border-amber-700/40 dark:bg-amber-950/30">
								<Badge variant="secondary">Automate · {approval.flowName}</Badge>
								<div className="mt-1 font-medium text-fg">{approval.title}</div>
								{approval.details ? <p className="mt-0.5 line-clamp-3 text-fg-secondary">{approval.details}</p> : null}
								<div className="mt-2 flex gap-1.5">
									<Button size="sm" className="flex-1" disabled={deciding === approval.id} onClick={() => void decide(approval, "approved")}>
										{isCs ? "Schválit" : "Approve"}
									</Button>
									<Button size="sm" variant="outline" className="flex-1" disabled={deciding === approval.id} onClick={() => void decide(approval, "rejected")}>
										{isCs ? "Zamítnout" : "Reject"}
									</Button>
								</div>
							</div>
						))}
					</div>
				</div>
			) : null}
			{!loading && approvals.length === 0 && items.length === 0 ? (
				<p className="text-fg-muted">{isCs ? "Žádná nová upozornění." : "All caught up — no active notifications."}</p>
			) : (
				<div className="space-y-1.5">
					{items.map((n) => (
						<Link key={n.id} href={n.href} className="block rounded-xl border border-line bg-canvas px-3 py-2 hover:border-teal-500">
							<Badge variant={n.urgent ? "warning" : "secondary"}>{n.source}</Badge>
							<div className="mt-1 truncate font-medium text-fg">{n.title}</div>
							{n.detail ? <div className="text-[11px] text-fg-muted">{n.detail}</div> : null}
						</Link>
					))}
				</div>
			)}
		</div>
	);
}

/* ------------------------------------------------------------ Quick Actions */

export function QuickActionsMiniView({ enabledAppIds }: { enabledAppIds: ReadonlySet<string> }) {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [taskTitle, setTaskTitle] = useState("");
	const [noteTitle, setNoteTitle] = useState("");
	const [busy, setBusy] = useState(false);

	async function create(url: string, payload: unknown, done: () => void, success: string) {
		setBusy(true);
		try {
			const res = await authFetch(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});
			if (!res.ok) throw new Error(await errorMessage(res));
			done();
			toast.success(success);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="space-y-4 p-3 text-xs">
			<SectionTitle>{isCs ? "Rychlé akce" : "Quick Actions"}</SectionTitle>
			{enabledAppIds.has("app-tasks") ? (
				<div className="space-y-1.5">
					<div className="font-medium text-fg">{isCs ? "Nový úkol" : "New Task"}</div>
					<div className="flex gap-1.5">
						<Input
							value={taskTitle}
							onChange={(e) => setTaskTitle(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && taskTitle.trim()) void create("/api/workspace/tasks", { title: taskTitle.trim() }, () => setTaskTitle(""), isCs ? "Úkol vytvořen" : "Task created");
							}}
							placeholder={isCs ? "Název úkolu…" : "Task title…"}
						/>
						<Button
							size="sm"
							onClick={() => void create("/api/workspace/tasks", { title: taskTitle.trim() }, () => setTaskTitle(""), isCs ? "Úkol vytvořen" : "Task created")}
							disabled={busy || !taskTitle.trim()}
						>
							+
						</Button>
					</div>
				</div>
			) : null}
			{enabledAppIds.has("app-keep") ? (
				<div className="space-y-1.5">
					<div className="font-medium text-fg">{isCs ? "Rychlá poznámka" : "Quick Note"}</div>
					<div className="flex gap-1.5">
						<Input
							value={noteTitle}
							onChange={(e) => setNoteTitle(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && noteTitle.trim())
									void create("/api/workspace/keep", { title: noteTitle.trim(), content: "" }, () => setNoteTitle(""), isCs ? "Poznámka uložena" : "Note saved");
							}}
							placeholder={isCs ? "Poznámka…" : "Note title…"}
						/>
						<Button
							size="sm"
							onClick={() => void create("/api/workspace/keep", { title: noteTitle.trim(), content: "" }, () => setNoteTitle(""), isCs ? "Poznámka uložena" : "Note saved")}
							disabled={busy || !noteTitle.trim()}
						>
							+
						</Button>
					</div>
				</div>
			) : null}
			{enabledAppIds.has("app-crm") ? (
				<div className="space-y-1.5 border-t border-line pt-3">
					<div className="font-medium text-fg">{isCs ? "CRM aktivita" : "CRM activity"}</div>
					<CrmActivityQuickForm />
				</div>
			) : null}
			{enabledAppIds.has("app-warehouse") ? (
				<div className="space-y-1.5 border-t border-line pt-3">
					<div className="font-medium text-fg">{isCs ? "Skladový pohyb" : "Warehouse movement"}</div>
					<WarehouseQuickMove />
				</div>
			) : null}
			{enabledAppIds.has("app-dashboards") ? (
				<div className="flex flex-wrap gap-1.5 border-t border-line pt-3">
					<Link href="/dashboards" className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-muted">
						+ Dashboard
					</Link>
				</div>
			) : null}
		</div>
	);
}
