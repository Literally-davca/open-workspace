import { CellFormat, SheetCell } from '../types';

export function colIndexToLetter(index: number): string {
  let col = '';
  let n = index;
  while (n >= 0) {
    col = String.fromCharCode((n % 26) + 65) + col;
    n = Math.floor(n / 26) - 1;
  }
  return col;
}

export function letterToColIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

export function cellKey(row: number, col: number): string {
  return `${colIndexToLetter(col)}${row + 1}`;
}

export function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref.trim());
  if (!m) return null;
  return {
    col: letterToColIndex(m[1].toUpperCase()),
    row: parseInt(m[2], 10) - 1,
  };
}

function expandRange(rangeStr: string): string[] {
  const parts = rangeStr.split(':');
  if (parts.length !== 2) return [];
  const start = parseCellRef(parts[0]);
  const end = parseCellRef(parts[1]);
  if (!start || !end) return [];
  const r1 = Math.min(start.row, end.row);
  const r2 = Math.max(start.row, end.row);
  const c1 = Math.min(start.col, end.col);
  const c2 = Math.max(start.col, end.col);
  const keys: string[] = [];
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      keys.push(cellKey(r, c));
    }
  }
  return keys;
}

export function evaluateCell(
  key: string,
  cells: Record<string, SheetCell>,
  visited: Set<string> = new Set()
): string | number {
  const cell = cells[key];
  if (!cell || cell.raw === '') return '';
  const raw = cell.raw.trim();
  if (!raw.startsWith('=')) {
    const normalized = raw.replace(/\s+/g, '').replace(',', '.');
    if (normalized !== '' && !Number.isNaN(Number(normalized)) && /^-?\d+(\.\d+)?$/.test(normalized)) {
      return Number(normalized);
    }
    return cell.raw;
  }

  if (visited.has(key)) return '#CYKLUS!';
  const nextVisited = new Set(visited);
  nextVisited.add(key);

  try {
    const expr = raw.slice(1).trim();
    return evalExpression(expr, cells, nextVisited);
  } catch {
    return '#CHYBA!';
  }
}

function getNumeric(val: string | number): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const t = val.trim().replace(/\s+/g, '').replace(',', '.');
    if (t !== '' && !Number.isNaN(Number(t))) return Number(t);
  }
  return null;
}

function splitArgs(argStr: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let inQuotes = false;
  let current = '';
  for (let i = 0; i < argStr.length; i++) {
    const ch = argStr[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && ch === '(') {
      depth++;
      current += ch;
    } else if (!inQuotes && ch === ')') {
      depth--;
      current += ch;
    } else if (!inQuotes && depth === 0 && (ch === ',' || ch === ';')) {
      args.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() !== '') args.push(current.trim());
  return args;
}

function collectRangeNumbers(
  args: string[],
  cells: Record<string, SheetCell>,
  visited: Set<string>
): number[] {
  const nums: number[] = [];
  for (const arg of args) {
    if (arg.includes(':')) {
      for (const k of expandRange(arg)) {
        const n = getNumeric(evaluateCell(k, cells, visited));
        if (n !== null) nums.push(n);
      }
    } else {
      const val = evalExpression(arg, cells, visited);
      const n = getNumeric(val);
      if (n !== null) nums.push(n);
    }
  }
  return nums;
}

function evalFunction(
  name: string,
  argStr: string,
  cells: Record<string, SheetCell>,
  visited: Set<string>
): string | number {
  const fn = name.toUpperCase();
  const args = splitArgs(argStr);

  if (fn === 'SUM' || fn === 'SUMA') {
    const nums = collectRangeNumbers(args, cells, visited);
    return nums.reduce((a, b) => a + b, 0);
  }
  if (fn === 'AVERAGE' || fn === 'AVG' || fn === 'PRUMER') {
    const nums = collectRangeNumbers(args, cells, visited);
    if (nums.length === 0) return 0;
    return nums.reduce((a, b) => a + b, 0) / nums.length;
  }
  if (fn === 'MIN') {
    const nums = collectRangeNumbers(args, cells, visited);
    return nums.length ? Math.min(...nums) : 0;
  }
  if (fn === 'MAX') {
    const nums = collectRangeNumbers(args, cells, visited);
    return nums.length ? Math.max(...nums) : 0;
  }
  if (fn === 'COUNT' || fn === 'POCET') {
    const nums = collectRangeNumbers(args, cells, visited);
    return nums.length;
  }
  if (fn === 'ROUND' || fn === 'ZAOKROUHLIT') {
    const v = getNumeric(evalExpression(args[0] || '0', cells, visited)) ?? 0;
    const digits = getNumeric(evalExpression(args[1] || '0', cells, visited)) ?? 0;
    const factor = Math.pow(10, digits);
    return Math.round(v * factor) / factor;
  }
  if (fn === 'IF' || fn === 'KDYZ') {
    const cond = evalCondition(args[0] || '', cells, visited);
    return cond
      ? evalExpression(args[1] || '""', cells, visited)
      : evalExpression(args[2] || '""', cells, visited);
  }
  return '#NÁZEV?';
}

function evalCondition(
  condStr: string,
  cells: Record<string, SheetCell>,
  visited: Set<string>
): boolean {
  const ops = ['>=', '<=', '!=', '<>', '=', '>', '<'];
  for (const op of ops) {
    const idx = condStr.indexOf(op);
    if (idx !== -1) {
      const left = evalExpression(condStr.slice(0, idx), cells, visited);
      const right = evalExpression(condStr.slice(idx + op.length), cells, visited);
      const ln = getNumeric(left);
      const rn = getNumeric(right);
      const a = ln !== null && rn !== null ? ln : String(left);
      const b = ln !== null && rn !== null ? rn : String(right);
      switch (op) {
        case '>=': return a >= b;
        case '<=': return a <= b;
        case '!=':
        case '<>': return a !== b;
        case '=': return a === b;
        case '>': return a > b;
        case '<': return a < b;
      }
    }
  }
  const v = evalExpression(condStr, cells, visited);
  return Boolean(v) && v !== 0 && v !== '0';
}

function evalExpression(
  expr: string,
  cells: Record<string, SheetCell>,
  visited: Set<string>
): string | number {
  const trimmed = expr.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }

  // Resolve nested function calls innermost-first
  let work = trimmed;
  let guard = 0;
  while (guard < 25) {
    guard++;
    const fnMatch = /([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ_]+)\(([^()]*)\)/i.exec(work);
    if (!fnMatch) break;
    const res = evalFunction(fnMatch[1], fnMatch[2], cells, visited);
    if (typeof res === 'string' && work === fnMatch[0]) {
      return res;
    }
    const replacement = typeof res === 'number' ? String(res) : `"${res}"`;
    work = work.slice(0, fnMatch.index) + replacement + work.slice(fnMatch.index + fnMatch[0].length);
  }

  if (work.startsWith('"') && work.endsWith('"')) {
    return work.slice(1, -1);
  }

  // Replace cell references with their evaluated numeric values
  const substituted = work.replace(/\b([A-Z]+\d+)\b/gi, (match) => {
    const refKey = match.toUpperCase();
    const val = evaluateCell(refKey, cells, visited);
    const num = getNumeric(val);
    return num !== null ? String(num) : '0';
  });

  // Safe arithmetic parser (+, -, *, /, parentheses, numbers)
  const result = parseArithmetic(substituted);
  if (result === null || !Number.isFinite(result)) {
    return '#CHYBA!';
  }
  return result;
}

