function asRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
}

function readableText(value: unknown): string | null {
	if (typeof value !== "string") return null;
	// eslint-disable-next-line no-control-regex
	const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
	return text ? text.slice(0, 800) : null;
}

function parseResponseBody(value: unknown): Record<string, unknown> | null {
	if (typeof value !== "string") return asRecord(value);
	try { return asRecord(JSON.parse(value)); }
	catch { return null; }
}

export type AgentProviderErrorCode =
	| "key_limit" | "invalid_key" | "insufficient_credit" | "rate_limited"
	| "provider_unavailable" | "provider_error" | "not_configured" | "unknown";

export type AgentProviderError = {
	code: AgentProviderErrorCode;
	/** HTTP status from the provider, when it sent one. */
	status: number | null;
	/** User-facing explanation with what to do next, in the requested locale. */
	message: string;
	/** Raw provider text for logs/admin detail — never the headline shown to users. */
	detail: string | null;
};

const MESSAGES: Record<AgentProviderErrorCode, { cs: string; en: string }> = {
	key_limit: {
		cs: "AI poskytovatel odmítl požadavek: API klíč dosáhl svého limitu útraty. Administrátor může limit klíče zvýšit nebo zrušit v nastavení poskytovatele (u OpenRouteru na openrouter.ai → Keys) a případně dobít kredit; poté to zkuste znovu.",
		en: "The AI provider refused the request: the API key has reached its spending limit. An administrator can raise or remove the key limit in the provider settings (for OpenRouter, at openrouter.ai → Keys) and top up credit if needed, then try again.",
	},
	invalid_key: {
		cs: "AI poskytovatel odmítl API klíč jako neplatný. Administrátor ho může zkontrolovat a případně zadat nový v Administrace → AI asistent.",
		en: "The AI provider rejected the API key as invalid. An administrator can check it and enter a new one in Admin → AI assistant if needed.",
	},
	insufficient_credit: {
		cs: "Na účtu AI poskytovatele došel kredit. Administrátor ho může dobít u poskytovatele (u OpenRouteru na openrouter.ai → Credits); poté to zkuste znovu.",
		en: "The AI provider account is out of credit. An administrator can top it up with the provider (for OpenRouter, at openrouter.ai → Credits), then try again.",
	},
	rate_limited: {
		cs: "AI poskytovatel je dočasně přetížený (limit požadavků). Zkuste to za chvíli znovu, případně zvolte jiný model.",
		en: "The AI provider is temporarily rate-limited. Retry shortly or choose another model.",
	},
	provider_unavailable: {
		cs: "AI poskytovatel je momentálně nedostupný. Zkuste to prosím za chvíli znovu.",
		en: "The AI provider is currently unavailable. Please try again shortly.",
	},
	provider_error: {
		cs: "AI poskytovatel vrátil chybu a požadavek se nepodařilo dokončit. Zkuste to znovu, případně zvolte jiný model; pokud chyba trvá, může administrátor zkontrolovat nastavení v Administrace → AI asistent.",
		en: "The AI provider returned an error and the request could not be completed. Try again or choose another model; if it persists, an administrator can check the settings in Admin → AI assistant.",
	},
	not_configured: {
		cs: "AI poskytovatel není nastavený. Administrátor ho může nastavit v Administrace → AI asistent.",
		en: "AI provider is not configured. An administrator can set one up in Admin → AI assistant.",
	},
	unknown: {
		cs: "Asistent nedokázal požadavek dokončit. Zkuste to prosím znovu.",
		en: "The assistant could not finish this request. Please try again.",
	},
};

function classify(status: number | null, raw: string | null): AgentProviderErrorCode {
	// Our own sentinel (chat route, draft jobs) when no provider is set up at all.
	if (raw === "AI provider is not configured") return "not_configured";
	const text = (raw ?? "").toLowerCase();
	// OpenRouter reports an exhausted per-key cap as 403 "Key limit exceeded (total
	// limit)…" even with credit on the account; that is a key setting, not a balance.
	if (/key limit|per-api key limit|spending limit|usage limit/.test(text)) return "key_limit";
	if (status === 402 || /insufficient (credit|balance|funds|quota)|out of credit|payment required|billing/.test(text)) return "insufficient_credit";
	if (status === 401 || /invalid api key|incorrect api key|unauthorized|authentication/.test(text)) return "invalid_key";
	if (status === 429 || /rate.?limit|too many requests/.test(text)) return "rate_limited";
	if (status !== null && status >= 500) return "provider_unavailable";
	if (status === 403 && /limit|quota|credit/.test(text)) return "key_limit";
	if (status !== null) return "provider_error";
	// No provider status: an internal/tool failure, not something to blame on the provider.
	return "unknown";
}

/**
 * Maps a provider failure to a plain-language message (cs/en; other locales get
 * English). The raw provider text is kept in `detail` for logs — users see what
 * happened and what an administrator can do about it, not "AI provider error 403: …".
 */
export function agentProviderError(error: unknown, locale?: string | null): AgentProviderError {
	const details = asRecord(error);
	const cause = asRecord(details?.cause);
	const body = parseResponseBody(details?.responseBody ?? cause?.responseBody ?? details?.data);
	const providerError = asRecord(body?.error);
	const metadata = asRecord(providerError?.metadata);
	const status = details?.statusCode ?? cause?.statusCode ?? providerError?.code;
	const code = typeof status === "number" && status >= 400 && status < 600 ? status : typeof status === "string" && /^[45]\d\d$/.test(status) ? Number(status) : null;
	const raw = readableText(metadata?.raw) ?? readableText(providerError?.message) ?? readableText(body?.error) ?? readableText(body?.message) ?? readableText(details?.message) ?? readableText(error);
	const detail = raw && raw !== "Provider returned error" ? raw : null;
	const kind = classify(code, detail);
	const message = MESSAGES[kind][locale === "cs" ? "cs" : "en"];
	if (detail) console.warn(`AI provider error (${kind}${code ? `, HTTP ${code}` : ""}): ${detail}`);
	return { code: kind, status: code, message, detail };
}

export function agentProviderErrorMessage(error: unknown, locale?: string | null): string {
	return agentProviderError(error, locale).message;
}
