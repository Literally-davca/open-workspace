"use client";

import * as React from "react";
import { Calendar04, ChevronLeft, ChevronRight, Clock } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { regionalLocale } from "@/lib/i18n/regional-locale";
import { cn } from "@/lib/utils";
import type { DateFieldChangeEvent, DateFieldProps, DateTimeFieldProps, TimeFieldProps } from "./date-time-types";

/**
 * Google-style date/time fields replacing the native `date` / `time` / `datetime-local` inputs.
 * Values keep the native formats (`YYYY-MM-DD`, `HH:MM`, `YYYY-MM-DDTHH:MM`) and `onChange`
 * receives an event-shaped object, so call sites swap the tag and keep their handler.
 */

const pad = (n: number) => String(n).padStart(2, "0");
const toKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function parseDate(value: string | undefined): Date | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
	if (!match) return null;
	const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	return toKey(date) === value ? date : null;
}

function parseTime(value: string | undefined): string | null {
	const match = /^(\d{1,2}):(\d{2})$/.exec(value ?? "");
	if (!match) return null;
	const hours = Number(match[1]);
	const minutes = Number(match[2]);
	return hours <= 23 && minutes <= 59 ? `${pad(hours)}:${pad(minutes)}` : null;
}

/** Accepts what people type into a time field: `9`, `9:5`, `9.30`, `0930`. */
function parseTypedTime(text: string): string | null {
	const trimmed = text.trim();
	if (/^\d{1,2}$/.test(trimmed)) return parseTime(`${trimmed}:00`);
	if (/^\d{3,4}$/.test(trimmed)) return parseTime(`${trimmed.slice(0, -2)}:${trimmed.slice(-2)}`);
	const match = /^(\d{1,2})[:.](\d{1,2})$/.exec(trimmed);
	return match ? parseTime(`${match[1]}:${pad(Number(match[2]))}`) : null;
}

function emit(onChange: ((event: DateFieldChangeEvent) => void) | undefined, name: string | undefined, value: string) {
	onChange?.({ target: { value, name }, currentTarget: { value, name } });
}

function useOutsideClose(open: boolean, close: () => void) {
	const ref = React.useRef<HTMLSpanElement>(null);
	React.useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			if (ref.current && !ref.current.contains(event.target as Node)) close();
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, close]);
	return ref;
}

const fieldClassName =
	"flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-line bg-surface px-3 text-left text-sm text-fg shadow-sm shadow-neutral-200/50 outline-none focus-visible:border-blue-600 disabled:cursor-not-allowed disabled:opacity-50";
const popoverClassName =
	"ep-popover-in origin-top-left absolute left-0 top-full z-[300] mt-1 rounded-2xl border border-line bg-surface p-3 text-fg shadow-xl";

function HiddenFormInput({ name, required, value }: { name?: string; required?: boolean; value: string }) {
	if (!name && !required) return null;
	return (
		<input
			tabIndex={-1}
			aria-hidden="true"
			name={name}
			required={required}
			value={value}
			onChange={() => {}}
			className="pointer-events-none absolute h-0 w-0 opacity-0"
		/>
	);
}

/**
 * Date field with a calendar popover. Value is `YYYY-MM-DD` (or `""`).
 * Keyboard: arrows move by day, Home/End to the week edges, PageUp/PageDown by month
 * (with Shift by year), Enter/Space picks, Escape closes.
 *
 * @example
 * <DateField value={dueDate} onChange={(event) => setDueDate(event.target.value)} aria-label={t("tasks.dueDate")} />
 */
