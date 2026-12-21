import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { deleteItem, getItemDetail, updateItem } from "@/lib/warehouse/service";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json(await getItemDetail(env.DB, (await params).id), NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ item: await updateItem(env.DB, actor!, (await params).id, await readJsonBody(request)) }, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json(await deleteItem(env.DB, actor!, (await params).id), NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
