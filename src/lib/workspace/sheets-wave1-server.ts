/**
 * Sheets wave 1, server side: FINANCE provider settings + cache, Connected
 * Sheets fetching (SQL/CSV/API) and IMPORTRANGE source reading.
 *
 * Storage follows the meet-rooms pattern (runtime `CREATE TABLE IF NOT
 * EXISTS`, no migration): finance settings/cache and connected-source
 * secrets live in `ep_sheets_*` tables. Secrets (finance API key, connected
 * API keys and database URLs) are AES-256-GCM encrypted with the existing
 * MCP secret store and are refused when no encryption key is configured —
 * they are never stored in plaintext and never written into a workbook.
 */

import { getDb } from "@/db";
import { loadDriver } from "@/db/drivers/load";
import { decryptMcpSecret, encryptMcpSecret, isMcpEncryptionAvailable } from "@/lib/agent/mcp/secrets";
import { getDriveChain, getDriveItem, getDriveRole } from "@/lib/drive/access";
import { getSharedDriveForChain, sharedDriveRoleFor } from "@/lib/drive/shared-drives";
import { decryptDriveBytes } from "@/lib/drive/encryption";
import { driveObjectKey } from "@/lib/drive/utils";
import { publicFetch } from "@/lib/security/public-fetch";
import { classifyDriveFile, stripNativeFileMetadata } from "@/lib/workspace/files";
import { extractGrid, type GridValue } from "@/lib/workspace/sheets-charts";
import {
	capConnectedGrid,
	capSqlRows,
	DEFAULT_FINANCE_SETTINGS,
	financeCacheFresh,
	financeCacheKey,
	jsonToGrid,
	MAX_CONNECTED_BYTES,
	MAX_CONNECTED_ROWS,
	parseCsvGrid,
	sanitizeFinanceSettings,
	validateFinanceCustomUrl,
	validateReadOnlySql,
	type ConnectedSource,
	type FinanceAttribute,
	type FinanceSettings,
	type ImportRangeCall,
} from "@/lib/workspace/sheets-wave1";

export class SheetsWave1Error extends Error {
	constructor(readonly code: string) {
		super(`Sheets wave1 failed: ${code}`);
		this.name = "SheetsWave1Error";
	}
}

const ensuredDbs = new WeakSet<object>();

