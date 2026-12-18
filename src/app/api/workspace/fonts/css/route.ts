import { getCurrentUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import {
	buildFontFaceCss,
	canReadFont,
	getFontById,
	listAvailableFonts,
	type WorkspaceFontRecord,
} from "@/lib/workspace/fonts";

export async function GET(request: Request) {
	const env = getEnv();
	const url = new URL(request.url);
	const docId = url.searchParams.get("docId")?.trim() || null;
	const idsParam = url.searchParams.get("ids")?.trim() || "";

	let fonts: WorkspaceFontRecord[] = [];
	if (idsParam) {
		const ids = idsParam.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 40);
		for (const id of ids) {
			const font = await getFontById(env.DB, id);
			if (font && (await canReadFont(env, request, font))) {
				fonts.push(font);
			}
		}
	} else {
		const user = await getCurrentUser(env, request).catch(() => null);
		if (user) {
			fonts = await listAvailableFonts(env.DB, user.id);
		}
	}

	const css = buildFontFaceCss(fonts, docId);
	return new Response(css, {
		status: 200,
		headers: {
			"Content-Type": "text/css; charset=utf-8",
			"Cache-Control": "private, max-age=60",
			"X-Content-Type-Options": "nosniff",
		},
	});
}
