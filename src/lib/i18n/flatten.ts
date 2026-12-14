/** Flattens nested `{ a: { b: "x" } }` locale JSON into `{ "a.b": "x" }` so both flat and nested catalogs work. */
export function flattenMessages(raw: unknown, prefix = ""): Record<string, string> {
	const out: Record<string, string> = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		const fullKey = prefix ? `${prefix}.${key}` : key;
		if (typeof value === "string") {
			out[fullKey] = value;
		} else if (value && typeof value === "object" && !Array.isArray(value)) {
			Object.assign(out, flattenMessages(value, fullKey));
		}
	}
	return out;
}
