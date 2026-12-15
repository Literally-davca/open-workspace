import dns from "node:dns/promises";

export type ExtendedDnsCheck = {
	id: string;
	type: "A" | "MX" | "PTR" | "TXT" | "CAA" | "SRV";
	host: string;
	squarespaceHost: string;
	recommendedValue: string;
	status: "ok" | "warning" | "missing";
	found: string[];
	note: string;
};

export type ExtendedDnsAuditReport = {
	domain: string;
	mailHost: string;
	workspaceHost: string;
	resolvedMailIps: string[];
	checks: ExtendedDnsCheck[];
};

function toSquarespaceHost(fqdn: string, domain: string): string {
	const cleanFqdn = fqdn.toLowerCase().replace(/\.$/, "");
	const cleanDomain = domain.toLowerCase().replace(/\.$/, "");
	if (cleanFqdn === cleanDomain) return "@";
	if (cleanFqdn.endsWith(`.${cleanDomain}`)) {
		return cleanFqdn.slice(0, -(cleanDomain.length + 1));
	}
	return cleanFqdn;
}

export type DnsResolver = Pick<typeof dns, "resolveMx" | "resolve4" | "reverse" | "resolveTxt" | "resolveSrv" | "resolveCaa">;

async function safeResolveTxt(resolver: DnsResolver, name: string): Promise<string[]> {
	try {
		const rows = await resolver.resolveTxt(name);
		return rows.map((parts) => parts.join(""));
	} catch {
		return [];
	}
}

async function safeResolveSrv(resolver: DnsResolver, name: string): Promise<string[]> {
	try {
		const rows = await resolver.resolveSrv(name);
		return rows.map((r) => `${r.priority} ${r.weight} ${r.port} ${r.name}`);
	} catch {
		return [];
	}
}

