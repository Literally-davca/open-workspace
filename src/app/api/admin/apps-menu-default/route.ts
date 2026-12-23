import { NextResponse } from "next/server";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import {
	clearInstanceAppsMenuDefault,
	getInstanceAppsMenuDefault,
	setInstanceAppsMenuDefault,
} from "@/lib/workspace/apps-menu-prefs";

/** Instance-default Apps Menu layout: what users without their own layout see. */
async function requirePrimary(request: Request) {
	const env = getEnv();
	try {
		assertPrimaryAdmin(await requireUser(env, request));
		return { env, error: null };
	} catch {
		return { env, error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
	}
}

export async function GET(request: Request) {
	const { env, error } = await requirePrimary(request);
	if (error) return error;
	return NextResponse.json(
		{ layout: await getInstanceAppsMenuDefault(env.DB) },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function PUT(request: Request) {
	const { env, error } = await requirePrimary(request);
	if (error) return error;
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 32 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const payload = raw && typeof raw === "object" && "layout" in raw ? (raw as { layout: unknown }).layout : raw;
	const layout = await setInstanceAppsMenuDefault(env.DB, payload);
	return NextResponse.json({ layout }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(request: Request) {
	const { env, error } = await requirePrimary(request);
	if (error) return error;
	await clearInstanceAppsMenuDefault(env.DB);
	return NextResponse.json({ layout: null }, { headers: { "Cache-Control": "no-store" } });
}
