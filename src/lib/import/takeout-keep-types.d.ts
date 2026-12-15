/** One Google Keep note from a Takeout export, trimmed to what the Keep API accepts. */
export type ImportedKeepNote = {
	title: string;
	/** Plain text, or a checklist as markdown `- [ ]` / `- [x]` lines. */
	content: string;
	color: "default" | "yellow" | "blue" | "green" | "pink" | "purple";
	pinned: boolean;
	archived: boolean;
	trashed: boolean;
	labels: string[];
	/** Epoch milliseconds, or null when the export carries no usable timestamp. */
	createdAt: number | null;
	updatedAt: number | null;
};
