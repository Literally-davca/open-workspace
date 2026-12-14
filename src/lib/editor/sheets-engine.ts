/**
 * Lightweight browser-native spreadsheet formula engine (0 MB server RAM).
 * Supports cell references (A1, B12), ranges (A1:A10), aggregate functions
 * (SUM, AVG/AVERAGE, MIN, MAX, COUNT), and basic arithmetic (+, -, *, /).
 */
export type SheetGrid = Record<string, string>;

export function colIndexToLetter(index: number): string {
	let n = index;
	let out = "";
	while (n >= 0) {
		out = String.fromCharCode((n % 26) + 65) + out;
		n = Math.floor(n / 26) - 1;
	}
	return out;
}

export function letterToColIndex(letters: string): number {
	let out = 0;
	for (const ch of letters.toUpperCase()) {
		out = out * 26 + (ch.charCodeAt(0) - 64);
	}
	return out - 1;
}

export function parseCellRef(ref: string): { col: number; row: number } | null {
	const match = /^([A-Z]+)(\d+)$/i.exec(ref.trim());
	if (!match) return null;
	return { col: letterToColIndex(match[1]!), row: Number(match[2]!) - 1 };
}

export function expandRange(startRef: string, endRef: string): string[] {
	const a = parseCellRef(startRef);
	const b = parseCellRef(endRef);
	if (!a || !b) return [];
	const minCol = Math.min(a.col, b.col);
	const maxCol = Math.max(a.col, b.col);
	const minRow = Math.min(a.row, b.row);
	const maxRow = Math.max(a.row, b.row);
	const refs: string[] = [];
	for (let r = minRow; r <= maxRow; r++) {
		for (let c = minCol; c <= maxCol; c++) {
			refs.push(`${colIndexToLetter(c)}${r + 1}`);
		}
	}
	return refs;
}

function evaluateArithmetic(expr: string): number {
	const sanitized = expr.replace(/\s+/g, "");
	if (!/^[0-9.+\-*/()]+$/.test(sanitized)) return Number.NaN;
	// Safe recursive-descent arithmetic parser (no eval / Function).
	let pos = 0;
	function parseExpr(): number {
		let left = parseTerm();
		while (pos < sanitized.length && (sanitized[pos] === "+" || sanitized[pos] === "-")) {
			const op = sanitized[pos++];
			const right = parseTerm();
			left = op === "+" ? left + right : left - right;
		}
		return left;
	}
	function parseTerm(): number {
		let left = parseFactor();
		while (pos < sanitized.length && (sanitized[pos] === "*" || sanitized[pos] === "/")) {
			const op = sanitized[pos++];
			const right = parseFactor();
			left = op === "*" ? left * right : right === 0 ? Number.NaN : left / right;
		}
		return left;
	}
	function parseFactor(): number {
		if (sanitized[pos] === "-") {
			pos++;
			return -parseFactor();
		}
		if (sanitized[pos] === "+") {
			pos++;
			return parseFactor();
		}
		if (sanitized[pos] === "(") {
			pos++;
			const val = parseExpr();
			if (sanitized[pos] === ")") pos++;
			return val;
		}
		const start = pos;
		while (pos < sanitized.length && /[0-9.]/.test(sanitized[pos]!)) pos++;
		if (start === pos) return Number.NaN;
		return Number(sanitized.slice(start, pos));
	}
	const result = parseExpr();
	return pos === sanitized.length ? result : Number.NaN;
}

export function evaluateCell(grid: SheetGrid, cellKey: string, visited = new Set<string>()): string {
	const key = cellKey.toUpperCase();
	const raw = (grid[key] ?? "").trim();
	if (!raw.startsWith("=")) return raw;
	if (visited.has(key)) return "#CYCLE!";
	visited.add(key);

	const body = raw.slice(1).trim();

	// Function calls: SUM(A1:A5), AVG(A1:A5), MIN(...), MAX(...), COUNT(...)
	const fnMatch = /^(SUM|AVG|AVERAGE|MIN|MAX|COUNT)\(([^)]+)\)$/i.exec(body);
	if (fnMatch) {
		const fn = fnMatch[1]!.toUpperCase();
		const args = fnMatch[2]!.split(",").map((a) => a.trim()).filter(Boolean);
		const nums: number[] = [];
		for (const arg of args) {
			if (arg.includes(":")) {
				const [s, e] = arg.split(":");
				for (const ref of expandRange(s!, e!)) {
					const val = Number(evaluateCell(grid, ref, new Set(visited)));
					if (!Number.isNaN(val) && (grid[ref] ?? "").trim() !== "") nums.push(val);
				}
			} else if (/^[A-Z]+\d+$/i.test(arg)) {
				const val = Number(evaluateCell(grid, arg, new Set(visited)));
				if (!Number.isNaN(val)) nums.push(val);
			} else {
				const val = Number(arg);
				if (!Number.isNaN(val)) nums.push(val);
			}
		}
		if (fn === "COUNT") return String(nums.length);
		if (nums.length === 0) return "0";
		if (fn === "SUM") return String(Number(nums.reduce((a, b) => a + b, 0).toFixed(6)));
		if (fn === "AVG" || fn === "AVERAGE") return String(Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(6)));
		if (fn === "MIN") return String(Math.min(...nums));
		if (fn === "MAX") return String(Math.max(...nums));
	}

	// Substitute cell references inside arithmetic expressions (e.g. =A1*B1+10)
	let cycleDetected = false;
	const replaced = body.replace(/\b([A-Z]+\d+)\b/gi, (ref) => {
		const resolved = evaluateCell(grid, ref, new Set(visited));
		if (resolved === "#CYCLE!") {
			cycleDetected = true;
			return "0";
		}
		const v = Number(resolved);
		return Number.isNaN(v) ? "0" : String(v);
	});
	if (cycleDetected) return "#CYCLE!";
	const value = evaluateArithmetic(replaced);
	return Number.isFinite(value) ? String(Number(value.toFixed(6))) : "#ERR!";
}

export function gridToCsv(grid: SheetGrid, rows: number, cols: number): string {
	const lines: string[] = [];
	for (let r = 0; r < rows; r++) {
		const cells: string[] = [];
		for (let c = 0; c < cols; c++) {
			const val = evaluateCell(grid, `${colIndexToLetter(c)}${r + 1}`);
			const escaped = /[",\n\r]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val;
			cells.push(escaped);
		}
		lines.push(cells.join(","));
	}
	return lines.join("\n");
}
