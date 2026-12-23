import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireWarehouseUser, warehouseErrorResponse } from "@/lib/warehouse/http";
import { addItemCrmLink, listItemCrmLinks, removeItemCrmLink } from "@/lib/warehouse/service";

/** Optional CRM <-> Warehouse links for one item (manager writes, any reader reads). */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { env, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ links: await listItemCrmLinks(env.DB, (await params).id) }, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const links = await addItemCrmLink(env.DB, actor!, (await params).id, await readJsonBody(request));
		return NextResponse.json({ links }, { status: 201, ...NO_STORE });
	} catch (e) { return warehouseErrorResponse(e); }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const origin = checkMutationOrigin(request); if (origin) return origin;
	const { env, actor, error } = await requireWarehouseUser(request);
	if (error) return error;
	try {
		const linkId = new URL(request.url).searchParams.get("linkId") ?? "";
		const links = await removeItemCrmLink(env.DB, actor!, (await params).id, linkId);
		return NextResponse.json({ links }, NO_STORE);
	} catch (e) { return warehouseErrorResponse(e); }
}
