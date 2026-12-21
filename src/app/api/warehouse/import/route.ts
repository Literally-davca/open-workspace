import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { importItemsCsv, importStockCsv, WarehouseError } from "@/lib/warehouse/service";

/** Body: { kind: "items" | "stock", csv: string } */
export async function POST(request: Request) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const body = await readJsonBody(request);
		if (typeof body.csv !== "string" || !body.csv.trim()) throw new WarehouseError("CSV text is required");
		if (body.kind === "items") return NextResponse.json(await importItemsCsv(env.DB, actor!, body.csv), NO_STORE);
		if (body.kind === "stock") return NextResponse.json(await importStockCsv(env.DB, actor!, body.csv), NO_STORE);
		throw new WarehouseError('kind must be "items" or "stock"');
	} catch (e) { return warehouseErrorResponse(e); }
}
