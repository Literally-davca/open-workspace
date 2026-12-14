import fs from "node:fs";
import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { getWopiFilePath, verifyWopiToken } from "@/lib/drive/collabora";

type Params = { params: Promise<{ id: string }> };

/** WOPI GetFile endpoint — streams document bytes to Collabora Online. */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const accessToken = new URL(request.url).searchParams.get("access_token");
	const claims = verifyWopiToken(env, accessToken);
	if (!claims || claims.fileId !== id) {
		return NextResponse.json({ error: "Invalid WOPI access token" }, { status: 401 });
	}

	const filePath = getWopiFilePath(id);
	const data = fs.existsSync(filePath) ? fs.readFileSync(filePath) : Buffer.alloc(0);
	return new NextResponse(data, {
		status: 200,
		headers: {
			"Content-Type": "application/octet-stream",
			"Cache-Control": "no-store",
		},
	});
}

/** WOPI PutFile endpoint — persists saved document bytes from Collabora Online. */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const accessToken = new URL(request.url).searchParams.get("access_token");
	const claims = verifyWopiToken(env, accessToken);
	if (!claims || claims.fileId !== id || !claims.canWrite) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	const bytes = Buffer.from(await request.arrayBuffer());
	const filePath = getWopiFilePath(id);
	fs.writeFileSync(filePath, bytes);

	return NextResponse.json({
		LastModifiedTime: new Date().toISOString(),
	});
}