export async function runExtendedDnsAudit(options: {
	domain: string;
	mailHost: string;
	workspaceHost: string;
	/** Injectable for tests; defaults to the system resolver. */
	resolver?: DnsResolver;
}): Promise<ExtendedDnsAuditReport> {
	const resolver = options.resolver ?? dns;
	const domain = options.domain.trim().toLowerCase();
	const mailHost = options.mailHost.trim().toLowerCase();
	const workspaceHost = options.workspaceHost.trim().toLowerCase();
	const checks: ExtendedDnsCheck[] = [];

	// 1. MX
	let mxValues: string[] = [];
	try {
		const mx = await resolver.resolveMx(domain);
		mxValues = mx.sort((a, b) => a.priority - b.priority).map((r) => `${r.priority} ${r.exchange}`);
	} catch {
		mxValues = [];
	}
	const mxMatches = mxValues.some((v) => v.toLowerCase().includes(mailHost));
	checks.push({
		id: "mx",
		type: "MX",
		host: domain,
		squarespaceHost: "@",
		recommendedValue: `10 ${mailHost}`,
		status: mxMatches ? "ok" : mxValues.length > 0 ? "warning" : "missing",
		found: mxValues,
		note: mxMatches ? "MX points to configured mail host." : `Expected MX pointing to ${mailHost}.`,
	});

	// 2. A record for mailHost + PTR (reverse DNS)
	let resolvedMailIps: string[] = [];
	try {
		resolvedMailIps = await resolver.resolve4(mailHost);
	} catch {
		resolvedMailIps = [];
	}
	checks.push({
		id: "mail_a",
		type: "A",
		host: mailHost,
		squarespaceHost: toSquarespaceHost(mailHost, domain),
		recommendedValue: resolvedMailIps[0] ?? "<VPS_IPV4>",
		status: resolvedMailIps.length > 0 ? "ok" : "missing",
		found: resolvedMailIps,
		note: resolvedMailIps.length > 0 ? `Resolves to ${resolvedMailIps.join(", ")}.` : "Add A record for mail host.",
	});

	let ptrValues: string[] = [];
	if (resolvedMailIps[0]) {
		try {
			ptrValues = await resolver.reverse(resolvedMailIps[0]);
		} catch {
			ptrValues = [];
		}
	}
	const ptrOk = ptrValues.some((p) => p.toLowerCase().replace(/\.$/, "") === mailHost);
	checks.push({
		id: "ptr",
		type: "PTR",
		host: resolvedMailIps[0] ?? "VPS IPv4",
		squarespaceHost: "(VPS provider panel)",
		recommendedValue: mailHost,
		status: ptrOk ? "ok" : "warning",
		found: ptrValues,
		note: ptrOk
			? "Reverse DNS matches MAIL_HOSTNAME (critical for Gmail/Microsoft deliverability)."
			: `Configure PTR for ${resolvedMailIps[0] ?? "your VPS IP"} → ${mailHost} in your VPS provider panel.`,
	});

	// 3. SPF
	const rootTxt = await safeResolveTxt(resolver, domain);
	const spfRecords = rootTxt.filter((t) => /^v=spf1\b/i.test(t));
	const strictSpf = spfRecords.some((t) => /\s-all\b/i.test(t));
	checks.push({
		id: "spf",
		type: "TXT",
		host: domain,
		squarespaceHost: "@",
		recommendedValue: "v=spf1 mx -all",
		status: strictSpf ? "ok" : spfRecords.length > 0 ? "warning" : "missing",
		found: spfRecords,
		note: strictSpf
			? "Strict SPF (-all) is published."
			: spfRecords.length > 0
				? "SPF exists but is not strict (-all)."
				: "Missing SPF record.",
	});

	// 4. DMARC
	const dmarcHost = `_dmarc.${domain}`;
	const dmarcRecords = (await safeResolveTxt(resolver, dmarcHost)).filter((t) => /^v=DMARC1\b/i.test(t));
	const strongDmarc = dmarcRecords.some((t) => /p=(quarantine|reject)/i.test(t));
	checks.push({
		id: "dmarc",
		type: "TXT",
		host: dmarcHost,
		squarespaceHost: "_dmarc",
		recommendedValue: `v=DMARC1; p=quarantine; adkim=r; aspf=r; rua=mailto:dmarc@${domain}; fo=1`,
		status: strongDmarc ? "ok" : dmarcRecords.length > 0 ? "warning" : "missing",
		found: dmarcRecords,
		note: strongDmarc
			? "DMARC enforcing policy (quarantine/reject) is active."
			: dmarcRecords.length > 0
				? "DMARC is in monitor mode (p=none); upgrade to p=quarantine/reject."
				: "Missing DMARC TXT record.",
	});

	// 5. MTA-STS & TLS-RPT
	const mtaStsHost = `_mta-sts.${domain}`;
	const mtaSts = (await safeResolveTxt(resolver, mtaStsHost)).filter((t) => /^v=STSv1\b/i.test(t));
	checks.push({
		id: "mta_sts",
		type: "TXT",
		host: mtaStsHost,
		squarespaceHost: "_mta-sts",
		recommendedValue: "v=STSv1; id=2026121401",
		status: mtaSts.length > 0 ? "ok" : "warning",
		found: mtaSts,
		note: mtaSts.length > 0 ? "MTA-STS policy TXT record published." : "Optional but recommended to enforce inbound TLS.",
	});

	const tlsRptHost = `_smtp._tls.${domain}`;
	const tlsRpt = (await safeResolveTxt(resolver, tlsRptHost)).filter((t) => /^v=TLSRPTv1\b/i.test(t));
	checks.push({
		id: "tls_rpt",
		type: "TXT",
		host: tlsRptHost,
		squarespaceHost: "_smtp._tls",
		recommendedValue: `v=TLSRPTv1; rua=mailto:tls-rpt@${domain}`,
		status: tlsRpt.length > 0 ? "ok" : "warning",
		found: tlsRpt,
		note: tlsRpt.length > 0 ? "TLS-RPT reporting record published." : "Optional TLS failure reporting record.",
	});

	// 6. CAA
	let caaValues: string[] = [];
	try {
		const caa = await resolver.resolveCaa(domain);
		caaValues = caa.map((r) => `${r.critical} ${r.issue ? `issue "${r.issue}"` : r.issuewild ? `issuewild "${r.issuewild}"` : ""}`.trim());
	} catch {
		caaValues = [];
	}
	checks.push({
		id: "caa",
		type: "CAA",
		host: domain,
		squarespaceHost: "@",
		recommendedValue: '0 issue "letsencrypt.org"',
		status: caaValues.length > 0 ? "ok" : "warning",
		found: caaValues,
		note: caaValues.length > 0 ? "CAA restricts certificate issuance." : "Add CAA record restricting issuance to letsencrypt.org.",
	});

	// 7. Auto-discovery SRV records (JMAP, CalDAV, CardDAV, Submissions)
	const srvSpecs = [
		{ id: "srv_jmap", name: `_jmap._tcp.${domain}`, target: `0 1 443 ${workspaceHost}`, label: "JMAP auto-discovery" },
		{ id: "srv_caldav", name: `_caldavs._tcp.${domain}`, target: `0 1 443 ${workspaceHost}`, label: "CalDAV auto-discovery" },
		{ id: "srv_carddav", name: `_carddavs._tcp.${domain}`, target: `0 1 443 ${workspaceHost}`, label: "CardDAV auto-discovery" },
		{ id: "srv_submission", name: `_submissions._tcp.${domain}`, target: `0 1 465 ${mailHost}`, label: "SMTP Submission auto-discovery" },
	];

	for (const spec of srvSpecs) {
		const found = await safeResolveSrv(resolver, spec.name);
		checks.push({
			id: spec.id,
			type: "SRV",
			host: spec.name,
			squarespaceHost: toSquarespaceHost(spec.name, domain),
			recommendedValue: spec.target,
			status: found.length > 0 ? "ok" : "warning",
			found,
			note: found.length > 0 ? `${spec.label} configured.` : `Add SRV record for ${spec.label}.`,
		});
	}

	return {
		domain,
		mailHost,
		workspaceHost,
		resolvedMailIps,
		checks,
	};
}
