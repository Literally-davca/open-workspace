import { NextResponse } from "next/server";
import { requireWarehouseApiKey } from "@/lib/warehouse/api-auth";
import { NO_STORE, readJsonBody, warehouseErrorResponse } from "@/lib/warehouse/http";
import { notifyLowStock } from "@/lib/warehouse/notify";
import { listMovements, recordMovement } from "@/lib/warehouse/service";

/** GET /api/v1/warehouse/movements?itemId=&warehouseId=&limit= — scope: warehouse:read. */
export async function GET(request: Request) {
	const { env, error } = await requireWarehouseApiKey(request, false);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		return NextResponse.json({
			movements: await listMovements(env.DB, {
				itemId: params.get("itemId") ?? undefined,
				warehouseId: params.get("warehouseId") ?? undefined,
				limit: Number(params.get("limit") ?? 100) || 100,
			}),
		}, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}

/**
 * POST /api/v1/warehouse/movements — scope: warehouse:write, and the key
 * owner's warehouse role still applies (keeper or above).
 * Body: { itemId, warehouseId, locationId?, batch?, expiryDate?,
 *         kind: "receipt"|"issue"|"correction", qty, reason? }
 */
export async function POST(request: Request) {
	const { env, actor, error } = await requireWarehouseApiKey(request, true);
	if (error) return error;
	try {
		const result = await recordMovement(env.DB, actor!, await readJsonBody(request));
		if (result.lowStock) await notifyLowStock(env, result.item);
		return NextResponse.json(result, { status: 201, ...NO_STORE });
	} catch (e) { return warehouseErrorResponse(e); }
}
