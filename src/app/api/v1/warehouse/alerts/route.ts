import { NextResponse } from "next/server";
import { requireWarehouseApiKey } from "@/lib/warehouse/api-auth";
import { NO_STORE, warehouseErrorResponse } from "@/lib/warehouse/http";
import { listAlerts } from "@/lib/warehouse/service";

/** GET /api/v1/warehouse/alerts — low stock, expiry, stale. Scope: warehouse:read. */
export async function GET(request: Request) {
	const { env, error } = await requireWarehouseApiKey(request, false);
	if (error) return error;
	try {
		return NextResponse.json({ alerts: await listAlerts(env.DB) }, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
