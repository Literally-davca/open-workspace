import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth/cookies";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { createWopiToken, discoverCollaboraActionUrl, getCollaboraUrl, isWopiConfigured } from "@/lib/drive/collabora";
import { canEditDrive } from "@/lib/drive/utils";
import { isFeatureEnabled } from "@/lib/features/ep-features";
import { isQuarantined } from "@/lib/scanning/store";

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
	if (!user.driveEnabled) {
		return NextResponse.json({ error: "Drive is disabled for this account" }, { status: 403 });
	}
	if (!(await isFeatureEnabled("collabora", env))) {
		return NextResponse.json({ error: "Collabora Online is disabled" }, { status: 403 });
	}
	if (!getCollaboraUrl(env) || !isWopiConfigured(env)) {
		return NextResponse.json({ error: "Collabora Online is not configured" }, { status: 503 });
	}

	const { id } = await params;
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	// No role (or a trashed item/ancestor) looks exactly like a missing file.
	const role = item && item.kind === "file" ? await getDriveRole(db, user.id, item) : null;
	if (!item || item.kind !== "file" || !role) {
		return NextResponse.json({ error: "Not found" }, { status: 404 });
	}
	if (await isQuarantined(env, item.id).catch(() => false)) {
		return NextResponse.json({ error: "Quarantined by the antivirus scan" }, { status: 403 });
	}

	const canWrite = canEditDrive(role);
	const filename = item.name;
	const ext = filename.includes(".") ? filename.slice(filename.lastIndexOf(".") + 1) : "docx";
	// Viewers get the view action when Collabora offers one; the token's canWrite=false
	// (re-checked against the live role) is what actually keeps them read-only.
	const actionUrl =
		(await discoverCollaboraActionUrl(env, ext, canWrite ? "edit" : "view")) ??
		(canWrite ? null : await discoverCollaboraActionUrl(env, ext, "edit"));
	if (!actionUrl) {
		return NextResponse.json({ error: `Collabora does not support ${canWrite ? "editing" : "viewing"} .${ext} or discovery failed` }, { status: 502 });
	}

	const { token, ttl } = createWopiToken(env, {
		fileId: item.id,
		filename,
		userId: user.id,
		userName: user.name || user.email,
		canWrite,
	});
	const wopiSrc = `${getPublicOrigin(env, request)}/api/wopi/files/${encodeURIComponent(item.id)}`;
	const separator = actionUrl.includes("?") ? "&" : "?";
	const iframeUrl = `${actionUrl}${separator}WOPISrc=${encodeURIComponent(wopiSrc)}`;
	return NextResponse.json(
		{ iframeUrl, accessToken: token, accessTokenTtl: ttl, canWrite },
		{ headers: { "Cache-Control": "no-store" } },
	);
}
