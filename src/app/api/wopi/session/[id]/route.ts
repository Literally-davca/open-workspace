import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { getEnv } from "@/lib/cloudflare";
import { createWopiToken, discoverCollaboraActionUrl, getCollaboraUrl } from "@/lib/drive/collabora";
import { isFeatureEnabled } from "@/lib/features/ep-features";

type Params = { params: Promise<{ id: string }> };

/** Issues a signed WOPI session URL for opening a document inside Collabora Online (CODE). */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	if (!(await isFeatureEnabled("collabora", env))) {
		return NextResponse.json({ error: "Collabora Online is disabled" }, { status: 403 });
	}
	if (!getCollaboraUrl(env)) {
		return NextResponse.json({ error: "COLLABORA_URL is not configured" }, { status: 503 });
	}

	const { id } = await params;
	const filename = new URL(request.url).searchParams.get("filename")?.trim() || `${id}.docx`;
	const ext = filename.includes(".") ? filename.slice(filename.lastIndexOf(".") + 1) : "docx";

	const actionUrl = await discoverCollaboraActionUrl(env, ext, "edit");
	if (!actionUrl) {
		return NextResponse.json({ error: `Collabora does not support editing .${ext} or discovery failed` }, { status: 502 });
	}

	const { token, ttl } = createWopiToken(env, {
		fileId: id,
		filename,
		userId: user.id,
		userName: user.name || user.email,
		canWrite: true,
	});

	const wopiSrc = `${getPublicOrigin(env, request)}/api/wopi/files/${encodeURIComponent(id)}`;
	const separator = actionUrl.includes("?") ? "&" : "?";
	const iframeUrl = `${actionUrl}${separator}WOPISrc=${encodeURIComponent(wopiSrc)}`;

	return NextResponse.json(
		{
			iframeUrl,
			accessToken: token,
			accessTokenTtl: ttl,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
