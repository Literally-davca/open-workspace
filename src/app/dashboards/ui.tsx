"use client";

/* Shared OpenDashboards UI helpers. Selects come straight from
 * @/design-system at the call sites — no local dropdown wrapper. */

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
