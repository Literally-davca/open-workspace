import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { createWarehouse, listWarehouses, warehouseAccess } from "@/lib/warehouse/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ warehouses: await listWarehouses(env.DB), access: await warehouseAccess(env.DB, actor!) }, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
export async function POST(request: Request) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ warehouse: await createWarehouse(env.DB, actor!, await readJsonBody(request)) }, { status: 201, ...NO_STORE });
	} catch (e) { return warehouseErrorResponse(e); }
}
