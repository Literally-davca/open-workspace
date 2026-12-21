import { NextResponse } from "next/server";
import { CRM_ENTITIES, type CrmEntity } from "@/lib/crm/core";
import { keyItem } from "@/lib/crm/route-handlers";

type Params = { params: Promise<{ entity: string; id: string }> };

async function handle(request: Request, { params }: Params) {
	const { entity, id } = await params;
	if (!(CRM_ENTITIES as readonly string[]).includes(entity)) {
		return NextResponse.json({ error: `entity must be one of: ${CRM_ENTITIES.join(", ")}` }, { status: 404 });
	}
	return keyItem(entity as CrmEntity, request, id);
}

export const GET = handle;
export const PATCH = handle;
export const DELETE = handle;
