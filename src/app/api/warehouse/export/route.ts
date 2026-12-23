import { NextResponse } from "next/server";
import { requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { exportItemsCsv, exportStockCsv, WarehouseError } from "@/lib/warehouse/service";

/** GET ?kind=items|stock — CSV download (`entity` accepted as a legacy alias). */
export async function GET(request: Request) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		const kind = params.get("kind") ?? params.get("entity") ?? "items";
		if (kind !== "items" && kind !== "stock") throw new WarehouseError('kind must be "items" or "stock"');
		const csv = kind === "items" ? await exportItemsCsv(env.DB) : await exportStockCsv(env.DB);
		return new NextResponse(csv, {
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="warehouse-${kind}.csv"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (e) { return warehouseErrorResponse(e); }
}
