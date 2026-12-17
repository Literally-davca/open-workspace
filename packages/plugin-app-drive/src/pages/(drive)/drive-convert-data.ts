/**
 * Data-format conversion, locally in the browser: JSON <-> YAML / TOML / XML /
 * INI and CSV/TSV <-> XLSX / ODS with hand-written parsers and minimal
 * spreadsheet writers. Original implementation; subsets are deliberate and
 * documented per function (YAML anchors, TOML datetimes as strings, XML
 * mixed content, spreadsheet formulas/styles are out of scope).
 */
import {
	buildStoredZip, escapeXml, parseXmlTree, readZipTextEntries, xmlChildren, xmlFind, xmlText, type XmlNode,
} from "./drive-convert-docs";

export type DataValue = string | number | boolean | null | DataValue[] | { [key: string]: DataValue };

function isRecord(value: DataValue): value is { [key: string]: DataValue } {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/* ------------------------------------------------------------------- YAML -- */

function yamlScalar(text: string): DataValue {
	const value = text.trim();
	if (value === "" || value === "~" || value === "null" || value === "Null" || value === "NULL") return null;
	if (value === "true" || value === "True") return true;
	if (value === "false" || value === "False") return false;
	if (/^-?(0|[1-9]\d*)$/.test(value)) return Number(value);
	if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(value) && /[.eE]/.test(value)) return Number(value);
	if (value.startsWith('"') && value.endsWith('"')) {
		try { return JSON.parse(value) as string; } catch { return value.slice(1, -1); }
	}
	if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
	return value;
}

function parseYamlFlow(text: string): DataValue {
	let pos = 0;
	const skip = () => { while (pos < text.length && /\s/.test(text[pos]!)) pos += 1; };
	const parseValue = (): DataValue => {
		skip();
		const ch = text[pos];
		if (ch === "[") {
			pos += 1;
			const items: DataValue[] = [];
			for (;;) {
				skip();
				if (text[pos] === "]") { pos += 1; return items; }
				items.push(parseValue());
				skip();
				if (text[pos] === ",") pos += 1;
			}
		}
		if (ch === "{") {
			pos += 1;
			const record: { [key: string]: DataValue } = {};
			for (;;) {
				skip();
				if (text[pos] === "}") { pos += 1; return record; }
				const key = parseValue();
				skip();
				if (text[pos] === ":") pos += 1;
				record[String(key)] = parseValue();
				skip();
				if (text[pos] === ",") pos += 1;
			}
		}
		if (ch === '"' || ch === "'") {
			const end = text.indexOf(ch, pos + 1);
			const raw = text.slice(pos, end === -1 ? text.length : end + 1);
			pos = end === -1 ? text.length : end + 1;
			return yamlScalar(raw);
		}
		const start = pos;
		while (pos < text.length && !",]}:".includes(text[pos]!)) pos += 1;
		// A colon only ends a plain scalar when followed by space/comma/bracket.
		return yamlScalar(text.slice(start, pos));
	};
	return parseValue();
}

/**
 * YAML subset: block maps/sequences by indentation, flow collections, quoted
 * and plain scalars, literal/folded block scalars, comments. Anchors,
 * aliases, tags and multiple documents throw instead of being misread.
 */
