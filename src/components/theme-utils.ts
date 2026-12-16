import type { TranslationKey } from "@/lib/i18n/types";

/**
 * Workspace themes.
 *
 * A theme is a set of OKLCH design tokens in `src/app/globals.css`, scoped by
 * `html[data-theme="<id>"]` and using the same token names as the desktop
 * `theme.css` (`--background`, `--card`, `--ep-surface-1`, `--ep-ink`, …), so a
 * palette can be carried between web and desktop. Dark themes also keep the
 * `.dark` class on `<html>`: Tailwind's `dark:` variant and the palette remap
 * in globals.css key off it, and each dark theme then only overrides the
 * tokens that differ from the default dark palette.
 *
 * The user picks one global theme and may override it per app (module). The
 * preference lives in the account (`/api/profile/theme`, table
 * `ep_user_theme_preferences`) and is mirrored to localStorage so the
 * bootstrap script in `<head>` can apply it before first paint (no FOUC);
 * `ThemeSync` reconciles the two and re-applies on route changes.
 */

export type ThemeId = "light" | "dark" | "midnight" | "forest" | "beige" | "contrast";

/** What the user can pick: a concrete theme, or follow the operating system. */
export type ThemePreference = ThemeId | "system";

export type ThemeModuleId =
	| "drive"
	| "mail"
	| "docs"
	| "sheets"
	| "slides"
	| "calendar"
	| "contacts"
	| "meet"
	| "chat"
	| "forms"
	| "keep"
	| "tasks"
	| "booking"
	| "pdfcraft"
	| "figcraft"
	| "photocraft"
	| "vectorcraft"
	| "designcraft";

export interface ThemePreferences {
	global: ThemePreference;
	/** Per-app overrides; a missing module inherits the global theme. */
	modules: Partial<Record<ThemeModuleId, ThemePreference>>;
	/** Epoch ms of the last local change; reconciles localStorage vs the account copy. */
	updatedAt: number;
}

export const THEME_STORAGE_KEY = "mailflare-theme";
export const THEME_PREFERENCES_STORAGE_KEY = "mailflare-theme-preferences";
export const THEME_CHANGED_EVENT = "mailflare:theme-changed";

export interface ThemeDefinition {
	id: ThemeId;
	dark: boolean;
	labelKey: TranslationKey;
	/** Swatches for the settings preview; mirror the tokens in globals.css. */
	preview: { shell: string; canvas: string; surface: string; ink: string; accent: string };
}

export const THEME_DEFINITIONS: ThemeDefinition[] = [
	{
		id: "light",
		dark: false,
		labelKey: "settings.theme.light",
		preview: {
			shell: "oklch(0.968 0.008 252)",
			canvas: "oklch(0.996 0.002 252)",
			surface: "oklch(0.945 0.011 252)",
			ink: "oklch(0.20 0.016 252)",
			accent: "oklch(0.54 0.19 252)",
		},
	},
	{
		id: "dark",
		dark: true,
		labelKey: "settings.theme.dark",
		preview: {
			shell: "oklch(0.214 0.006 252)",
			canvas: "oklch(0.19 0.005 252)",
			surface: "oklch(0.272 0.007 252)",
			ink: "oklch(0.905 0.005 252)",
			accent: "oklch(0.80 0.09 252)",
		},
	},
	{
		id: "midnight",
		dark: true,
		labelKey: "settings.theme.midnight",
		preview: {
			shell: "oklch(0.155 0.045 262)",
			canvas: "oklch(0.185 0.042 262)",
			surface: "oklch(0.265 0.038 262)",
			ink: "oklch(0.93 0.02 262)",
			accent: "oklch(0.75 0.13 262)",
		},
	},
	{
		id: "forest",
		dark: true,
		labelKey: "settings.theme.forest",
		preview: {
			shell: "oklch(0.165 0.035 152)",
			canvas: "oklch(0.195 0.032 152)",
			surface: "oklch(0.275 0.028 152)",
			ink: "oklch(0.93 0.018 152)",
			accent: "oklch(0.76 0.13 152)",
		},
	},
	{
		id: "beige",
		dark: false,
		labelKey: "settings.theme.beige",
		preview: {
			shell: "oklch(0.935 0.032 75)",
			canvas: "oklch(0.985 0.012 75)",
			surface: "oklch(0.92 0.035 75)",
			ink: "oklch(0.24 0.03 75)",
			accent: "oklch(0.50 0.14 42)",
		},
	},
	{
		id: "contrast",
		dark: true,
		labelKey: "settings.theme.contrast",
		preview: {
			shell: "oklch(0.05 0 252)",
			canvas: "oklch(0.09 0 252)",
			surface: "oklch(0.20 0 252)",
			ink: "oklch(1 0 252)",
			accent: "oklch(0.90 0.18 100)",
		},
	},
];

export const THEME_IDS = THEME_DEFINITIONS.map((theme) => theme.id);

