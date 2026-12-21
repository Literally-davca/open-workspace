"use client";

/* Shared OpenDashboards UI helpers built on top of @/design-system (no custom dropdowns). */

import { Select } from "@/design-system";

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
	return (
		<div>
			<span className="mb-1 block text-xs font-medium text-fg-muted">{label}</span>
			<Select
				aria-label={label}
				value={value}
				disabled={disabled}
				onChange={(event) => onChange(event.target.value)}
			>
				{options.map((option) => (
					<option key={option.value} value={option.value}>
						{option.label}
					</option>
				))}
			</Select>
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
