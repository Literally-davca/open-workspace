import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveItems } from "@mailflare/plugin-sdk/host/db/schema";
import { authorizeDrive } from "../../../../../system/lib/drive/auth";
import { getRolePermissions, resolveWorkspaceRole } from "@mailflare/plugin-sdk/host/lib/auth/roles";
import { getDriveItem } from "@mailflare/plugin-sdk/host/lib/drive/access";
import {
	createShareLink,
	deleteShareLink,
	listShareLinksForItem,
	parseShareLinkInput,
	updateShareLink,
	type ShareLinkInput,
} from "@mailflare/plugin-sdk/host/lib/drive/share-links";
import { recordAudit } from "@mailflare/plugin-sdk/host/lib/audit/audit-log";
import type { DriveItemParams } from "../types";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

/**
 * Public share links for one item (owner only). A link token is returned once,
 * at creation; afterwards only its settings and counters are visible, because
 * the database holds just the token hash.
 *
 * The old `{ enabled }` toggle still works for the legacy plaintext link:
 * turning it off clears that token, turning it on creates a modern link.
 */
async function loadOwnedItem(request: Request, params: DriveItemParams["params"], mutation: boolean) {
	const { id } = await params;
	const auth = await authorizeDrive(request, mutation);
	if (auth.error) return { error: auth.error } as const;
	const item = await getDriveItem(auth.db, id);
	if (!item || item.ownerId !== auth.user.id || item.trashedAt) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) } as const;
	return { ...auth, item } as const;
}

function canCreateLinks(user: Parameters<typeof resolveWorkspaceRole>[0]): boolean {
	// Guests may manage links they have, but never create a public link (canCreatePublicLinks).
	return getRolePermissions(resolveWorkspaceRole(user)).canCreatePublicLinks;
}

async function getHandler(request: Request, { params }: DriveItemParams) {
	const ctx = await loadOwnedItem(request, params, false);
	if (ctx.error) return ctx.error;
	return NextResponse.json({ links: await listShareLinksForItem(ctx.db, ctx.item.id), legacyLinkToken: ctx.item.linkToken });
}

async function postHandler(request: Request, { params }: DriveItemParams) {
	const ctx = await loadOwnedItem(request, params, true);
	if (ctx.error) return ctx.error;
	const { env, db, user, item } = ctx;
	const body = await request.json().catch(() => ({})) as Record<string, unknown>;

	if (typeof body.enabled === "boolean" && Object.keys(body).length === 1) {
		if (!body.enabled) {
			await db.update(driveItems).set({ linkToken: null }).where(eq(driveItems.id, item.id));
			await recordAudit(env, { actorUserId: user.id, action: "share.legacy_link_disabled", metadata: { itemId: item.id }, request });
			return NextResponse.json({ linkToken: null, links: await listShareLinksForItem(db, item.id) });
		}
		if (item.linkToken) return NextResponse.json({ linkToken: item.linkToken });
	}
	if (!canCreateLinks(user)) {
		return NextResponse.json({ error: "Public links are not available for this account" }, { status: 403 });
	}
	const parsed = parseShareLinkInput(body);
	if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
	const { passwordSet: _passwordSet, ...input } = parsed.value;
	const created = await createShareLink(env, user.id, item, input as ShareLinkInput, request);
	return NextResponse.json({ link: created.link, linkToken: created.token, links: await listShareLinksForItem(db, item.id) }, { status: 201 });
}

async function patchHandler(request: Request, { params }: DriveItemParams) {
	const ctx = await loadOwnedItem(request, params, true);
	if (ctx.error) return ctx.error;
	const body = await request.json().catch(() => ({})) as Record<string, unknown>;
	const linkId = typeof body.linkId === "string" ? body.linkId : "";
	if (!linkId) return NextResponse.json({ error: "Missing link" }, { status: 400 });
	const parsed = parseShareLinkInput(body, { partial: true });
	if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
	if (!(await listShareLinksForItem(ctx.db, ctx.item.id)).some((link) => link.id === linkId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
	const revoked = typeof body.revoked === "boolean" ? body.revoked : undefined;
	const updated = await updateShareLink(ctx.env, ctx.user.id, linkId, { ...parsed.value, revoked }, request);
	if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
	return NextResponse.json({ link: updated, links: await listShareLinksForItem(ctx.db, ctx.item.id) });
}

async function deleteHandler(request: Request, { params }: DriveItemParams) {
	const ctx = await loadOwnedItem(request, params, true);
	if (ctx.error) return ctx.error;
	const linkId = new URL(request.url).searchParams.get("linkId");
	if (!linkId) return NextResponse.json({ error: "Missing link" }, { status: 400 });
	const links = await listShareLinksForItem(ctx.db, ctx.item.id);
	if (!links.some((link) => link.id === linkId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
	await deleteShareLink(ctx.env, ctx.user.id, linkId, request);
	return NextResponse.json({ links: await listShareLinksForItem(ctx.db, ctx.item.id) });
}

export const GET = appGate("app-drive", getHandler);
export const POST = appGate("app-drive", postHandler);
export const PATCH = appGate("app-drive", patchHandler);
export const DELETE = appGate("app-drive", deleteHandler);
