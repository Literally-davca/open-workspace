import { NextResponse } from "next/server";
import { dashboardToCsv } from "@/lib/dashboards/core";
import { dashboardsErrorResponse, requireDashboardsUser } from "@/lib/dashboards/http";
import { dashboardToPdf } from "@/lib/dashboards/pdf";
import { exportDashboardData } from "@/lib/dashboards/service";

type Params = { params: Promise<{ dashboardId: string }> };

/** Export the dashboard as the viewer sees it: ?format=csv (default) or pdf. */
export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireDashboardsUser(request);
	if (error) return error;
	try {
		const { dashboard, widgets, data } = await exportDashboardData(env.DB, actor!, (await params).dashboardId);
		const slug = dashboard.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "dashboard";
		const format = new URL(request.url).searchParams.get("format") ?? "csv";
		if (format === "pdf") {
			const pdf = await dashboardToPdf(dashboard.name, widgets, data);
			return new NextResponse(Buffer.from(pdf), {
				headers: {
					"Content-Type": "application/pdf",
					"Content-Disposition": `attachment; filename="${slug}.pdf"`,
					"Cache-Control": "no-store",
				},
			});
		}
		if (format !== "csv") {
			return NextResponse.json({ error: 'Format must be "csv" or "pdf"' }, { status: 400 });
		}
		return new NextResponse(dashboardToCsv(dashboard.name, widgets, data), {
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="${slug}.csv"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (e) {
		return dashboardsErrorResponse(e);
	}
}
