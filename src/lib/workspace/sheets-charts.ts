/**
 * Sheets charts + pivot tables: pure helpers shared by the editor UI and tests.
 *
 * Charts are stored inside the native `.opensheets` workbook JSON under the
 * `epCharts` key (a chart spec: type, title, sheet id, cell range). Univer
 * does not know the key, so the editor strips it before handing the snapshot
 * to Univer and merges it back into every save payload; older builds simply
 * ignore/drop it, which keeps the format backward compatible. Rendering is
 * hand-rolled SVG (see sheet-chart-view.tsx) over the live cell values, so a
 * chart follows edits to its source range. The XLSX export keeps working and
 * carries the underlying cells; native Excel chart parts are not generated.
 */

export type SheetChartType = "bar" | "line" | "pie";

export type CellRange = {
	startRow: number;
	startCol: number;
	endRow: number;
	endCol: number;
};

export type SheetChart = {
	id: string;
	type: SheetChartType;
	title: string;
	sheetId: string;
	range: CellRange;
};

export type PivotAgg = "sum" | "count" | "avg";

export type GridValue = string | number | boolean | null | undefined;

const MAX_CHARTS = 50;
const MAX_RANGE_ROWS = 1000;
const MAX_RANGE_COLS = 64;

export function columnLabel(index: number): string {
	let letters = "";
	let remaining = index;
	do {
		letters = String.fromCharCode(65 + (remaining % 26)) + letters;
		remaining = Math.floor(remaining / 26) - 1;
	} while (remaining >= 0);
	return letters;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
	const match = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref.trim());
	if (!match) return null;
	let col = 0;
	for (const ch of match[1]!.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
	const row = Number(match[2]);
	if (row < 1) return null;
	return { row: row - 1, col: col - 1 };
}

/** Parses `A1`, `A1:B5`, `$A$1:$B$5` or `Sheet1!A1:B5`; reversed corners are normalized. */
export function parseA1Range(text: string): CellRange | null {
	if (typeof text !== "string") return null;
	const bare = text.trim().replace(/^'[^']*'!/, "").replace(/^[^!]+!/, "");
	const parts = bare.split(":");
	if (parts.length < 1 || parts.length > 2) return null;
	const start = parseCellRef(parts[0]!);
	const end = parts.length === 2 ? parseCellRef(parts[1]!) : start;
	if (!start || !end) return null;
	const range: CellRange = {
		startRow: Math.min(start.row, end.row),
		startCol: Math.min(start.col, end.col),
		endRow: Math.max(start.row, end.row),
		endCol: Math.max(start.col, end.col),
	};
	if (range.endRow - range.startRow + 1 > MAX_RANGE_ROWS) return null;
	if (range.endCol - range.startCol + 1 > MAX_RANGE_COLS) return null;
	return range;
}

export function formatA1Range(range: CellRange): string {
	const start = `${columnLabel(range.startCol)}${range.startRow + 1}`;
	const end = `${columnLabel(range.endCol)}${range.endRow + 1}`;
	return start === end ? start : `${start}:${end}`;
}

function isValidRange(value: unknown): value is CellRange {
	if (!value || typeof value !== "object") return false;
	const r = value as Record<string, unknown>;
	return (["startRow", "startCol", "endRow", "endCol"] as const).every(
		(key) => Number.isInteger(r[key]) && (r[key] as number) >= 0 && (r[key] as number) < 1_000_000,
	);
}

/** Validates chart specs loaded from a workbook file; anything malformed is dropped. */
export function sanitizeSheetCharts(value: unknown): SheetChart[] {
	if (!Array.isArray(value)) return [];
	const charts: SheetChart[] = [];
	for (const entry of value.slice(0, MAX_CHARTS)) {
		if (!entry || typeof entry !== "object") continue;
		const c = entry as Record<string, unknown>;
		if (c.type !== "bar" && c.type !== "line" && c.type !== "pie") continue;
		if (typeof c.sheetId !== "string" || !c.sheetId) continue;
		if (!isValidRange(c.range)) continue;
		const range: CellRange = {
			startRow: Math.min(c.range.startRow, c.range.endRow),
			startCol: Math.min(c.range.startCol, c.range.endCol),
			endRow: Math.max(c.range.startRow, c.range.endRow),
			endCol: Math.max(c.range.startCol, c.range.endCol),
		};
		if (range.endRow - range.startRow + 1 > MAX_RANGE_ROWS) continue;
		if (range.endCol - range.startCol + 1 > MAX_RANGE_COLS) continue;
		charts.push({
			id: typeof c.id === "string" && c.id ? c.id.slice(0, 64) : `chart-${charts.length + 1}`,
			type: c.type,
			title: typeof c.title === "string" ? c.title.slice(0, 200) : "",
			sheetId: c.sheetId.slice(0, 128),
			range,
		});
	}
	return charts;
}

type WorkbookSnapshot = {
	sheets?: Record<string, { cellData?: Record<string, Record<string, { v?: unknown }>> }>;
};

/** Reads the cell values of a range out of a Univer workbook snapshot. */
export function extractGrid(snapshot: unknown, sheetId: string, range: CellRange): GridValue[][] {
	const sheet = (snapshot as WorkbookSnapshot | null)?.sheets?.[sheetId];
	const cellData = sheet?.cellData ?? {};
	const grid: GridValue[][] = [];
	for (let row = range.startRow; row <= range.endRow; row += 1) {
		const line: GridValue[] = [];
		for (let col = range.startCol; col <= range.endCol; col += 1) {
			const raw = cellData[String(row)]?.[String(col)]?.v;
			line.push(
				typeof raw === "number" || typeof raw === "string" || typeof raw === "boolean" ? raw : null,
			);
		}
		grid.push(line);
	}
	return grid;
}

