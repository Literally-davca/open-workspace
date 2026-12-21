import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { createLocation, listLocations } from "@/lib/warehouse/service";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ locations: await listLocations(env.DB, (await params).id) }, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ location: await createLocation(env.DB, actor!, (await params).id, await readJsonBody(request)) }, { status: 201, ...NO_STORE });
	} catch (e) { return warehouseErrorResponse(e); }
}
