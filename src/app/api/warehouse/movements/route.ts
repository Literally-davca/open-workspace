import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { notifyLowStock } from "@/lib/warehouse/notify";
import { listMovements, recordMovement } from "@/lib/warehouse/service";

export async function GET(request: Request) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		return NextResponse.json({
			movements: await listMovements(env.DB, {
				itemId: params.get("itemId") ?? undefined,
				warehouseId: params.get("warehouseId") ?? undefined,
				kind: params.get("kind") ?? undefined,
				search: params.get("search") ?? undefined,
				limit: Number(params.get("limit") ?? 100) || 100,
				offset: Number(params.get("offset") ?? 0) || 0,
			}),
		}, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
/** The ledger is append-only: there is deliberately no PATCH/DELETE here. */
export async function POST(request: Request) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const result = await recordMovement(env.DB, actor!, await readJsonBody(request));
		if (result.lowStock) await notifyLowStock(env, result.item);
		return NextResponse.json(result, { status: 201, ...NO_STORE });
	} catch (e) { return warehouseErrorResponse(e); }
}