export function DateField({
	value,
	defaultValue,
	onChange,
	id,
	name,
	required,
	disabled,
	placeholder,
	locale: localeProp,
	clearLabel,
	className,
	containerClassName,
	min,
	max,
	popoverAlign = "start",
	"aria-label": ariaLabel,
	"aria-labelledby": ariaLabelledBy,
	"aria-describedby": ariaDescribedBy,
	"aria-invalid": ariaInvalid,
	onKeyDown,
}: DateFieldProps) {
	const { t, locale: appLocale } = useLanguage();
	// Date order / month names follow the region, not bare `en` (= en-US in Intl).
	const locale = localeProp ?? regionalLocale(appLocale);
	const [uncontrolled, setUncontrolled] = React.useState(defaultValue ?? "");
	const current = value === undefined ? uncontrolled : value;
	const selected = parseDate(current);
	const [open, setOpen] = React.useState(false);
	const [viewMonth, setViewMonth] = React.useState<Date>(() => selected ?? new Date());
	const [focusedKey, setFocusedKey] = React.useState<string | null>(null);
	const triggerRef = React.useRef<HTMLButtonElement>(null);
	const gridRef = React.useRef<HTMLDivElement>(null);
	const close = React.useCallback(() => setOpen(false), []);
	const rootRef = useOutsideClose(open, close);

	const todayKey = toKey(new Date());
	const inRange = (key: string) => (!min || key >= min) && (!max || key <= max);

	function pick(key: string) {
		if (key && !inRange(key)) return;
		if (value === undefined) setUncontrolled(key);
		emit(onChange, name, key);
		setOpen(false);
		triggerRef.current?.focus();
	}

	function openCalendar() {
		const base = selected ?? new Date();
		setViewMonth(new Date(base.getFullYear(), base.getMonth(), 1));
		setFocusedKey(toKey(base));
		setOpen(true);
	}

	// Roving focus: keep DOM focus on the focused day while the calendar is open.
	React.useEffect(() => {
		if (!open || !focusedKey) return;
		gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${focusedKey}"]`)?.focus();
	}, [open, focusedKey, viewMonth]);

	function moveFocus(fromKey: string, deltaDays: number) {
		const from = parseDate(fromKey) ?? new Date();
		const next = new Date(from.getFullYear(), from.getMonth(), from.getDate() + deltaDays);
		setViewMonth(new Date(next.getFullYear(), next.getMonth(), 1));
		setFocusedKey(toKey(next));
	}

	function onGridKeyDown(event: React.KeyboardEvent) {
		if (!focusedKey) return;
		const focused = parseDate(focusedKey) ?? new Date();
		const weekday = (focused.getDay() + 6) % 7; // Monday = 0
		switch (event.key) {
			case "ArrowLeft": moveFocus(focusedKey, -1); break;
			case "ArrowRight": moveFocus(focusedKey, 1); break;
			case "ArrowUp": moveFocus(focusedKey, -7); break;
			case "ArrowDown": moveFocus(focusedKey, 7); break;
			case "Home": moveFocus(focusedKey, -weekday); break;
			case "End": moveFocus(focusedKey, 6 - weekday); break;
			case "PageUp":
			case "PageDown": {
				const months = (event.key === "PageUp" ? -1 : 1) * (event.shiftKey ? 12 : 1);
				const next = new Date(focused.getFullYear(), focused.getMonth() + months, focused.getDate());
				setViewMonth(new Date(next.getFullYear(), next.getMonth(), 1));
				setFocusedKey(toKey(next));
				break;
			}
			case "Escape":
				setOpen(false);
				triggerRef.current?.focus();
				break;
			default:
				return;
		}
		event.preventDefault();
	}

	const firstDay = (() => {
		try {
			const weekInfo = (new Intl.Locale(locale) as Intl.Locale & { weekInfo?: { firstDay?: number } }).weekInfo;
			return weekInfo?.firstDay ?? 1; // 1 = Monday … 7 = Sunday
		} catch {
			return 1;
		}
	})();
	const monthStart = new Date(viewMonth.getFullYear(), viewMonth.getMonth(), 1);
	const lead = (monthStart.getDay() - (firstDay % 7) + 7) % 7;
	const days = Array.from({ length: 42 }, (_, i) => new Date(viewMonth.getFullYear(), viewMonth.getMonth(), 1 - lead + i));
	const weekdayNames = Array.from({ length: 7 }, (_, i) =>
		new Intl.DateTimeFormat(locale, { weekday: "narrow" }).format(new Date(2024, 0, 1 + ((firstDay - 1 + i) % 7))),
	);
	const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(monthStart);
	const display = selected
		? new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric", year: "numeric" }).format(selected)
		: (placeholder ?? "");

	return (
		<span ref={rootRef} onKeyDown={onKeyDown} className={cn("relative inline-flex w-full", containerClassName)}>
			<button
				ref={triggerRef}
				type="button"
				id={id}
				disabled={disabled}
				aria-label={ariaLabel}
				aria-labelledby={ariaLabelledBy}
				aria-describedby={ariaDescribedBy}
				aria-invalid={ariaInvalid}
				aria-haspopup="dialog"
				aria-expanded={open}
				onClick={() => (open ? setOpen(false) : openCalendar())}
				className={cn(fieldClassName, className)}
			>
				<span className={cn("min-w-0 flex-1 truncate", !selected && "text-fg-muted")}>{display}</span>
				<Calendar04 aria-hidden="true" size={16} className="shrink-0 text-fg-muted" />
			</button>
			<HiddenFormInput name={name} required={required} value={current} />
			{open && (
				<div role="dialog" aria-label={ariaLabel ?? monthLabel} className={cn(popoverClassName, "w-[17rem] max-w-[calc(100vw-2rem)]", popoverAlign === "end" && "left-auto right-0")}>
					<div className="mb-2 flex items-center justify-between">
						<span className="px-1 text-sm font-medium capitalize">{monthLabel}</span>
						<span className="flex">
							<button
								type="button"
								aria-label={t("calendar.previousMonth")}
								className="rounded-full p-1.5 text-fg-secondary outline-none hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-blue-600"
								onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1))}
							>
								<ChevronLeft size={16} aria-hidden="true" />
							</button>
							<button
								type="button"
								aria-label={t("calendar.nextMonth")}
								className="rounded-full p-1.5 text-fg-secondary outline-none hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-blue-600"
								onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1))}
							>
								<ChevronRight size={16} aria-hidden="true" />
							</button>
						</span>
					</div>
					<div ref={gridRef} role="grid" aria-label={monthLabel} onKeyDown={onGridKeyDown}>
						<div role="row" className="grid grid-cols-7">
							{weekdayNames.map((day, i) => (
								<span key={i} role="columnheader" aria-hidden="true" className="py-1 text-center text-[11px] font-medium text-fg-muted">
									{day}
								</span>
							))}
						</div>
						{Array.from({ length: 6 }, (_, week) => (
							<div key={week} role="row" className="grid grid-cols-7">
								{days.slice(week * 7, week * 7 + 7).map((day) => {
									const key = toKey(day);
									const outside = day.getMonth() !== viewMonth.getMonth();
									const isSelected = key === current;
									const allowed = inRange(key);
									return (
										<button
											key={key}
											type="button"
											role="gridcell"
											data-date={key}
											tabIndex={key === focusedKey ? 0 : -1}
											disabled={!allowed}
											aria-selected={isSelected}
											aria-current={key === todayKey ? "date" : undefined}
											aria-label={new Intl.DateTimeFormat(locale, { dateStyle: "full" }).format(day)}
											onClick={() => pick(key)}
											onFocus={() => setFocusedKey(key)}
											className={cn(
												"mx-auto flex h-9 w-9 items-center justify-center rounded-full text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-30",
												outside && "text-fg-subtle",
												!isSelected && allowed && "hover:bg-surface-muted",
												key === todayKey && !isSelected && "font-semibold text-accent ring-1 ring-inset ring-line-strong",
												isSelected && "bg-primary font-medium text-on-fill",
											)}
										>
											{day.getDate()}
										</button>
									);
								})}
							</div>
						))}
					</div>
					<div className="mt-2 flex items-center justify-between border-t border-line-subtle pt-2">
						<button
							type="button"
							className="rounded-full px-3 py-1 text-[13px] font-medium text-accent outline-none hover:bg-accent-tint focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-40"
							disabled={!current || required}
							onClick={() => pick("")}
						>
							{clearLabel ?? t("common.clear")}
						</button>
						<button
							type="button"
							className="rounded-full px-3 py-1 text-[13px] font-medium text-accent outline-none hover:bg-accent-tint focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-40"
							disabled={!inRange(todayKey)}
							onClick={() => pick(todayKey)}
						>
							{t("calendar.today")}
						</button>
					</div>
				</div>
			)}
		</span>
	);
}

