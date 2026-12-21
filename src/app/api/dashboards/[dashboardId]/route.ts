import { NextResponse } from "next/server";
import {
	checkMutationOrigin,
	dashboardsErrorResponse,
	NO_STORE,
	readJsonBody,
	requireDashboardsUser,
} from "@/lib/dashboards/http";
import { deleteDashboard, getDashboardDetail, updateDashboard } from "@/lib/dashboards/service";

type Params = { params: Promise<{ dashboardId: string }> };

export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireDashboardsUser(request);
	if (error) return error;
	try {
		return NextResponse.json(await getDashboardDetail(env.DB, actor!, (await params).dashboardId), NO_STORE);
	} catch (e) {
		return dashboardsErrorResponse(e);
	}
}

export async function PATCH(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireDashboardsUser(request);
	if (error) return error;
	try {
		const dashboard = await updateDashboard(env.DB, actor!, (await params).dashboardId, await readJsonBody(request));
		return NextResponse.json({ dashboard }, NO_STORE);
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
		await deleteDashboard(env.DB, actor!, (await params).dashboardId);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) {
		return dashboardsErrorResponse(e);
	}
}