/** Numbers as stored, plus text numbers in en/cs notation ("1 234,5", "12 %"). */
export function toNumber(value: GridValue): number | null {
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (typeof value !== "string") return null;
	const cleaned = value.trim().replace(/[\s  ]/g, "").replace(/%$/, "");
	if (!cleaned) return null;
	const normalized = /^-?\d+,\d+$/.test(cleaned) ? cleaned.replace(",", ".") : cleaned;
	const parsed = Number(normalized);
	return Number.isFinite(parsed) && /^-?[\d.]+([eE][+-]?\d+)?$/.test(normalized) ? parsed : null;
}

function isBlank(value: GridValue): boolean {
	return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
}

export type ChartData = {
	labels: string[];
	series: { name: string; values: (number | null)[] }[];
};

/**
 * Turns a selected grid into chart labels + series. A first row whose value
 * cells are text while the row below is numeric is treated as series names;
 * a first column of text is treated as category labels. Without either, rows
 * are numbered and every column is a series.
 */
export function chartDataFromGrid(grid: GridValue[][]): ChartData {
	const rows = grid.filter((row) => row.some((cell) => !isBlank(cell)));
	if (rows.length === 0) return { labels: [], series: [] };
	const width = Math.max(...rows.map((row) => row.length));

	const hasHeader =
		rows.length >= 2 &&
		rows[0]!.slice(1).some((cell) => !isBlank(cell) && toNumber(cell) === null) &&
		rows[1]!.slice(1).some((cell) => toNumber(cell) !== null);
	const dataRows = hasHeader ? rows.slice(1) : rows;

	const hasLabels = dataRows.some((row) => !isBlank(row[0]) && toNumber(row[0]) === null);
	const firstValueCol = hasLabels ? 1 : 0;

	const labels = dataRows.map((row, idx) =>
		hasLabels && !isBlank(row[0]) ? String(row[0]) : String(idx + 1),
	);
	const series: ChartData["series"] = [];
	for (let col = firstValueCol; col < width; col += 1) {
		const headerName = hasHeader && !isBlank(rows[0]![col]) ? String(rows[0]![col]) : "";
		series.push({
			name: headerName || columnLabel(col),
			values: dataRows.map((row) => toNumber(row[col])),
		});
	}
	const numericSeries = series.filter((s) => s.values.some((v) => v !== null));
	return numericSeries.length ? { labels, series: numericSeries } : { labels: [], series: [] };
}

export function aggregateValues(values: number[], agg: PivotAgg, nonEmptyCount: number): number | null {
	if (agg === "count") return nonEmptyCount;
	if (values.length === 0) return null;
	const sum = values.reduce((acc, v) => acc + v, 0);
	return agg === "sum" ? sum : sum / values.length;
}

export type PivotResult = {
	rows: { key: string; value: number | null; count: number }[];
	total: { value: number | null; count: number };
};

/**
 * Groups grid rows by one column and aggregates another (sum / count of
 * non-empty values / average of numeric values). The first row is a header
 * and is skipped unless `hasHeader` is false. Groups sort by key,
 * numeric-aware; blank keys use `emptyLabel`.
 */
export function computePivot(
	grid: GridValue[][],
	options: { groupCol: number; valueCol: number; agg: PivotAgg; hasHeader?: boolean; emptyLabel?: string },
): PivotResult {
	const { groupCol, valueCol, agg } = options;
	const dataRows = (options.hasHeader === false ? grid : grid.slice(1)).filter((row) =>
		row.some((cell) => !isBlank(cell)),
	);
	const groups = new Map<string, { numbers: number[]; nonEmpty: number; count: number }>();
	const allNumbers: number[] = [];
	let allNonEmpty = 0;
	for (const row of dataRows) {
		const rawKey = row[groupCol];
		const key = isBlank(rawKey) ? (options.emptyLabel ?? "") : String(rawKey);
		const group = groups.get(key) ?? { numbers: [], nonEmpty: 0, count: 0 };
		group.count += 1;
		if (!isBlank(row[valueCol])) {
			group.nonEmpty += 1;
			allNonEmpty += 1;
		}
		const num = toNumber(row[valueCol]);
		if (num !== null) {
			group.numbers.push(num);
			allNumbers.push(num);
		}
		groups.set(key, group);
	}
	const rows = [...groups.entries()]
		.map(([key, group]) => ({
			key,
			value: aggregateValues(group.numbers, agg, group.nonEmpty),
			count: group.count,
		}))
		.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
	return {
		rows,
		total: { value: aggregateValues(allNumbers, agg, allNonEmpty), count: dataRows.length },
	};
}

/** Pie slice angles (radians, starting at twelve o'clock, clockwise). Non-positive values are skipped. */
export function pieSlices(values: (number | null)[]): { index: number; start: number; end: number; fraction: number }[] {
	const positives = values
		.map((value, index) => ({ value: value ?? 0, index }))
		.filter((entry) => entry.value > 0);
	const total = positives.reduce((acc, entry) => acc + entry.value, 0);
	if (total <= 0) return [];
	let angle = -Math.PI / 2;
	return positives.map((entry) => {
		const fraction = entry.value / total;
		const start = angle;
		angle += fraction * Math.PI * 2;
		return { index: entry.index, start, end: angle, fraction };
	});
}
