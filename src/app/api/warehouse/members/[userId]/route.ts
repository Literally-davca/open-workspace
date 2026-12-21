import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { removeMember } from "@/lib/warehouse/service";

export async function DELETE(request: Request, { params }: { params: Promise<{ userId: string }> }) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		await removeMember(env.DB, actor!, (await params).userId);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
