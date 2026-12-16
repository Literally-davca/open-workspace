/** Pure helpers for picking workspace members (calendar participants, task assignees). */

export type WorkspaceMember = {
	id: string;
	name: string;
	email: string;
	isMe?: boolean;
};

/** One or two letters for an avatar chip: initials of the name, else of the address. */
export function memberInitials(member: { name?: string | null; email?: string | null }): string {
	const name = (member.name ?? "").trim();
	if (name) {
		const parts = name.split(/\s+/).filter(Boolean);
		const letters = parts.length > 1 ? [parts[0][0], parts[parts.length - 1][0]] : [parts[0][0]];
		return letters.join("").toUpperCase();
	}
	const email = (member.email ?? "").trim();
	return email ? email[0].toUpperCase() : "?";
}

/** Display label: the name when there is one, otherwise the bare address. */
export function memberLabel(member: { name?: string | null; email: string }): string {
	return member.name?.trim() || member.email;
}
