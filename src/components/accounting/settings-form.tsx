"use client";

/*
 * OpenAccounting plugin settings: subject mode (OSVČ/company), VAT payer,
 * scope, subject/bank details, number series and the admin-selected users
 * who may use accounting. Rendered in Admin -> Plugins (configurable
 * before the module is switched on) and in the module's Settings tab.
 * Admin-only on the API; this form is only mounted for admins.
 */

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { useLanguage } from "@/components/language-provider";
import { Checkbox, Select, Switch } from "@/design-system";
import { accountingText, type AccountingStringKey } from "@/lib/accounting/i18n";
import type { AccountingSettings } from "@/lib/accounting/core";
import { authFetch } from "@/lib/auth/client";
import { resetVisibleApps } from "@/plugins/use-visible-apps";

type UserSummary = { id: string; email: string; name: string; role: string; hasAccess: boolean };

const inputClass =
	"w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm outline-none focus:border-teal-500";
const labelClass = "block text-xs font-medium text-fg-muted";

export function AccountingSettingsForm({ onSaved }: { onSaved?: () => void }) {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: AccountingStringKey, vars?: Record<string, string | number>) => accountingText(locale, key, vars),
		[locale],
	);
	const [settings, setSettings] = useState<AccountingSettings | null>(null);
	const [users, setUsers] = useState<UserSummary[]>([]);
	const [accessIds, setAccessIds] = useState<string[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		let active = true;
		authFetch("/api/accounting/settings", { cache: "no-store" })
			.then(async (response) => {
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const data = (await response.json()) as { settings: AccountingSettings; users?: UserSummary[] };
				if (!active) return;
				setSettings(data.settings);
				setUsers(data.users ?? []);
				setAccessIds((data.users ?? []).filter((user) => user.hasAccess && user.role !== "admin").map((user) => user.id));
			})
			.catch(() => {
				if (active) setError(t("accounting.loadFailed"));
			});
		return () => {
			active = false;
		};
	}, [t]);

	if (error) return <p className="text-sm text-red-600" role="alert">{error}</p>;
	if (!settings) return <p className="text-sm text-fg-muted">…</p>;

	const patch = (partial: Partial<AccountingSettings>) => setSettings({ ...settings, ...partial });
	const patchScope = (key: keyof AccountingSettings["scope"], value: boolean) =>
		patch({ scope: { ...settings.scope, [key]: value } });

	async function save() {
		if (!settings || saving) return;
		setSaving(true);
		setError(null);
		try {
			const response = await authFetch("/api/accounting/settings", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ settings, accessUserIds: accessIds }),
			});
			const data = (await response.json().catch(() => ({}))) as { error?: string; settings?: AccountingSettings; users?: UserSummary[] };
			if (!response.ok) throw new Error(data.error || t("accounting.saveFailed"));
			if (data.settings) setSettings(data.settings);
			if (data.users) setUsers(data.users);
			resetVisibleApps();
			toast.success(t("accounting.saved"));
			onSaved?.();
		} catch (err) {
			const message = err instanceof Error ? err.message : t("accounting.saveFailed");
			setError(message);
			toast.error(message);
		} finally {
			setSaving(false);
		}
	}

	const textField = (
		label: AccountingStringKey,
		value: string,
		onChange: (value: string) => void,
		extra: { maxLength?: number; inputMode?: "numeric" | "email" | "tel" } = {},
	) => (
		<label className="space-y-1">
			<span className={labelClass}>{t(label)}</span>
			<input
				value={value}
				maxLength={extra.maxLength}
				inputMode={extra.inputMode}
				onChange={(event) => onChange(event.target.value)}
				className={inputClass}
			/>
		</label>
	);

	const seriesFields = (which: "issuedSeries" | "receivedSeries", label: AccountingStringKey) => {
		const series = settings[which];
		const set = (partial: Partial<typeof series>) => patch({ [which]: { ...series, ...partial } } as Partial<AccountingSettings>);
		return (
			<fieldset className="space-y-2 rounded-xl border border-line p-3">
				<legend className="px-1 text-xs font-semibold">{t(label)}</legend>
				<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
					{textField("accounting.settings.seriesPrefix", series.prefix, (value) => set({ prefix: value }), { maxLength: 12 })}
					<label className="space-y-1">
						<span className={labelClass}>{t("accounting.settings.seriesPadding")}</span>
						<input type="number" min={1} max={10} value={series.padding}
							onChange={(event) => set({ padding: Number(event.target.value) })} className={inputClass} />
					</label>
					<label className="space-y-1">
						<span className={labelClass}>{t("accounting.settings.seriesNext")}</span>
						<input type="number" min={1} value={series.nextNumber}
							onChange={(event) => set({ nextNumber: Number(event.target.value) })} className={inputClass} />
					</label>
					<label className="flex items-end gap-2 pb-2 text-sm">
						<Checkbox checked={series.includeYear} onChange={(event) => set({ includeYear: event.target.checked })} />
						{t("accounting.settings.seriesYear")}
					</label>
				</div>
			</fieldset>
		);
	};

	return (
		<div className="space-y-5">
			<div>
				<h3 className="text-base font-semibold text-fg">{t("accounting.settings.title")}</h3>
				<p className="mt-0.5 text-xs text-fg-muted">{t("accounting.settings.hint")}</p>
			</div>
			{error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}

			<div className="grid gap-3 sm:grid-cols-2">
				<label className="space-y-1">
					<span className={labelClass}>{t("accounting.settings.subjectType")}</span>
					<Select
						value={settings.subjectType}
						onChange={(event) => patch({ subjectType: event.target.value as AccountingSettings["subjectType"] })}
						containerClassName="w-full"
					>
						<option value="osvc">{t("accounting.settings.osvc")}</option>
						<option value="company">{t("accounting.settings.company")}</option>
					</Select>
				</label>
				<div className="flex items-end justify-between gap-3 pb-1">
					<span>
						<span className="block text-sm font-medium">{t("accounting.settings.vatPayer")}</span>
						<span className="block text-xs text-fg-muted">{t("accounting.settings.vatPayerHint")}</span>
					</span>
					<Switch checked={settings.vatPayer} onCheckedChange={(value) => patch({ vatPayer: value })} aria-label={t("accounting.settings.vatPayer")} />
				</div>
			</div>

			<fieldset className="space-y-2">
				<legend className="text-xs font-semibold">{t("accounting.settings.scope")}</legend>
				<div className="grid gap-2 sm:grid-cols-2">
					{(
						[
							["issuedInvoices", "accounting.settings.scopeIssued", false],
							["receivedInvoices", "accounting.settings.scopeReceived", false],
							["expenses", "accounting.settings.scopeExpenses", false],
							["payroll", "accounting.settings.scopePayroll", true],
							["inventory", "accounting.settings.scopeInventory", true],
						] as const
					).map(([key, label, later]) => (
						<label key={key} className={`flex items-center gap-2 text-sm ${later ? "text-fg-muted" : ""}`}>
							<Checkbox
								checked={settings.scope[key]}
								disabled={later}
								onChange={(event) => patchScope(key, event.target.checked)}
							/>
							{t(label)}
						</label>
					))}
				</div>
				<p className="text-xs text-fg-muted">{t("accounting.settings.scopeLaterHint")}</p>
			</fieldset>

			<div className="grid gap-3 sm:grid-cols-2">
				{textField("accounting.settings.name", settings.name, (value) => patch({ name: value }), { maxLength: 200 })}
				{textField("accounting.settings.ico", settings.ico, (value) => patch({ ico: value }), { maxLength: 16, inputMode: "numeric" })}
				{textField("accounting.settings.dic", settings.dic, (value) => patch({ dic: value }), { maxLength: 16 })}
				{textField("accounting.settings.street", settings.street, (value) => patch({ street: value }), { maxLength: 200 })}
				{textField("accounting.settings.city", settings.city, (value) => patch({ city: value }), { maxLength: 100 })}
				{textField("accounting.settings.zip", settings.zip, (value) => patch({ zip: value }), { maxLength: 12 })}
				{textField("accounting.settings.country", settings.country, (value) => patch({ country: value.toUpperCase() }), { maxLength: 2 })}
				{textField("accounting.settings.email", settings.email, (value) => patch({ email: value }), { maxLength: 200, inputMode: "email" })}
				{textField("accounting.settings.phone", settings.phone, (value) => patch({ phone: value }), { maxLength: 40, inputMode: "tel" })}
				{textField("accounting.settings.bankAccount", settings.bankAccount, (value) => patch({ bankAccount: value }), { maxLength: 32 })}
				{textField("accounting.settings.iban", settings.iban, (value) => patch({ iban: value }), { maxLength: 42 })}
				{textField("accounting.settings.swift", settings.swift, (value) => patch({ swift: value }), { maxLength: 11 })}
				{textField("accounting.settings.currency", settings.currency, (value) => patch({ currency: value.toUpperCase() }), { maxLength: 3 })}
				<label className="space-y-1">
					<span className={labelClass}>{t("accounting.settings.dueDays")}</span>
					<input type="number" min={0} max={365} value={settings.defaultDueDays}
						onChange={(event) => patch({ defaultDueDays: Number(event.target.value) })} className={inputClass} />
				</label>
				<label className="flex items-end gap-2 pb-2 text-sm">
					<Checkbox checked={settings.roundTotalToWhole} onChange={(event) => patch({ roundTotalToWhole: event.target.checked })} />
					{t("accounting.settings.roundTotal")}
				</label>
			</div>

			{seriesFields("issuedSeries", "accounting.settings.issuedSeries")}
			{seriesFields("receivedSeries", "accounting.settings.receivedSeries")}

			<fieldset className="space-y-2">
				<legend className="text-xs font-semibold">{t("accounting.settings.access")}</legend>
				<p className="text-xs text-fg-muted">{t("accounting.settings.accessHint")}</p>
				<div className="max-h-56 divide-y divide-line overflow-y-auto rounded-xl border border-line">
					{users.map((user) => (
						<label key={user.id} className="flex cursor-pointer items-center justify-between px-3 py-2 text-sm hover:bg-surface-muted">
							<span>
								<strong className="text-fg">{user.name}</strong>{" "}
								<span className="text-fg-muted">({user.email})</span>
								{user.role === "admin" ? <span className="ml-2 text-xs text-fg-muted">{t("accounting.settings.adminAlways")}</span> : null}
							</span>
							<Checkbox
								checked={user.role === "admin" || accessIds.includes(user.id)}
								disabled={user.role === "admin"}
								onChange={() =>
									setAccessIds((prev) => (prev.includes(user.id) ? prev.filter((id) => id !== user.id) : [...prev, user.id]))
								}
							/>
						</label>
					))}
				</div>
			</fieldset>

			<button
				type="button"
				disabled={saving}
				onClick={() => void save()}
				className="rounded-full bg-teal-600 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60"
			>
				{t("accounting.settings.save")}
			</button>
		</div>
	);
}
