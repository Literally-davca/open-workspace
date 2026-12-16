"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MailOpen, Paperclip, Settings2, Star } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { DateField, Select } from "@mailflare/plugin-sdk/host/design-system";

/**
 * Advanced mail search filters, modelled on Gmail's "Show search options"
 * popover. The form only composes the operator query the backend already
 * understands (see src/lib/search/query-utils.ts: from/to/subject,
 * has:attachment, is:unread|read|starred, category:primary|social|promotions|updates,
 * label:, after:/before:) and hands it to the existing useMailSearch query,
 * so the composed query stays visible and editable in the search box.
 */
export interface MailSearchFilters {
	words: string;
	from: string;
	to: string;
	subject: string;
	label: string;
	category: "" | "primary" | "social" | "promotions" | "updates";
	read: "" | "unread" | "read";
	hasAttachment: boolean;
	starred: boolean;
	after: string;
	before: string;
}

export const EMPTY_MAIL_SEARCH_FILTERS: MailSearchFilters = {
	words: "",
	from: "",
	to: "",
	subject: "",
	label: "",
	category: "",
	read: "",
	hasAttachment: false,
	starred: false,
	after: "",
	before: "",
};

const OPERATOR_RE = /(?:^|\s)(from|to|subject|title|has|is|after|before|newer|older|category|label):(?:"([^"]*)"|(\S+))/gi;

/** Prefill the form from the current query; unknown text stays as free words. */
export function parseMailSearchFilters(raw: string): MailSearchFilters {
	const filters = { ...EMPTY_MAIL_SEARCH_FILTERS };
	let rest = raw ?? "";
	rest = rest.replace(OPERATOR_RE, (match, key: string, quoted: string | undefined, bare: string | undefined) => {
		const value = (quoted ?? bare ?? "").trim();
		switch (key.toLowerCase()) {
			case "from":
				filters.from = value;
				break;
			case "to":
				filters.to = value;
				break;
			case "subject":
			case "title":
				filters.subject = value;
				break;
			case "has":
				if (/^attachments?$/i.test(value)) filters.hasAttachment = true;
				else return match;
				break;
			case "is":
				if (/^unread$/i.test(value)) filters.read = "unread";
				else if (/^read$/i.test(value)) filters.read = "read";
				else if (/^starred$/i.test(value)) filters.starred = true;
				else return match;
				break;
			case "category":
				if (/^promotions?$/i.test(value)) filters.category = "promotions";
				else if (/^social$/i.test(value)) filters.category = "social";
				else if (/^updates?$/i.test(value)) filters.category = "updates";
				else if (/^(primary|inbox)$/i.test(value)) filters.category = "primary";
				else return match;
				break;
			case "label":
				if (!value) return match;
				filters.label = value;
				break;
			case "after":
			case "newer":
				if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return match;
				filters.after = value;
				break;
			case "before":
			case "older":
				if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return match;
				filters.before = value;
				break;
			default:
				return match;
		}
		return " ";
	});
	if (/(^|\s):unread(?=\s|$)/i.test(rest)) {
		filters.read = "unread";
		rest = rest.replace(/(^|\s):unread(?=\s|$)/gi, " ");
	} else if (/(^|\s):read(?=\s|$)/i.test(rest)) {
		filters.read = "read";
		rest = rest.replace(/(^|\s):read(?=\s|$)/gi, " ");
	}
	filters.words = rest.replace(/\s+/g, " ").trim();
	return filters;
}

