import { NextResponse } from "next/server";
import { crmErrorResponse, NO_STORE, requireCrmAdmin } from "@/lib/crm/http";
import { listCrmMembers, type CrmActor } from "@/lib/crm/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireCrmAdmin(request);
	if (error) return error;
	try {
		return NextResponse.json({ members: await listCrmMembers(env.DB, actor as CrmActor) }, NO_STORE);
	} catch (e) {
		return crmErrorResponse(e);
	}
}