export async function ensureSheetsWave1Tables(db: D1Database): Promise<void> {
	if (ensuredDbs.has(db)) return;
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_sheets_finance_settings (
				id TEXT PRIMARY KEY,
				config TEXT NOT NULL,
				secret TEXT,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_sheets_finance_cache (
				cache_key TEXT PRIMARY KEY,
				value TEXT NOT NULL,
				fetched_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_sheets_connected_secrets (
				user_id TEXT NOT NULL,
				file_id TEXT NOT NULL,
				connection_id TEXT NOT NULL,
				secret TEXT NOT NULL,
				updated_at BIGINT NOT NULL,
				PRIMARY KEY (user_id, file_id, connection_id)
			)`,
		)
		.run();
	ensuredDbs.add(db);
}

const FINANCE_SECRET_CONTEXT = "sheets-finance-settings";
const connectedSecretContext = (userId: string, fileId: string, connectionId: string) =>
	`sheets-connected|${userId}|${fileId}|${connectionId}`;

async function encryptSecret(env: CloudflareEnv, secret: string, context: string): Promise<string> {
	if (!isMcpEncryptionAvailable(env)) throw new SheetsWave1Error("secret_encryption_unavailable");
	return encryptMcpSecret(env, secret, context);
}

/* ---------------------------------------------------------------- finance */

export async function getFinanceSettings(env: CloudflareEnv): Promise<FinanceSettings> {
	await ensureSheetsWave1Tables(env.DB);
	const row = await env.DB.prepare(`SELECT config, secret FROM ep_sheets_finance_settings WHERE id = 'default' LIMIT 1`).first<{
		config: string;
		secret: string | null;
	}>();
	if (!row) return { ...DEFAULT_FINANCE_SETTINGS };
	try {
		return sanitizeFinanceSettings({ ...JSON.parse(row.config), hasApiKey: Boolean(row.secret) });
	} catch {
		return { ...DEFAULT_FINANCE_SETTINGS, hasApiKey: Boolean(row.secret) };
	}
}

export async function saveFinanceSettings(
	env: CloudflareEnv,
	input: FinanceSettings,
	apiKey: string | null | undefined,
): Promise<FinanceSettings> {
	await ensureSheetsWave1Tables(env.DB);
	const settings = sanitizeFinanceSettings(input);
	if (settings.provider === "custom" && !validateFinanceCustomUrl(settings.customUrl)) {
		throw new SheetsWave1Error("invalid_custom_url");
	}
	const existing = await env.DB.prepare(`SELECT secret FROM ep_sheets_finance_settings WHERE id = 'default' LIMIT 1`).first<{
		secret: string | null;
	}>();
	// apiKey: undefined = keep stored key, "" = clear it, otherwise replace.
	let secret = existing?.secret ?? null;
	if (apiKey === "") secret = null;
	else if (typeof apiKey === "string" && apiKey.trim()) {
		secret = await encryptSecret(env, apiKey.trim(), FINANCE_SECRET_CONTEXT);
	}
	const { hasApiKey: _hasApiKey, ...config } = settings;
	await env.DB.prepare(
		`INSERT INTO ep_sheets_finance_settings (id, config, secret, updated_at) VALUES ('default', ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET config = excluded.config, secret = excluded.secret, updated_at = excluded.updated_at`,
	)
		.bind(JSON.stringify(config), secret, Date.now())
		.run();
	// A provider/cache change invalidates cached quotes.
	await env.DB.prepare(`DELETE FROM ep_sheets_finance_cache`).run().catch(() => undefined);
	return { ...settings, hasApiKey: Boolean(secret) };
}

async function financeApiKey(env: CloudflareEnv): Promise<string | null> {
	const row = await env.DB.prepare(`SELECT secret FROM ep_sheets_finance_settings WHERE id = 'default' LIMIT 1`).first<{
		secret: string | null;
	}>();
	if (!row?.secret) return null;
	return decryptMcpSecret(env, row.secret, FINANCE_SECRET_CONTEXT);
}

async function fetchTextCapped(url: string, headers: Record<string, string>, maxBytes: number): Promise<string> {
	const response = await publicFetch(url, {
		headers: { Accept: "application/json, text/csv, text/plain", ...headers },
		signal: AbortSignal.timeout(10_000),
		redirect: "manual",
	});
	if (!response.ok) throw new SheetsWave1Error(`provider_http_${response.status}`);
	const buffer = await response.arrayBuffer();
	if (buffer.byteLength > maxBytes) throw new SheetsWave1Error("response_too_large");
	return new TextDecoder().decode(buffer);
}

function numericAttribute(record: Record<string, unknown>, attribute: FinanceAttribute): string | number | null {
	const pick = (...keys: string[]) => {
		for (const key of keys) {
			const value = record[key];
			if (typeof value === "number" && Number.isFinite(value)) return value;
			if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
			if (typeof value === "string" && value.trim() && (attribute === "name" || attribute === "currency")) return value.trim();
		}
		return null;
	};
	switch (attribute) {
		case "price":
			return pick("price", "close", "value", "last", "rate");
		case "open":
			return pick("open");
		case "high":
			return pick("high");
		case "low":
			return pick("low");
		case "volume":
			return pick("volume");
		case "change":
			return pick("change");
		case "changepct":
			return pick("changepct", "changePercent", "change_pct", "percentChange");
		case "currency":
			return pick("currency");
		case "name":
			return pick("name", "symbol");
	}
}

async function fetchFinanceFromProvider(
	env: CloudflareEnv,
	settings: FinanceSettings,
	symbol: string,
	attribute: FinanceAttribute,
): Promise<string | number> {
	if (settings.provider === "stooq") {
		// Stooq symbols: aapl.us for US listings, eurusd for FX pairs.
		const stooqSymbol = symbol.includes(".") || symbol.length === 6 ? symbol.toLowerCase() : `${symbol.toLowerCase()}.us`;
		const text = await fetchTextCapped(
			`https://stooq.com/q/l/?s=${encodeURIComponent(stooqSymbol)}&f=sd2t2ohlcv&h&e=csv`,
			{},
			64 * 1024,
		);
		const grid = parseCsvGrid(text, 5, 16);
		const header = (grid[0] ?? []).map((cell) => String(cell ?? "").toLowerCase());
		const row = grid[1];
		if (!row) throw new SheetsWave1Error("symbol_not_found");
		const record: Record<string, unknown> = {};
		header.forEach((name, i) => {
			record[name] = row[i];
		});
		if (attribute === "name") return symbol;
		if (attribute === "currency") return stooqSymbol.endsWith(".us") ? "USD" : "";
		if (attribute === "change" || attribute === "changepct") {
			const open = Number(record.open);
			const close = Number(record.close);
			if (!Number.isFinite(open) || !Number.isFinite(close) || open === 0) throw new SheetsWave1Error("symbol_not_found");
			return attribute === "change" ? close - open : ((close - open) / open) * 100;
		}
		const value = numericAttribute(record, attribute);
		if (value === null || value === "N/D") throw new SheetsWave1Error("symbol_not_found");
		return value;
	}
	if (settings.provider === "frankfurter") {
		const pair = symbol.replace("/", "");
		if (!/^[A-Z]{6}$/.test(pair)) throw new SheetsWave1Error("symbol_not_found");
		const from = pair.slice(0, 3);
		const to = pair.slice(3);
		if (attribute === "name") return `${from}/${to}`;
		if (attribute === "currency") return to;
		if (attribute !== "price") throw new SheetsWave1Error("unsupported_attribute");
		const text = await fetchTextCapped(
			`https://api.frankfurter.app/latest?from=${from}&to=${to}`,
			{},
			64 * 1024,
		);
		const parsed = JSON.parse(text) as { rates?: Record<string, unknown> };
		const rate = parsed.rates?.[to];
		if (typeof rate !== "number") throw new SheetsWave1Error("symbol_not_found");
		return rate;
	}
	// Custom provider: admin-configured https URL template + optional key header.
	if (!validateFinanceCustomUrl(settings.customUrl)) throw new SheetsWave1Error("invalid_custom_url");
	const url = settings.customUrl
		.replaceAll("{symbol}", encodeURIComponent(symbol))
		.replaceAll("{attribute}", encodeURIComponent(attribute));
	const apiKey = await financeApiKey(env);
	const headers: Record<string, string> = {};
	if (apiKey) {
		headers[settings.apiKeyHeader] =
			settings.apiKeyHeader.toLowerCase() === "authorization" && !/^(bearer|basic)\s/i.test(apiKey)
				? `Bearer ${apiKey}`
				: apiKey;
	}
	const text = await fetchTextCapped(url, headers, 256 * 1024);
	const trimmed = text.trim();
	if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		if (attribute === "name" || attribute === "currency") return trimmed.slice(0, 200);
		throw new SheetsWave1Error("provider_bad_response");
	}
	if (typeof parsed === "number") return parsed;
	if (parsed && typeof parsed === "object") {
		const record = parsed as Record<string, unknown>;
		const nested =
			record.data && typeof record.data === "object" && !Array.isArray(record.data)
				? (record.data as Record<string, unknown>)
				: record;
		const value = numericAttribute(nested, attribute);
		if (value !== null) return value;
	}
	throw new SheetsWave1Error("symbol_not_found");
}

