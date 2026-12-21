import { NextResponse } from "next/server";
import {
	checkMutationOrigin,
	dashboardsErrorResponse,
	NO_STORE,
	readJsonBody,
	requireDashboardsUser,
} from "@/lib/dashboards/http";
import { deleteWidget, updateWidget } from "@/lib/dashboards/service";

type Params = { params: Promise<{ dashboardId: string; widgetId: string }> };

export async function PATCH(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireDashboardsUser(request);
	if (error) return error;
	try {
		const { dashboardId, widgetId } = await params;
		const widget = await updateWidget(env.DB, actor!, dashboardId, widgetId, await readJsonBody(request));
		return NextResponse.json({ widget }, NO_STORE);
	} catch (e) {
		return dashboardsErrorResponse(e);
	}
}

export async function DELETE(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireDashboardsUser(request);
	if (error) return error;
	try {
		const { dashboardId, widgetId } = await params;
		await deleteWidget(env.DB, actor!, dashboardId, widgetId);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) {
		return dashboardsErrorResponse(e);
	}
}
