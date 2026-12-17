import { NextResponse } from "next/server";
import { authorizeDrive } from "../../../system/lib/drive/auth";
import { listShareLinksForOwner } from "@mailflare/plugin-sdk/host/lib/drive/share-links";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

/** Every public share link the caller created, across all their items. */
async function getHandler(request: Request) {
	const auth = await authorizeDrive(request, false);
	if (auth.error) return auth.error;
	return NextResponse.json({ links: await listShareLinksForOwner(auth.db, auth.user.id) });
}

export const GET = appGate("app-drive", getHandler);
