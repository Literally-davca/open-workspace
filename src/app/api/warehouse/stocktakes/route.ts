import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { createStocktake, listStocktakes } from "@/lib/warehouse/service";

export async function GET(request: Request) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		return NextResponse.json({
			stocktakes: await listStocktakes(env.DB, {
				status: params.get("status") ?? undefined,
				limit: Number(params.get("limit") ?? 50) || 50,
				offset: Number(params.get("offset") ?? 0) || 0,
			}),
		}, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
export async function POST(request: Request) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ stocktake: await createStocktake(env.DB, actor!, await readJsonBody(request)) }, { status: 201, ...NO_STORE });
	} catch (e) { return warehouseErrorResponse(e); }
}
