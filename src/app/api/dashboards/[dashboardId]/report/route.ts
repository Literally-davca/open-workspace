import { NextResponse } from "next/server";
import {
	checkMutationOrigin,
	dashboardsErrorResponse,
	NO_STORE,
	readJsonBody,
	requireDashboardsUser,
} from "@/lib/dashboards/http";
import { getReportSetting, setReportSetting } from "@/lib/dashboards/service";

type Params = { params: Promise<{ dashboardId: string }> };

/** The signed-in user's own e-mail report setting for this dashboard. */
export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireDashboardsUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ report: await getReportSetting(env.DB, actor!, (await params).dashboardId) }, NO_STORE);
	} catch (e) {
		return dashboardsErrorResponse(e);
	}
}

export async function PUT(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireDashboardsUser(request);
	if (error) return error;
	try {
		const report = await setReportSetting(env.DB, actor!, (await params).dashboardId, await readJsonBody(request));
		return NextResponse.json({ report }, NO_STORE);
	} catch (e) {
		return dashboardsErrorResponse(e);
	}
}
