import { NextResponse } from "next/server";
import {
	checkMutationOrigin,
	dashboardsErrorResponse,
	NO_STORE,
	readJsonBody,
	requireDashboardsUser,
} from "@/lib/dashboards/http";
import { shareDashboard, unshareDashboard } from "@/lib/dashboards/service";

type Params = { params: Promise<{ dashboardId: string }> };

/** Share a dashboard with a workspace account as viewer/editor (owner only). */
export async function POST(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireDashboardsUser(request);
	if (error) return error;
	try {
		const members = await shareDashboard(env.DB, actor!, (await params).dashboardId, await readJsonBody(request));
		return NextResponse.json({ members }, NO_STORE);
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
		const body = await readJsonBody(request);
		const members = await unshareDashboard(env.DB, actor!, (await params).dashboardId, String(body.userId ?? ""));
		return NextResponse.json({ members }, NO_STORE);
	} catch (e) {
		return dashboardsErrorResponse(e);
	}
}
