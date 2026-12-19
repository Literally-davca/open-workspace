import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { RequestBodyTooLargeError } from "@/lib/http/errors";
import { readFormDataBody, readJsonBody } from "@/lib/http/request";
import { getEnabledModulesMap } from "@/lib/workspace/modules";
import {
	FONT_BANK_CATALOG,
	installFontFromBank,
	listAvailableFonts,
	MAX_FONT_FILE_BYTES,
	uploadCustomFont,
	type FontCategory,
} from "@/lib/workspace/fonts";

const VALID_CATEGORIES = new Set<FontCategory>([
	"sans-serif",
	"serif",
	"monospace",
	"display",
	"handwriting",
]);

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	// Fonts only serve the Docs/Sheets/Slides editors; with all three
	// disabled the catalogue (and bank) stays closed like the editors.
	const modules = await getEnabledModulesMap(env.DB);
	if (!modules.docs && !modules.sheets && !modules.slides) {
		return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
	}
	const fonts = await listAvailableFonts(env.DB, user.id);
	return NextResponse.json(
		{
			fonts,
			bank: FONT_BANK_CATALOG,
			isAdmin: user.role === "admin",
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request) {
	const env = getEnv();
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const contentType = request.headers.get("content-type") ?? "";
	try {
		if (contentType.includes("multipart/form-data")) {
			const formData = await readFormDataBody(request, MAX_FONT_FILE_BYTES + 64 * 1024);
			const file = formData.get("file");
			if (!(file instanceof File)) {
				return NextResponse.json({ error: "Missing font file" }, { status: 400 });
			}
			if (file.size > MAX_FONT_FILE_BYTES) {
				return NextResponse.json({ error: "Font file exceeds 10 MB limit" }, { status: 413 });
			}
			const requestedScope = String(formData.get("scope") ?? "user");
			const scope = requestedScope === "workspace" ? "workspace" : "user";
			if (scope === "workspace" && user.role !== "admin") {
				return NextResponse.json({ error: "Admin permission required for workspace fonts" }, { status: 403 });
			}
			const family = String(formData.get("family") ?? "").trim();
			const rawCat = String(formData.get("category") ?? "sans-serif") as FontCategory;
			const category = VALID_CATEGORIES.has(rawCat) ? rawCat : "sans-serif";
			const weight = Number(formData.get("weight") ?? 400) || 400;
			const style = String(formData.get("style") ?? "normal") === "italic" ? "italic" : "normal";

			const font = await uploadCustomFont(env, {
				userId: user.id,
				scope,
				family,
				category,
				weight,
				style,
				bytes: new Uint8Array(await file.arrayBuffer()),
				filename: file.name,
			});
			return NextResponse.json({ font }, { status: 201 });
		}

		const body = (await readJsonBody(request, 16 * 1024).catch(() => null)) as {
			mode?: unknown;
			slug?: unknown;
			scope?: unknown;
		} | null;
		if (body?.mode === "bank" && typeof body.slug === "string") {
			const scope = body.scope === "workspace" ? "workspace" : "user";
			if (scope === "workspace" && user.role !== "admin") {
				return NextResponse.json({ error: "Admin permission required for workspace fonts" }, { status: 403 });
			}
			const font = await installFontFromBank(env, {
				userId: user.id,
				scope,
				slug: body.slug.trim(),
			});
			return NextResponse.json({ font }, { status: 201 });
		}

		return NextResponse.json({ error: "Invalid font request" }, { status: 400 });
	} catch (error) {
		if (error instanceof RequestBodyTooLargeError) {
			return NextResponse.json({ error: "Font file exceeds 10 MB limit" }, { status: 413 });
		}
		const message = error instanceof Error ? error.message : "Failed to save font";
		return NextResponse.json({ error: message }, { status: 400 });
	}
}
