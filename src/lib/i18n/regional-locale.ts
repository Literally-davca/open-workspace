/**
 * Regional conventions (date order, decimal separator, hour cycle) for a UI
 * language. A language with its own conventions (`cs`, `de`, `pt-BR`, …)
 * keeps them; bare `en` has none of its own — `Intl` silently reads it as
 * en-US — so it follows the device's preferred language instead. That keeps
 * an English UI on a Czech device showing `17. 12. 2026` and `1,5` in the
 * calendar, the sheet grid and its charts alike, instead of mixing a US
 * date and a decimal point with comma-formatted chart axes.
 */
export function regionalLocale(
	appLocale: string | undefined,
	browserLocales?: readonly (string | undefined)[],
): string {
	if (appLocale && appLocale !== "en") {
		return appLocale === "cs" ? "cs-CZ" : appLocale;
	}
	const preferred =
		browserLocales ??
		(typeof navigator !== "undefined" ? navigator.languages : undefined);
	const first = preferred?.find((locale) => locale && locale.trim() !== "");
	// No device language to follow (server render, tests): en-GB rather than
	// the en-US `Intl` would otherwise assume for bare `en`.
	return first ?? "en-GB";
}

/** The decimal separator `regionalLocale` formats numbers with (`,` or `.`). */
export function decimalSeparator(locale: string): string {
	try {
		return (
			new Intl.NumberFormat(locale)
				.formatToParts(1.1)
				.find((part) => part.type === "decimal")?.value ?? "."
		);
	} catch {
		return ".";
	}
}
