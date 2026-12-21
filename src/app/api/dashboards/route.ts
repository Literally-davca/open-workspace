import { NextResponse } from "next/server";
import {
	checkMutationOrigin,
	dashboardsErrorResponse,
	NO_STORE,
	readJsonBody,
	requireDashboardsUser,
} from "@/lib/dashboards/http";
import { createDashboard, listDashboards } from "@/lib/dashboards/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireDashboardsUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ dashboards: await listDashboards(env.DB, actor!) }, NO_STORE);
	} catch (e) {
		return dashboardsErrorResponse(e);
	}
}

export async function POST(request: Request) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireDashboardsUser(request);
	if (error) return error;
	try {
		const dashboard = await createDashboard(env.DB, actor!, await readJsonBody(request));
		return NextResponse.json({ dashboard }, { status: 201, ...NO_STORE });
	} catch (e) {
		return dashboardsErrorResponse(e);
	}
}