/**
 * Time field: type `HH:MM` (also `9`, `9.30`, `0930`) or pick from the dropdown.
 * Value is `HH:MM` (or `""`). Keyboard: ArrowUp/Down move in the list, Enter commits, Escape reverts.
 *
 * @example
 * <TimeField value={time} onChange={(event) => setTime(event.target.value)} aria-label={t("calendar.fromLabel")} />
 */
export function TimeField({
	value,
	defaultValue,
	onChange,
	id,
	name,
	required,
	disabled,
	placeholder,
	clearLabel,
	className,
	containerClassName,
	stepMinutes = 30,
	min,
	max,
	onFocus,
	"aria-label": ariaLabel,
	"aria-labelledby": ariaLabelledBy,
	"aria-describedby": ariaDescribedBy,
	"aria-invalid": ariaInvalid,
	onKeyDown,
}: TimeFieldProps) {
	const [uncontrolled, setUncontrolled] = React.useState(defaultValue ?? "");
	const current = parseTime(value === undefined ? uncontrolled : value) ?? "";
	const [text, setText] = React.useState<string | null>(null); // null = not editing, show value
	const [open, setOpen] = React.useState(false);
	const [highlighted, setHighlighted] = React.useState<string | null>(null);
	const listId = React.useId();
	const listRef = React.useRef<HTMLDivElement>(null);
	const close = React.useCallback(() => setOpen(false), []);
	const rootRef = useOutsideClose(open, close);

	const options = React.useMemo(() => {
		const step = Math.max(1, stepMinutes);
		return Array.from({ length: Math.ceil((24 * 60) / step) }, (_, i) => {
			const minutes = i * step;
			return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
		});
	}, [stepMinutes]);
	const inRange = (time: string) => (!min || time >= min) && (!max || time <= max);

	function commit(next: string) {
		if (value === undefined) setUncontrolled(next);
		emit(onChange, name, next);
		setText(null);
		setOpen(false);
	}

	function commitText() {
		if (text === null) return;
		const parsed = parseTypedTime(text);
		if (parsed && inRange(parsed)) commit(parsed);
		else if (text.trim() === "" && !required) commit("");
		else setText(null); // invalid: revert to the current value
	}

	React.useEffect(() => {
		if (open && highlighted) {
			listRef.current?.querySelector(`[data-time="${highlighted}"]`)?.scrollIntoView({ block: "nearest" });
		}
	}, [open, highlighted]);

	function moveHighlight(delta: number) {
		const base = highlighted ?? current;
		const index = options.indexOf(base);
		const nextIndex = index === -1 ? (delta > 0 ? 0 : options.length - 1) : Math.min(options.length - 1, Math.max(0, index + delta));
		setHighlighted(options[nextIndex]);
		setOpen(true);
	}

	return (
		<span ref={rootRef} onKeyDown={onKeyDown} className={cn("relative inline-flex w-full", containerClassName)}>
			<span className={cn(fieldClassName, "pr-2", className)}>
				<input
					id={id}
					disabled={disabled}
					role="combobox"
					aria-label={ariaLabel}
					aria-labelledby={ariaLabelledBy}
					aria-describedby={ariaDescribedBy}
					aria-invalid={ariaInvalid}
					aria-expanded={open}
					aria-controls={listId}
					aria-activedescendant={open && highlighted ? `${listId}-${highlighted}` : undefined}
					autoComplete="off"
					inputMode="numeric"
					placeholder={placeholder ?? "HH:MM"}
					value={text ?? current}
					onFocus={() => {
						onFocus?.();
						setHighlighted(current || null);
						setOpen(true);
					}}
					onChange={(event) => {
						setText(event.target.value);
						setOpen(true);
					}}
					onBlur={commitText}
					onKeyDown={(event) => {
						if (event.key === "ArrowDown") { moveHighlight(1); event.preventDefault(); }
						else if (event.key === "ArrowUp") { moveHighlight(-1); event.preventDefault(); }
						else if (event.key === "Enter") {
							if (open && highlighted && text === null) commit(highlighted);
							else commitText();
							event.preventDefault();
						} else if (event.key === "Escape") {
							setText(null);
							setOpen(false);
						}
					}}
					className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-muted disabled:cursor-not-allowed"
				/>
				<button
					type="button"
					tabIndex={-1}
					aria-hidden="true"
					disabled={disabled}
					onMouseDown={(event) => {
						event.preventDefault();
						setHighlighted(current || null);
						setOpen((wasOpen) => !wasOpen);
					}}
					className="shrink-0 rounded-full p-0.5 text-fg-muted disabled:opacity-50"
				>
					<Clock size={16} aria-hidden="true" />
				</button>
			</span>
			<HiddenFormInput name={name} required={required} value={current} />
			{open && !disabled && (
				<div
					ref={listRef}
					id={listId}
					role="listbox"
					aria-label={ariaLabel}
					className={cn(popoverClassName, "max-h-56 w-full min-w-32 overflow-y-auto p-1")}
				>
					{!required && (
						<div
							role="option"
							aria-selected={current === ""}
							onMouseDown={(event) => { event.preventDefault(); commit(""); }}
							className="cursor-pointer rounded-md px-3 py-1.5 text-sm text-fg-muted hover:bg-surface-muted"
						>
							{clearLabel ?? "—"}
						</div>
					)}
					{options.map((option) => {
						const allowed = inRange(option);
						return (
							<div
								key={option}
								id={`${listId}-${option}`}
								data-time={option}
								role="option"
								aria-selected={option === current}
								aria-disabled={!allowed}
								onMouseEnter={() => allowed && setHighlighted(option)}
								onMouseDown={(event) => {
									event.preventDefault();
									if (allowed) commit(option);
								}}
								className={cn(
									"rounded-md px-3 py-1.5 text-sm tabular-nums",
									allowed ? "cursor-pointer" : "cursor-not-allowed opacity-40",
									option === highlighted && "bg-surface-muted",
									option === current && "font-semibold text-accent",
								)}
							>
								{option}
							</div>
						);
					})}
				</div>
			)}
		</span>
	);
}

