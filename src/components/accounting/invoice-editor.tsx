"use client";

/*
 * Invoice draft editor (issued or received). Amounts are typed as text and
 * parsed to integer minor units by the shared core — never floats. Saving
 * always saves a draft; issuing is a separate, confirmed user action in the
 * detail view.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useLanguage } from "@/components/language-provider";
import { Select } from "@/design-system";
import {
	addDays,
	computeInvoiceTotals,
	EMPTY_PARTNER,
	formatMinor,
	formatQuantityMilli,
	formatVatRateBps,
	minorToDecimalString,
	parseMoneyToMinor,
	parseQuantityToMilli,
	parseVatRateToBps,
	todayString,
	type Invoice,
	type InvoiceDirection,
	type PartnerSnapshot,
} from "@/lib/accounting/core";
import { accountingText, type AccountingStringKey } from "@/lib/accounting/i18n";
import { apiJson, buttonClass, inputClass, labelClass, primaryClass, type AccountingSettings, type PartnerOption } from "./shared";

type ItemDraft = { description: string; quantity: string; unit: string; unitPrice: string; vatRate: string };
type DriveFile = { id: string; name: string };

const emptyItem = (vatPayer: boolean): ItemDraft => ({
	description: "", quantity: "1", unit: "ks", unitPrice: "", vatRate: vatPayer ? "21" : "0",
});

export function InvoiceEditor({
	direction,
	initial,
	partners,
	settings,
	onClose,
	onSaved,
}: {
	direction: InvoiceDirection;
	initial: Invoice | null;
	partners: PartnerOption[];
	settings: AccountingSettings;
	onClose: () => void;
	onSaved: () => void;
}) {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: AccountingStringKey, vars?: Record<string, string | number>) => accountingText(locale, key, vars),
		[locale],
	);
	const today = todayString();
	const [partner, setPartner] = useState<PartnerSnapshot>(initial?.partner ?? { ...EMPTY_PARTNER });
	const [number, setNumber] = useState(initial?.number ?? "");
	const [issueDate, setIssueDate] = useState(initial?.issueDate ?? today);
	const [taxableDate, setTaxableDate] = useState(initial?.taxableDate ?? today);
	const [dueDate, setDueDate] = useState(initial?.dueDate ?? addDays(today, settings.defaultDueDays));
	const [paymentMethod, setPaymentMethod] = useState(initial?.paymentMethod ?? "transfer");
	const [variableSymbol, setVariableSymbol] = useState(initial?.variableSymbol ?? "");
	const [constantSymbol, setConstantSymbol] = useState(initial?.constantSymbol ?? "");
	const [specificSymbol, setSpecificSymbol] = useState(initial?.specificSymbol ?? "");
	const [note, setNote] = useState(initial?.note ?? "");
	const [attachmentDriveId, setAttachmentDriveId] = useState(initial?.attachmentDriveId ?? "");
	const [attachmentName, setAttachmentName] = useState(initial?.attachmentName ?? "");
	const [driveFiles, setDriveFiles] = useState<DriveFile[]>([]);
	const [items, setItems] = useState<ItemDraft[]>(
		initial?.items.length
			? initial.items.map((item) => ({
					description: item.description,
					quantity: formatQuantityMilli(item.quantityMilli),
					unit: item.unit,
					unitPrice: minorToDecimalString(item.unitPriceMinor),
					vatRate: formatVatRateBps(item.vatRateBps),
				}))
			: [emptyItem(settings.vatPayer)],
	);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		apiJson<{ files: DriveFile[] }>("/api/accounting/drive-files")
			.then((data) => setDriveFiles(data.files))
			.catch(() => setDriveFiles([]));
	}, []);

	const parsedItems = useMemo(() => {
		const parsed = items.map((item) => {
			const quantityMilli = parseQuantityToMilli(item.quantity);
			const unitPriceMinor = parseMoneyToMinor(item.unitPrice);
			const vatRateBps = parseVatRateToBps(item.vatRate || "0");
			if (quantityMilli === null || unitPriceMinor === null || vatRateBps === null) return null;
			return { description: item.description, quantityMilli, unit: item.unit || "ks", unitPriceMinor, vatRateBps };
		});
		return parsed.every(Boolean) ? (parsed as NonNullable<(typeof parsed)[number]>[]) : null;
	}, [items]);

	const totals = useMemo(
		() =>
			parsedItems
				? computeInvoiceTotals(parsedItems, { vatPayer: settings.vatPayer, roundTotalToWhole: settings.roundTotalToWhole })
				: null,
		[parsedItems, settings.vatPayer, settings.roundTotalToWhole],
	);

	async function save() {
		if (saving) return;
		if (!partner.name.trim()) {
			setError(t("accounting.editor.partnerName"));
			return;
		}
		if (!parsedItems || parsedItems.some((item) => !item.description.trim())) {
			setError(t("accounting.editor.invalidAmount"));
			return;
		}
		setSaving(true);
		setError(null);
		try {
			const body = {
				direction,
				number,
				issueDate,
				taxableDate,
				dueDate,
				partner,
				items: parsedItems,
				paymentMethod,
				variableSymbol,
				constantSymbol,
				specificSymbol,
				note,
				attachmentDriveId,
			};
			if (initial) {
				await apiJson(`/api/accounting/invoices/${initial.id}`, { method: "PATCH", body: JSON.stringify(body) });
			} else {
				await apiJson("/api/accounting/invoices", { method: "POST", body: JSON.stringify(body) });
			}
			toast.success(t("accounting.saved"));
			onSaved();
		} catch (err) {
			const message = err instanceof Error ? err.message : t("accounting.saveFailed");
			setError(message);
			toast.error(message);
			setSaving(false);
		}
	}

	const partnerField = (label: AccountingStringKey, key: keyof PartnerSnapshot, maxLength = 200) => (
		<label className="space-y-1">
			<span className={labelClass}>{t(label)}</span>
			<input
				value={String(partner[key] ?? "")}
				maxLength={maxLength}
				onChange={(event) => setPartner({ ...partner, [key]: event.target.value })}
				className={inputClass}
			/>
		</label>
	);

	return (
		<div className="fixed inset-0 z-50 overflow-y-auto bg-black/40 p-4" role="dialog" aria-modal="true">
			<div className="mx-auto my-6 w-full max-w-3xl rounded-2xl border border-line bg-surface p-5 shadow-2xl">
				<h2 className="text-base font-semibold">
					{initial ? t("accounting.editor.editDraft") : direction === "issued" ? t("accounting.editor.newIssued") : t("accounting.editor.newReceived")}
				</h2>
				{error ? <p className="mt-3 text-sm text-red-600" role="alert">{error}</p> : null}

				<div className="mt-4 space-y-4">
					<fieldset className="space-y-2">
						<legend className="text-xs font-semibold">{t("accounting.editor.partner")}</legend>
						{partners.length > 0 ? (
							<Select
								value={partner.partnerId ?? ""}
								onChange={(event) => {
									const picked = partners.find((candidate) => candidate.id === event.target.value);
									if (picked) setPartner({ ...picked, partnerId: picked.id });
								}}
								containerClassName="w-full"
							>
								<option value="">{t("accounting.editor.pickPartner")}</option>
								{partners.map((candidate) => (
									<option key={candidate.id} value={candidate.id}>
										{candidate.name}{candidate.ico ? ` (${candidate.ico})` : ""}
									</option>
								))}
							</Select>
						) : null}
						<div className="grid gap-2 sm:grid-cols-2">
							{partnerField("accounting.editor.partnerName", "name")}
							{partnerField("accounting.editor.ico", "ico", 16)}
							{partnerField("accounting.editor.dic", "dic", 16)}
							{partnerField("accounting.editor.street", "street")}
							{partnerField("accounting.editor.city", "city", 100)}
							{partnerField("accounting.editor.zip", "zip", 12)}
							{partnerField("accounting.editor.country", "country", 2)}
							{partnerField("accounting.editor.email", "email")}
						</div>
					</fieldset>

					<div className="grid gap-2 sm:grid-cols-3">
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.editor.number")}</span>
							<input value={number} maxLength={40} onChange={(event) => setNumber(event.target.value)} className={inputClass} />
						</label>
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.editor.issueDate")}</span>
							<input type="date" value={issueDate} onChange={(event) => setIssueDate(event.target.value)} className={inputClass} />
						</label>
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.editor.taxableDate")}</span>
							<input type="date" value={taxableDate} onChange={(event) => setTaxableDate(event.target.value)} className={inputClass} />
						</label>
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.editor.dueDate")}</span>
							<input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} className={inputClass} />
						</label>
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.editor.paymentMethod")}</span>
							<Select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)} containerClassName="w-full">
								<option value="transfer">{t("accounting.payment.transfer")}</option>
								<option value="cash">{t("accounting.payment.cash")}</option>
								<option value="card">{t("accounting.payment.card")}</option>
							</Select>
						</label>
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.editor.variableSymbol")}</span>
							<input value={variableSymbol} maxLength={10} inputMode="numeric" onChange={(event) => setVariableSymbol(event.target.value)} className={inputClass} />
						</label>
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.editor.constantSymbol")}</span>
							<input value={constantSymbol} maxLength={4} inputMode="numeric" onChange={(event) => setConstantSymbol(event.target.value)} className={inputClass} />
						</label>
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.editor.specificSymbol")}</span>
							<input value={specificSymbol} maxLength={10} inputMode="numeric" onChange={(event) => setSpecificSymbol(event.target.value)} className={inputClass} />
						</label>
					</div>

					<fieldset className="space-y-2">
						<legend className="text-xs font-semibold">{t("accounting.editor.items")}</legend>
						{items.map((item, index) => (
							<div key={index} className="grid grid-cols-2 gap-2 rounded-xl border border-line p-2 sm:grid-cols-[1fr_5rem_4rem_7rem_5rem_auto]">
								<input
									value={item.description}
									maxLength={500}
									placeholder={t("accounting.editor.itemDescription")}
									aria-label={t("accounting.editor.itemDescription")}
									onChange={(event) => setItems(items.map((candidate, i) => (i === index ? { ...candidate, description: event.target.value } : candidate)))}
									className={inputClass}
								/>
								<input value={item.quantity} inputMode="decimal" aria-label={t("accounting.editor.quantity")}
									onChange={(event) => setItems(items.map((candidate, i) => (i === index ? { ...candidate, quantity: event.target.value } : candidate)))} className={inputClass} />
								<input value={item.unit} maxLength={16} aria-label={t("accounting.editor.unit")}
									onChange={(event) => setItems(items.map((candidate, i) => (i === index ? { ...candidate, unit: event.target.value } : candidate)))} className={inputClass} />
								<input value={item.unitPrice} inputMode="decimal"
									aria-label={settings.vatPayer ? t("accounting.editor.unitPriceExVat") : t("accounting.editor.unitPrice")}
									placeholder={settings.vatPayer ? t("accounting.editor.unitPriceExVat") : t("accounting.editor.unitPrice")}
									onChange={(event) => setItems(items.map((candidate, i) => (i === index ? { ...candidate, unitPrice: event.target.value } : candidate)))} className={inputClass} />
								<input value={item.vatRate} inputMode="decimal" aria-label={t("accounting.editor.vatRate")}
									disabled={!settings.vatPayer}
									onChange={(event) => setItems(items.map((candidate, i) => (i === index ? { ...candidate, vatRate: event.target.value } : candidate)))} className={inputClass} />
								<button type="button" className={buttonClass}
									onClick={() => setItems(items.length > 1 ? items.filter((_, i) => i !== index) : items)}>
									{t("accounting.editor.removeItem")}
								</button>
							</div>
						))}
						<button type="button" className={buttonClass} onClick={() => setItems([...items, emptyItem(settings.vatPayer)])}>
							{t("accounting.editor.addItem")}
						</button>
					</fieldset>

					<div className="grid gap-2 sm:grid-cols-2">
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.editor.attachment")}</span>
							<Select
								value={attachmentDriveId}
								onChange={(event) => {
									setAttachmentDriveId(event.target.value);
									setAttachmentName(driveFiles.find((file) => file.id === event.target.value)?.name ?? "");
								}}
								containerClassName="w-full"
							>
								<option value="">{attachmentName || t("accounting.editor.noAttachment")}</option>
								{driveFiles.map((file) => (
									<option key={file.id} value={file.id}>{file.name}</option>
								))}
							</Select>
						</label>
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.editor.note")}</span>
							<input value={note} maxLength={4000} onChange={(event) => setNote(event.target.value)} className={inputClass} />
						</label>
					</div>

					{totals ? (
						<dl className="ml-auto w-full max-w-xs space-y-1 text-sm">
							<div className="flex justify-between"><dt className="text-fg-muted">{t("accounting.editor.net")}</dt><dd>{formatMinor(totals.netMinor, settings.currency, locale)}</dd></div>
							<div className="flex justify-between"><dt className="text-fg-muted">{t("accounting.editor.vat")}</dt><dd>{formatMinor(totals.vatMinor, settings.currency, locale)}</dd></div>
							{totals.roundingMinor !== 0 ? (
								<div className="flex justify-between"><dt className="text-fg-muted">{t("accounting.editor.rounding")}</dt><dd>{formatMinor(totals.roundingMinor, settings.currency, locale)}</dd></div>
							) : null}
							<div className="flex justify-between border-t border-line pt-1 font-semibold"><dt>{t("accounting.editor.total")}</dt><dd>{formatMinor(totals.totalMinor, settings.currency, locale)}</dd></div>
						</dl>
					) : null}

					<div className="flex justify-end gap-2">
						<button type="button" className={buttonClass} onClick={onClose}>{t("accounting.editor.cancel")}</button>
						<button type="button" className={primaryClass} disabled={saving} onClick={() => void save()}>
							{t("accounting.editor.saveDraft")}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
