import { NextResponse } from "next/server";
import { checkMutationOrigin, crmErrorResponse, NO_STORE, readJsonBody, requireCrmAdmin } from "@/lib/crm/http";
import { deleteActivity, updateActivity, type CrmActor } from "@/lib/crm/service";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireCrmAdmin(request, "write");
	if (error) return error;
	try {
		const item = await updateActivity(env.DB, actor as CrmActor, (await params).id, await readJsonBody(request));
		return NextResponse.json({ item }, NO_STORE);
	} catch (e) {
		return crmErrorResponse(e);
	}
}

export async function DELETE(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireCrmAdmin(request, "write");
	if (error) return error;
	try {
		await deleteActivity(env.DB, actor as CrmActor, (await params).id);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) {
		return crmErrorResponse(e);
	}
}
