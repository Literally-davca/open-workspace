import type { Theme } from "@univerjs/presets";
import { isThemeId, type ThemeId } from "@/components/theme-utils";

/**
 * Univer theme per workspace theme.
 *
 * Univer paints the sheet on canvas from a theme object (cell text is
 * `gray.900`, the row/column headers `gray.50`, gridlines a mix of
 * `gray.200`/`gray.900`, selection `primary.600`) and injects the same values
 * as `--univer-*` CSS variables for its toolbar, formula bar and popovers.
 * Its built-in dark mode only inverts canvas colours, which left gridlines
 * near-black on the dark shell and cells unreadable, so instead each
 * workspace theme supplies a full gray + primary scale here and Univer's own
 * dark mode stays off. The hex values are the sRGB equivalents of the OKLCH
 * `--ep-sheet-*` / surface tokens in `src/app/globals.css`:
 *
 *   gray.0    cell background        gray.400  muted icons
 *   gray.50   header background      gray.500  muted text (AA on cells)
 *   gray.100  hover surface          gray.600  secondary text
 *   gray.200  gridline / border      gray.700–900  strong text → cell text
 *   gray.300  freeze line / border   primary.*  accent scale of the theme
 *
 * Contrast (WCAG): cell text ≥ 13.5:1, header text ≥ 12:1, muted text
 * ≥ 5.9:1 and gridlines ≥ 1.97:1 (≥ 2.7:1 in dark themes) against the cell
 * background in every theme; `tests/theme-preferences.test.mjs` checks the
 * text pairs.
 */

type Scale = Record<string, string>;

const GRAY_SCALES: Record<ThemeId, Scale> = {
	light: {
		0: "#fdfeff", 50: "#e8edf4", 100: "#e2e9f0", 200: "#bfc5cc", 300: "#a5acb4", 400: "#7a8189",
		500: "#5d646c", 600: "#474e55", 700: "#323940", 800: "#21272e", 900: "#11171d", 1000: "#020306",
	},
	dark: {
		0: "#1d1f22", 50: "#24272a", 100: "#2d3134", 200: "#53595f", 300: "#6a6f76", 400: "#878d93",
		500: "#a2a8af", 600: "#b6bbc1", 700: "#d2d6db", 800: "#e3e6ea", 900: "#e9ebee", 1000: "#ffffff",
	},
	midnight: {
		0: "#111b2e", 50: "#1b2538", 100: "#232e41", 200: "#4b5b77", 300: "#63728c", 400: "#8290a8",
		500: "#9ca8be", 600: "#b0bbce", 700: "#cdd6e7", 800: "#dfe7f4", 900: "#e1e8f6", 1000: "#ffffff",
	},
	forest: {
		0: "#132217", 50: "#1d2c21", 100: "#263529", 200: "#4a6250", 300: "#637868", 400: "#829586",
		500: "#9aad9f", 600: "#afbfb3", 700: "#cddacf", 800: "#deeae0", 900: "#e0ece2", 1000: "#ffffff",
	},
	beige: {
		0: "#fff9f1", 50: "#f3e2cb", 100: "#efddc4", 200: "#c7b49c", 300: "#aa9880", 400: "#85755f",
		500: "#685a46", 600: "#554836", 700: "#413626", 800: "#322718", 900: "#281d0e", 1000: "#0f0801",
	},
	contrast: {
		0: "#090909", 50: "#161616", 100: "#242424", 200: "#868686", 300: "#a4a4a4", 400: "#bebebe",
		500: "#d1d1d1", 600: "#dedede", 700: "#eeeeee", 800: "#f8f8f8", 900: "#ffffff", 1000: "#ffffff",
	},
};

const PRIMARY_SCALES: Record<ThemeId, Scale> = {
	light: {
		50: "#e4f4ff", 100: "#cde8ff", 200: "#abd5ff", 300: "#82bcfc", 400: "#589ce6",
		500: "#3580cd", 600: "#1767b3", 700: "#035397", 800: "#014077", 900: "#002e59",
	},
	dark: {
		50: "#0f2f50", 100: "#123e6a", 200: "#0e518f", 300: "#1364b0", 400: "#2479cc",
		500: "#4092e7", 600: "#61acfd", 700: "#8cc5ff", 800: "#b7dbff", 900: "#d0e7ff",
	},
	midnight: {
		50: "#1a2d51", 100: "#223b6c", 200: "#294c91", 300: "#345fb2", 400: "#4474cf",
		500: "#5b8cea", 600: "#76a6ff", 700: "#9ac1ff", 800: "#bfd8ff", 900: "#d4e5ff",
	},
	forest: {
		50: "#0a371b", 100: "#074a24", 200: "#00612c", 300: "#007938", 400: "#008f48",
		500: "#32a85f", 600: "#59c07b", 700: "#89d69e", 800: "#b6e5c1", 900: "#cfeed6",
	},
	beige: {
		50: "#ffece2", 100: "#ffdbcb", 200: "#ffc0a8", 300: "#f39f7f", 400: "#da7b55",
		500: "#c05c32", 600: "#a54417", 700: "#8a3204", 800: "#6d2602", 900: "#511900",
	},
	contrast: {
		50: "#362e00", 100: "#483d00", 200: "#604f00", 300: "#776300", 400: "#8d7700",
		500: "#a59000", 600: "#bda929", 700: "#d1c36b", 800: "#e2d9a4", 900: "#ebe6c4",
	},
};

/** The workspace theme currently stamped on `<html>` by theme-utils. */
export function currentThemeId(): ThemeId {
	if (typeof document === "undefined") return "light";
	const id = document.documentElement.dataset.theme;
	return isThemeId(id) ? id : document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/**
 * A complete Univer theme for a workspace theme: the default theme with the
 * gray and primary scales replaced (status palettes stay Univer's).
 */
export function buildUniverTheme(themeId: ThemeId, defaultTheme: Theme): Theme {
	return {
		...defaultTheme,
		gray: { ...defaultTheme.gray, ...GRAY_SCALES[themeId] },
		primary: { ...defaultTheme.primary, ...PRIMARY_SCALES[themeId] },
	};
}
