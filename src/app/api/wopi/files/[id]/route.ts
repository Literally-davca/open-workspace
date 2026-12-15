import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { isWopiConfigured, verifyWopiToken } from "@/lib/drive/collabora";
import { canEditDrive } from "@/lib/drive/utils";
import { isFeatureEnabled } from "@/lib/features/ep-features";
import { isQuarantined } from "@/lib/scanning/store";

type Params = { params: Promise<{ id: string }> };

/** WOPI CheckFileInfo endpoint consumed by Collabora Online (CODE). */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	if (!isWopiConfigured(env) || !(await isFeatureEnabled("collabora", env))) {
		return NextResponse.json({ error: "Collabora Online is disabled" }, { status: 503 });
	}
	const { id } = await params;
	const accessToken = new URL(request.url).searchParams.get("access_token");
	const claims = verifyWopiToken(env, accessToken);
	if (!claims || claims.fileId !== id) {
		return NextResponse.json({ error: "Invalid WOPI access token" }, { status: 401 });
	}

	const db = getDb(env);
	const item = await getDriveItem(db, id);
	// Re-check the live role so revoking a share (or trashing) kills outstanding tokens.
	const role = item && item.kind === "file" ? await getDriveRole(db, claims.userId, item) : null;
	if (!item || item.kind !== "file" || !role) {
		return NextResponse.json({ error: "Not found" }, { status: 404 });
	}
	if (await isQuarantined(env, item.id).catch(() => false)) {
		return NextResponse.json({ error: "Quarantined by the antivirus scan" }, { status: 403 });
	}

	return NextResponse.json(
		{
			BaseFileName: item.name,
			OwnerId: item.ownerId,
			Size: item.size,
			UserId: claims.userId,
			UserFriendlyName: claims.userName,
			// Never wider than both the token and the current role allow.
			UserCanWrite: claims.canWrite && canEditDrive(role),
			SupportsUpdate: true,
			SupportsLocks: false,
			UserCanNotWriteRelative: true,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
