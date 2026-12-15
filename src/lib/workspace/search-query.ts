export type SearchScope = "all" | "mail" | "drive" | "calendar" | "contacts" | "keep" | "tasks" | "forms";
export type DriveTypeFilter = "doc" | "sheet" | "slide" | "folder" | "pdf" | "image";

export type ParsedWorkspaceQuery = {
	text: string;
	scope: SearchScope;
	from?: string;
	after?: string;
	before?: string;
	unread?: boolean;
	starred?: boolean;
	driveType?: DriveTypeFilter;
};

const VALID_SCOPES = new Set<SearchScope>(["all", "mail", "drive", "calendar", "contacts", "keep", "tasks", "forms"]);
const VALID_DRIVE_TYPES = new Set<DriveTypeFilter>(["doc", "sheet", "slide", "folder", "pdf", "image"]);

export function parseWorkspaceSearchQuery(raw: string, fallbackScope: SearchScope = "all"): ParsedWorkspaceQuery {
	const result: ParsedWorkspaceQuery = { text: "", scope: fallbackScope };
	const freeTerms: string[] = [];
	const tokens = raw.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];

	for (const token of tokens) {
		const idx = token.indexOf(":");
		if (idx > 0 && idx < token.length - 1) {
			const key = token.slice(0, idx).toLowerCase();
			const value = token.slice(idx + 1).replace(/^"|"$/g, "").trim();
			if (key === "from" && value) {
				result.from = value;
				continue;
			}
			if (key === "after" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
				result.after = value;
				continue;
			}
			if (key === "before" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
				result.before = value;
				continue;
			}
			if (key === "is") {
				if (value.toLowerCase() === "unread") {
					result.unread = true;
					continue;
				}
				if (value.toLowerCase() === "starred") {
					result.starred = true;
					continue;
				}
			}
			if (key === "type" && VALID_DRIVE_TYPES.has(value.toLowerCase() as DriveTypeFilter)) {
				result.driveType = value.toLowerCase() as DriveTypeFilter;
				continue;
			}
			if (key === "in" && VALID_SCOPES.has(value.toLowerCase() as SearchScope)) {
				result.scope = value.toLowerCase() as SearchScope;
				continue;
			}
		}
		freeTerms.push(token.replace(/^"|"$/g, ""));
	}

	result.text = freeTerms.join(" ").trim();
	return result;
}
