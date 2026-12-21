"use client";

/*
 * OpenAccounting: overview (receivables/payables/cashflow/VAT), issued and
 * received invoices, income & expenses, partners, and (admins) the plugin
 * settings. Sections follow the admin-configured scope; payroll/inventory
 * are not implemented yet and never appear.
 */

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { InvoiceDetail } from "@/components/accounting/invoice-detail";
import { InvoiceEditor } from "@/components/accounting/invoice-editor";
import { AccountingSettingsForm } from "@/components/accounting/settings-form";
import {
	apiJson,
	buttonClass,
	downloadExport,
	inputClass,
	labelClass,
	primaryClass,
	type AccountingSettings,
	type InvoiceListItem,
	type PartnerOption,
} from "@/components/accounting/shared";
import { Select, confirmDialog } from "@/design-system";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import {
	EMPTY_PARTNER,
	formatMinor,
	parseMoneyToMinor,
	parseVatRateToBps,
	todayString,
	type AccountingOverview,
	type AccountingTransaction,
	type Invoice,
	type InvoiceDirection,
	type PartnerSnapshot,
} from "@/lib/accounting/core";
import { accountingText, type AccountingStringKey } from "@/lib/accounting/i18n";

type Tab = "overview" | "issued" | "received" | "transactions" | "partners" | "settings";

