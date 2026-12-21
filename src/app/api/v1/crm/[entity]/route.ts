import { NextResponse } from "next/server";
import { CRM_ENTITIES, type CrmEntity } from "@/lib/crm/core";
import { keyCollection } from "@/lib/crm/route-handlers";

type Params = { params: Promise<{ entity: string }> };

async function handle(request: Request, { params }: Params) {
	const { entity } = await params;
	if (!(CRM_ENTITIES as readonly string[]).includes(entity)) {
		return NextResponse.json({ error: `entity must be one of: ${CRM_ENTITIES.join(", ")}` }, { status: 404 });
	}
	return keyCollection(entity as CrmEntity, request);
}

export const GET = handle;
export const POST = handle;
