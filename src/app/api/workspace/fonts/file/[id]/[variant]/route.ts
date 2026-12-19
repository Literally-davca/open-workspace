import { getEnv } from "@/lib/cloudflare";
import { canReadFont, getFontById } from "@/lib/workspace/fonts";

type Params = { params: Promise<{ id: string; variant: string }> };

export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const { id, variant } = await params;
	const font = await getFontById(env.DB, id);
	if (!font) return new Response("Not found", { status: 404 });

	const allowed = await canReadFont(env, request, font);
	if (!allowed) return new Response("Forbidden", { status: 403 });

	const match = font.variants.find((v) => v.key === variant);
	if (!match) return new Response("Not found", { status: 404 });

	const obj = await env.BUCKET.get(match.r2Key);
	if (!obj) return new Response("Not found", { status: 404 });

	const bytes = new Uint8Array(await obj.arrayBuffer());
	return new Response(Buffer.from(bytes), {
		status: 200,
		headers: {
			"Content-Type": match.mimeType,
			// User-scoped fonts are owner-only; a shared cache must not
			// keep serving them after the access check. Workspace fonts
			// are readable by everyone, so they stay publicly cacheable.
			"Cache-Control": font.scope === "workspace" ? "public, max-age=31536000, immutable" : "private, max-age=31536000, immutable",
			"X-Content-Type-Options": "nosniff",
		},
	});
}
