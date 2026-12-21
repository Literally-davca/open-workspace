"use client";

/* Small shared bits for the OpenDashboards pages: a custom dropdown (no
 * native <select>, per the workspace convention) and value formatting. */

import { useRef, useState } from "react";
import { useDismissible } from "@/components/use-dismissible";

export type DropdownOption = { value: string; label: string };

export function Dropdown({
	label,
	value,
	options,
	onChange,
	disabled,
}: {
	label: string;
	value: string;
	options: DropdownOption[];
	onChange: (value: string) => void;
	disabled?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	useDismissible(open, () => setOpen(false), ref);
	const current = options.find((option) => option.value === value);
	return (
		<div ref={ref} className="relative">
			<span className="mb-1 block text-xs font-medium text-fg-muted">{label}</span>
			<button
				type="button"
				disabled={disabled}
				aria-haspopup="listbox"
				aria-expanded={open}
				onClick={() => setOpen((value) => !value)}
				className="flex w-full items-center justify-between gap-2 rounded-full border border-line bg-canvas px-4 py-2 text-left text-sm outline-none focus:border-teal-500 disabled:opacity-60"
			>
				<span className="truncate">{current?.label ?? value}</span>
				<span aria-hidden className="text-fg-muted">▾</span>
			</button>
			{open ? (
				<ul
					role="listbox"
					aria-label={label}
					className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-2xl border border-line bg-surface p-1 shadow-lg"
				>
					{options.map((option) => (
						<li key={option.value}>
							<button
								type="button"
								role="option"
								aria-selected={option.value === value}
								onClick={() => {
									onChange(option.value);
									setOpen(false);
								}}
								className={`block w-full rounded-xl px-3 py-2 text-left text-sm hover:bg-surface-muted ${
									option.value === value ? "font-semibold" : ""
								}`}
							>
								{option.label}
							</button>
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}

export function formatStatValue(
	value: number,
	unit: "count" | "bytes" | "usd_micros" | "tokens" | undefined,
	locale: string,
): string {
	if (unit === "bytes") {
		const units = ["B", "KB", "MB", "GB", "TB"];
		let amount = value;
		let index = 0;
		while (amount >= 1024 && index < units.length - 1) {
			amount /= 1024;
			index += 1;
		}
		return `${new Intl.NumberFormat(locale, { maximumFractionDigits: index ? 1 : 0 }).format(amount)} ${units[index]}`;
	}
	if (unit === "usd_micros") {
		return new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(value / 1_000_000);
	}
	return new Intl.NumberFormat(locale).format(value);
}
