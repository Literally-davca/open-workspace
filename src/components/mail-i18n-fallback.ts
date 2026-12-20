import type { TranslationKey } from "@/lib/i18n/types";

type Translator = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/**
 * Wave-1 UI strings go through the normal i18n mechanism, but their catalog
 * entries land separately. Until then `t()` returns the key itself, so fall
 * back to the English text passed here. Once the key exists in a catalog,
 * the translated value wins automatically.
 */
export function tx(t: Translator, key: string, english: string, vars?: Record<string, string | number>): string {
	const value = t(key as TranslationKey, vars);
	return value === key ? english.replace(/\{(\w+)\}/g, (_m, name: string) => String(vars?.[name] ?? `{${name}}`)) : value;
}
