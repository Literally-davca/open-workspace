import * as React from "react";
import { cn } from "@/lib/utils";
import type { CheckboxProps } from "./checkbox-types";

/**
 * Custom-drawn checkbox (the check mark itself lives in `.ep-check` in
 * globals.css) over a native input, so keyboard, form and screen-reader
 * behaviour stay the platform's while the look matches the app instead
 * of the OS control. Tint per surface via `checked:bg-*` in className.
 *
 * @example
 * <Checkbox checked={all} onChange={(event) => setAll(event.target.checked)} />
 */
export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
	({ className, ...props }, ref) => (
		<input
			type="checkbox"
			className={cn(
				"ep-check h-4 w-4 shrink-0 cursor-pointer appearance-none rounded-[5px] border border-[var(--ep-border-strong)] bg-surface transition-colors checked:border-transparent checked:bg-blue-600 indeterminate:border-transparent indeterminate:bg-blue-600 hover:border-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50",
				className,
			)}
			ref={ref}
			{...props}
		/>
	),
);
Checkbox.displayName = "Checkbox";
