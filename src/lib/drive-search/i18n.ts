/*
 * Drive full-text search UI strings (EN + CS), local dictionary like
 * src/lib/guard/i18n.ts so the locale catalogs do not grow.
 */

export const DRIVE_SEARCH_STRINGS = {
	en: {
		"driveSearch.inFile": "In file",
		"driveSearch.title": "Full-text search in files",
		"driveSearch.hint": "Drive search and Ctrl+K also match text inside PDF, Office and text files (scanned PDFs and images when an OCR profile is configured).",
		"driveSearch.enabled": "Index file contents",
		"driveSearch.ocr": "Use OCR for scanned PDFs and images",
		"driveSearch.maxFileMb": "Largest indexed file (MB)",
		"driveSearch.reindex": "Reindex now",
		"driveSearch.purge": "Delete index",
		"driveSearch.indexed": "{count} files indexed",
		"driveSearch.pending": "{count} waiting / stale",
		"driveSearch.skipped": "{count} skipped",
		"driveSearch.saved": "Search settings saved.",
		"driveSearch.reindexed": "Indexed {count} files.",
		"driveSearch.purged": "Content index deleted.",
	},
	cs: {
		"driveSearch.inFile": "V souboru",
		"driveSearch.title": "Full-text vyhledávání v souborech",
		"driveSearch.hint": "Hledání v Drive i Ctrl+K najde i text uvnitř PDF, Office a textových souborů (naskenovaná PDF a obrázky při nastaveném OCR profilu).",
		"driveSearch.enabled": "Indexovat obsah souborů",
		"driveSearch.ocr": "Používat OCR pro naskenovaná PDF a obrázky",
		"driveSearch.maxFileMb": "Největší indexovaný soubor (MB)",
		"driveSearch.reindex": "Přeindexovat nyní",
		"driveSearch.purge": "Smazat index",
		"driveSearch.indexed": "Indexováno souborů: {count}",
		"driveSearch.pending": "Čeká / zastaralých: {count}",
		"driveSearch.skipped": "Přeskočeno: {count}",
		"driveSearch.saved": "Nastavení vyhledávání uloženo.",
		"driveSearch.reindexed": "Indexováno souborů: {count}.",
		"driveSearch.purged": "Index obsahu smazán.",
	},
} as const;

export type DriveSearchStringKey = keyof (typeof DRIVE_SEARCH_STRINGS)["en"];

export function driveSearchText(locale: string, key: DriveSearchStringKey, vars?: Record<string, string | number>): string {
	const table = locale.toLowerCase().startsWith("cs") ? DRIVE_SEARCH_STRINGS.cs : DRIVE_SEARCH_STRINGS.en;
	let text: string = table[key] ?? DRIVE_SEARCH_STRINGS.en[key];
	for (const [name, value] of Object.entries(vars ?? {})) text = text.replaceAll(`{${name}}`, String(value));
	return text;
}
