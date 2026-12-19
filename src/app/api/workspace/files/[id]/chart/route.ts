import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { driveObjectKey } from "@/lib/drive/utils";
import { decryptDriveBytes, isDriveEncryptionError } from "@/lib/drive/encryption";
import { isQuarantined } from "@/lib/scanning/store";
import { classifyDriveFile } from "@/lib/workspace/files";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import {
	chartDataFromGrid,
	extractGrid,
	sanitizeSheetCharts,
	type SheetChart,
} from "@/lib/workspace/sheets-charts";

type Params = { params: Promise<{ id: string }> };

/** Same ceiling as the workspace file route: the workbook is parsed in memory. */
const MAX_WORKSPACE_FILE_BYTES = 32 * 1024 * 1024;

/**
 * Live data for linked charts embedded in Slides/Docs, and the chart list
 * for the insert picker.
 *
 * Access is decided by the *source* spreadsheet, never by the host file:
 * a viewer who can open the deck/document but not the sheet gets 403 and
 * the embed renders a placeholder without any numbers. Only the chart's
 * labels+series leave the server, not the whole workbook.
 *
 * - `GET …/chart` — all charts of the workbook with their current data.
 * - `GET …/chart?chartId=<id>` — one chart; `&since=<revision>` answers
 *   `{ unchanged: true }` when the source has not been saved since, so the
 *   embed's polling stays cheap.
 */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const { id } = await params;
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item || item.kind !== "file") {
		return NextResponse.json({ error: "File not found" }, { status: 404 });
	}
	const role = await getDriveRole(db, user.id, item);
	if (!role) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	if (classifyDriveFile(item.name, item.contentType) !== "sheet") {
		return NextResponse.json({ error: "Not a spreadsheet" }, { status: 400 });
	}
	// Linked-chart data is Sheets content: with Sheets off the embed gets
	// the same 403 placeholder as a viewer without access to the source.
	if (!(await isWorkspaceModuleEnabled(env.DB, "sheets"))) {
		return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
	}
	if (await isQuarantined(env, item.id)) {
		return NextResponse.json({ error: "This file is quarantined by the antivirus scan." }, { status: 403 });
	}
	if (item.size > MAX_WORKSPACE_FILE_BYTES) {
		return NextResponse.json({ error: "This file is too large." }, { status: 413 });
	}

	const searchParams = new URL(request.url).searchParams;
	const chartId = searchParams.get("chartId");
	const since = Number(searchParams.get("since"));
	// Poll fast path: nothing saved since the embed last rendered.
	if (chartId && Number.isInteger(since) && since === item.revision) {
		return NextResponse.json(
			{ unchanged: true, revision: item.revision },
			{ headers: { "Cache-Control": "no-store" } },
		);
	}

	const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
	const obj = await env.BUCKET.get(key);
	if (obj && obj.size > MAX_WORKSPACE_FILE_BYTES + 1024) {
		return NextResponse.json({ error: "This file is too large." }, { status: 413 });
	}
	const storedBytes = obj ? new Uint8Array(await obj.arrayBuffer()) : null;
	let plainBytes: Uint8Array | null;
	try {
		plainBytes = storedBytes ? decryptDriveBytes(storedBytes, env) : null;
	} catch (error) {
		if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
		throw error;
	}

	// Native .opensheets workbooks are JSON with `epCharts`; imported XLSX/ODS
	// files carry no chart specs, so they simply list no charts.
	let workbook: Record<string, unknown> | null = null;
	if (plainBytes) {
		try {
			const parsed = JSON.parse(new TextDecoder().decode(plainBytes)) as unknown;
			if (parsed && typeof parsed === "object") workbook = parsed as Record<string, unknown>;
		} catch {
			workbook = null;
		}
	}
	const charts: SheetChart[] = workbook ? sanitizeSheetCharts(workbook.epCharts) : [];
	const withData = (chart: SheetChart) => ({
		chart,
		data: chartDataFromGrid(extractGrid(workbook, chart.sheetId, chart.range)),
	});
	const file = { id: item.id, name: item.name };
	const headers = { "Cache-Control": "no-store" };

	if (!chartId) {
		return NextResponse.json(
			{ file, revision: item.revision, updatedAt: item.updatedAt.toISOString(), charts: charts.map(withData) },
			{ headers },
		);
	}
	const chart = charts.find((candidate) => candidate.id === chartId);
	if (!chart) {
		return NextResponse.json({ error: "Chart not found" }, { status: 404 });
	}
	return NextResponse.json(
		{
			...withData(chart),
			file,
			revision: item.revision,
			updatedAt: item.updatedAt.toISOString(),
		},
		{ headers },
	);
}
