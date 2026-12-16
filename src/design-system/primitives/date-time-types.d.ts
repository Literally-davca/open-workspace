import type * as React from "react";

/** What `onChange` receives: the same `event.target.value` shape as a native date/time input. */
export type DateFieldChangeEvent = {
	target: { value: string; name?: string };
	currentTarget: { value: string; name?: string };
};

type DateTimeFieldBaseProps = {
	/** Controlled value; format depends on the field (see each component). Empty string means unset. */
	value?: string;
	defaultValue?: string;
	onChange?: (event: DateFieldChangeEvent) => void;
	id?: string;
	name?: string;
	required?: boolean;
	disabled?: boolean;
	/** Shown in the closed field while no value is set. */
	placeholder?: string;
	/** BCP-47 locale for formatting; defaults to the app language. */
	locale?: string;
	/** Label of the "unset" action in the calendar footer. Defaults to the app's "None" string. */
	clearLabel?: string;
	className?: string;
	containerClassName?: string;
	"aria-label"?: string;
	"aria-labelledby"?: string;
	"aria-describedby"?: string;
	"aria-invalid"?: boolean;
	/** Receives keydowns from the field and its popover (e.g. to stop a surrounding menu). */
	onKeyDown?: (event: React.KeyboardEvent) => void;
};

export type DateFieldProps = DateTimeFieldBaseProps & {
	/** Which edge of the field the calendar aligns to; use "end" near the right viewport edge. */
	popoverAlign?: "start" | "end";
	/** `YYYY-MM-DD` bounds, inclusive. */
	min?: string;
	max?: string;
};

export type TimeFieldProps = DateTimeFieldBaseProps & {
	/** Minutes between the entries of the dropdown list. Default 30. Typing any `HH:MM` still works. */
	stepMinutes?: number;
	/** `HH:MM` bounds, inclusive; out-of-range entries are disabled in the list. */
	min?: string;
	max?: string;
	onFocus?: () => void;
};

export type DateTimeFieldProps = DateTimeFieldBaseProps & {
	popoverAlign?: "start" | "end";
	/** `YYYY-MM-DDTHH:MM` bounds; the date part bounds the calendar. */
	min?: string;
	max?: string;
	stepMinutes?: number;
};
