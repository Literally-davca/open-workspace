export function parseImapCommand(line: string): { tag: string; command: string; args: string[] } | null {
	const trimmed = line.trim();
	if (!trimmed) return null;
	const tokens: string[] = [];
	let current = "";
	let inQuotes = false;
	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i]!;
		if (ch === '"' && trimmed[i - 1] !== "\\") {
			inQuotes = !inQuotes;
			current += ch;
		} else if (/\s/.test(ch) && !inQuotes) {
			if (current) {
				tokens.push(current);
				current = "";
			}
		} else {
			current += ch;
		}
	}
	if (current) tokens.push(current);
	if (tokens.length < 2) return null;
	return {
		tag: tokens[0]!,
		command: tokens[1]!.toUpperCase(),
		args: tokens.slice(2),
	};
}
