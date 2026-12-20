import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/audit/audit-log";
import { requireVaultAdmin } from "@/lib/vault/http";
import { getExport, recordExportDownload } from "@/lib/vault/store";

/** Downloads the export manifest JSON. Every download is audited. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	const { id } = await params;
	const row = await getExport(auth.env.DB, id);
	if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
	await recordExportDownload(auth.env.DB, id, auth.user!.id, Date.now());
	await recordAudit(auth.env, {
		actorUserId: auth.user!.id,
		action: "vault.export_downloaded",
		metadata: { exportId: id, itemCount: Number(row.item_count) },
		request,
	});
	return new NextResponse(row.manifest_json, {
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Disposition": `attachment; filename="openvault-export-${id}.json"`,
			"Cache-Control": "no-store",
		},
	});
}
