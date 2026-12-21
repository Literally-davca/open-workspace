import { NextResponse } from "next/server";
import { NO_STORE, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { listAlerts } from "@/lib/warehouse/service";

export async function GET(request: Request) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		return NextResponse.json({
			alerts: await listAlerts(env.DB, {
				expiryWarnDays: Number(params.get("expiryWarnDays") ?? 30) || 30,
				staleDays: Number(params.get("staleDays") ?? 90) || 90,
			}),
		}, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