export default function AccountingPage() {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: AccountingStringKey, vars?: Record<string, string | number>) => accountingText(locale, key, vars),
		[locale],
	);
	const [tab, setTab] = useState<Tab>("overview");
	const [settings, setSettings] = useState<AccountingSettings | null>(null);
	const [isAdmin, setIsAdmin] = useState(false);
	const [overview, setOverview] = useState<AccountingOverview | null>(null);
	const [invoices, setInvoices] = useState<InvoiceListItem[]>([]);
	const [transactions, setTransactions] = useState<AccountingTransaction[]>([]);
	const [partners, setPartners] = useState<PartnerOption[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [search, setSearch] = useState("");
	const [statusFilter, setStatusFilter] = useState("");
	const [editor, setEditor] = useState<{ direction: InvoiceDirection; initial: Invoice | null } | null>(null);
	const [detailId, setDetailId] = useState<string | null>(null);

	const reload = useCallback(async () => {
		try {
			const settingsData = await apiJson<{ settings: AccountingSettings; isAdmin: boolean }>("/api/accounting/settings");
			setSettings(settingsData.settings);
			setIsAdmin(settingsData.isAdmin);
			const scope = settingsData.settings.scope;
			const [overviewData, invoiceData, txData, partnerData] = await Promise.all([
				apiJson<{ overview: AccountingOverview }>("/api/accounting/overview"),
				apiJson<{ invoices: InvoiceListItem[] }>("/api/accounting/invoices"),
				scope.expenses
					? apiJson<{ transactions: AccountingTransaction[] }>("/api/accounting/transactions")
					: Promise.resolve({ transactions: [] as AccountingTransaction[] }),
				apiJson<{ partners: PartnerOption[] }>("/api/accounting/partners"),
			]);
			setOverview(overviewData.overview);
			setInvoices(invoiceData.invoices);
			setTransactions(txData.transactions);
			setPartners(partnerData.partners);
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("accounting.loadFailed"));
		}
	}, [t]);

	useEffect(() => {
		void reload();
	}, [reload]);

	const money = (minor: number) => formatMinor(minor, settings?.currency ?? "CZK", locale);
	const scope = settings?.scope;
	const tabs: { id: Tab; label: AccountingStringKey }[] = [
		{ id: "overview", label: "accounting.tab.overview" },
		...(scope?.issuedInvoices ? [{ id: "issued" as Tab, label: "accounting.tab.issued" as AccountingStringKey }] : []),
		...(scope?.receivedInvoices ? [{ id: "received" as Tab, label: "accounting.tab.received" as AccountingStringKey }] : []),
		...(scope?.expenses ? [{ id: "transactions" as Tab, label: "accounting.tab.transactions" as AccountingStringKey }] : []),
		{ id: "partners", label: "accounting.tab.partners" },
		...(isAdmin ? [{ id: "settings" as Tab, label: "accounting.tab.settings" as AccountingStringKey }] : []),
	];

	const invoiceList = (direction: InvoiceDirection) => {
		const rows = invoices
			.filter((invoice) => invoice.direction === direction)
			.filter((invoice) => !statusFilter || invoice.effectiveStatus === statusFilter)
			.filter(
				(invoice) =>
					!search.trim() ||
					invoice.number.toLowerCase().includes(search.trim().toLowerCase()) ||
					invoice.partner.name.toLowerCase().includes(search.trim().toLowerCase()) ||
					invoice.partner.ico.includes(search.trim()),
			);
		return (
			<div className="space-y-3">
				<div className="flex flex-wrap items-center gap-2">
					<input
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						placeholder={t("accounting.search")}
						className={`${inputClass} min-w-52 flex-1`}
					/>
					<Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
						<option value="">{t("accounting.status.all")}</option>
						{(["draft", "issued", "overdue", "partially_paid", "paid", "cancelled"] as const).map((status) => (
							<option key={status} value={status}>{t(`accounting.status.${status}`)}</option>
						))}
					</Select>
					<button
						type="button"
						className={buttonClass}
						onClick={() =>
							void downloadExport(`/api/accounting/export?kind=invoices&direction=${direction}`, `openaccounting-${direction}.csv`)
								.catch((err) => toast.error(err instanceof Error ? err.message : t("accounting.saveFailed")))
						}
					>
						{t("accounting.exportCsv")}
					</button>
					<button type="button" className={primaryClass} onClick={() => setEditor({ direction, initial: null })}>
						{direction === "issued" ? t("accounting.newInvoice") : t("accounting.newReceived")}
					</button>
				</div>
				{rows.length === 0 ? (
					<p className="text-sm text-fg-muted">{t("accounting.emptyInvoices")}</p>
				) : (
					<div className="overflow-x-auto rounded-2xl border border-line bg-surface">
						<table className="w-full min-w-[640px] text-sm">
							<thead>
								<tr className="border-b border-line text-left text-xs text-fg-muted">
									<th className="px-4 py-2 font-medium">{t("accounting.col.number")}</th>
									<th className="px-4 py-2 font-medium">{t("accounting.col.partner")}</th>
									<th className="px-4 py-2 font-medium">{t("accounting.col.dueDate")}</th>
									<th className="px-4 py-2 text-right font-medium">{t("accounting.col.total")}</th>
									<th className="px-4 py-2 text-right font-medium">{t("accounting.col.outstanding")}</th>
									<th className="px-4 py-2 font-medium">{t("accounting.status.all")}</th>
								</tr>
							</thead>
							<tbody>
								{rows.map((invoice) => (
									<tr
										key={invoice.id}
										className="cursor-pointer border-b border-line last:border-0 hover:bg-surface-muted"
										onClick={() => setDetailId(invoice.id)}
									>
										<td className="px-4 py-2 font-medium">{invoice.number || "—"}</td>
										<td className="px-4 py-2">{invoice.partner.name}</td>
										<td className="px-4 py-2">{invoice.dueDate}</td>
										<td className="px-4 py-2 text-right">{money(invoice.totalMinor)}</td>
										<td className="px-4 py-2 text-right">{money(invoice.outstandingMinor)}</td>
										<td className="px-4 py-2">
											<span className={invoice.effectiveStatus === "overdue" ? "font-medium text-red-600" : ""}>
												{t(`accounting.status.${invoice.effectiveStatus}` as AccountingStringKey)}
											</span>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</div>
		);
	};

	const overviewCards: { label: AccountingStringKey; minor: number; count?: number }[] = overview
		? [
				{ label: "accounting.overview.receivables", minor: overview.receivablesMinor, count: overview.receivablesCount },
				{ label: "accounting.overview.payables", minor: overview.payablesMinor, count: overview.payablesCount },
				{ label: "accounting.overview.overdue", minor: overview.overdueMinor, count: overview.overdueCount },
				{ label: "accounting.overview.dueSoon", minor: overview.dueSoonMinor, count: overview.dueSoonCount },
				{ label: "accounting.overview.incomeMonth", minor: overview.incomeMonthMinor },
				{ label: "accounting.overview.expenseMonth", minor: overview.expenseMonthMinor },
				{ label: "accounting.overview.incomeYear", minor: overview.incomeYearMinor },
				{ label: "accounting.overview.expenseYear", minor: overview.expenseYearMinor },
				{ label: "accounting.overview.vatMonth", minor: overview.vatMonthMinor },
				{ label: "accounting.overview.vatYear", minor: overview.vatYearMinor },
			]
		: [];

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader sticky icon={WORKSPACE_APP_ICONS.accounting} title={t("accounting.title")} href="/accounting" search={<HeaderPaletteSearch />} />
			<main className="mx-auto w-full max-w-5xl px-4 py-8 max-md:pb-24 sm:px-6">
				<p className="max-w-2xl text-sm text-fg-muted">{t("accounting.subtitle")}</p>
				{error ? <p className="mt-4 text-sm text-red-600" role="alert">{error}</p> : null}

				<nav className="mt-6 flex flex-wrap gap-2" aria-label={t("accounting.title")}>
					{tabs.map((candidate) => (
						<button
							key={candidate.id}
							type="button"
							onClick={() => setTab(candidate.id)}
							className={`rounded-full border px-4 py-1.5 text-sm ${
								tab === candidate.id
									? "border-teal-600 bg-teal-600 font-semibold text-white"
									: "border-line hover:bg-surface-muted"
							}`}
						>
							{t(candidate.label)}
						</button>
					))}
				</nav>

				<section className="mt-6">
					{!settings ? (
						<p className="text-sm text-fg-muted">…</p>
					) : tab === "overview" ? (
						<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
							{overviewCards.map((card) => (
								<div key={card.label} className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
									<p className="text-xs font-medium text-fg-muted">{t(card.label)}</p>
									<p className={`mt-1 text-xl font-semibold ${card.label === "accounting.overview.overdue" && card.minor > 0 ? "text-red-600" : ""}`}>
										{money(card.minor)}
									</p>
									{card.count !== undefined ? (
										<p className="mt-0.5 text-xs text-fg-muted">{t("accounting.overview.count", { count: card.count })}</p>
									) : null}
								</div>
							))}
							{overview && overview.draftCount > 0 ? (
								<div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
									<p className="text-xs font-medium text-fg-muted">{t("accounting.overview.drafts")}</p>
									<p className="mt-1 text-xl font-semibold">{overview.draftCount}</p>
								</div>
							) : null}
						</div>
					) : tab === "issued" ? (
						invoiceList("issued")
					) : tab === "received" ? (
						invoiceList("received")
					) : tab === "transactions" ? (
						<TransactionsSection
							transactions={transactions}
							money={money}
							onChanged={() => void reload()}
						/>
					) : tab === "partners" ? (
						<PartnersSection partners={partners} onChanged={() => void reload()} />
					) : (
						<div className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
							<AccountingSettingsForm onSaved={() => void reload()} />
						</div>
					)}
				</section>
			</main>

			{editor && settings ? (
				<InvoiceEditor
					direction={editor.direction}
					initial={editor.initial}
					partners={partners}
					settings={settings}
					onClose={() => setEditor(null)}
					onSaved={() => {
						setEditor(null);
						void reload();
					}}
				/>
			) : null}
			{detailId ? (
				<InvoiceDetail
					invoiceId={detailId}
					onClose={() => setDetailId(null)}
					onChanged={() => void reload()}
					onEdit={(invoice) => {
						setDetailId(null);
						setEditor({ direction: invoice.direction, initial: invoice });
					}}
				/>
			) : null}
		</div>
	);
}

function TransactionsSection({
	transactions,
	money,
	onChanged,
}: {
	transactions: AccountingTransaction[];
	money: (minor: number) => string;
	onChanged: () => void;
}) {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: AccountingStringKey, vars?: Record<string, string | number>) => accountingText(locale, key, vars),
		[locale],
	);
	const [kind, setKind] = useState<"income" | "expense">("expense");
	const [date, setDate] = useState(todayString());
	const [description, setDescription] = useState("");
	const [category, setCategory] = useState("");
	const [amount, setAmount] = useState("");
	const [vatRate, setVatRate] = useState("");
	const [partnerName, setPartnerName] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	async function create() {
		const amountMinor = parseMoneyToMinor(amount);
		const vatRateBps = vatRate.trim() ? parseVatRateToBps(vatRate) : null;
		if (!description.trim() || amountMinor === null || amountMinor <= 0 || (vatRate.trim() && vatRateBps === null)) {
			setError(t("accounting.editor.invalidAmount"));
			return;
		}
		setSaving(true);
		setError(null);
		try {
			await apiJson("/api/accounting/transactions", {
				method: "POST",
				body: JSON.stringify({ kind, date, description, category, amountMinor, vatRateBps, partnerName }),
			});
			setDescription("");
			setAmount("");
			toast.success(t("accounting.saved"));
			onChanged();
		} catch (err) {
			const message = err instanceof Error ? err.message : t("accounting.saveFailed");
			setError(message);
			toast.error(message);
		} finally {
			setSaving(false);
		}
	}

	return (
		<div className="space-y-4">
			<section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
				<h2 className="text-sm font-semibold">{t("accounting.tx.new")}</h2>
				{error ? <p className="mt-2 text-sm text-red-600" role="alert">{error}</p> : null}
				<div className="mt-3 grid gap-2 sm:grid-cols-3">
					<label className="space-y-1">
						<span className={labelClass}>{t("accounting.tx.kind")}</span>
						<Select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)} containerClassName="w-full">
							<option value="expense">{t("accounting.tx.expense")}</option>
							<option value="income">{t("accounting.tx.income")}</option>
						</Select>
					</label>
					<label className="space-y-1">
						<span className={labelClass}>{t("accounting.tx.date")}</span>
						<input type="date" value={date} onChange={(event) => setDate(event.target.value)} className={inputClass} />
					</label>
					<label className="space-y-1">
						<span className={labelClass}>{t("accounting.tx.amount")}</span>
						<input value={amount} inputMode="decimal" onChange={(event) => setAmount(event.target.value)} className={inputClass} />
					</label>
					<label className="space-y-1 sm:col-span-2">
						<span className={labelClass}>{t("accounting.tx.description")}</span>
						<input value={description} maxLength={500} onChange={(event) => setDescription(event.target.value)} className={inputClass} />
					</label>
					<label className="space-y-1">
						<span className={labelClass}>{t("accounting.tx.category")}</span>
						<input value={category} maxLength={80} onChange={(event) => setCategory(event.target.value)} className={inputClass} />
					</label>
					<label className="space-y-1">
						<span className={labelClass}>{t("accounting.tx.partner")}</span>
						<input value={partnerName} maxLength={200} onChange={(event) => setPartnerName(event.target.value)} className={inputClass} />
					</label>
					<label className="space-y-1">
						<span className={labelClass}>{t("accounting.tx.vatRate")}</span>
						<input value={vatRate} inputMode="decimal" onChange={(event) => setVatRate(event.target.value)} className={inputClass} />
					</label>
				</div>
				<div className="mt-3 flex gap-2">
					<button type="button" className={primaryClass} disabled={saving} onClick={() => void create()}>
						{t("accounting.tx.new")}
					</button>
					<button
						type="button"
						className={buttonClass}
						onClick={() =>
							void downloadExport("/api/accounting/export?kind=transactions", "openaccounting-transactions.csv")
								.catch((err) => toast.error(err instanceof Error ? err.message : t("accounting.saveFailed")))
						}
					>
						{t("accounting.exportCsv")}
					</button>
				</div>
			</section>

			{transactions.length === 0 ? (
				<p className="text-sm text-fg-muted">{t("accounting.tx.empty")}</p>
			) : (
				<div className="overflow-x-auto rounded-2xl border border-line bg-surface">
					<table className="w-full min-w-[560px] text-sm">
						<tbody>
							{transactions.map((tx) => (
								<tr key={tx.id} className="border-b border-line last:border-0">
									<td className="px-4 py-2">{tx.date}</td>
									<td className="px-4 py-2">
										{tx.description}
										{tx.category ? <span className="text-fg-muted"> · {tx.category}</span> : null}
										{tx.partnerName ? <span className="text-fg-muted"> · {tx.partnerName}</span> : null}
										{tx.invoiceId ? <span className="text-fg-muted"> · {t("accounting.tx.fromInvoice")}</span> : null}
									</td>
									<td className={`px-4 py-2 text-right font-medium ${tx.kind === "income" ? "text-teal-700" : ""}`}>
										{tx.kind === "income" ? "+" : "−"}{money(tx.amountMinor)}
									</td>
									<td className="px-4 py-2 text-right">
										{!tx.invoiceId ? (
											<button
												type="button"
												className={buttonClass}
												onClick={async () => {
													if (await confirmDialog({ message: t("accounting.tx.deleteConfirm"), destructive: true })) {
														try {
															await apiJson(`/api/accounting/transactions/${tx.id}`, { method: "DELETE" });
															onChanged();
														} catch (err) {
															toast.error(err instanceof Error ? err.message : t("accounting.saveFailed"));
														}
													}
												}}
											>
												{t("accounting.tx.delete")}
											</button>
										) : null}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}

function PartnersSection({ partners, onChanged }: { partners: PartnerOption[]; onChanged: () => void }) {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: AccountingStringKey, vars?: Record<string, string | number>) => accountingText(locale, key, vars),
		[locale],
	);
	const [form, setForm] = useState<PartnerSnapshot>({ ...EMPTY_PARTNER });
	const [editingId, setEditingId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	async function save() {
		if (saving) return;
		setSaving(true);
		setError(null);
		try {
			if (editingId) {
				await apiJson(`/api/accounting/partners/${editingId}`, { method: "PATCH", body: JSON.stringify(form) });
			} else {
				await apiJson("/api/accounting/partners", { method: "POST", body: JSON.stringify(form) });
			}
			setForm({ ...EMPTY_PARTNER });
			setEditingId(null);
			toast.success(t("accounting.saved"));
			onChanged();
		} catch (err) {
			const message = err instanceof Error ? err.message : t("accounting.saveFailed");
			setError(message);
			toast.error(message);
		} finally {
			setSaving(false);
		}
	}

	const field = (label: AccountingStringKey, key: keyof PartnerSnapshot, maxLength = 200) => (
		<label className="space-y-1">
			<span className={labelClass}>{t(label)}</span>
			<input
				value={String(form[key] ?? "")}
				maxLength={maxLength}
				onChange={(event) => setForm({ ...form, [key]: event.target.value })}
				className={inputClass}
			/>
		</label>
	);

	return (
		<div className="space-y-4">
			<section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
				<h2 className="text-sm font-semibold">{t("accounting.partners.new")}</h2>
				{error ? <p className="mt-2 text-sm text-red-600" role="alert">{error}</p> : null}
				<div className="mt-3 grid gap-2 sm:grid-cols-2">
					{field("accounting.editor.partnerName", "name")}
					{field("accounting.editor.ico", "ico", 16)}
					{field("accounting.editor.dic", "dic", 16)}
					{field("accounting.editor.street", "street")}
					{field("accounting.editor.city", "city", 100)}
					{field("accounting.editor.zip", "zip", 12)}
					{field("accounting.editor.country", "country", 2)}
					{field("accounting.editor.email", "email")}
				</div>
				<button type="button" className={`${primaryClass} mt-3`} disabled={saving} onClick={() => void save()}>
					{t("accounting.partners.save")}
				</button>
			</section>
			{partners.length === 0 ? (
				<p className="text-sm text-fg-muted">{t("accounting.partners.empty")}</p>
			) : (
				<ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
					{partners.map((partner) => (
						<li key={partner.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
							<span className="text-sm">
								<strong>{partner.name}</strong>
								{partner.ico ? <span className="text-fg-muted"> · IČO {partner.ico}</span> : null}
								{partner.city ? <span className="text-fg-muted"> · {partner.city}</span> : null}
							</span>
							<span className="flex gap-2">
								<button
									type="button"
									className={buttonClass}
									onClick={() => {
										setForm({ ...partner });
										setEditingId(partner.id);
									}}
								>
									{t("accounting.editor.editDraft")}
								</button>
								<button
									type="button"
									className={buttonClass}
									onClick={async () => {
										if (await confirmDialog({ message: t("accounting.partners.deleteConfirm"), destructive: true })) {
											try {
												await apiJson(`/api/accounting/partners/${partner.id}`, { method: "DELETE" });
												onChanged();
											} catch (err) {
												toast.error(err instanceof Error ? err.message : t("accounting.saveFailed"));
											}
										}
									}}
								>
									{t("accounting.tx.delete")}
								</button>
							</span>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
