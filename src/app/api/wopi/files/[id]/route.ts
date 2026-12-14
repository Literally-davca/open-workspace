import fs from "node:fs";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem } from "@/lib/drive/access";
import { getWopiFilePath, verifyWopiToken } from "@/lib/drive/collabora";

type Params = { params: Promise<{ id: string }> };

/** WOPI CheckFileInfo endpoint consumed by Collabora Online (CODE). */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const accessToken = new URL(request.url).searchParams.get("access_token");
	const claims = verifyWopiToken(env, accessToken);
	if (!claims || claims.fileId !== id) {
		return NextResponse.json({ error: "Invalid WOPI access token" }, { status: 401 });
	}

	const db = getDb(env);
	const item = await getDriveItem(db, id);
	const filePath = getWopiFilePath(id);
	const size = item ? item.size : fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;

	return NextResponse.json(
		{
			BaseFileName: item?.name || claims.filename,
			OwnerId: item?.ownerId || claims.userId,
			Size: size,
			UserId: claims.userId,
			UserFriendlyName: claims.userName,
			UserCanWrite: claims.canWrite,
			SupportsUpdate: true,
			SupportsLocks: false,
			UserCanNotWriteRelative: true,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
