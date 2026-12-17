/**
 * Shared colour palette for editor text/highlight/shape colours:
 * a Google-Docs-style hue × shade grid plus a greyscale row, custom
 * hex parsing and a small recent-colours store in localStorage.
 */

const HUES = [0, 24, 45, 70, 110, 150, 180, 205, 230, 262, 292, 325] as const;
/** Lightness steps from near-white tint to deep shade. */
const LIGHTNESS = [92, 82, 70, 58, 46, 36, 26] as const;

function hslToHex(h: number, s: number, l: number): string {
	const sat = s / 100;
	const light = l / 100;
	const k = (n: number) => (n + h / 30) % 12;
	const a = sat * Math.min(light, 1 - light);
	const channel = (n: number) =>
		Math.round(255 * (light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));
	return `#${[channel(0), channel(8), channel(4)]
		.map((value) => value.toString(16).padStart(2, "0"))
		.join("")}`;
}

/** Rows of swatches: greyscale first, then one row per lightness step. */
export const COLOR_PALETTE: string[][] = [
	["#ffffff", "#f1f3f4", "#dadce0", "#bdc1c6", "#9aa0a6", "#80868b", "#5f6368", "#3c4043", "#202124", "#000000", "#f8f9fa", "#e8eaed"],
	...LIGHTNESS.map((lightness) =>
		HUES.map((hue) => hslToHex(hue, lightness > 80 ? 85 : lightness < 30 ? 65 : 78, lightness)),
	),
];

/** Normalizes "#rgb", "rgb", "#rrggbb" (any case) to "#rrggbb", else null. */
export function normalizeHexColor(value: string): string | null {
	const trimmed = value.trim().replace(/^#/, "");
	if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
		return `#${[...trimmed].map((char) => char + char).join("").toLowerCase()}`;
	}
	if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed.toLowerCase()}`;
	return null;
}

const RECENT_KEY = "ep-recent-colors";
const MAX_RECENT = 12;

export function readRecentColors(): string[] {
	try {
		const raw = localStorage.getItem(RECENT_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed
			.map((value) => (typeof value === "string" ? normalizeHexColor(value) : null))
			.filter((value): value is string => value !== null)
			.slice(0, MAX_RECENT);
	} catch {
		return [];
	}
}

/** Prepends a colour to the recent list (deduped, capped) and returns it. */
export function rememberColor(color: string): string[] {
	const normalized = normalizeHexColor(color);
	if (!normalized) return readRecentColors();
	const next = [normalized, ...readRecentColors().filter((entry) => entry !== normalized)].slice(
		0,
		MAX_RECENT,
	);
	try {
		localStorage.setItem(RECENT_KEY, JSON.stringify(next));
	} catch {
		// Storage may be unavailable (private mode); recents are best-effort.
	}
	return next;
}
