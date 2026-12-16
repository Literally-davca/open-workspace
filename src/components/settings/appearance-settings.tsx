"use client";

import { Select, SettingRow } from "@/design-system";
import { useSyncExternalStore } from "react";
import { useLanguage } from "@/components/language-provider";
import {
	isThemePreference,
	readThemePreferences,
	saveModuleThemePreference,
	saveThemePreference,
	THEME_CHANGED_EVENT,
	THEME_DEFINITIONS,
	THEME_MODULES,
	type ThemeDefinition,
	type ThemePreferences,
} from "@/components/theme-utils";

// useSyncExternalStore needs a stable snapshot: cache by the stored JSON.
let cachedRaw: string | null = null;
let cachedPreferences: ThemePreferences | null = null;
function readPreferencesSnapshot(): ThemePreferences {
	let raw: string | null = null;
	try {
		raw = localStorage.getItem("mailflare-theme-preferences");
	} catch {
		raw = null;
	}
	if (raw !== cachedRaw || !cachedPreferences) {
		cachedRaw = raw;
		cachedPreferences = readThemePreferences();
	}
	return cachedPreferences;
}

function subscribeThemePreferences(onChange: () => void) {
	window.addEventListener(THEME_CHANGED_EVENT, onChange);
	window.addEventListener("storage", onChange);
	return () => {
		window.removeEventListener(THEME_CHANGED_EVENT, onChange);
		window.removeEventListener("storage", onChange);
	};
}

const serverPreferences = (): ThemePreferences => ({ global: "system", modules: {}, updatedAt: 0 });

/** Small window drawing in the theme's own colours. */
function ThemePreview({ theme }: { theme: ThemeDefinition }) {
	const { preview } = theme;
	return (
		<span aria-hidden="true" className="flex h-full w-full p-1.5" style={{ background: preview.shell }}>
			<span className="flex flex-1 overflow-hidden rounded-sm" style={{ background: preview.canvas }}>
				<span className="w-2.5 shrink-0" style={{ background: preview.surface }} />
				<span className="flex flex-1 flex-col gap-1 p-1.5">
					<span className="h-1 w-1/2 rounded-full" style={{ background: preview.accent }} />
					<span className="h-1 w-3/4 rounded-full" style={{ background: preview.ink, opacity: 0.75 }} />
					<span className="h-1 w-2/3 rounded-full" style={{ background: preview.ink, opacity: 0.45 }} />
					<span className="h-1 w-1/3 rounded-full" style={{ background: preview.ink, opacity: 0.45 }} />
				</span>
			</span>
		</span>
	);
}

function SystemPreview() {
	const light = THEME_DEFINITIONS[0];
	const dark = THEME_DEFINITIONS[1];
	return (
		<span aria-hidden="true" className="relative block h-full w-full">
			<ThemePreview theme={light} />
			<span className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">
				<ThemePreview theme={dark} />
			</span>
		</span>
	);
}

export function AppearanceSettings() {
	const { t } = useLanguage();
	const preferences = useSyncExternalStore(subscribeThemePreferences, readPreferencesSnapshot, serverPreferences);
	const overrideCount = Object.keys(preferences.modules).length;

	const options = [
		{ value: "system" as const, label: t("settings.theme.system"), preview: <SystemPreview /> },
		...THEME_DEFINITIONS.map((theme) => ({
			value: theme.id,
			label: t(theme.labelKey),
			preview: <ThemePreview theme={theme} />,
		})),
	];

	return (
		<>
			<SettingRow label={t("settings.theme.label")} description={t("settings.theme.description")} info={t("settings.theme.descriptionInfo")} wide>
				<div role="radiogroup" aria-label={t("settings.theme.label")} className="grid grid-cols-3 gap-2 sm:grid-cols-4">
					{options.map((option) => {
						const selected = preferences.global === option.value;
						return (
							<label
								key={option.value}
								title={option.label}
								className="flex cursor-pointer flex-col gap-1.5 rounded-lg has-focus-visible:ring-2 has-focus-visible:ring-focus has-focus-visible:ring-offset-2"
							>
								<input
									type="radio"
									name="workspace-theme"
									value={option.value}
									aria-label={option.label}
									checked={selected}
									onChange={() => saveThemePreference(option.value)}
									className="sr-only"
								/>
								<span
									aria-hidden="true"
									className={`block h-14 w-full overflow-hidden rounded-lg border-2 transition-[border-color] duration-150 ${
										selected ? "border-accent" : "border-line hover:border-line-strong"
									}`}
								>
									{option.preview}
								</span>
								<span aria-hidden="true" className={`text-center text-xs leading-tight ${selected ? "font-semibold text-fg" : "text-fg-muted"}`}>
									{option.label}
								</span>
							</label>
						);
					})}
				</div>
			</SettingRow>
			<SettingRow label={t("settings.theme.perApp")} description={t("settings.theme.perAppDescription")} wide>
				<details className="group w-full">
					<summary className="cursor-pointer list-none text-sm font-medium text-fg-body hover:text-fg [&::-webkit-details-marker]:hidden">
						{overrideCount > 0
							? t("settings.theme.perAppCount", { count: overrideCount })
							: t("settings.theme.perAppNone")}
						<span aria-hidden="true" className="ml-1 inline-block transition-transform duration-150 group-open:rotate-90">›</span>
					</summary>
					<ul className="mt-3 space-y-1.5">
						{THEME_MODULES.map((module) => (
							<li key={module.id} className="flex items-center justify-between gap-3">
								<span className="min-w-0 truncate text-sm text-fg-body">{t(module.labelKey)}</span>
								<Select
									aria-label={`${t(module.labelKey)}: ${t("settings.theme.label")}`}
									value={preferences.modules[module.id] ?? ""}
									onChange={(event) => {
										const value = event.target.value;
										saveModuleThemePreference(module.id, isThemePreference(value) ? value : null);
									}}
									containerClassName="w-44 shrink-0"
								>
									<option value="">{t("settings.theme.inherit")}</option>
									<option value="system">{t("settings.theme.system")}</option>
									{THEME_DEFINITIONS.map((theme) => (
										<option key={theme.id} value={theme.id}>
											{t(theme.labelKey)}
										</option>
									))}
								</Select>
							</li>
						))}
					</ul>
				</details>
			</SettingRow>
		</>
	);
}