function operatorValue(value: string): string {
	const cleaned = value.replace(/"/g, "").trim();
	return /\s/.test(cleaned) ? `"${cleaned}"` : cleaned;
}

/** Compose the operator query for useMailSearch from the form fields. */
export function buildMailSearchQuery(filters: MailSearchFilters): string {
	const parts: string[] = [];
	if (filters.words.trim()) parts.push(filters.words.trim());
	if (filters.from.trim()) parts.push(`from:${operatorValue(filters.from)}`);
	if (filters.to.trim()) parts.push(`to:${operatorValue(filters.to)}`);
	if (filters.subject.trim()) parts.push(`subject:${operatorValue(filters.subject)}`);
	if (filters.label.trim()) parts.push(`label:${operatorValue(filters.label)}`);
	if (filters.category) parts.push(`category:${filters.category}`);
	if (filters.hasAttachment) parts.push("has:attachment");
	if (filters.read) parts.push(`is:${filters.read}`);
	if (filters.starred) parts.push("is:starred");
	if (filters.after) parts.push(`after:${filters.after}`);
	if (filters.before) parts.push(`before:${filters.before}`);
	return parts.join(" ");
}

export function hasMailSearchFilters(filters: MailSearchFilters): boolean {
	return buildMailSearchQuery({ ...filters, words: "" }) !== "";
}

const inputClassName =
	"h-9 min-w-0 flex-1 rounded-lg border border-neutral-300 bg-white px-2.5 text-sm text-neutral-800 outline-none placeholder:text-neutral-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30";
const labelClassName = "w-28 shrink-0 text-sm text-neutral-600 max-sm:w-24";

export function MailSearchFilterButton({
	query,
	onApply,
}: {
	query: string;
	onApply: (query: string) => void;
}) {
	const { t } = useLanguage();
	const [open, setOpen] = useState(false);
	const [filters, setFilters] = useState<MailSearchFilters>(EMPTY_MAIL_SEARCH_FILTERS);
	const rootRef = useRef<HTMLDivElement>(null);
	const popoverRef = useRef<HTMLDivElement>(null);
	const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
	const firstFieldRef = useRef<HTMLInputElement>(null);
	const active = hasMailSearchFilters(parseMailSearchFilters(query));

	useEffect(() => {
		if (!open) return;
		setFilters(parseMailSearchFilters(query));
		firstFieldRef.current?.focus();
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node;
			if (!rootRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
		// Prefill once when the popover opens, not on every keystroke in the box.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);

	const set = <K extends keyof MailSearchFilters>(key: K, value: MailSearchFilters[K]) =>
		setFilters((current) => ({ ...current, [key]: value }));

	const apply = () => {
		onApply(buildMailSearchQuery(filters));
		setOpen(false);
	};
	const clear = () => {
		setFilters(EMPTY_MAIL_SEARCH_FILTERS);
		onApply("");
		setOpen(false);
	};

	const chip = (pressed: boolean) =>
		`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors ${
			pressed
				? "border-blue-200 bg-blue-100 font-medium text-blue-800"
				: "border-neutral-300 text-neutral-700 hover:bg-neutral-100"
		}`;

	return (
		<div ref={rootRef} className="relative shrink-0">
			<button
				type="button"
				onMouseDown={(event) => event.preventDefault()}
				onClick={() => {
					const rect = rootRef.current?.getBoundingClientRect();
					if (rect) setAnchor({ top: rect.bottom + 14, right: Math.max(8, window.innerWidth - rect.right) });
					setOpen((value) => !value);
				}}
				className={`relative rounded-full p-1.5 hover:bg-blue-100 hover:text-neutral-800 ${
					active || open ? "text-blue-700" : "text-neutral-500"
				}`}
				aria-label={t("search.filters")}
				aria-haspopup="dialog"
				aria-expanded={open}
				title={t("search.filters")}
			>
				<Settings2 className="h-5 w-5" />
				{active ? <span className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-blue-600" /> : null}
			</button>
			{open && anchor
				? createPortal(
						// Portalled to <body>: on mobile HeaderSearch collapses (and
						// hides) its form when the search input blurs, which would hide
						// a popover rendered inside it. A div, not a form, because the
						// button lives inside HeaderSearch's <form>; Enter/Esc explicit.
						<div
							ref={popoverRef}
							style={{ top: anchor.top, right: anchor.right }}
					role="dialog"
					aria-label={t("search.filtersTitle")}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							event.stopPropagation();
							setOpen(false);
						} else if (
							event.key === "Enter" &&
							event.target instanceof HTMLInputElement &&
							event.target.type !== "date"
						) {
							event.preventDefault();
							apply();
						}
					}}
					className="fixed z-[70] flex max-h-[calc(100dvh-96px)] w-[min(34rem,calc(100vw-1rem))] flex-col gap-3 overflow-y-auto rounded-2xl border border-neutral-200 bg-white p-4 text-left shadow-xl"
				>
					<div className="flex items-center gap-3">
						<label htmlFor="mail-filter-from" className={labelClassName}>{t("search.filterFrom")}</label>
						<input
							id="mail-filter-from"
							ref={firstFieldRef}
							value={filters.from}
							onChange={(event) => set("from", event.target.value)}
							placeholder={t("search.filterFromPlaceholder")}
							className={inputClassName}
						/>
					</div>
					<div className="flex items-center gap-3">
						<label htmlFor="mail-filter-to" className={labelClassName}>{t("search.filterTo")}</label>
						<input
							id="mail-filter-to"
							value={filters.to}
							onChange={(event) => set("to", event.target.value)}
							placeholder={t("search.filterToPlaceholder")}
							className={inputClassName}
						/>
					</div>
					<div className="flex items-center gap-3">
						<label htmlFor="mail-filter-subject" className={labelClassName}>{t("search.filterSubject")}</label>
						<input
							id="mail-filter-subject"
							value={filters.subject}
							onChange={(event) => set("subject", event.target.value)}
							className={inputClassName}
						/>
					</div>
					<div className="flex items-center gap-3">
						<label htmlFor="mail-filter-words" className={labelClassName}>{t("search.filterWords")}</label>
						<input
							id="mail-filter-words"
							value={filters.words}
							onChange={(event) => set("words", event.target.value)}
							className={inputClassName}
						/>
					</div>
					<div className="flex items-center gap-3">
						<label htmlFor="mail-filter-label" className={labelClassName}>{t("search.filterLabel")}</label>
						<input
							id="mail-filter-label"
							value={filters.label}
							onChange={(event) => set("label", event.target.value)}
							className={inputClassName}
						/>
					</div>
					<div className="flex items-center gap-3">
						<label htmlFor="mail-filter-category" className={labelClassName}>{t("search.filterCategory")}</label>
						<Select
							id="mail-filter-category"
							value={filters.category}
							onChange={(event) => set("category", event.target.value as MailSearchFilters["category"])}
							className={inputClassName}
						>
							<option value="">{t("search.filterCategoryAny")}</option>
							<option value="primary">{t("search.filterCategoryPrimary")}</option>
							<option value="social">{t("mail.category.social")}</option>
							<option value="promotions">{t("search.filterCategoryPromotions")}</option>
							<option value="updates">{t("mail.category.updates")}</option>
						</Select>
					</div>
					<div className="flex items-center gap-3">
						<label htmlFor="mail-filter-read" className={labelClassName}>{t("search.filterRead")}</label>
						<Select
							id="mail-filter-read"
							value={filters.read}
							onChange={(event) => set("read", event.target.value as MailSearchFilters["read"])}
							className={inputClassName}
						>
							<option value="">{t("search.filterReadAny")}</option>
							<option value="unread">{t("search.filterUnread")}</option>
							<option value="read">{t("search.filterReadOnly")}</option>
						</Select>
					</div>
					<div className="flex items-center gap-3">
						<span className={labelClassName}>{t("search.filterQuick")}</span>
						<div className="flex flex-wrap gap-2">
							<button
								type="button"
								aria-pressed={filters.hasAttachment}
								onClick={() => set("hasAttachment", !filters.hasAttachment)}
								className={chip(filters.hasAttachment)}
							>
								<Paperclip className="h-3.5 w-3.5" /> {t("search.filterAttachment")}
							</button>
							<button
								type="button"
								aria-pressed={filters.starred}
								onClick={() => set("starred", !filters.starred)}
								className={chip(filters.starred)}
							>
								<Star className="h-3.5 w-3.5" /> {t("search.filterStarred")}
							</button>
							<button
								type="button"
								aria-pressed={filters.read === "unread"}
								onClick={() => set("read", filters.read === "unread" ? "" : "unread")}
								className={chip(filters.read === "unread")}
							>
								<MailOpen className="h-3.5 w-3.5" /> {t("search.filterUnread")}
							</button>
						</div>
					</div>
					<div className="flex items-center gap-3 max-sm:flex-wrap">
						<label htmlFor="mail-filter-after" className={labelClassName}>{t("search.filterAfter")}</label>
						<DateField
							id="mail-filter-after"
							value={filters.after}
							onChange={(event) => set("after", event.target.value)}
							containerClassName="min-w-0 flex-1" className="h-9"
							/>
						<label htmlFor="mail-filter-before" className="shrink-0 text-sm text-neutral-600">
							{t("search.filterBefore")}
						</label>
						<DateField
							id="mail-filter-before"
							value={filters.before}
							onChange={(event) => set("before", event.target.value)}
							containerClassName="min-w-0 flex-1" className="h-9"
							/>
					</div>
					<div className="mt-1 flex justify-end gap-2">
						<button
							type="button"
							onClick={clear}
							className="rounded-full px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50"
						>
							{t("search.filterClear")}
						</button>
						<button
							type="button"
							onClick={apply}
							className="rounded-full bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-700"
						>
							{t("search.filterApply")}
						</button>
					</div>
						</div>,
						document.body,
					)
				: null}
		</div>
	);
}