const DARK_THEME_IDS: ReadonlySet<string> = new Set(THEME_DEFINITIONS.filter((theme) => theme.dark).map((theme) => theme.id));

export function isDarkTheme(id: ThemeId): boolean {
	return DARK_THEME_IDS.has(id);
}

export function isThemeId(value: unknown): value is ThemeId {
	return typeof value === "string" && (THEME_IDS as string[]).includes(value);
}

export function isThemePreference(value: unknown): value is ThemePreference {
	return value === "system" || isThemeId(value);
}

/**
 * Apps that can carry their own theme, with the route prefixes that belong to
 * them. Everything else (overview, settings, admin, auth, help) follows the
 * global theme. Keep in step with `WORKSPACE_MODULES` in
 * `src/lib/workspace/modules.ts`.
 */
export const THEME_MODULES: { id: ThemeModuleId; labelKey: TranslationKey; routes: string[] }[] = [
	{ id: "drive", labelKey: "apps.drive", routes: ["/drive", "/shared-drives"] },
	{
		id: "mail",
		labelKey: "apps.email",
		routes: [
			"/inbox", "/compose", "/drafts", "/sent", "/spam", "/trash", "/starred", "/snoozed",
			"/scheduled", "/archived", "/promotions", "/labels", "/folders", "/email-accounts",
			"/subscriptions", "/import-export",
		],
	},
	{ id: "docs", labelKey: "apps.docs", routes: ["/docs"] },
	{ id: "sheets", labelKey: "apps.sheets", routes: ["/sheets"] },
	{ id: "slides", labelKey: "apps.slides", routes: ["/slides"] },
	{ id: "calendar", labelKey: "apps.calendar", routes: ["/calendar"] },
	{ id: "contacts", labelKey: "apps.contacts", routes: ["/contacts"] },
	{ id: "meet", labelKey: "apps.meet", routes: ["/meet", "/calls"] },
	{ id: "chat", labelKey: "apps.chat", routes: ["/chat"] },
	{ id: "forms", labelKey: "apps.forms", routes: ["/forms"] },
	{ id: "keep", labelKey: "apps.keep", routes: ["/keep"] },
	{ id: "tasks", labelKey: "apps.tasks", routes: ["/tasks"] },
	{ id: "booking", labelKey: "apps.booking", routes: ["/booking", "/book"] },
	{ id: "pdfcraft", labelKey: "apps.pdfcraft", routes: ["/craft/pdfcraft"] },
	{ id: "figcraft", labelKey: "apps.figcraft", routes: ["/craft/figcraft"] },
	{ id: "photocraft", labelKey: "apps.photocraft", routes: ["/craft/photocraft"] },
	{ id: "vectorcraft", labelKey: "apps.vectorcraft", routes: ["/craft/vectorcraft"] },
	{ id: "designcraft", labelKey: "apps.designcraft", routes: ["/craft/designcraft"] },
];

export const THEME_MODULE_IDS = THEME_MODULES.map((module) => module.id);

export function isThemeModuleId(value: unknown): value is ThemeModuleId {
	return typeof value === "string" && (THEME_MODULE_IDS as string[]).includes(value);
}

/** The app a route belongs to, or null when it follows the global theme. */
export function themeModuleForPath(pathname: string): ThemeModuleId | null {
	for (const module of THEME_MODULES) {
		for (const route of module.routes) {
			if (pathname === route || pathname.startsWith(`${route}/`)) return module.id;
		}
	}
	return null;
}

export const DEFAULT_THEME_PREFERENCES: ThemePreferences = { global: "system", modules: {}, updatedAt: 0 };

/** Validate an untrusted preferences value (localStorage, API response). */
export function parseThemePreferences(value: unknown): ThemePreferences | null {
	if (!value || typeof value !== "object") return null;
	const raw = value as Record<string, unknown>;
	if (!isThemePreference(raw.global)) return null;
	const modules: ThemePreferences["modules"] = {};
	if (raw.modules && typeof raw.modules === "object") {
		for (const [moduleId, preference] of Object.entries(raw.modules as Record<string, unknown>)) {
			if (isThemeModuleId(moduleId) && isThemePreference(preference)) modules[moduleId] = preference;
		}
	}
	const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;
	return { global: raw.global, modules, updatedAt };
}

export function readThemePreferences(): ThemePreferences {
	if (typeof window === "undefined") return DEFAULT_THEME_PREFERENCES;
	try {
		const saved = parseThemePreferences(JSON.parse(localStorage.getItem(THEME_PREFERENCES_STORAGE_KEY) ?? "null"));
		if (saved) return saved;
		// Legacy single-value key from before themes existed.
		const legacy = localStorage.getItem(THEME_STORAGE_KEY);
		if (legacy === "light" || legacy === "dark") return { global: legacy, modules: {}, updatedAt: 0 };
	} catch {
		// Storage can be unavailable in private windows; fall through to the default.
	}
	return DEFAULT_THEME_PREFERENCES;
}

