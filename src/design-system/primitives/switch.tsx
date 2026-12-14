"use client";

import { cn } from "@/lib/utils";
import type { SwitchProps } from "./switch-types";

/**
 * On/off toggle with `role="switch"`.
 *
 * @example
 * <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Enabled" />
 */
export function Switch({
	checked,
	onCheckedChange,
	className,
	disabled,
	...props
}: SwitchProps) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			disabled={disabled}
			onClick={() => onCheckedChange(!checked)}
			className={cn(
				"group relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150 ease-[var(--ep-ease-out)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
				checked ? "bg-blue-600" : "bg-neutral-300",
				className,
			)}
			{...props}
		>
			<span
				className={cn(
					"pointer-events-none block h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-150 ease-[var(--ep-ease-out)] group-active:scale-x-[1.12]",
					checked ? "translate-x-[21px] origin-right" : "translate-x-0.5 origin-left",
				)}
			/>
		</button>
	);
}