export function parseYaml(text: string): DataValue {
	const rawLines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
	type Line = { indent: number; content: string };
	const lines: Line[] = [];
	let documents = 0;
	for (let i = 0; i < rawLines.length; i += 1) {
		const raw = rawLines[i]!;
		if (/^---($|\s)/.test(raw)) { documents += 1; if (documents > 1) throw new Error("Multiple YAML documents are not supported"); continue; }
		if (raw.startsWith("...")) continue;
		if (!raw.trim() || raw.trim().startsWith("#")) continue;
		const indent = raw.length - raw.trimStart().length;
		let content = raw.trim();
		// Strip trailing comments outside quotes.
		if (!content.startsWith('"') && !content.startsWith("'")) content = content.replace(/\s+#.*$/, "");
		if (/(^|\s)[&*][\w-]+/.test(content) || /(^|\s)!!?\w/.test(content)) {
			throw new Error("YAML anchors, aliases and tags are not supported");
		}
		lines.push({ indent, content });
	}
	if (lines.length === 0) return null;
	let pos = 0;
	const parseBlock = (indent: number): DataValue => {
		const first = lines[pos];
		if (!first || first.indent < indent) return null;
		if (first.content === "-" || first.content.startsWith("- ")) {
			const items: DataValue[] = [];
			while (pos < lines.length && lines[pos]!.indent === indent && (lines[pos]!.content === "-" || lines[pos]!.content.startsWith("- "))) {
				const rest = lines[pos]!.content.slice(1).trim();
				if (!rest) {
					pos += 1;
					items.push(pos < lines.length ? parseBlock(lines[pos]!.indent) : null);
				} else if (/^[^:[\]{},]+:(\s|$)/.test(rest)) {
					// "- key: value" starts a map whose indent is indent + 2.
					lines[pos] = { indent: indent + 2, content: rest };
					items.push(parseBlock(indent + 2));
				} else {
					pos += 1;
					items.push(parseYamlFlow(rest));
				}
			}
			return items;
		}
		if (/^[^:[\]{},]+:(\s|$)/.test(first.content) && !first.content.startsWith("[") && !first.content.startsWith("{")) {
			const record: { [key: string]: DataValue } = {};
			while (pos < lines.length && lines[pos]!.indent === indent && /^[^:[\]{},]+:(\s|$)/.test(lines[pos]!.content)) {
				const line = lines[pos]!;
				const colon = line.content.indexOf(":");
				const key = String(yamlScalar(line.content.slice(0, colon).trim()));
				const rest = line.content.slice(colon + 1).trim();
				pos += 1;
				if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-" || rest === "|+" || rest === ">+") {
					const collected: string[] = [];
					while (pos < lines.length && lines[pos]!.indent > indent) {
						collected.push(" ".repeat(Math.max(0, lines[pos]!.indent - indent - 2)) + lines[pos]!.content);
						pos += 1;
					}
					record[key] = (rest.startsWith(">") ? collected.join(" ") : collected.join("\n")) + (rest.endsWith("-") ? "" : "\n");
				} else if (rest) {
					record[key] = parseYamlFlow(rest);
				} else if (pos < lines.length && lines[pos]!.indent > indent) {
					record[key] = parseBlock(lines[pos]!.indent);
				} else if (pos < lines.length && lines[pos]!.indent === indent && lines[pos]!.content.startsWith("- ")) {
					record[key] = parseBlock(indent);
				} else {
					record[key] = null;
				}
			}
			return record;
		}
		pos += 1;
		return parseYamlFlow(first.content);
	};
	return parseBlock(lines[0]!.indent);
}

function yamlNeedsQuotes(value: string): boolean {
	return value === ""
		|| /^\s|\s$/.test(value)
		|| /^(true|false|null|~|[-+]?\d)/i.test(value)
		|| /[:#[\]{},&*!|>'"%@`]/.test(value)
		|| value.includes("\n");
}

export function toYaml(value: DataValue): string {
	const emit = (current: DataValue, indent: number): string[] => {
		const pad = "  ".repeat(indent);
		if (Array.isArray(current)) {
			if (current.length === 0) return [`${pad}[]`];
			return current.flatMap((item) => {
				if (isRecord(item) || Array.isArray(item)) {
					const nested = emit(item, indent + 1);
					nested[0] = `${pad}- ${nested[0]!.trimStart()}`;
					return nested;
				}
				return [`${pad}- ${yamlScalarText(item)}`];
			});
		}
		if (isRecord(current)) {
			const entries = Object.entries(current);
			if (entries.length === 0) return [`${pad}{}`];
			return entries.flatMap(([key, entry]) => {
				const label = yamlNeedsQuotes(key) ? JSON.stringify(key) : key;
				if (isRecord(entry) || Array.isArray(entry)) {
					if ((Array.isArray(entry) && entry.length === 0) || (isRecord(entry) && Object.keys(entry).length === 0)) {
						return [`${pad}${label}: ${Array.isArray(entry) ? "[]" : "{}"}`];
					}
					return [`${pad}${label}:`, ...emit(entry, indent + 1)];
				}
				return [`${pad}${label}: ${yamlScalarText(entry)}`];
			});
		}
		return [`${pad}${yamlScalarText(current)}`];
	};
	const yamlScalarText = (scalar: DataValue): string => {
		if (scalar === null) return "null";
		if (typeof scalar === "string") return yamlNeedsQuotes(scalar) ? JSON.stringify(scalar) : scalar;
		return String(scalar);
	};
	return emit(value, 0).join("\n") + "\n";
}

/* ------------------------------------------------------------------- TOML -- */

function parseTomlValue(text: string): DataValue {
	const value = text.trim();
	if (value.startsWith('"""') || value.startsWith("'''")) {
		const quote = value.slice(0, 3);
		const end = value.indexOf(quote, 3);
		return value.slice(3, end === -1 ? value.length : end).replace(/^\n/, "");
	}
	if (value.startsWith('"')) {
		try { return JSON.parse(value) as string; } catch { return value.slice(1, -1); }
	}
	if (value.startsWith("'")) return value.slice(1, value.endsWith("'") ? -1 : undefined);
	if (value === "true") return true;
	if (value === "false") return false;
	if (value.startsWith("[")) {
		const inner = value.slice(1, value.endsWith("]") ? -1 : undefined).trim();
		if (!inner) return [];
		return splitTopLevel(inner).map((part) => parseTomlValue(part));
	}
	if (value.startsWith("{")) {
		const record: { [key: string]: DataValue } = {};
		const inner = value.slice(1, value.endsWith("}") ? -1 : undefined).trim();
		if (inner) {
			for (const part of splitTopLevel(inner)) {
				const eq = part.indexOf("=");
				if (eq !== -1) record[parseTomlKey(part.slice(0, eq).trim())] = parseTomlValue(part.slice(eq + 1));
			}
		}
		return record;
	}
	const numeric = value.replace(/_/g, "");
	if (/^[+-]?(0x[0-9a-fA-F]+|0o[0-7]+|0b[01]+)$/.test(numeric)) return Number(numeric);
	if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(numeric)) return Number(numeric);
	if (value === "inf" || value === "+inf") return Infinity as unknown as DataValue;
	// Datetimes and anything else stay strings.
	return value;
}

