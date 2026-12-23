import { NextResponse } from "next/server";
import { crmErrorResponse, NO_STORE, requireCrmAdmin } from "@/lib/crm/http";
import { listWarehouseLinksForCrm, type CrmActor } from "@/lib/crm/service";

/** Warehouse items linked to ?entityType=company|deal&entityId=… (empty when warehouse is off). */
export async function GET(request: Request) {
	const { env, actor, error } = await requireCrmAdmin(request);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		const items = await listWarehouseLinksForCrm(
			env.DB, actor as CrmActor, params.get("entityType") ?? "", params.get("entityId") ?? "",
		);
		return NextResponse.json({ items }, NO_STORE);
	} catch (e) {
		return crmErrorResponse(e);
	}
}
