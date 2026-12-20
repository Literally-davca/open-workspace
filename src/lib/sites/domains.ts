/**
 * OpenSites custom domains (pure helpers, no imports so node:test can load
 * them directly).
 *
 * Ownership is proven with a DNS TXT record: the owner adds
 * `_openworkspace-verify.<domain>` = `openworkspace-site-verify=<token>`
 * and the server resolves it over DNS-over-HTTPS (lib/dns-query). A domain
 * only serves a site once verified, one domain belongs to exactly one site
 * (unique column), and the workspace's own host can never be claimed — the
 * app host is not takeable by a site.
 */

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`);
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export const SITE_TXT_PREFIX = "_openworkspace-verify";
export const SITE_TXT_VALUE_PREFIX = "openworkspace-site-verify=";

/**
 * Normalises user input into a bare host name ("https://WWW.Example.com/"
 * -> "www.example.com"), or null when it is not a public DNS name a site
 * could own: IP literals, single labels, localhost, mta-sts hosts and
 * anything with a port/path that does not parse cleanly are refused.
 */
export function normalizeSiteDomain(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	let value = raw.trim().toLowerCase();
	if (!value || value.length > 253) return null;
	value = value.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
	if (value.includes(":") || value.includes("@") || value.includes("*")) return null;
	if (!HOSTNAME.test(value)) return null;
	if (IPV4.test(value)) return null;
	const labels = value.split(".");
	if (labels.length < 2) return null;
	const tld = labels[labels.length - 1]!;
	if (/^\d+$/.test(tld)) return null;
	if (value === "localhost" || value.endsWith(".localhost") || value.endsWith(".local") || value.endsWith(".internal")) return null;
	if (value.startsWith("mta-sts.")) return null;
	return value;
}

export function siteTxtRecordName(domain: string): string {
	return `${SITE_TXT_PREFIX}.${domain}`;
}

export function siteTxtRecordValue(token: string): string {
	return `${SITE_TXT_VALUE_PREFIX}${token}`;
}

/** True when any TXT answer carries exactly this site's verification token. */
export function txtRecordsProveOwnership(records: readonly string[], token: string): boolean {
	if (!token) return false;
	const expected = siteTxtRecordValue(token);
	return records.some((record) => record.trim() === expected);
}

/** Host name of a Host header / URL host: lower-case, no port, no trailing dot. */
export function normalizeHostHeader(hostHeader: string | null | undefined): string {
	if (!hostHeader) return "";
	let host = hostHeader.trim().toLowerCase();
	if (host.startsWith("[")) {
		const end = host.indexOf("]");
		host = end > 0 ? host.slice(1, end) : host;
	} else {
		host = host.replace(/:\d+$/, "");
	}
	return host.replace(/\.$/, "");
}

/** The host part of APP_URL, or null when unset/malformed. */
export function appHostFromUrl(appUrl: string | null | undefined): string | null {
	if (!appUrl?.trim()) return null;
	try {
		return normalizeHostHeader(new URL(appUrl.trim()).host) || null;
	} catch {
		return null;
	}
}

/**
 * Hosts that always serve the workspace app itself and can never be a site
 * domain: the configured APP_URL host, localhost, IP literals (LAN/Tailscale
 * access by address) and single-label names (short Tailscale/LAN names).
 * mta-sts.* hosts keep their existing guard and are never sites either.
 */
export function isAppHost(hostname: string, appUrl: string | null | undefined): boolean {
	const host = normalizeHostHeader(hostname);
	if (!host) return true;
	if (host === "localhost" || host.endsWith(".localhost")) return true;
	if (IPV4.test(host) || host.includes(":")) return true;
	if (!host.includes(".")) return true;
	if (host.startsWith("mta-sts.")) return true;
	const appHost = appHostFromUrl(appUrl);
	return appHost !== null && host === appHost;
}

/**
 * Whether a request host is "foreign": not the app host, while APP_URL is
 * configured so we can tell. Foreign hosts must only ever see a published
 * site (or a 404) — never the signed-in application, DAV, or realtime.
 * Without APP_URL we cannot distinguish an alternate app address from a
 * site domain, so nothing is foreign and the caller falls back to the
 * domain lookup alone (documented limit; set APP_URL).
 */
export function isForeignHost(hostname: string, appUrl: string | null | undefined): boolean {
	if (!appHostFromUrl(appUrl)) return false;
	return !isAppHost(hostname, appUrl);
}

/** A domain may be claimed only when it is valid and not the app's own host. */
export function canClaimDomain(domain: string, appUrl: string | null | undefined): boolean {
	if (normalizeSiteDomain(domain) !== domain) return false;
	return !isAppHost(domain, appUrl);
}
