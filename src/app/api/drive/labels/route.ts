import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import {
	createDriveLabel, deleteDriveLabel, DRIVE_LABEL_COLORS, listDriveLabels,
	normalizeLabelColor, normalizeLabelName, updateDriveLabel,
} from "@/lib/drive/labels";
import { readJsonBody } from "@/lib/http/request";

/** The signed-in user's Drive labels. Attaching them to items is a bulk action. */
const createSchema = z.object({
	name: z.string().min(1).max(120),
	color: z.enum(DRIVE_LABEL_COLORS).optional(),
});
const patchSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1).max(120).optional(),
	color: z.enum(DRIVE_LABEL_COLORS).optional(),
});

async function requireDriveUser(request: Request, mutation: boolean) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
	}
	if (mutation && !hasValidSessionMutationOrigin(request)) {
		return { error: NextResponse.json({ error: "Invalid origin" }, { status: 403 }) } as const;
	}
	return { env, user, error: null } as const;
}

export async function GET(request: Request) {
	const ctx = await requireDriveUser(request, false);
	if (ctx.error) return ctx.error;
	const labels = await listDriveLabels(ctx.env.DB, ctx.user.id);
	return NextResponse.json({ labels }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const ctx = await requireDriveUser(request, true);
	if (ctx.error) return ctx.error;
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createSchema.safeParse(raw);
	const name = parsed.success ? normalizeLabelName(parsed.data.name) : null;
	if (!parsed.success || !name) return NextResponse.json({ error: "Enter a label name" }, { status: 400 });
	const created = await createDriveLabel(ctx.env.DB, ctx.user.id, name, normalizeLabelColor(parsed.data.color));
	if (created === "duplicate") return NextResponse.json({ error: "A label with that name already exists" }, { status: 409 });
	if (created === "limit") return NextResponse.json({ error: "Too many labels" }, { status: 400 });
	return NextResponse.json({ label: created }, { status: 201 });
}

export async function PATCH(request: Request) {
	const ctx = await requireDriveUser(request, true);
	if (ctx.error) return ctx.error;
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = patchSchema.safeParse(raw);
	if (!parsed.success || (parsed.data.name === undefined && parsed.data.color === undefined)) {
		return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
	}
	const name = parsed.data.name === undefined ? undefined : normalizeLabelName(parsed.data.name);
	if (parsed.data.name !== undefined && !name) return NextResponse.json({ error: "Enter a label name" }, { status: 400 });
	const updated = await updateDriveLabel(ctx.env.DB, ctx.user.id, parsed.data.id, {
		name: name ?? undefined,
		color: parsed.data.color ? normalizeLabelColor(parsed.data.color) : undefined,
	});
	if (!updated) return NextResponse.json({ error: "Label not found" }, { status: 404 });
	if (updated === "duplicate") return NextResponse.json({ error: "A label with that name already exists" }, { status: 409 });
	return NextResponse.json({ label: updated });
}

export async function DELETE(request: Request) {
	const ctx = await requireDriveUser(request, true);
	if (ctx.error) return ctx.error;
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	const deleted = await deleteDriveLabel(ctx.env.DB, ctx.user.id, id);
	if (!deleted) return NextResponse.json({ error: "Label not found" }, { status: 404 });
	return NextResponse.json({ ok: true });
}
