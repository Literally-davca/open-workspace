import { cookies } from "next/headers";
import { getEnv } from "@/lib/cloudflare";
import { LOCALE_COOKIE, createTranslator, loadMessages, resolveLocale } from "./utils";
import type { Locale, Messages } from "./types";

/** The locale chosen in the preference cookie, for server code that must render in it. */
export async function getRequestLocale() {
	try {
		return resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
	} catch {
		// Outside a request scope (background jobs, direct handler calls in tests) there is no cookie to read.
		return resolveLocale(undefined);
	}
}

// Catalogs are static build assets; reading + parsing + flattening ~180 kB
// of JSON on every root-layout render (each full page load) was wasted work.
// Cache per locale for the life of the process; failures are not cached.
const catalogCache = new Map<Locale, Promise<Partial<Messages> | undefined>>();

/** Server-side catalog load through the static assets binding; English when the catalog cannot be read. */
export async function loadServerMessages(locale: Locale): Promise<Partial<Messages> | undefined> {
	const cached = catalogCache.get(locale);
	if (cached) return cached;
	const promise = (async () => {
		try {
			const assets = getEnv().ASSETS;
			return await loadMessages(locale, (path) => assets.fetch(new URL(path, "https://mailflare.local")));
		} catch (error) {
			catalogCache.delete(locale);
			console.warn(`Falling back to English: ${error instanceof Error ? error.message : error}`);
			return undefined;
		}
	})();
	catalogCache.set(locale, promise);
	return promise;
}

// For server components and route handlers; client components use `useLanguage()`.
export async function getServerTranslator() {
	const locale = await getRequestLocale();
	return createTranslator(locale, await loadServerMessages(locale));
}
