import { NextResponse } from "next/server";
import { NO_STORE, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { listStock } from "@/lib/warehouse/service";

export async function GET(request: Request) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		return NextResponse.json({
			stock: await listStock(env.DB, {
				warehouseId: params.get("warehouseId") ?? undefined,
				itemId: params.get("itemId") ?? undefined,
				search: params.get("search") ?? undefined,
				includeZero: params.get("zero") === "1",
				limit: Number(params.get("limit") ?? 500) || 500,
				offset: Number(params.get("offset") ?? 0) || 0,
			}),
		}, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
