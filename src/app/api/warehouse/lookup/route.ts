import { NextResponse } from "next/server";
import { NO_STORE, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { lookupByCode } from "@/lib/warehouse/service";

/** Scan lookup: exact SKU / EAN / barcode. 404 when nothing matches. */
export async function GET(request: Request) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const code = new URL(request.url).searchParams.get("code") ?? "";
		const found = await lookupByCode(env.DB, code);
		if (!found) return NextResponse.json({ error: "No item with that code" }, { status: 404, ...NO_STORE });
		return NextResponse.json(found, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
