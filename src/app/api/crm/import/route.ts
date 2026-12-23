import { NextResponse } from "next/server";
import { CRM_ENTITIES, type CrmEntity } from "@/lib/crm/core";
import { checkMutationOrigin, crmErrorResponse, NO_STORE, readJsonBody, requireCrmAdmin } from "@/lib/crm/http";
import { CrmError, importEntityCsv, type CrmActor } from "@/lib/crm/service";

export async function POST(request: Request) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireCrmAdmin(request, "write");
	if (error) return error;
	try {
		const body = await readJsonBody(request);
		const entity = typeof body.entity === "string" ? body.entity : "";
		if (!(CRM_ENTITIES as readonly string[]).includes(entity)) {
			throw new CrmError(`entity must be one of: ${CRM_ENTITIES.join(", ")}`);
		}
		if (typeof body.csv !== "string") throw new CrmError("csv must be text");
		const result = await importEntityCsv(env.DB, actor as CrmActor, entity as CrmEntity, body.csv);
		return NextResponse.json(result, NO_STORE);
	} catch (e) {
		return crmErrorResponse(e);
	}
}
