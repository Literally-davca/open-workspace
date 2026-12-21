import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { cancelTransfer, getTransfer, receiveTransfer, sendTransfer, WarehouseError } from "@/lib/warehouse/service";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ transfer: await getTransfer(env.DB, (await params).id) }, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
/** Body: { action: "send" | "receive" | "cancel", received?: [{ lineId, qty }] } */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const body = await readJsonBody(request);
		const id = (await params).id;
		if (body.action === "send") return NextResponse.json({ transfer: await sendTransfer(env.DB, actor!, id) }, NO_STORE);
		if (body.action === "cancel") return NextResponse.json({ transfer: await cancelTransfer(env.DB, actor!, id) }, NO_STORE);
		if (body.action === "receive") {
			const received = Array.isArray(body.received) ? body.received as { lineId: string; qty: unknown }[] : [];
			return NextResponse.json({ transfer: await receiveTransfer(env.DB, actor!, id, received) }, NO_STORE);
		}
		throw new WarehouseError('Action must be "send", "receive" or "cancel"');
	} catch (e) { return warehouseErrorResponse(e); }
}
