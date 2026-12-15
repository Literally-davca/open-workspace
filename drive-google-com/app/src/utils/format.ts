import { ItemKind, SheetContent } from '../types/drive';

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  const decimals = value >= 100 || idx === 0 ? 0 : 1;
  return `${value.toFixed(decimals).replace('.', ',')} ${units[idx]}`;
}

export function formatDateCs(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);

  if (diffMin < 1) return 'Právě teď';
  if (diffMin < 60) return `Před ${diffMin} min`;
  if (diffHours < 24 && date.getDate() === now.getDate()) {
    return date.toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' });
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString('cs-CZ', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export function formatFullDateCs(timestamp: number): string {
  return new Date(timestamp).toLocaleString('cs-CZ', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function getKindLabel(kind: ItemKind): string {
  switch (kind) {
    case 'folder':
      return 'Složka';
    case 'doc':
      return 'Otevřený dokument';
    case 'sheet':
      return 'Otevřená tabulka';
    case 'slide':
      return 'Otevřená prezentace';
    case 'note':
      return 'Poznámka (Markdown)';
    case 'image':
      return 'Obrázek';
    case 'pdf':
      return 'PDF dokument';
    case 'code':
      return 'Kód / Text';
    case 'audio':
      return 'Zvuk';
    case 'video':
      return 'Video';
    default:
      return 'Soubor';
  }
}

export function detectKindFromFile(file: File): ItemKind {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();

  if (type.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/.test(name)) {
    return 'image';
  }
  if (type === 'application/pdf' || name.endsWith('.pdf')) {
    return 'pdf';
  }
  if (type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac)$/.test(name)) {
    return 'audio';
  }
  if (type.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/.test(name)) {
    return 'video';
  }
  if (name.endsWith('.md') || name.endsWith('.markdown')) {
    return 'note';
  }
  if (name.endsWith('.csv')) {
    return 'sheet';
  }
  if (
    type.startsWith('text/') ||
    /\.(txt|json|js|ts|tsx|jsx|css|html|xml|yml|yaml|py|sh|sql|log)$/.test(name)
  ) {
    return 'code';
  }
  return 'file';
}

export function generateId(prefix = 'item'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function generateSlug(): string {
  return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
}

// Column index (0 -> A, 25 -> Z, 26 -> AA)
export function colIndexToLetter(index: number): string {
  let result = '';
  let n = index;
  while (n >= 0) {
    result = String.fromCharCode((n % 26) + 65) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

export function letterToColIndex(letters: string): number {
  let result = 0;
  for (let i = 0; i < letters.length; i++) {
    result = result * 26 + (letters.charCodeAt(i) - 64);
  }
  return result - 1;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const match = /^([A-Z]+)([0-9]+)$/i.exec(ref.trim());
  if (!match) return null;
  const col = letterToColIndex(match[1].toUpperCase());
  const row = parseInt(match[2], 10) - 1;
  if (row < 0 || col < 0) return null;
  return { row, col };
}

function toNumber(val: string): number {
  if (!val) return 0;
  const cleaned = val
    .replace(/\s+/g, '')
    .replace(/Kč|CZK|EUR|€|\$/gi, '')
    .replace(',', '.');
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

export function evaluateSheetCell(
  rawValue: string,
  rows: string[][],
  visited = new Set<string>()
): string {
  if (!rawValue || !rawValue.startsWith('=')) return rawValue;
  const expr = rawValue.slice(1).trim();
  if (!expr) return '';

  const getCellNumeric = (row: number, col: number): number => {
    const key = `${row}:${col}`;
    if (visited.has(key)) return 0;
    const cell = rows[row]?.[col] ?? '';
    if (!cell) return 0;
    if (cell.startsWith('=')) {
      const nextVisited = new Set(visited);
      nextVisited.add(key);
      return toNumber(evaluateSheetCell(cell, rows, nextVisited));
    }
    return toNumber(cell);
  };

  const expandRange = (startRef: string, endRef: string): number[] => {
    const s = parseCellRef(startRef);
    const e = parseCellRef(endRef);
    if (!s || !e) return [];
    const values: number[] = [];
    const rMin = Math.min(s.row, e.row);
    const rMax = Math.max(s.row, e.row);
    const cMin = Math.min(s.col, e.col);
    const cMax = Math.max(s.col, e.col);
    for (let r = rMin; r <= rMax; r++) {
      for (let c = cMin; c <= cMax; c++) {
        values.push(getCellNumeric(r, c));
      }
    }
    return values;
  };

  // Handle aggregate functions: SUM, AVG, AVERAGE, MIN, MAX, COUNT
  const fnMatch = /^(SUM|AVG|AVERAGE|MIN|MAX|COUNT)\(([^)]+)\)$/i.exec(expr);
  if (fnMatch) {
    const fn = fnMatch[1].toUpperCase();
    const args = fnMatch[2].split(/[,;]/).map((s) => s.trim());
    const nums: number[] = [];
    for (const arg of args) {
      if (arg.includes(':')) {
        const [a, b] = arg.split(':');
        nums.push(...expandRange(a, b));
      } else {
        const ref = parseCellRef(arg);
        if (ref) {
          nums.push(getCellNumeric(ref.row, ref.col));
        } else {
          nums.push(toNumber(arg));
        }
      }
    }
    if (nums.length === 0) return '0';
    let out = 0;
    if (fn === 'SUM') out = nums.reduce((a, b) => a + b, 0);
    else if (fn === 'AVG' || fn === 'AVERAGE') out = nums.reduce((a, b) => a + b, 0) / nums.length;
    else if (fn === 'MIN') out = Math.min(...nums);
    else if (fn === 'MAX') out = Math.max(...nums);
    else if (fn === 'COUNT') out = nums.filter((n) => n !== 0).length;
    return Number.isInteger(out)
      ? out.toLocaleString('cs-CZ')
      : out.toLocaleString('cs-CZ', { maximumFractionDigits: 2 });
  }

  // Handle simple arithmetic with cell refs (e.g., =B2*C2 or =A1+B1-C1)
  try {
    const replaced = expr.replace(/\b([A-Z]+[0-9]+)\b/gi, (match) => {
      const ref = parseCellRef(match);
      if (!ref) return '0';
      return String(getCellNumeric(ref.row, ref.col));
    });
    if (!/^[0-9+\-*/().\s]+$/.test(replaced)) {
      return '#CHYBA';
    }
    const fn = new Function(`"use strict"; return (${replaced});`);
    const result = fn();
    if (typeof result !== 'number' || !Number.isFinite(result)) return '#CHYBA';
    return Number.isInteger(result)
      ? result.toLocaleString('cs-CZ')
      : result.toLocaleString('cs-CZ', { maximumFractionDigits: 2 });
  } catch {
    return '#CHYBA';
  }
}

export function sheetToCsv(sheet: SheetContent): string {
  return sheet.rows
    .map((row) =>
      row
        .map((cell) => {
          const evaluated = cell.startsWith('=') ? evaluateSheetCell(cell, sheet.rows) : cell;
          const escaped = evaluated.replace(/"/g, '""');
          return /[",;\n]/.test(escaped) ? `"${escaped}"` : escaped;
        })
        .join(',')
    )
    .join('\n');
}

export function csvToSheet(csv: string): SheetContent {
  const lines = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const rows = lines.map((line) => line.split(/[,;]/).map((c) => c.replace(/^"|"$/g, '').trim()));
  const colCount = Math.max(6, ...rows.map((r) => r.length));
  const normalizedRows = rows.map((r) => {
    const copy = [...r];
    while (copy.length < colCount) copy.push('');
    return copy;
  });
  while (normalizedRows.length < 12) {
    normalizedRows.push(new Array(colCount).fill(''));
  }
  const columns = Array.from({ length: colCount }, (_, i) => colIndexToLetter(i));
  return { columns, rows: normalizedRows };
}

export function triggerDownload(filename: string, content: Blob | string, mimeType = 'text/plain;charset=utf-8'): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
