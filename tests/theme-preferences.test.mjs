import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, ".tmp-theme-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "theme.mjs");

await build({
	stdin: {
		contents: `
			export * from "./src/components/theme-utils.ts";
			export { buildUniverTheme } from "./src/lib/workspace/univer-theme.ts";
		`,
		resolveDir: root,
		loader: "ts",
	},
	outfile,
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	logLevel: "silent",
	alias: { "@": join(root, "src") },
});

const theme = await import(pathToFileURL(outfile).href);

// --- colour helpers ---------------------------------------------------------

function oklchToSrgb(L, C, h) {
	const hr = (h * Math.PI) / 180;
	const a = C * Math.cos(hr);
	const b = C * Math.sin(hr);
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
	const linear = [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
	];
	return linear.map((x) => {
		const clamped = Math.max(0, Math.min(1, x));
		return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
	});
}

function parseOklch(value) {
	const match = value.match(/oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/);
	assert.ok(match, `not an oklch colour: ${value}`);
	return oklchToSrgb(Number(match[1]), Number(match[2]), Number(match[3]));
}

function parseHex(value) {
	const match = value.match(/^#([0-9a-f]{6})$/i);
	assert.ok(match, `not a hex colour: ${value}`);
	return [0, 2, 4].map((i) => parseInt(match[1].slice(i, i + 2), 16) / 255);
}

function luminance([r, g, b]) {
	const lin = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
	return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(fg, bg) {
	const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
	return (hi + 0.05) / (lo + 0.05);
}

// --- preferences ------------------------------------------------------------

test("theme definitions cover light, dark and the extra themes", () => {
	assert.deepEqual(theme.THEME_IDS, ["light", "dark", "midnight", "forest", "beige", "contrast"]);
	assert.equal(theme.isDarkTheme("midnight"), true);
	assert.equal(theme.isDarkTheme("forest"), true);
	assert.equal(theme.isDarkTheme("contrast"), true);
	assert.equal(theme.isDarkTheme("beige"), false);
	assert.equal(theme.isDarkTheme("light"), false);
});

test("parseThemePreferences validates and drops unknown entries", () => {
	assert.deepEqual(
		theme.parseThemePreferences({ global: "midnight", modules: { sheets: "forest", bogus: "dark", mail: "nope" }, updatedAt: 42 }),
		{ global: "midnight", modules: { sheets: "forest" }, updatedAt: 42 },
	);
	assert.equal(theme.parseThemePreferences({ global: "bogus", modules: {} }), null);
	assert.equal(theme.parseThemePreferences(null), null);
	assert.equal(theme.parseThemePreferences("dark"), null);
});

test("routes map to their app for per-app overrides", () => {
	assert.equal(theme.themeModuleForPath("/sheets/abc"), "sheets");
	assert.equal(theme.themeModuleForPath("/inbox"), "mail");
	assert.equal(theme.themeModuleForPath("/drive/folder/1"), "drive");
	assert.equal(theme.themeModuleForPath("/craft/vectorcraft/1"), "vectorcraft");
	assert.equal(theme.themeModuleForPath("/settings/appearance"), null);
	assert.equal(theme.themeModuleForPath("/overview"), null);
	assert.equal(theme.themeModuleForPath("/sheetsx"), null);
});

test("effective preference prefers the app override, then global", () => {
	const prefs = { global: "beige", modules: { sheets: "contrast" }, updatedAt: 1 };
	assert.equal(theme.effectiveThemePreference(prefs, "/sheets/1"), "contrast");
	assert.equal(theme.effectiveThemePreference(prefs, "/docs/1"), "beige");
	assert.equal(theme.resolveTheme("system", true), "dark");
	assert.equal(theme.resolveTheme("system", false), "light");
	assert.equal(theme.resolveTheme("forest", false), "forest");
});

test("bootstrap script carries every theme and route (pre-paint application)", () => {
	for (const id of theme.THEME_IDS) assert.ok(theme.themeBootstrapScript.includes(`"${id}"`), id);
	for (const module of theme.THEME_MODULES) {
		for (const route of module.routes) assert.ok(theme.themeBootstrapScript.includes(`"${route}"`), route);
	}
	assert.ok(theme.themeBootstrapScript.includes("data-theme") || theme.themeBootstrapScript.includes("dataset.theme"));
});

// --- contrast ---------------------------------------------------------------

test("theme text and accent meet WCAG AA on canvas and shell", () => {
	for (const definition of theme.THEME_DEFINITIONS) {
		const { shell, canvas, surface, ink, accent } = definition.preview;
		assert.ok(contrast(parseOklch(ink), parseOklch(canvas)) >= 4.5, `${definition.id} ink/canvas`);
		assert.ok(contrast(parseOklch(ink), parseOklch(shell)) >= 4.5, `${definition.id} ink/shell`);
		assert.ok(contrast(parseOklch(ink), parseOklch(surface)) >= 4.5, `${definition.id} ink/surface`);
		assert.ok(contrast(parseOklch(accent), parseOklch(canvas)) >= 4.5, `${definition.id} accent/canvas`);
	}
});

test("OpenSheets Univer colours meet WCAG AA for text in every theme", () => {
	const stubDefault = { gray: {}, primary: {} };
	for (const definition of theme.THEME_DEFINITIONS) {
		const univer = theme.buildUniverTheme(definition.id, stubDefault);
		const cellBg = parseHex(univer.gray[0]);
		const headerBg = parseHex(univer.gray[50]);
		const cellText = parseHex(univer.gray[900]);
		const mutedText = parseHex(univer.gray[500]);
		const gridlineBase = parseHex(univer.gray[200]);
		// Univer draws gridlines as mix(gray.200, gray.900, 7%).
		const gridline = gridlineBase.map((channel, i) => channel + (cellText[i] - channel) * 0.07);
		assert.ok(contrast(cellText, cellBg) >= 4.5, `${definition.id} cell text`);
		assert.ok(contrast(cellText, headerBg) >= 4.5, `${definition.id} header text`);
		assert.ok(contrast(mutedText, cellBg) >= 4.5, `${definition.id} muted text`);
		assert.ok(contrast(gridline, cellBg) >= 1.9, `${definition.id} gridline visibility`);
		// Selection / primary button fill against the cell background.
		assert.ok(contrast(parseHex(univer.primary[600]), cellBg) >= 3, `${definition.id} primary on cells`);
		// Primary button label is gray.0 on primary.600.
		assert.ok(contrast(cellBg, parseHex(univer.primary[600])) >= 4.5, `${definition.id} primary button label`);
	}
});

test("globals.css defines every extra theme and the sheet tokens", () => {
	const css = readFileSync(join(root, "src/app/globals.css"), "utf8");
	for (const id of ["midnight", "forest", "beige", "contrast"]) {
		assert.ok(css.includes(`html[data-theme="${id}"]`), id);
	}
	for (const token of ["--ep-sheet-cell-bg", "--ep-sheet-header-bg", "--ep-sheet-gridline", "--ep-sheet-toolbar-bg", "--ep-sheet-formula-bg"]) {
		assert.ok(css.includes(token), token);
	}
});

// --- i18n -------------------------------------------------------------------

test("theme labels exist in English and Czech", () => {
	const en = JSON.parse(readFileSync(join(root, "src/lib/i18n/en.json"), "utf8"));
	const cs = JSON.parse(readFileSync(join(root, "public/locales/cs.json"), "utf8"));
	const keys = [
		...theme.THEME_DEFINITIONS.map((definition) => definition.labelKey),
		...theme.THEME_MODULES.map((module) => module.labelKey),
		"settings.theme.system",
		"settings.theme.perApp",
		"settings.theme.perAppDescription",
		"settings.theme.perAppNone",
		"settings.theme.perAppCount",
		"settings.theme.inherit",
	];
	for (const key of keys) {
		assert.ok(en[key], `en missing ${key}`);
		assert.ok(cs[key], `cs missing ${key}`);
	}
});