/** The concrete theme a preference resolves to ("system" follows the OS). */
export function resolveTheme(preference: ThemePreference, systemDark?: boolean): ThemeId {
	if (preference !== "system") return preference;
	const dark = systemDark ?? (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches);
	return dark ? "dark" : "light";
}

/** The preference in effect on a route: the app override, else the global pick. */
export function effectiveThemePreference(preferences: ThemePreferences, pathname: string): ThemePreference {
	const moduleId = themeModuleForPath(pathname);
	return (moduleId && preferences.modules[moduleId]) || preferences.global;
}

export function applyResolvedTheme(id: ThemeId): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	const dark = isDarkTheme(id);
	root.dataset.theme = id;
	root.classList.toggle("dark", dark);
	root.classList.toggle("light", !dark);
	root.style.colorScheme = dark ? "dark" : "light";
}

/** Apply the theme in effect for `pathname` (defaults to the current route). */
export function applyThemePreferences(preferences: ThemePreferences, pathname?: string): ThemeId {
	const path = pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/");
	const id = resolveTheme(effectiveThemePreference(preferences, path));
	applyResolvedTheme(id);
	return id;
}

export type ThemeChangeSource = "local" | "account" | "storage";

/**
 * Persist preferences to localStorage, apply them, and notify listeners.
 * `ThemeSync` mirrors "local" changes to the account; "account"/"storage"
 * changes already came from elsewhere and must not echo back.
 */
export function saveThemePreferences(preferences: ThemePreferences, source: ThemeChangeSource = "local"): void {
	try {
		localStorage.setItem(THEME_PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
		// Keep the legacy key in step for anything still reading it.
		if (preferences.global === "light" || preferences.global === "dark") {
			localStorage.setItem(THEME_STORAGE_KEY, preferences.global);
		} else {
			localStorage.removeItem(THEME_STORAGE_KEY);
		}
	} catch {
		// Storage can be unavailable in private windows; the theme still applies for this page.
	}
	applyThemePreferences(preferences);
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(THEME_CHANGED_EVENT, { detail: { preferences, source } }));
	}
}

/** Set the global theme, keeping per-app overrides. */
export function saveThemePreference(preference: ThemePreference): void {
	saveThemePreferences({ ...readThemePreferences(), global: preference, updatedAt: Date.now() });
}

/** Set or clear (null = inherit the global theme) one app's override. */
export function saveModuleThemePreference(moduleId: ThemeModuleId, preference: ThemePreference | null): void {
	const current = readThemePreferences();
	const modules = { ...current.modules };
	if (preference === null) delete modules[moduleId];
	else modules[moduleId] = preference;
	saveThemePreferences({ ...current, modules, updatedAt: Date.now() });
}

export function readThemePreference(): ThemePreference {
	return readThemePreferences().global;
}

export function applyTheme(preference: ThemePreference): void {
	applyResolvedTheme(resolveTheme(preference));
}

// Runs in <head> before paint, so the first frame already has the right theme
// (same approach as the sidebar width). It mirrors readThemePreferences +
// effectiveThemePreference + resolveTheme above; keep the route map and the
// dark-theme set in step with THEME_MODULES / THEME_DEFINITIONS (a test
// checks both).
const bootstrapRoutes = THEME_MODULES.flatMap((module) => module.routes.map((route) => [route, module.id]));
export const themeBootstrapScript = `(() => {
	try {
		var themes = ${JSON.stringify(THEME_IDS)};
		var darkThemes = ${JSON.stringify([...DARK_THEME_IDS])};
		var routes = ${JSON.stringify(bootstrapRoutes)};
		var prefs = null;
		try { prefs = JSON.parse(localStorage.getItem(${JSON.stringify(THEME_PREFERENCES_STORAGE_KEY)}) || "null"); } catch (e) {}
		var valid = function (v) { return v === "system" || themes.indexOf(v) !== -1; };
		var globalPref = prefs && valid(prefs.global) ? prefs.global : null;
		if (!globalPref) {
			var legacy = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});
			globalPref = legacy === "light" || legacy === "dark" ? legacy : "system";
		}
		var pref = globalPref;
		var path = location.pathname;
		if (prefs && prefs.modules) {
			for (var i = 0; i < routes.length; i++) {
				var route = routes[i][0];
				if (path === route || path.indexOf(route + "/") === 0) {
					var override = prefs.modules[routes[i][1]];
					if (valid(override)) pref = override;
					break;
				}
			}
		}
		var id = pref === "system"
			? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
			: pref;
		var dark = darkThemes.indexOf(id) !== -1;
		var root = document.documentElement;
		root.dataset.theme = id;
		root.classList.toggle("dark", dark);
		root.classList.toggle("light", !dark);
		root.style.colorScheme = dark ? "dark" : "light";
	} catch (e) {}
})();`;
