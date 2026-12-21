import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { approveStocktake, cancelStocktake, countStocktake, getStocktake, WarehouseError } from "@/lib/warehouse/service";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ stocktake: await getStocktake(env.DB, (await params).id) }, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
/** Body: { action: "count" | "approve" | "cancel", counts?: [...] } */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const body = await readJsonBody(request);
		const id = (await params).id;
		if (body.action === "count") {
			const counts = Array.isArray(body.counts) ? body.counts as { lineId?: string; itemId?: string; qty: unknown }[] : [];
			return NextResponse.json({ stocktake: await countStocktake(env.DB, actor!, id, counts) }, NO_STORE);
		}
		if (body.action === "approve") return NextResponse.json({ stocktake: await approveStocktake(env.DB, actor!, id) }, NO_STORE);
		if (body.action === "cancel") return NextResponse.json({ stocktake: await cancelStocktake(env.DB, actor!, id) }, NO_STORE);
		throw new WarehouseError('Action must be "count", "approve" or "cancel"');
	} catch (e) { return warehouseErrorResponse(e); }
}
