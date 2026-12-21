import { NextResponse } from "next/server";
import { crmErrorResponse, NO_STORE, requireCrmAdmin } from "@/lib/crm/http";
import { listLinkOptions, type CrmActor } from "@/lib/crm/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireCrmAdmin(request);
	if (error) return error;
	try {
		const q = new URL(request.url).searchParams.get("q") ?? "";
		return NextResponse.json({ options: await listLinkOptions(env.DB, actor as CrmActor, q) }, NO_STORE);
	} catch (e) {
		return crmErrorResponse(e);
	}
}
