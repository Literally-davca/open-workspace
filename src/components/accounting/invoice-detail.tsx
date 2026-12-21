"use client";

/*
 * Invoice detail: particulars check, QR payment (SPAYD via the existing
 * qrcode library), ISDOC export and the user-confirmed actions — issue,
 * record payment, reopen, cancel, delete draft, prepare a reminder text.
 * Nothing here sends anything; the reminder is text the user sends.
 */

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import QRCode from "qrcode";
import { useLanguage } from "@/components/language-provider";
import { confirmDialog } from "@/design-system";
import {
	formatMinor,
	formatQuantityMilli,
	formatVatRateBps,
	minorToDecimalString,
	parseMoneyToMinor,
	todayString,
	type Invoice,
	type RequirementIssue,
} from "@/lib/accounting/core";
import { accountingText, type AccountingStringKey } from "@/lib/accounting/i18n";
import { apiJson, buttonClass, downloadExport, inputClass, labelClass, primaryClass } from "./shared";

type Detail = Invoice & {
	effectiveStatus: string;
	outstandingMinor: number;
	requirements: RequirementIssue[];
};

export function InvoiceDetail({
	invoiceId,
	onClose,
	onChanged,
	onEdit,
}: {
	invoiceId: string;
	onClose: () => void;
	onChanged: () => void;
	onEdit: (invoice: Invoice) => void;
}) {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: AccountingStringKey, vars?: Record<string, string | number>) => accountingText(locale, key, vars),
		[locale],
	);
	const [invoice, setInvoice] = useState<Detail | null>(null);
	const [spayd, setSpayd] = useState<string | null>(null);
	const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [payAmount, setPayAmount] = useState("");
	const [payDate, setPayDate] = useState(todayString());
	const [reminderText, setReminderText] = useState<string | null>(null);

	const load = useCallback(async () => {
		const data = await apiJson<{ invoice: Detail; spayd: string | null }>(`/api/accounting/invoices/${invoiceId}`);
		setInvoice(data.invoice);
		setSpayd(data.spayd);
		setPayAmount(minorToDecimalString(data.invoice.outstandingMinor));
	}, [invoiceId]);

	useEffect(() => {
		load().catch((err) => setError(err instanceof Error ? err.message : t("accounting.loadFailed")));
	}, [load, t]);

	useEffect(() => {
		if (!spayd) {
			setQrDataUrl(null);
			return;
		}
		QRCode.toDataURL(spayd, { margin: 1, width: 220, errorCorrectionLevel: "M" })
			.then(setQrDataUrl)
			.catch(() => setQrDataUrl(null));
	}, [spayd]);

	async function act(path: string, body?: unknown, successKey?: AccountingStringKey) {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await apiJson(path, { method: "POST", body: JSON.stringify(body ?? {}) });
			if (successKey) toast.success(t(successKey));
			await load();
			onChanged();
		} catch (err) {
			const message = err instanceof Error ? err.message : t("accounting.saveFailed");
			setError(message);
			toast.error(message);
		} finally {
			setBusy(false);
		}
	}

	if (!invoice) {
		return (
			<div className="fixed inset-0 z-50 overflow-y-auto bg-black/40 p-4" role="dialog" aria-modal="true">
				<div className="mx-auto my-6 w-full max-w-2xl rounded-2xl border border-line bg-surface p-5 shadow-2xl">
					{error ? <p className="text-sm text-red-600" role="alert">{error}</p> : <p className="text-sm text-fg-muted">…</p>}
					<button type="button" className={`${buttonClass} mt-4`} onClick={onClose}>{t("accounting.detail.close")}</button>
				</div>
			</div>
		);
	}

	const money = (minor: number) => formatMinor(minor, invoice.currency, locale);
	const errors = invoice.requirements.filter((issue) => issue.severity === "error");
	const warnings = invoice.requirements.filter((issue) => issue.severity === "warning");

	return (
		<div className="fixed inset-0 z-50 overflow-y-auto bg-black/40 p-4" role="dialog" aria-modal="true">
			<div className="mx-auto my-6 w-full max-w-2xl rounded-2xl border border-line bg-surface p-5 shadow-2xl">
				<div className="flex flex-wrap items-start justify-between gap-2">
					<div>
						<h2 className="text-base font-semibold">
							{invoice.number || t("accounting.status.draft")} · {invoice.partner.name}
						</h2>
						<p className="text-sm text-fg-muted">
							{t(`accounting.status.${invoice.effectiveStatus}` as AccountingStringKey)}
							{" · "}{t("accounting.col.issueDate")} {invoice.issueDate}
							{" · "}{t("accounting.col.dueDate")} {invoice.dueDate}
							{invoice.variableSymbol ? ` · VS ${invoice.variableSymbol}` : ""}
						</p>
						{invoice.source === "assistant" && invoice.status === "draft" ? (
							<p className="mt-1 text-sm text-amber-700">{t("accounting.detail.assistantDraft")}</p>
						) : null}
					</div>
					<button type="button" className={buttonClass} onClick={onClose}>{t("accounting.detail.close")}</button>
				</div>

				{error ? <p className="mt-3 text-sm text-red-600" role="alert">{error}</p> : null}

				<table className="mt-4 w-full text-sm">
					<tbody>
						{invoice.items.map((item, index) => (
							<tr key={index} className="border-b border-line">
								<td className="py-1.5 pr-2">{item.description}</td>
								<td className="py-1.5 pr-2 text-right text-fg-muted">
									{formatQuantityMilli(item.quantityMilli)} {item.unit}
								</td>
								<td className="py-1.5 pr-2 text-right text-fg-muted">
									{money(item.unitPriceMinor)}{item.vatRateBps ? ` · ${formatVatRateBps(item.vatRateBps)} %` : ""}
								</td>
							</tr>
						))}
					</tbody>
				</table>
				<dl className="ml-auto mt-3 w-full max-w-xs space-y-1 text-sm">
					<div className="flex justify-between"><dt className="text-fg-muted">{t("accounting.editor.net")}</dt><dd>{money(invoice.netMinor)}</dd></div>
					<div className="flex justify-between"><dt className="text-fg-muted">{t("accounting.editor.vat")}</dt><dd>{money(invoice.vatMinor)}</dd></div>
					{invoice.roundingMinor !== 0 ? (
						<div className="flex justify-between"><dt className="text-fg-muted">{t("accounting.editor.rounding")}</dt><dd>{money(invoice.roundingMinor)}</dd></div>
					) : null}
					<div className="flex justify-between border-t border-line pt-1 font-semibold"><dt>{t("accounting.editor.total")}</dt><dd>{money(invoice.totalMinor)}</dd></div>
					{invoice.outstandingMinor !== invoice.totalMinor ? (
						<div className="flex justify-between"><dt className="text-fg-muted">{t("accounting.col.outstanding")}</dt><dd>{money(invoice.outstandingMinor)}</dd></div>
					) : null}
				</dl>

				{invoice.bankAccount || invoice.iban ? (
					<p className="mt-3 text-sm text-fg-muted">
						{invoice.bankAccount ? `${t("accounting.detail.bankAccount")}: ${invoice.bankAccount}` : ""}
						{invoice.iban ? ` · ${t("accounting.detail.iban")}: ${invoice.iban}` : ""}
					</p>
				) : null}
				{invoice.attachmentName ? (
					<p className="mt-1 text-sm text-fg-muted">{t("accounting.editor.attachment")}: {invoice.attachmentName}</p>
				) : null}
				{invoice.note ? <p className="mt-1 text-sm">{invoice.note}</p> : null}

				<section className="mt-4 rounded-xl border border-line p-3">
					<h3 className="text-xs font-semibold">{t("accounting.detail.requirements")}</h3>
					{invoice.requirements.length === 0 ? (
						<p className="mt-1 text-sm text-teal-700">{t("accounting.detail.requirementsOk")}</p>
					) : (
						<ul className="mt-1 space-y-1 text-sm">
							{errors.map((issue) => (
								<li key={issue.code} className="text-red-600">• {issue.message}</li>
							))}
							{warnings.map((issue) => (
								<li key={issue.code} className="text-amber-700">• {issue.message}</li>
							))}
						</ul>
					)}
				</section>

				{qrDataUrl ? (
					<section className="mt-4 flex items-center gap-4 rounded-xl border border-line p-3">
						{/* eslint-disable-next-line @next/next/no-img-element */}
						<img src={qrDataUrl} alt={t("accounting.detail.qr")} className="h-28 w-28" />
						<div>
							<h3 className="text-sm font-semibold">{t("accounting.detail.qr")}</h3>
							<p className="text-xs text-fg-muted">{t("accounting.detail.qrHint")}</p>
							<p className="mt-1 break-all text-xs text-fg-muted">{spayd}</p>
						</div>
					</section>
				) : null}

				{invoice.status === "issued" ? (
					<div className="mt-4 flex flex-wrap items-end gap-2">
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.detail.paymentAmount")}</span>
							<input value={payAmount} inputMode="decimal" onChange={(event) => setPayAmount(event.target.value)} className={`${inputClass} w-32`} />
						</label>
						<label className="space-y-1">
							<span className={labelClass}>{t("accounting.detail.paymentDate")}</span>
							<input type="date" value={payDate} onChange={(event) => setPayDate(event.target.value)} className={`${inputClass} w-40`} />
						</label>
						<button
							type="button"
							className={primaryClass}
							disabled={busy}
							onClick={() => {
								const amountMinor = parseMoneyToMinor(payAmount);
								if (amountMinor === null || amountMinor <= 0) {
									setError(t("accounting.editor.invalidAmount"));
									return;
								}
								void act(`/api/accounting/invoices/${invoice.id}/pay`, { amountMinor, date: payDate }, "accounting.detail.paid");
							}}
						>
							{t("accounting.detail.recordPayment")}
						</button>
					</div>
				) : null}

				{reminderText !== null ? (
					<div className="mt-4 space-y-2">
						<p className="text-xs text-fg-muted">{t("accounting.detail.reminderHint")}</p>
						<textarea value={reminderText} readOnly rows={7} className={`${inputClass} w-full`} />
						<button
							type="button"
							className={buttonClass}
							onClick={() => {
								void navigator.clipboard.writeText(reminderText).then(() => toast.success(t("accounting.detail.copied")));
							}}
						>
							{t("accounting.detail.copy")}
						</button>
					</div>
				) : null}
				{invoice.reminderCount > 0 ? (
					<p className="mt-2 text-xs text-fg-muted">{t("accounting.detail.remindersSent", { count: invoice.reminderCount })}</p>
				) : null}

				<div className="mt-5 flex flex-wrap gap-2">
					{invoice.status === "draft" ? (
						<>
							<button type="button" className={buttonClass} disabled={busy} onClick={() => onEdit(invoice)}>
								{t("accounting.editor.editDraft")}
							</button>
							<button
								type="button"
								className={primaryClass}
								disabled={busy}
								onClick={async () => {
									if (await confirmDialog({ title: t("accounting.detail.issue"), message: t("accounting.detail.issueConfirm") })) {
										void act(`/api/accounting/invoices/${invoice.id}/issue`, {}, "accounting.detail.issued");
									}
								}}
							>
								{t("accounting.detail.issue")}
							</button>
							<button
								type="button"
								className={buttonClass}
								disabled={busy}
								onClick={async () => {
									if (await confirmDialog({ title: t("accounting.detail.deleteDraft"), message: t("accounting.detail.deleteConfirm"), destructive: true })) {
										setBusy(true);
										try {
											await apiJson(`/api/accounting/invoices/${invoice.id}`, { method: "DELETE" });
											onChanged();
											onClose();
										} catch (err) {
											setError(err instanceof Error ? err.message : t("accounting.saveFailed"));
											setBusy(false);
										}
									}
								}}
							>
								{t("accounting.detail.deleteDraft")}
							</button>
						</>
					) : null}
					{invoice.status === "issued" && invoice.direction === "issued" ? (
						<button
							type="button"
							className={buttonClass}
							disabled={busy}
							onClick={async () => {
								setBusy(true);
								try {
									const result = await apiJson<{ text: string }>(`/api/accounting/invoices/${invoice.id}/remind`, {
										method: "POST",
										body: JSON.stringify({ locale: locale.toLowerCase().startsWith("cs") ? "cs" : "en" }),
									});
									setReminderText(result.text);
									await load();
									onChanged();
								} catch (err) {
									setError(err instanceof Error ? err.message : t("accounting.saveFailed"));
								} finally {
									setBusy(false);
								}
							}}
						>
							{t("accounting.detail.remind")}
						</button>
					) : null}
					{(invoice.status === "paid" || invoice.paidMinor > 0) && invoice.status !== "cancelled" ? (
						<button type="button" className={buttonClass} disabled={busy}
							onClick={() => void act(`/api/accounting/invoices/${invoice.id}/reopen`)}>
							{t("accounting.detail.reopen")}
						</button>
					) : null}
					{invoice.status === "issued" && invoice.paidMinor === 0 ? (
						<button
							type="button"
							className={buttonClass}
							disabled={busy}
							onClick={async () => {
								if (await confirmDialog({ title: t("accounting.detail.cancelInvoice"), message: t("accounting.detail.cancelConfirm"), destructive: true })) {
									void act(`/api/accounting/invoices/${invoice.id}/cancel`);
								}
							}}
						>
							{t("accounting.detail.cancelInvoice")}
						</button>
					) : null}
					<button
						type="button"
						className={buttonClass}
						onClick={() =>
							void downloadExport(
								`/api/accounting/invoices/${invoice.id}/export?format=isdoc`,
								`faktura-${invoice.number || invoice.id}.isdoc`,
							).catch((err) => toast.error(err instanceof Error ? err.message : t("accounting.saveFailed")))
						}
					>
						{t("accounting.exportIsdoc")}
					</button>
				</div>
			</div>
		</div>
	);
}