/** FINANCE value with the admin-configured provider + server cache. */
export async function fetchFinanceValue(
	env: CloudflareEnv,
	symbol: string,
	attribute: FinanceAttribute,
): Promise<{ value: string | number; cached: boolean; fetchedAt: number }> {
	await ensureSheetsWave1Tables(env.DB);
	const settings = await getFinanceSettings(env);
	const key = financeCacheKey(settings.provider, symbol, attribute);
	const now = Date.now();
	const cachedRow = await env.DB.prepare(
		`SELECT value, fetched_at FROM ep_sheets_finance_cache WHERE cache_key = ? LIMIT 1`,
	)
		.bind(key)
		.first<{ value: string; fetched_at: number }>();
	if (cachedRow && financeCacheFresh(Number(cachedRow.fetched_at), settings.cacheMinutes, now)) {
		const numeric = Number(cachedRow.value);
		return {
			value: cachedRow.value.trim() !== "" && Number.isFinite(numeric) ? numeric : cachedRow.value,
			cached: true,
			fetchedAt: Number(cachedRow.fetched_at),
		};
	}
	const value = await fetchFinanceFromProvider(env, settings, symbol, attribute);
	await env.DB.prepare(
		`INSERT INTO ep_sheets_finance_cache (cache_key, value, fetched_at) VALUES (?, ?, ?)
		 ON CONFLICT(cache_key) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at`,
	)
		.bind(key, String(value), now)
		.run()
		.catch(() => undefined);
	return { value, cached: false, fetchedAt: now };
}

/* ------------------------------------------------------------- connected */