function splitTopLevel(text: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let quote = "";
	let start = 0;
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i]!;
		if (quote) {
			if (ch === quote && text[i - 1] !== "\\") quote = "";
		} else if (ch === '"' || ch === "'") quote = ch;
		else if (ch === "[" || ch === "{") depth += 1;
		else if (ch === "]" || ch === "}") depth -= 1;
		else if (ch === "," && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
	}
	if (text.slice(start).trim()) parts.push(text.slice(start));
	return parts.map((part) => part.trim()).filter(Boolean);
}

function parseTomlKey(text: string): string {
	return text.split(".").map((part) => {
		const trimmed = part.trim();
		return (trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))
			? trimmed.slice(1, -1) : trimmed;
	}).join(".");
}

/** TOML subset: tables, arrays of tables, dotted keys, arrays, inline tables; datetimes stay strings. */
export function parseToml(text: string): DataValue {
	const root: { [key: string]: DataValue } = {};
	let current: { [key: string]: DataValue } = root;
	const ensureTable = (path: string[]): { [key: string]: DataValue } => {
		let node = root;
		for (const key of path) {
			const existing = node[key];
			if (Array.isArray(existing)) {
				const last = existing[existing.length - 1];
				node = isRecord(last as DataValue) ? (last as { [key: string]: DataValue }) : {};
			} else if (isRecord(existing as DataValue)) {
				node = existing as { [key: string]: DataValue };
			} else {
				const created: { [key: string]: DataValue } = {};
				node[key] = created;
				node = created;
			}
		}
		return node;
	};
	// Join multi-line arrays / strings into logical lines first.
	const logical: string[] = [];
	let pending = "";
	for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
		const line = pending ? `${pending}\n${raw}` : raw;
		const opens = (line.match(/\[/g) ?? []).length - (line.match(/\]/g) ?? []).length;
		const triple = (line.match(/"""|'''/g) ?? []).length % 2 === 1;
		if ((opens > 0 && !/^\s*\[{1,2}[^\]]*$/.test(line)) || triple) { pending = line; continue; }
		pending = "";
		logical.push(line);
	}
	if (pending) logical.push(pending);
	for (const rawLine of logical) {
		let line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		// Strip trailing comment outside quotes.
		let quote = "";
		for (let i = 0; i < line.length; i += 1) {
			const ch = line[i]!;
			if (quote) { if (ch === quote && line[i - 1] !== "\\") quote = ""; }
			else if (ch === '"' || ch === "'") quote = ch;
			else if (ch === "#") { line = line.slice(0, i).trim(); break; }
		}
		if (!line) continue;
		const arrayTable = /^\[\[(.+)\]\]$/.exec(line);
		const table = /^\[(.+)\]$/.exec(line);
		if (arrayTable) {
			const path = parseTomlKey(arrayTable[1]!).split(".");
			const parent = ensureTable(path.slice(0, -1));
			const key = path[path.length - 1]!;
			if (!Array.isArray(parent[key])) parent[key] = [];
			const created: { [key: string]: DataValue } = {};
			(parent[key] as DataValue[]).push(created);
			current = created;
		} else if (table) {
			current = ensureTable(parseTomlKey(table[1]!).split("."));
		} else {
			const eq = line.indexOf("=");
			if (eq === -1) continue;
			const path = parseTomlKey(line.slice(0, eq).trim()).split(".");
			const target = path.length > 1 ? ensureTableIn(current, path.slice(0, -1)) : current;
			target[path[path.length - 1]!] = parseTomlValue(line.slice(eq + 1));
		}
	}
	return root;
}

function ensureTableIn(base: { [key: string]: DataValue }, path: string[]): { [key: string]: DataValue } {
	let node = base;
	for (const key of path) {
		if (!isRecord(node[key] as DataValue)) node[key] = {};
		node = node[key] as { [key: string]: DataValue };
	}
	return node;
}

function tomlScalarText(value: DataValue): string {
	if (typeof value === "string") return JSON.stringify(value);
	if (value === null) return '""'; // TOML has no null; documented lossy mapping.
	if (Array.isArray(value)) return `[${value.map((item) => tomlScalarText(item)).join(", ")}]`;
	if (isRecord(value)) return `{ ${Object.entries(value).map(([k, v]) => `${tomlKeyText(k)} = ${tomlScalarText(v)}`).join(", ")} }`;
	return String(value);
}

function tomlKeyText(key: string): string {
	return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

export function toToml(value: DataValue): string {
	const root = isRecord(value) ? value : { value };
	const lines: string[] = [];
	const emitTable = (record: { [key: string]: DataValue }, path: string[]) => {
		const scalars = Object.entries(record).filter(([, entry]) =>
			!isRecord(entry) && !(Array.isArray(entry) && entry.length > 0 && entry.every((item) => isRecord(item))));
		const tables = Object.entries(record).filter(([, entry]) => isRecord(entry));
		const arrayTables = Object.entries(record).filter(([, entry]) =>
			Array.isArray(entry) && entry.length > 0 && entry.every((item) => isRecord(item)));
		if (path.length > 0 && (scalars.length > 0 || (tables.length === 0 && arrayTables.length === 0))) {
			lines.push("", `[${path.map(tomlKeyText).join(".")}]`);
		}
		for (const [key, entry] of scalars) lines.push(`${tomlKeyText(key)} = ${tomlScalarText(entry)}`);
		for (const [key, entry] of arrayTables) {
			for (const item of entry as { [key: string]: DataValue }[]) {
				lines.push("", `[[${[...path, key].map(tomlKeyText).join(".")}]]`);
				// Reuse emitTable without re-printing the header: scalars of item inline.
				for (const [subKey, sub] of Object.entries(item)) {
					if (!isRecord(sub)) lines.push(`${tomlKeyText(subKey)} = ${tomlScalarText(sub)}`);
				}
				for (const [subKey, sub] of Object.entries(item)) {
					if (isRecord(sub)) emitTable(sub, [...path, key, subKey]);
				}
			}
		}
		for (const [key, entry] of tables) emitTable(entry as { [key: string]: DataValue }, [...path, key]);
	};
	emitTable(root, []);
	return lines.join("\n").replace(/^\n+/, "") + "\n";
}

/* -------------------------------------------------------------------- XML -- */

function xmlScalar(text: string): DataValue {
	const value = text.trim();
	if (value === "true") return true;
	if (value === "false") return false;
	if (value === "null") return null;
	if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(value) && value !== "") return Number(value);
	return value;
}

function xmlNodeToValue(node: XmlNode): DataValue {
	const elementChildren = xmlChildren(node);
	const text = node.children.filter((child) => typeof child === "string").join("").trim();
	if (elementChildren.length === 0 && Object.keys(node.attrs).length === 0) return xmlScalar(text);
	const record: { [key: string]: DataValue } = {};
	for (const [key, attr] of Object.entries(node.attrs)) record[`@_${key}`] = xmlScalar(attr);
	for (const child of elementChildren) {
		const childValue = xmlNodeToValue(child);
		const existing = record[child.tag];
		if (existing === undefined) record[child.tag] = childValue;
		else if (Array.isArray(existing)) existing.push(childValue);
		else record[child.tag] = [existing, childValue];
	}
	if (text) record["#text"] = xmlScalar(text);
	return record;
}

/** XML -> value: attributes as @_name, repeated elements as arrays, scalars coerced. */
export function parseXmlData(text: string): DataValue {
	const root = parseXmlTree(text);
	return { [root.tag]: xmlNodeToValue(root) };
}

function valueToXmlElement(tag: string, value: DataValue): string {
	const safeTag = tag.replace(/[^\w.-]/g, "_").replace(/^(\d)/, "_$1") || "item";
	if (!isRecord(value)) {
		if (Array.isArray(value)) return value.map((item) => valueToXmlElement(safeTag, item)).join("");
		return `<${safeTag}>${value === null ? "" : escapeXml(String(value))}</${safeTag}>`;
	}
	const attrs: string[] = [];
	const children: string[] = [];
	let text = "";
	for (const [key, entry] of Object.entries(value)) {
		if (key.startsWith("@_")) attrs.push(` ${key.slice(2).replace(/[^\w:.-]/g, "_")}="${escapeXml(String(entry ?? ""))}"`);
		else if (key === "#text") text = escapeXml(String(entry ?? ""));
		else if (Array.isArray(entry)) children.push(...entry.map((item) => valueToXmlElement(key, item)));
		else children.push(valueToXmlElement(key, entry));
	}
	const inner = text + children.join("");
	return inner ? `<${safeTag}${attrs.join("")}>${inner}</${safeTag}>` : `<${safeTag}${attrs.join("")}/>`;
}

export function toXml(value: DataValue): string {
	let body: string;
	if (isRecord(value) && Object.keys(value).length === 1) {
		const [tag, entry] = Object.entries(value)[0]!;
		body = valueToXmlElement(tag, entry);
	} else {
		body = valueToXmlElement("root", value);
	}
	return `<?xml version="1.0" encoding="UTF-8"?>\n${body}\n`;
}

/* -------------------------------------------------------------------- INI -- */

export function parseIni(text: string): DataValue {
	const root: { [key: string]: DataValue } = {};
	let current: { [key: string]: DataValue } = root;
	for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith(";") || line.startsWith("#")) continue;
		const section = /^\[(.+)\]$/.exec(line);
		if (section) {
			const name = section[1]!.trim();
			if (!isRecord(root[name] as DataValue)) root[name] = {};
			current = root[name] as { [key: string]: DataValue };
			continue;
		}
		const eq = line.indexOf("=");
		const colon = line.indexOf(":");
		const split = eq !== -1 ? eq : colon;
		const key = (split === -1 ? line : line.slice(0, split)).trim();
		let rawValue = split === -1 ? "" : line.slice(split + 1).trim();
		if ((rawValue.startsWith('"') && rawValue.endsWith('"')) || (rawValue.startsWith("'") && rawValue.endsWith("'"))) {
			rawValue = rawValue.slice(1, -1);
		}
		const value = xmlScalar(rawValue);
		const existing = current[key];
		if (existing === undefined) current[key] = value;
		else if (Array.isArray(existing)) existing.push(value);
		else current[key] = [existing, value];
	}
	return root;
}

export function toIni(value: DataValue): string {
	const root = isRecord(value) ? value : { value };
	const lines: string[] = [];
	const scalarText = (entry: DataValue) => (entry === null ? "" : isRecord(entry) || Array.isArray(entry) ? JSON.stringify(entry) : String(entry));
	for (const [key, entry] of Object.entries(root)) {
		if (!isRecord(entry)) {
			if (Array.isArray(entry)) for (const item of entry) lines.push(`${key}=${scalarText(item)}`);
			else lines.push(`${key}=${scalarText(entry)}`);
		}
	}
	for (const [key, entry] of Object.entries(root)) {
		if (!isRecord(entry)) continue;
		lines.push("", `[${key}]`);
		for (const [subKey, sub] of Object.entries(entry)) {
			if (Array.isArray(sub)) for (const item of sub) lines.push(`${subKey}=${scalarText(item)}`);
			else lines.push(`${subKey}=${scalarText(sub)}`);
		}
	}
	return lines.join("\n").replace(/^\n+/, "") + "\n";
}

/* ------------------------------------------------------- data dispatch --- */

export type DataFormat = "json" | "yaml" | "toml" | "xml" | "ini";

export function parseDataFormat(text: string, format: DataFormat): DataValue {
	switch (format) {
		case "json": return JSON.parse(text) as DataValue;
		case "yaml": return parseYaml(text);
		case "toml": return parseToml(text);
		case "xml": return parseXmlData(text);
		case "ini": return parseIni(text);
	}
}

export function serializeDataFormat(value: DataValue, format: DataFormat): string {
	switch (format) {
		case "json": return `${JSON.stringify(value, null, 2)}\n`;
		case "yaml": return toYaml(value);
		case "toml": return toToml(value);
		case "xml": return toXml(value);
		case "ini": return toIni(value);
	}
}

export function convertDataFormat(text: string, from: DataFormat, to: DataFormat): string {
	return serializeDataFormat(parseDataFormat(text, from), to);
}

/* ------------------------------------------------------------ spreadsheets -- */

function isNumericCell(value: string): boolean {
	return /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(value.trim()) && value.trim() !== "";
}

function columnName(index: number): string {
	let name = "";
	let current = index;
	do {
		name = String.fromCharCode(65 + (current % 26)) + name;
		current = Math.floor(current / 26) - 1;
	} while (current >= 0);
	return name;
}

function columnIndex(reference: string): number {
	const letters = /^[A-Z]+/.exec(reference)?.[0] ?? "A";
	let index = 0;
	for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
	return index - 1;
}

/** Minimal XLSX writer: one sheet, inline strings, numbers as numbers. No styles/formulas. */
export function rowsToXlsx(rows: string[][], sheetName = "Sheet1"): Uint8Array {
	const sheetRows = rows.map((row, rowIdx) => {
		const cells = row.map((cell, colIdx) => {
			if (cell === "") return "";
			const ref = `${columnName(colIdx)}${rowIdx + 1}`;
			return isNumericCell(cell)
				? `<c r="${ref}"><v>${cell.trim()}</v></c>`
				: `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`;
		}).join("");
		return `<row r="${rowIdx + 1}">${cells}</row>`;
	}).join("");
	const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
	const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
	return buildStoredZip([
		{ name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>` },
		{ name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
		{ name: "xl/workbook.xml", data: workbook },
		{ name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
		{ name: "xl/worksheets/sheet1.xml", data: sheet },
	]);
}

/** Reads the first sheet of an XLSX (shared/inline strings, cached formula values). */
export async function xlsxToRows(bytes: Uint8Array): Promise<string[][]> {
	const parts = await readZipTextEntries(bytes, (name) =>
		name === "xl/sharedStrings.xml" || name === "xl/workbook.xml" || name === "xl/_rels/workbook.xml.rels"
		|| /^xl\/worksheets\/[^/]+\.xml$/.test(name));
	let sheetName = [...parts.keys()].find((name) => name.startsWith("xl/worksheets/"));
	const workbookXml = parts.get("xl/workbook.xml");
	const relsXml = parts.get("xl/_rels/workbook.xml.rels");
	if (workbookXml && relsXml) {
		const firstSheet = xmlFind(parseXmlTree(workbookXml), "sheet");
		const relId = firstSheet?.attrs["r:id"];
		const rel = xmlChildren(parseXmlTree(relsXml)).find((entry) => entry.attrs.Id === relId);
		if (rel?.attrs.Target) {
			const target = rel.attrs.Target.replace(/^\//, "");
			sheetName = target.startsWith("xl/") ? target : `xl/${target}`;
		}
	}
	const sheetXml = sheetName ? parts.get(sheetName) : undefined;
	if (!sheetXml) throw new Error("Not an XLSX workbook (worksheet missing)");
	const shared: string[] = [];
	const sharedXml = parts.get("xl/sharedStrings.xml");
	if (sharedXml) {
		for (const si of xmlChildren(parseXmlTree(sharedXml), "si")) shared.push(xmlText(si));
	}
	const rows: string[][] = [];
	const sheetData = xmlFind(parseXmlTree(sheetXml), "sheetData");
	for (const row of sheetData ? xmlChildren(sheetData, "row") : []) {
		const cells: string[] = [];
		for (const cell of xmlChildren(row, "c")) {
			const index = cell.attrs.r ? columnIndex(cell.attrs.r) : cells.length;
			while (cells.length < index) cells.push("");
			const type = cell.attrs.t ?? "n";
			const valueNode = xmlChildren(cell, "v")[0];
			const inlineNode = xmlChildren(cell, "is")[0];
			let value = "";
			if (type === "s" && valueNode) value = shared[Number(xmlText(valueNode))] ?? "";
			else if (type === "inlineStr" && inlineNode) value = xmlText(inlineNode);
			else if (type === "b" && valueNode) value = xmlText(valueNode) === "1" ? "true" : "false";
			else if (valueNode) value = xmlText(valueNode);
			cells[index] = value;
		}
		rows.push(cells);
	}
	while (rows.length && rows[rows.length - 1]!.every((cell) => cell === "")) rows.pop();
	return rows;
}

/** Minimal ODS writer: one sheet, numbers as numbers. */
export function rowsToOds(rows: string[][], sheetName = "Sheet1"): Uint8Array {
	const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
	const tableRows = rows.map((row) =>
		`<table:table-row>${row.map((cell) => isNumericCell(cell)
			? `<table:table-cell office:value-type="float" office:value="${cell.trim()}"><text:p>${escapeXml(cell.trim())}</text:p></table:table-cell>`
			: `<table:table-cell office:value-type="string"><text:p>${escapeXml(cell)}</text:p></table:table-cell>`).join("")}</table:table-row>`).join("");
	const content = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-content ${namespaces} office:version="1.2"><office:body><office:spreadsheet><table:table table:name="${escapeXml(sheetName)}">${tableRows}</table:table></office:spreadsheet></office:body></office:document-content>`;
	const styles = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-styles ${namespaces} office:version="1.2"><office:styles/></office:document-styles>`;
	return buildStoredZip([
		{ name: "mimetype", data: "application/vnd.oasis.opendocument.spreadsheet" },
		{ name: "META-INF/manifest.xml", data: `<?xml version="1.0" encoding="UTF-8"?>\n<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/></manifest:manifest>` },
		{ name: "content.xml", data: content },
		{ name: "styles.xml", data: styles },
	]);
}

/** Reads the first table of an ODS spreadsheet. */
export async function odsToRows(bytes: Uint8Array): Promise<string[][]> {
	const parts = await readZipTextEntries(bytes, (name) => name === "content.xml");
	const contentXml = parts.get("content.xml");
	if (!contentXml) throw new Error("Not an ODS spreadsheet (content.xml missing)");
	const table = xmlFind(parseXmlTree(contentXml), "table:table");
	if (!table) throw new Error("ODS spreadsheet has no table");
	const rows: string[][] = [];
	const rowNodes: XmlNode[] = [];
	const collectRows = (node: XmlNode) => {
		for (const part of xmlChildren(node)) {
			if (part.tag === "table:table-row") rowNodes.push(part);
			else if (part.tag === "table:table-header-rows" || part.tag === "table:table-rows") collectRows(part);
		}
	};
	collectRows(table);
	for (const tr of rowNodes) {
		const rowRepeat = Math.min(1000, Number(tr.attrs["table:number-rows-repeated"] ?? 1) || 1);
		const cells: string[] = [];
		for (const tc of xmlChildren(tr)) {
			if (tc.tag !== "table:table-cell" && tc.tag !== "table:covered-table-cell") continue;
			const colRepeat = Math.min(256, Number(tc.attrs["table:number-columns-repeated"] ?? 1) || 1);
			const value = tc.attrs["office:value"] ?? tc.attrs["office:date-value"]
				?? xmlChildren(tc, "text:p").map((p) => xmlText(p)).join(" ");
			for (let i = 0; i < colRepeat; i += 1) cells.push(tc.tag === "table:covered-table-cell" ? "" : value);
		}
		while (cells.length && cells[cells.length - 1] === "") cells.pop();
		for (let i = 0; i < rowRepeat; i += 1) rows.push([...cells]);
		if (rows.length > 100_000) throw new Error("Spreadsheet has too many rows");
	}
	while (rows.length && rows[rows.length - 1]!.every((cell) => cell === "")) rows.pop();
	return rows;
}
