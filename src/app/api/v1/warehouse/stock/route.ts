import { NextResponse } from "next/server";
import { requireWarehouseApiKey } from "@/lib/warehouse/api-auth";
import { NO_STORE, warehouseErrorResponse } from "@/lib/warehouse/http";
import { listStock } from "@/lib/warehouse/service";

/** GET /api/v1/warehouse/stock?warehouseId=&itemId=&search= — scope: warehouse:read. */
export async function GET(request: Request) {
	const { env, error } = await requireWarehouseApiKey(request, false);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		return NextResponse.json({
			stock: await listStock(env.DB, {
				warehouseId: params.get("warehouseId") ?? undefined,
				itemId: params.get("itemId") ?? undefined,
				search: params.get("search") ?? undefined,
				limit: Number(params.get("limit") ?? 500) || 500,
			}),
		}, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