function parseArithmetic(input: string): number | null {
  const tokens: string[] = [];
  let i = 0;
  const s = input.replace(/\s+/g, '');
  while (i < s.length) {
    const ch = s[i];
    if ('+-*/()^'.includes(ch)) {
      tokens.push(ch);
      i++;
    } else if (/\d|\./.test(ch)) {
      let num = '';
      while (i < s.length && /\d|\./.test(s[i])) {
        num += s[i++];
      }
      tokens.push(num);
    } else {
      return null;
    }
  }

  let pos = 0;
  function parseAddSub(): number {
    let left = parseMulDiv();
    while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
      const op = tokens[pos++];
      const right = parseMulDiv();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseMulDiv(): number {
    let left = parsePow();
    while (pos < tokens.length && (tokens[pos] === '*' || tokens[pos] === '/')) {
      const op = tokens[pos++];
      const right = parsePow();
      left = op === '*' ? left * right : left / right;
    }
    return left;
  }

  function parsePow(): number {
    let left = parseUnary();
    while (pos < tokens.length && tokens[pos] === '^') {
      pos++;
      const right = parseUnary();
      left = Math.pow(left, right);
    }
    return left;
  }

  function parseUnary(): number {
    if (tokens[pos] === '-') {
      pos++;
      return -parsePrimary();
    }
    if (tokens[pos] === '+') {
      pos++;
      return parsePrimary();
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = tokens[pos];
    if (tok === '(') {
      pos++;
      const val = parseAddSub();
      if (tokens[pos] === ')') pos++;
      return val;
    }
    pos++;
    const num = Number(tok);
    if (Number.isNaN(num)) throw new Error('NaN');
    return num;
  }

  try {
    const out = parseAddSub();
    return pos === tokens.length ? out : null;
  } catch {
    return null;
  }
}

export function formatCellValue(value: string | number, format?: CellFormat): string {
  if (value === '') return '';
  if (typeof value === 'string') return value;
  if (!Number.isFinite(value)) return '#CHYBA!';
  switch (format) {
    case 'currency':
      return new Intl.NumberFormat('cs-CZ', {
        style: 'currency',
        currency: 'CZK',
        maximumFractionDigits: 0,
      }).format(value);
    case 'percent':
      return new Intl.NumberFormat('cs-CZ', {
        style: 'percent',
        maximumFractionDigits: 1,
      }).format(value);
    case 'number':
      return new Intl.NumberFormat('cs-CZ', {
        maximumFractionDigits: 2,
      }).format(value);
    default:
      return Number.isInteger(value)
        ? String(value)
        : new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2 }).format(value);
  }
}
