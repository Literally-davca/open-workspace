import { NextResponse } from "next/server";
import {
	checkMutationOrigin,
	dashboardsErrorResponse,
	NO_STORE,
	readJsonBody,
	requireDashboardsUser,
} from "@/lib/dashboards/http";
import { addWidget } from "@/lib/dashboards/service";

type Params = { params: Promise<{ dashboardId: string }> };

export async function POST(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireDashboardsUser(request);
	if (error) return error;
	try {
		const widget = await addWidget(env.DB, actor!, (await params).dashboardId, await readJsonBody(request));
		return NextResponse.json({ widget }, { status: 201, ...NO_STORE });
	} catch (e) {
		return dashboardsErrorResponse(e);
	}
}