export async function saveConnectedSecret(
	env: CloudflareEnv,
	userId: string,
	fileId: string,
	connectionId: string,
	secret: string,
): Promise<void> {
	await ensureSheetsWave1Tables(env.DB);
	const encrypted = await encryptSecret(env, secret, connectedSecretContext(userId, fileId, connectionId));
	await env.DB.prepare(
		`INSERT INTO ep_sheets_connected_secrets (user_id, file_id, connection_id, secret, updated_at)
		 VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT(user_id, file_id, connection_id) DO UPDATE SET secret = excluded.secret, updated_at = excluded.updated_at`,
	)
		.bind(userId, fileId, connectionId, encrypted, Date.now())
		.run();
}

export async function deleteConnectedSecret(
	env: CloudflareEnv,
	userId: string,
	fileId: string,
	connectionId: string,
): Promise<void> {
	await ensureSheetsWave1Tables(env.DB);
	await env.DB.prepare(`DELETE FROM ep_sheets_connected_secrets WHERE user_id = ? AND file_id = ? AND connection_id = ?`)
		.bind(userId, fileId, connectionId)
		.run();
}

async function readConnectedSecret(
	env: CloudflareEnv,
	userId: string,
	fileId: string,
	connectionId: string,
): Promise<string | null> {
	await ensureSheetsWave1Tables(env.DB);
	const row = await env.DB.prepare(
		`SELECT secret FROM ep_sheets_connected_secrets WHERE user_id = ? AND file_id = ? AND connection_id = ? LIMIT 1`,
	)
		.bind(userId, fileId, connectionId)
		.first<{ secret: string }>();
	if (!row) return null;
	return decryptMcpSecret(env, row.secret, connectedSecretContext(userId, fileId, connectionId));
}

function assertHttpsUrl(url: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new SheetsWave1Error("invalid_url");
	}
	if (parsed.protocol !== "https:") throw new SheetsWave1Error("https_required");
	if (parsed.username || parsed.password) throw new SheetsWave1Error("url_credentials_not_allowed");
	return parsed;
}

async function fetchConnectedSql(databaseUrl: string, query: string): Promise<GridValue[][]> {
	const validated = validateReadOnlySql(query);
	if (!validated.ok) throw new SheetsWave1Error(validated.error);
	const capped = capSqlRows(validated.sql, MAX_CONNECTED_ROWS);
	let parsed: URL;
	try {
		parsed = new URL(databaseUrl);
	} catch {
		throw new SheetsWave1Error("invalid_database_url");
	}
	if (/(^|\.)169\.254\.|^metadata\.google/i.test(parsed.hostname)) {
		throw new SheetsWave1Error("blocked_host");
	}
	if (/^postgres(ql)?:$/.test(parsed.protocol)) {
		const pg = await loadDriver<typeof import("pg")>("node-postgres").catch(() => {
			throw new SheetsWave1Error("sql_driver_unavailable");
		});
		const { Client } = (pg as unknown as { default?: typeof pg }).default ?? pg;
		const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 10_000, query_timeout: 15_000 });
		try {
			await client.connect();
			await client.query("BEGIN READ ONLY");
			await client.query("SET LOCAL statement_timeout = '10s'");
			const result = await client.query({ text: capped, rowMode: "array" });
			await client.query("ROLLBACK").catch(() => undefined);
			const header = result.fields.map((field) => field.name);
			return capConnectedGrid([header, ...(result.rows as unknown as GridValue[][])]);
		} finally {
			await client.end().catch(() => undefined);
		}
	}
	if (/^(mysql|mysql2|mariadb):$/.test(parsed.protocol)) {
		const mysql = await loadDriver<typeof import("mysql2/promise")>("mysql2").catch(() => {
			throw new SheetsWave1Error("sql_driver_unavailable");
		});
		const lib = (mysql as unknown as { default?: typeof mysql }).default ?? mysql;
		const connection = await lib.createConnection({
			uri: databaseUrl.replace(/^mysql2:/i, "mysql:").replace(/^mariadb:/i, "mysql:"),
			connectTimeout: 10_000,
			decimalNumbers: true,
		});
		try {
			await connection.query("SET SESSION TRANSACTION READ ONLY");
			await connection.query("START TRANSACTION READ ONLY");
			const [rows, fields] = await connection.query({ sql: capped, rowsAsArray: true, timeout: 10_000 });
			await connection.query("ROLLBACK").catch(() => undefined);
			const header = (fields as { name: string }[]).map((field) => field.name);
			return capConnectedGrid([header, ...(rows as unknown as GridValue[][])]);
		} finally {
			await connection.end().catch(() => undefined);
		}
	}
	throw new SheetsWave1Error("unsupported_database_url");
}

