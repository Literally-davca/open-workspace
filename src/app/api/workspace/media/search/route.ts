import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { publicFetch } from "@/lib/security/public-fetch";
import { isWorkspaceMediaContextEnabled } from "@/lib/workspace/modules";

export type WebImageSearchResult = {
	id: string;
	title: string;
	thumbnailUrl: string;
	fullUrl: string;
	author: string;
	license: string;
	source: "wikimedia" | "openverse";
};

async function searchWikimedia(query: string, limit = 18): Promise<WebImageSearchResult[]> {
	const url = new URL("https://commons.wikimedia.org/w/api.php");
	url.searchParams.set("action", "query");
	url.searchParams.set("generator", "search");
	url.searchParams.set("gsrnamespace", "6");
	url.searchParams.set("gsrsearch", query);
	url.searchParams.set("gsrlimit", String(limit));
	url.searchParams.set("prop", "imageinfo");
	url.searchParams.set("iiprop", "url|mime|extmetadata");
	url.searchParams.set("iiurlwidth", "400");
	url.searchParams.set("format", "json");
	url.searchParams.set("origin", "*");

	const res = await publicFetch(url.toString(), {
		headers: { "User-Agent": "OpenWorkspace-ImageSearch/1.0" },
		signal: AbortSignal.timeout(8000),
	});
	if (!res.ok) return [];
	const data = (await res.json()) as {
		query?: {
			pages?: Record<
				string,
				{
					pageid: number;
					title?: string;
					imageinfo?: Array<{
						url?: string;
						thumburl?: string;
						mime?: string;
						extmetadata?: {
							Artist?: { value?: string };
							LicenseShortName?: { value?: string };
						};
					}>;
				}
			>;
		};
	};
	const pages = Object.values(data.query?.pages ?? {});
	const out: WebImageSearchResult[] = [];
	for (const p of pages) {
		const info = p.imageinfo?.[0];
		if (!info?.url || !info.mime?.startsWith("image/")) continue;
		if (info.mime === "image/tiff" || info.mime === "image/x-xcf") continue;
		const cleanTitle = (p.title ?? "").replace(/^File:/i, "").replace(/\.[^.]+$/, "");
		const rawAuthor = info.extmetadata?.Artist?.value ?? "Wikimedia Commons";
		const author = rawAuthor.replace(/<[^>]+>/g, "").trim().slice(0, 80) || "Wikimedia Commons";
		out.push({
			id: `wm-${p.pageid}`,
			title: cleanTitle.slice(0, 120),
			thumbnailUrl: info.thumburl || info.url,
			fullUrl: info.url,
			author,
			license: info.extmetadata?.LicenseShortName?.value ?? "CC",
			source: "wikimedia",
		});
	}
	return out;
}

async function searchOpenverse(query: string, limit = 18): Promise<WebImageSearchResult[]> {
	const url = new URL("https://api.openverse.org/v1/images/");
	url.searchParams.set("q", query);
	url.searchParams.set("page_size", String(limit));
	const res = await publicFetch(url.toString(), {
		headers: { "User-Agent": "OpenWorkspace-ImageSearch/1.0" },
		signal: AbortSignal.timeout(8000),
	});
	if (!res.ok) return [];
	const data = (await res.json()) as {
		results?: Array<{
			id: string;
			title?: string;
			thumbnail?: string;
			url?: string;
			creator?: string;
			license?: string;
		}>;
	};
	return (data.results ?? [])
		.filter((r) => r.url && r.thumbnail)
		.map((r) => ({
			id: `ov-${r.id}`,
			title: (r.title ?? "Image").slice(0, 120),
			thumbnailUrl: r.thumbnail!,
			fullUrl: r.url!,
			author: (r.creator ?? "Openverse").slice(0, 80),
			license: (r.license ?? "CC").toUpperCase(),
			source: "openverse" as const,
		}));
}

export async function GET(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	if (!(await isWorkspaceMediaContextEnabled(env.DB, null))) {
		return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
	}

	const q = (new URL(request.url).searchParams.get("q")?.trim() ?? "").slice(0, 120);
	if (q.length < 2) {
		return NextResponse.json({ results: [] });
	}

	try {
		let results = await searchWikimedia(q);
		if (results.length < 6) {
			const fallback = await searchOpenverse(q).catch(() => []);
			results = [...results, ...fallback].slice(0, 24);
		}
		return NextResponse.json({ results }, { headers: { "Cache-Control": "private, max-age=120" } });
	} catch {
		return NextResponse.json({ results: [], error: "Web image search temporarily unavailable" }, { status: 200 });
	}
}
