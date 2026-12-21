import { NextResponse } from "next/server";
import { requireWarehouseApiKey } from "@/lib/warehouse/api-auth";
import { NO_STORE, warehouseErrorResponse } from "@/lib/warehouse/http";
import { listItems } from "@/lib/warehouse/service";

/** GET /api/v1/warehouse/items?search=&limit= — scope: warehouse:read. */
export async function GET(request: Request) {
	const { env, error } = await requireWarehouseApiKey(request, false);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		return NextResponse.json({
			items: await listItems(env.DB, {
				search: params.get("search") ?? undefined,
				includeArchived: params.get("archived") === "1",
				limit: Number(params.get("limit") ?? 200) || 200,
			}),
		}, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
