import { NextResponse } from "next/server";
import { NO_STORE, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { listLocations } from "@/lib/warehouse/service";

export async function GET(request: Request) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const warehouseId = new URL(request.url).searchParams.get("warehouseId") ?? undefined;
		return NextResponse.json({ locations: await listLocations(env.DB, warehouseId) }, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
