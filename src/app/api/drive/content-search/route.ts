import { requireSessionUser } from "@/lib/api/auth";
import { getEnv } from "@/lib/cloudflare";
import { searchDriveContent } from "@/lib/drive-search/service";

const noStore = { headers: { "Cache-Control": "no-store" } };

/** Full-text search inside Drive files the user may open, with snippets. */
export async function GET(request: Request) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	const url = new URL(request.url);
	const query = (url.searchParams.get("q") ?? "").slice(0, 200).trim();
	const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 20));
	if (query.length < 2) return Response.json({ hits: [] }, noStore);
	const hits = await searchDriveContent(env, session.user, query, limit).catch(() => []);
	return Response.json({ hits }, noStore);
}
