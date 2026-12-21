import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { domains, users } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";

export async function GET(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const q = (new URL(request.url).searchParams.get("q") ?? "").trim().toLowerCase();
	const db = getDb(env);

	const activeUsers = await db
		.select({ id: users.id, email: users.email, name: users.name, role: users.role })
		.from(users)
		// Workspace members: deleted and disabled accounts are not in the directory.
		.where(and(isNull(users.deletedAt), eq(users.disabled, false)))
		.orderBy(users.name);

	const entries: { id: string; kind: "user" | "group" | "shared_contact"; name: string; email: string; label?: string }[] = [];

	for (const u of activeUsers) {
		if (q && !u.email.toLowerCase().includes(q) && !u.name.toLowerCase().includes(q)) continue;
		entries.push({ id: u.id, kind: "user", name: u.name, email: u.email, label: "Directory" });
	}

	// Include 1->N distribution groups in autocomplete.
	try {
		const domainRows = await db.select({ id: domains.id, hostname: domains.hostname }).from(domains).where(eq(domains.status, "active"));
		const domainMap = new Map(domainRows.map((d) => [d.id, d.hostname]));
		const { results: groups } = await env.DB
			.prepare(`SELECT id, domain_id, local_part, display_name FROM ep_mail_groups WHERE enabled = 1`)
			.all<{ id: string; domain_id: string; local_part: string; display_name: string }>();
		for (const g of groups ?? []) {
			const dom = domainMap.get(g.domain_id);
			if (!dom) continue;
			const email = `${g.local_part}@${dom}`;
			if (q && !email.toLowerCase().includes(q) && !g.display_name.toLowerCase().includes(q)) continue;
			entries.push({ id: g.id, kind: "group", name: g.display_name || g.local_part, email, label: "Group" });
		}
	} catch {
		// Groups table may not exist yet.
	}

	// Include shared company contacts.
	try {
		const { results: shared } = await env.DB
			.prepare(`SELECT id, name, email, company FROM ep_shared_contacts ORDER BY name ASC LIMIT 200`)
			.all<{ id: string; name: string; email: string; company: string }>();
		for (const c of shared ?? []) {
			if (q && !c.email.toLowerCase().includes(q) && !c.name.toLowerCase().includes(q) && !c.company.toLowerCase().includes(q)) continue;
			entries.push({ id: c.id, kind: "shared_contact", name: c.name, email: c.email, label: c.company || "Shared contact" });
		}
	} catch {
		// Shared contacts table may not exist yet.
	}

	// Both clients (Contacts Org Directory, workspace side panel) read
	// `entries`; this used to return only `directory`, so the Org Directory
	// always rendered empty. Keep the old key as an alias.
	const page = entries.slice(0, 100);
	return NextResponse.json({ entries: page, directory: page }, { headers: { "Cache-Control": "no-store" } });
}
