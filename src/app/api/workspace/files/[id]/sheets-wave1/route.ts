import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { isAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { canEditDrive } from "@/lib/drive/utils";
import { readJsonBody } from "@/lib/http/request";
import { isQuarantined } from "@/lib/scanning/store";
import { classifyDriveFile } from "@/lib/workspace/files";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import {
	FINANCE_ATTRIBUTES,
	parseImportRangeFormula,
	sanitizeConnectedSources,
	type ConnectedSource,
} from "@/lib/workspace/sheets-wave1";
import {
	deleteConnectedSecret,
	fetchConnectedGrid,
	fetchFinanceValue,
	getFinanceSettings,
	readImportRangeGrid,
	saveConnectedSecret,
	saveFinanceSettings,
	SheetsWave1Error,
} from "@/lib/workspace/sheets-wave1-server";

type Params = { params: Promise<{ id: string }> };

const connectedSourceSchema = z.object({
	id: z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
	name: z.string().trim().min(1).max(80),
	kind: z.enum(["sql", "csv", "api"]),
	url: z.string().trim().max(1_000).default(""),
	query: z.string().max(4_000).default(""),
	secretHeader: z.string().trim().max(64).default("Authorization"),
	hasSecret: z.boolean().default(false),
	jsonPath: z.string().trim().max(200).default(""),
	sheetName: z.string().trim().min(1).max(31),
	refreshMinutes: z.number().int().min(0).max(7 * 24 * 60).default(0),
	lastRefreshedAt: z.number().nullable().default(null),
	lastRowCount: z.number().int().min(0).nullable().default(null),
});

const bodySchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("importrange"),
		formula: z.string().trim().min(2).max(500),
	}),
	z.object({
		kind: z.literal("finance"),
		symbol: z.string().trim().min(1).max(32),
		attribute: z.enum(FINANCE_ATTRIBUTES).default("price"),
	}),
	z.object({ kind: z.literal("finance-settings-get") }),
	z.object({
		kind: z.literal("finance-settings-save"),
		provider: z.enum(["stooq", "frankfurter", "custom"]),
		customUrl: z.string().trim().max(500).default(""),
		apiKeyHeader: z.string().trim().max(64).default("X-API-Key"),
		cacheMinutes: z.number().int().min(0).max(24 * 60).default(15),
		// undefined = keep, "" = clear, otherwise replace (stored encrypted).
		apiKey: z.string().max(4_000).optional(),
	}),
	z.object({
		kind: z.literal("connected-refresh"),
		source: connectedSourceSchema,
		// A freshly typed secret (API key or database URL): stored encrypted
		// server-side, never echoed back and never written into the workbook.
		secret: z.string().min(1).max(4_000).optional(),
	}),
	z.object({
		kind: z.literal("connected-delete-secret"),
		connectionId: z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
	}),
]);

/**
 * Sheets wave 1 for one spreadsheet: IMPORTRANGE (edit access to this file
 * AND view access to the source file), FINANCE (admin-configured provider,
 * server cache), Connected Sheets refresh (read-only SQL/CSV/API, secrets
 * encrypted server-side) and the admin-only finance provider settings.
 */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (!(await isWorkspaceModuleEnabled(env.DB, "sheets"))) {
		return NextResponse.json({ error: "disabled" }, { status: 403 });
	}
	const { id } = await params;
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item || item.kind !== "file" || classifyDriveFile(item.name, item.contentType) !== "sheet") {
		return NextResponse.json({ error: "not_found" }, { status: 404 });
	}
	const role = await getDriveRole(db, user.id, item);
	if (!canEditDrive(role)) {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (await isQuarantined(env, item.id)) {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 256 * 1024);
	} catch {
		return NextResponse.json({ error: "invalid_request" }, { status: 400 });
	}
	const parsed = bodySchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "invalid_request" }, { status: 400 });
	}
	const body = parsed.data;

	try {
		switch (body.kind) {
			case "importrange": {
				const call = parseImportRangeFormula(body.formula);
				if (!call) return NextResponse.json({ error: "invalid_formula" }, { status: 400 });
				if (call.fileId === id) return NextResponse.json({ error: "self_import" }, { status: 400 });
				const { grid, sourceName } = await readImportRangeGrid(env, user.id, call);
				return NextResponse.json(
					{ kind: "importrange", grid, sourceName, fetchedAt: Date.now() },
					{ headers: { "Cache-Control": "no-store" } },
				);
			}
			case "finance": {
				const symbol = body.symbol.trim().toUpperCase();
				if (!/^[A-Z0-9][A-Z0-9.\-:/_]{0,31}$/.test(symbol)) {
					return NextResponse.json({ error: "invalid_symbol" }, { status: 400 });
				}
				const result = await fetchFinanceValue(env, symbol, body.attribute);
				return NextResponse.json(
					{ kind: "finance", symbol, attribute: body.attribute, ...result },
					{ headers: { "Cache-Control": "no-store" } },
				);
			}
			case "finance-settings-get": {
				const settings = await getFinanceSettings(env);
				return NextResponse.json(
					{ kind: "finance-settings", settings, isAdmin: isAdmin(user) },
					{ headers: { "Cache-Control": "no-store" } },
				);
			}
			case "finance-settings-save": {
				if (!isAdmin(user)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
				const settings = await saveFinanceSettings(
					env,
					{
						provider: body.provider,
						customUrl: body.customUrl,
						apiKeyHeader: body.apiKeyHeader,
						hasApiKey: false,
						cacheMinutes: body.cacheMinutes,
					},
					body.apiKey,
				);
				return NextResponse.json(
					{ kind: "finance-settings", settings, isAdmin: true },
					{ headers: { "Cache-Control": "no-store" } },
				);
			}
			case "connected-refresh": {
				const [source] = sanitizeConnectedSources([body.source]) as [ConnectedSource];
				if (body.secret) {
					await saveConnectedSecret(env, user.id, id, source.id, body.secret);
					source.hasSecret = true;
				}
				const grid = await fetchConnectedGrid(env, { userId: user.id, fileId: id, source });
				return NextResponse.json(
					{
						kind: "connected-refresh",
						grid,
						rowCount: Math.max(0, grid.length - 1),
						hasSecret: source.hasSecret,
						fetchedAt: Date.now(),
					},
					{ headers: { "Cache-Control": "no-store" } },
				);
			}
			case "connected-delete-secret": {
				await deleteConnectedSecret(env, user.id, id, body.connectionId);
				return NextResponse.json({ kind: "connected-delete-secret", ok: true });
			}
		}
	} catch (error) {
		if (error instanceof SheetsWave1Error) {
			const status =
				error.code === "source_forbidden" ? 403 : error.code.startsWith("provider_http_") ? 502 : 400;
			return NextResponse.json({ error: error.code }, { status });
		}
		return NextResponse.json({ error: "provider_failed" }, { status: 502 });
	}
}