/**
 * Date + time pair. Value is `YYYY-MM-DDTHH:MM` (the `datetime-local` format, or `""`).
 * Picking a date before a time defaults the time to 09:00; clearing the date clears the value.
 *
 * @example
 * <DateTimeField value={reminder} onChange={(event) => setReminder(event.target.value)} aria-label={t("keep.reminder")} />
 */
export function DateTimeField({
	value,
	defaultValue,
	onChange,
	id,
	name,
	required,
	disabled,
	placeholder,
	locale,
	clearLabel,
	className,
	containerClassName,
	min,
	max,
	stepMinutes,
	popoverAlign,
	"aria-label": ariaLabel,
	"aria-labelledby": ariaLabelledBy,
	"aria-describedby": ariaDescribedBy,
	"aria-invalid": ariaInvalid,
	onKeyDown,
}: DateTimeFieldProps) {
	const [uncontrolled, setUncontrolled] = React.useState(defaultValue ?? "");
	const current = value === undefined ? uncontrolled : value;
	const [datePart = "", timePart = ""] = current.split("T");
	const date = parseDate(datePart) ? datePart : "";
	const time = parseTime(timePart) ?? "";

	function commit(next: string) {
		if (value === undefined) setUncontrolled(next);
		emit(onChange, name, next);
	}

	return (
		<span onKeyDown={onKeyDown} className={cn("relative inline-flex w-full items-center gap-2", containerClassName)}>
			<DateField
				id={id}
				value={date}
				disabled={disabled}
				required={required}
				placeholder={placeholder}
				locale={locale}
				clearLabel={clearLabel}
				min={min?.slice(0, 10)}
				max={max?.slice(0, 10)}
				popoverAlign={popoverAlign}
				aria-label={ariaLabel}
				aria-labelledby={ariaLabelledBy}
				aria-describedby={ariaDescribedBy}
				aria-invalid={ariaInvalid}
				containerClassName="min-w-0 flex-1"
				className={className}
				onChange={(event) => {
					const nextDate = event.target.value;
					commit(nextDate ? `${nextDate}T${time || "09:00"}` : "");
				}}
			/>
			<TimeField
				value={time}
				disabled={disabled || !date}
				required={required}
				locale={locale}
				stepMinutes={stepMinutes}
				aria-label={ariaLabel}
				containerClassName="w-28 shrink-0"
				className={className}
				onChange={(event) => {
					if (date) commit(`${date}T${event.target.value || time || "09:00"}`);
				}}
			/>
			<HiddenFormInput name={name} required={required} value={current} />
		</span>
	);
}
