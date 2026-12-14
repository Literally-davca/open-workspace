import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";

async function ensureSharedContactsTable(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_shared_contacts (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				email TEXT NOT NULL,
				phone TEXT NOT NULL DEFAULT '',
				company TEXT NOT NULL DEFAULT '',
				labels TEXT NOT NULL DEFAULT '[]',
				created_by TEXT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
}

const createContactSchema = z.object({
	name: z.string().trim().min(1).max(160),
	email: z.string().trim().email(),
	phone: z.string().trim().max(40).optional(),
	company: z.string().trim().max(120).optional(),
	labels: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
});

function csvEscape(value: string): string {
	const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
	return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function GET(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureSharedContactsTable(env.DB);
	const { results } = await env.DB
		.prepare(`SELECT id, name, email, phone, company, labels, created_by, updated_at FROM ep_shared_contacts ORDER BY name ASC LIMIT 500`)
		.all<{ id: string; name: string; email: string; phone: string; company: string; labels: string; created_by: string; updated_at: number }>();

	const contacts = (results ?? []).map((r) => ({
		id: r.id,
		name: r.name,
		email: r.email,
		phone: r.phone,
		company: r.company,
		labels: (() => {
			try {
				return JSON.parse(r.labels) as string[];
			} catch {
				return [];
			}
		})(),
		updatedAt: Number(r.updated_at),
	}));

	if (new URL(request.url).searchParams.get("format") === "csv") {
		const lines = [
			"Name,Email,Phone,Company,Labels",
			...contacts.map((c) => [c.name, c.email, c.phone, c.company, c.labels.join(";")].map(csvEscape).join(",")),
		];
		return new Response(lines.join("\n"), {
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": 'attachment; filename="workspace-contacts.csv"',
			},
		});
	}

	return NextResponse.json({ contacts }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureSharedContactsTable(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createContactSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid contact payload" }, { status: 400 });

	const id = newId("scon");
	const now = Date.now();
	await env.DB
		.prepare(
			`INSERT INTO ep_shared_contacts (id, name, email, phone, company, labels, created_by, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			id,
			parsed.data.name,
			parsed.data.email.toLowerCase(),
			parsed.data.phone ?? "",
			parsed.data.company ?? "",
			JSON.stringify(parsed.data.labels ?? []),
			user.id,
			now,
		)
		.run();

	return NextResponse.json({ contact: { id, ...parsed.data, updatedAt: now } }, { status: 201 });
}

export async function DELETE(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureSharedContactsTable(env.DB);
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	await env.DB.prepare(`DELETE FROM ep_shared_contacts WHERE id = ?`).bind(id).run();
	return NextResponse.json({ ok: true });
}
