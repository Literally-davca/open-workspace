import { NextResponse } from "next/server";
import { isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

type Params = { params: Promise<{ id: string }> };

/**
 * Editor pickers: the site owner's Drive images/documents and OpenForms
 * forms a block may reference (references must be the owner's — see
 * validateBlockReferences). Editors see names only, never file content.
 * A disabled Drive/Forms module yields an empty list for that kind.
 */
export async function GET(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id } = await params;
	const found = await requireSiteRole(ctx, id, "editor");
	if (found instanceof NextResponse) return found;
	const { site } = found;
	const db = ctx.env.DB;

	let images: Array<{ id: string; name: string }> = [];
	let documents: Array<{ id: string; name: string }> = [];
	if (await isWorkspaceModuleEnabled(db, "drive")) {
		const { results } = await db.prepare(
			`SELECT id, name, content_type FROM drive_items
			 WHERE owner_id = ? AND kind = 'file' AND trashed_at IS NULL AND upload_id IS NULL
			 ORDER BY updated_at DESC LIMIT 400`,
		).bind(site.ownerId).all<{ id: string; name: string; content_type: string }>().catch(() => ({ results: [] }));
		for (const row of results ?? []) {
			const type = (row.content_type ?? "").split(";")[0]!.trim().toLowerCase();
			if (["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"].includes(type)) {
				if (images.length < 200) images.push({ id: row.id, name: row.name });
			} else if (documents.length < 200) {
				documents.push({ id: row.id, name: row.name });
			}
		}
	}
	let forms: Array<{ id: string; title: string }> = [];
	if (await isWorkspaceModuleEnabled(db, "forms")) {
		const { results } = await db.prepare(
			`SELECT id, title FROM ep_forms WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 200`,
		).bind(site.ownerId).all<{ id: string; title: string }>().catch(() => ({ results: [] }));
		forms = results ?? [];
	}
	return NextResponse.json({ images, documents, forms }, { headers: { "Cache-Control": "no-store" } });
}
