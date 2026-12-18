/**
 * Locale for anything that renders words (month/weekday names, date styles):
 * the UI language itself, never the device language. An English UI on a Czech
 * device must not show "prosinec" in the calendar header. Bare `en` maps to
 * en-GB so `Intl` does not silently assume en-US conventions.
 */
export function uiLocale(appLocale: string | undefined): string {
	if (!appLocale) return "en-GB";
	if (appLocale === "en") return "en-GB";
	return appLocale === "cs" ? "cs-CZ" : appLocale;
}

/**
 * Regional conventions (decimal separator, number grouping) for a UI
 * language. A language with its own conventions (`cs`, `de`, `pt-BR`, …)
 * keeps them; bare `en` has none of its own — `Intl` silently reads it as
 * en-US — so it follows the device's preferred language instead. That keeps
 * an English UI on a Czech device showing `1,5` in the sheet grid and its
 * charts. Words (month names) use uiLocale above, not this.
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
