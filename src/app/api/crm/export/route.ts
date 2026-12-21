import { NextResponse } from "next/server";
import { CRM_ENTITIES, type CrmEntity } from "@/lib/crm/core";
import { crmErrorResponse, requireCrmAdmin } from "@/lib/crm/http";
import { CrmError, exportEntityCsv, type CrmActor } from "@/lib/crm/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireCrmAdmin(request);
	if (error) return error;
	try {
		const entity = new URL(request.url).searchParams.get("entity") ?? "";
		if (!(CRM_ENTITIES as readonly string[]).includes(entity)) {
			throw new CrmError(`entity must be one of: ${CRM_ENTITIES.join(", ")}`);
		}
		const { filename, csv } = await exportEntityCsv(env.DB, actor as CrmActor, entity as CrmEntity);
		return new NextResponse(csv, {
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="${filename}"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (e) {
		return crmErrorResponse(e);
	}
}
