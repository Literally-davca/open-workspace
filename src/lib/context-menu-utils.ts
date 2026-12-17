/**
 * Pure helpers for the app-wide context menu (src/components/context-menu.tsx):
 * viewport clamping and keyboard navigation, kept DOM-free so they are unit
 * testable.
 */

export type MenuSize = { width: number; height: number };
export type ViewportSize = { width: number; height: number };

/**
 * Places a menu at (x, y), flipping it to the other side of the cursor when
 * it would overflow the viewport and clamping it inside with an 8px margin.
 */
export function clampMenuPosition(
	x: number,
	y: number,
	menu: MenuSize,
	viewport: ViewportSize,
	margin = 8,
): { x: number; y: number } {
	let left = x;
	let top = y;
	if (left + menu.width > viewport.width - margin) left = x - menu.width;
	if (top + menu.height > viewport.height - margin) top = y - menu.height;
	left = Math.max(margin, Math.min(left, Math.max(margin, viewport.width - menu.width - margin)));
	top = Math.max(margin, Math.min(top, Math.max(margin, viewport.height - menu.height - margin)));
	return { x: left, y: top };
}

/**
 * Next enabled index when moving by `delta` (wrapping). Returns -1 when no
 * item is enabled. `current` may be -1 (nothing focused yet).
 */
export function moveMenuIndex(disabled: boolean[], current: number, delta: 1 | -1): number {
	const count = disabled.length;
	if (count === 0 || disabled.every(Boolean)) return -1;
	let index = current;
	for (let step = 0; step < count; step += 1) {
		index = (((index + delta) % count) + count) % count;
		if (!disabled[index]) return index;
	}
	return -1;
}

/** First/last enabled index, or -1 when none is enabled. */
export function edgeMenuIndex(disabled: boolean[], edge: "first" | "last"): number {
	if (edge === "first") return disabled.findIndex((entry) => !entry);
	for (let index = disabled.length - 1; index >= 0; index -= 1) {
		if (!disabled[index]) return index;
	}
	return -1;
}

/**
 * Typeahead: next enabled item (after `current`, wrapping) whose label starts
 * with `char`, case-insensitively. Returns -1 when nothing matches.
 */
export function typeaheadMenuIndex(labels: string[], disabled: boolean[], current: number, char: string): number {
	const needle = char.toLowerCase();
	for (let step = 1; step <= labels.length; step += 1) {
		const index = (current + step) % labels.length;
		if (!disabled[index] && labels[index]!.toLowerCase().startsWith(needle)) return index;
	}
	return -1;
}

/**
 * Whether the native browser menu must be kept for this target: text fields
 * and editable regions (spellcheck, paste, …), selects, and anything a
 * surface explicitly opted out with `data-native-context-menu`.
 */
export const NATIVE_CONTEXT_MENU_SELECTOR =
	'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [data-native-context-menu]';
