import { NextResponse } from "next/server";
import { appRoute } from "@/plugins/app-routes";

const emailMailboxesGet = appRoute("app-email", "mailboxes", "GET");

export async function GET(request: Request, context: { params: Promise<Record<string, string | string[]>> }) {
	const response = await emailMailboxesGet(request, context);
	if (!response || response.status === 404) {
		const url = new URL(request.url);
		if (url.searchParams.get("view") === "selection") {
			return NextResponse.json({ mailboxes: [] }, { status: 200, headers: { "Cache-Control": "no-store" } });
		}
	}
	return response ?? NextResponse.json({ error: "Not found" }, { status: 404 });
}

export const POST = appRoute("app-email", "mailboxes", "POST");
