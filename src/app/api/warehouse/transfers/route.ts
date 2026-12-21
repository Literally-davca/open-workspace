import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { createTransfer, listTransfers } from "@/lib/warehouse/service";

export async function GET(request: Request) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const status = new URL(request.url).searchParams.get("status") ?? undefined;
		return NextResponse.json({ transfers: await listTransfers(env.DB, status) }, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
export async function POST(request: Request) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ transfer: await createTransfer(env.DB, actor!, await readJsonBody(request)) }, { status: 201, ...NO_STORE });
	} catch (e) { return warehouseErrorResponse(e); }
}
