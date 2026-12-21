# OpenAccounting

Invoices, income/expenses and exports for a Czech self-employed person
(OSVČ) or company. The module is **off by default**; an admin enables it in
Admin → Plugins / Modules (`accounting`) and configures it in the
OpenAccounting settings section on the same page (configurable before
enabling, and later in the module's Settings tab).

## Access

Accounting belongs to **administrators plus the users an admin explicitly
selects** in the plugin settings. Everyone else never sees the app
(launcher, apps menu, Ctrl+K and the right rail are all fed by
`getVisibleApps`, which checks the access list), the page layout refuses
them, and every API route/tool re-checks access in the service layer
(`src/lib/accounting/service.ts`). An API key scope alone never grants
access — the key owner must also be selected.

## Settings (plugin settings, admin only)

- Subject type: OSVČ / company; VAT payer yes/no (a non-payer's invoices
  carry no VAT and the price is final).
- Scope: issued invoices, received invoices, income & expenses can each be
  switched off (their sections and API answers disappear). Payroll and
  inventory are planned sections: shown as unavailable, cannot be switched
  on, stay hidden — there is no payroll/inventory code yet.
- Subject: name, IČO (check digit validated), DIČ, address, contact.
- Bank account (Czech `prefix-account/bankCode`, checksums validated)
  and/or IBAN (mod-97 validated; derived from the CZ account when blank —
  needed for the QR payment), SWIFT/BIC.
- Currency (single-currency book; invoices inherit it), default due days,
  optional rounding of totals to whole units.
- Number series for issued/received invoices: prefix, digit padding,
  include year, next number. Numbers are unique per direction in the DB.
- Selected users with access.

## Invoices

- Draft → issued → (partially) paid / overdue (derived) / cancelled.
  Issuing assigns the next series number when the draft has none, snapshots
  bank details, derives the variable symbol from the number, and is refused
  while a required náležitost is missing (supplier/customer, IČO/DIČ for a
  VAT payer, dates incl. DUZP, items, bank account for transfers). An
  issued invoice is immutable except note/attachment; cancel instead of
  editing. Only drafts can be deleted.
- Items: quantity (milli-units), unit, unit price in **minor units**
  (haléře — no floats anywhere), VAT rate in basis points (21 % / 12 % /
  0 % presets, custom allowed). VAT is computed per rate group on the summed
  base and allocated to lines by largest remainder, so line VAT always sums
  to the invoice VAT exactly.
- Payments: full or partial, with date; overpayment is refused. Recording
  a payment keeps a linked income/expense row in step (when the expenses
  scope is on); reopening removes it.
- Reminders: manual seam — the UI/API prepares reminder text and counts
  preparations. **Nothing is ever sent automatically.**
- QR payment: SPAYD 1.0 string (`SPD*1.0*ACC:…*AM:…*CC:…*X-VS:…`) rendered
  with the existing `qrcode` library for the outstanding amount.
- Attachments link to Drive files the actor can access (same rule as
  OpenTables attachments; Drive must be on to attach).
- Partners are reusable counterparties; invoices store a snapshot, so
  editing a partner never rewrites an old invoice.

## Exports

- **ISDOC 6.0.1 XML** per invoice (`GET /api/accounting/invoices/[id]/export?format=isdoc`),
  direction-aware (for a received invoice the partner is the supplier).
- **CSV** (semicolon, BOM, decimal amounts) for invoice lists and the
  income/expense ledger (`GET /api/accounting/export?kind=invoices|transactions`).

## Overview

Receivables, payables, overdue, due within 7 days, income/expenses for the
current month/year (from the ledger, which invoice payments feed), and the
VAT balance (output − input) for month/year from tax documents.

## API

Session API under `/api/accounting/…` (settings, overview, invoices +
issue/pay/reopen/cancel/remind/export, transactions, partners,
drive-files, export). Personal API keys with `accounting:read` /
`accounting:write` scopes can use `GET|POST /api/v1/accounting/invoices`
and `GET /api/v1/accounting/invoices/[id]`; POST creates a **draft only**.
App/device/admin keys never authenticate there.

## Assistant

Tools `accounting_overview`, `accounting_list_invoices`,
`accounting_check_invoice` (náležitosti) and `accounting_draft_invoice`
(proposes a draft concept) exist only while the module is on and re-check
access per call. There is deliberately **no tool to issue, send, pay,
cancel or remind** — issuing is always a confirmed user action in the UI.

## Storage

`ep_accounting_settings`, `ep_accounting_access`, `ep_accounting_partners`,
`ep_accounting_invoices`, `ep_accounting_transactions` — created lazily by
the module and mirrored by the numbered migrations in all three dialects;
included in database backups (workspace group).

## Known limits

- Single-currency book (the settings currency); no foreign-currency
  invoices or exchange rates.
- Lists/exports return at most 500 rows (newest first); the overview
  aggregates at most 5000 invoices/transactions.
- A credit note (negative total) cannot be marked paid; cancel/reissue
  instead.
- Payroll and inventory are not implemented (settings show them as
  unavailable and keep them hidden).
- No automatic sending of invoices or reminders, by design.
