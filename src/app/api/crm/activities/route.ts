import { NextResponse } from "next/server";
import { checkMutationOrigin, crmErrorResponse, NO_STORE, readJsonBody, requireCrmAdmin } from "@/lib/crm/http";
import { createActivity, listActivities, type CrmActor } from "@/lib/crm/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireCrmAdmin(request);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		const items = await listActivities(env.DB, actor as CrmActor, {
			entityType: params.get("entityType") ?? undefined,
			entityId: params.get("entityId") ?? undefined,
			limit: Number(params.get("limit")) || undefined,
			offset: Number(params.get("offset")) || undefined,
		});
		return NextResponse.json({ items }, NO_STORE);
	} catch (e) {
		return crmErrorResponse(e);
	}
}

export async function POST(request: Request) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireCrmAdmin(request, "write");
	if (error) return error;
	try {
		const item = await createActivity(env.DB, actor as CrmActor, await readJsonBody(request));
		return NextResponse.json({ item }, { status: 201, ...NO_STORE });
	} catch (e) {
		return crmErrorResponse(e);
	}
}
