import type { DomainDnsView } from "@/lib/domains/service";
import { isNodeRuntime } from "@/lib/runtime";

function workspaceHostname(env: CloudflareEnv, fallbackDomain: string): string {
	const raw = (env as unknown as Record<string, unknown>).APP_URL ?? process.env.APP_URL;
	if (typeof raw === "string" && raw.trim()) {
		try {
			return new URL(raw.trim()).hostname;
		} catch {
			// Fall back to mail.<domain> if APP_URL is not a valid URL.
		}
	}
	return `workspace.${fallbackDomain}`;
}

/**
 * The DNS a self-hosted install needs when Mailflare is not managing the zone
 * (e.g. Squarespace DNS). Provides production-grade SPF (`-all`), DMARC with
 * reporting (`dmarc@`), MTA-STS, TLS-RPT, CAA, and client auto-discovery SRV
 * records for JMAP, CalDAV, CardDAV, and SMTP Submission.
 */
export async function getManualDomainDns(env: CloudflareEnv, hostname: string): Promise<DomainDnsView> {
	const mailHost = process.env.MAIL_HOSTNAME?.trim() || `mail.${hostname}`;
	const appHost = workspaceHostname(env, hostname);
	const mailHostRecords = [
		{ type: "MX", name: hostname, content: `10 ${mailHost}`, ttl: 3600 },
		{ type: "TXT", name: hostname, content: "v=spf1 mx -all", ttl: 3600 },
		{ type: "TXT", name: `_mta-sts.${hostname}`, content: "v=STSv1; id=2026121401", ttl: 3600 },
		{ type: "TXT", name: `_smtp._tls.${hostname}`, content: `v=TLSRPTv1; rua=mailto:tls-rpt@${hostname}`, ttl: 3600 },
		{ type: "CAA", name: hostname, content: '0 issue "letsencrypt.org"', ttl: 3600 },
		{ type: "SRV", name: `_jmap._tcp.${hostname}`, content: `0 1 443 ${appHost}`, ttl: 3600 },
		{ type: "SRV", name: `_caldavs._tcp.${hostname}`, content: `0 1 443 ${appHost}`, ttl: 3600 },
		{ type: "SRV", name: `_carddavs._tcp.${hostname}`, content: `0 1 443 ${appHost}`, ttl: 3600 },
		{ type: "SRV", name: `_submissions._tcp.${hostname}`, content: `0 1 465 ${mailHost}`, ttl: 3600 },
	];
	const records = [
		...(isNodeRuntime(env) ? mailHostRecords : []),
		{
			type: "TXT",
			name: `_dmarc.${hostname}`,
			content: `v=DMARC1; p=quarantine; adkim=r; aspf=r; rua=mailto:dmarc@${hostname}; fo=1`,
			ttl: 3600,
		},
	];
	const mailer = env.EMAIL as unknown as { configured?: boolean };
	return {
		routing: { records: [], missing: records, status: "manual" },
		sending: [],
		sendingEnabled: mailer?.configured === true,
	};
}
