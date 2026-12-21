import { NextResponse } from "next/server";
import { crmErrorResponse, NO_STORE, requireCrmAdmin } from "@/lib/crm/http";
import { searchCrm, type CrmActor } from "@/lib/crm/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireCrmAdmin(request);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		const results = await searchCrm(env.DB, actor as CrmActor, params.get("q") ?? "", params.get("tag") ?? undefined);
		return NextResponse.json(results, NO_STORE);
	} catch (e) {
		return crmErrorResponse(e);
	}
}