/** Fetches one connected source (read-only) and returns a capped grid. */
export async function fetchConnectedGrid(
	env: CloudflareEnv,
	input: { userId: string; fileId: string; source: ConnectedSource },
): Promise<GridValue[][]> {
	const { source } = input;
	const secret = source.hasSecret
		? await readConnectedSecret(env, input.userId, input.fileId, source.id)
		: null;
	if (source.kind === "sql") {
		if (!secret) throw new SheetsWave1Error("missing_database_url");
		return fetchConnectedSql(secret, source.query);
	}
	assertHttpsUrl(source.url);
	const headers: Record<string, string> = {};
	if (secret) {
		headers[source.secretHeader] =
			source.secretHeader.toLowerCase() === "authorization" && !/^(bearer|basic)\s/i.test(secret)
				? `Bearer ${secret}`
				: secret;
	}
	const text = await fetchTextCapped(source.url, headers, MAX_CONNECTED_BYTES);
	if (source.kind === "csv") return capConnectedGrid(parseCsvGrid(text));
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new SheetsWave1Error("invalid_json");
	}
	const grid = jsonToGrid(parsed, source.jsonPath);
	if (!grid) throw new SheetsWave1Error("json_rows_not_found");
	return capConnectedGrid(grid);
}

/* ---------------------------------------------------- workspace file reads */

export type WorkspaceFileBytes = {
	item: NonNullable<Awaited<ReturnType<typeof getDriveItem>>>;
	role: NonNullable<Awaited<ReturnType<typeof getDriveRole>>>;
	bytes: Uint8Array;
};

/**
 * Reads a workspace file's plaintext bytes after checking the user's Drive
 * role on exactly that file. Returns null when the file is missing or the
 * user has no role (callers answer 404/403 without leaking which).
 */
export async function readWorkspaceFileForUser(
	env: CloudflareEnv,
	userId: string,
	fileId: string,
): Promise<WorkspaceFileBytes | null> {
	const db = getDb(env);
	const item = await getDriveItem(db, fileId);
	if (!item || item.kind !== "file" || item.trashedAt) return null;
	let role = await getDriveRole(db, userId, item);
	if (!role) {
		// Shared-drive membership is the other grant (same fallback the
		// editor route applies when the root share row is missing).
		const chain = await getDriveChain(db, item).catch(() => []);
		if (chain.length && !chain.some((entry) => entry.trashedAt)) {
			const drive = await getSharedDriveForChain(env.DB, chain.map((entry) => entry.id));
			const sharedRole = drive ? sharedDriveRoleFor(drive, userId) : null;
			if (sharedRole) role = sharedRole === "viewer" ? "view" : "edit";
		}
	}
	if (!role) return null;
	const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
	const obj = await env.BUCKET.get(key);
	const stored = obj ? new Uint8Array(await obj.arrayBuffer()) : new Uint8Array();
	const bytes = decryptDriveBytes(stored, env);
	return { item, role, bytes: stripNativeFileMetadata(item.name, item.contentType, bytes) };
}

/**
 * IMPORTRANGE source grid. The caller must already have checked edit
 * access to the host file; this checks view access to the source file, so
 * both files' permissions are enforced before any value crosses over.
 */
export async function readImportRangeGrid(
	env: CloudflareEnv,
	userId: string,
	call: ImportRangeCall,
): Promise<{ grid: GridValue[][]; sourceName: string }> {
	const source = await readWorkspaceFileForUser(env, userId, call.fileId);
	if (!source) throw new SheetsWave1Error("source_forbidden");
	if (classifyDriveFile(source.item.name, source.item.contentType) !== "sheet") {
		throw new SheetsWave1Error("source_not_sheet");
	}
	let workbook: { sheets?: Record<string, { name?: string }>; sheetOrder?: string[] };
	try {
		workbook = JSON.parse(new TextDecoder().decode(source.bytes));
	} catch {
		throw new SheetsWave1Error("source_unreadable");
	}
	const sheets = workbook.sheets ?? {};
	let sheetId: string | null = null;
	if (call.sheetName) {
		sheetId = Object.entries(sheets).find(([, sheet]) => sheet?.name === call.sheetName)?.[0] ?? null;
		if (!sheetId) throw new SheetsWave1Error("source_sheet_not_found");
	} else {
		sheetId = workbook.sheetOrder?.[0] ?? Object.keys(sheets)[0] ?? null;
	}
	if (!sheetId) throw new SheetsWave1Error("source_sheet_not_found");
	return { grid: extractGrid(workbook, sheetId, call.range), sourceName: source.item.name };
}

