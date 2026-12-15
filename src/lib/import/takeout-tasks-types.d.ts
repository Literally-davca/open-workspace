/** One Google Tasks task from a Takeout export, trimmed to what the Tasks API accepts. */
export type ImportedTask = {
	title: string;
	notes: string;
	completed: boolean;
	/** `YYYY-MM-DD`, or null when the export carries no usable due date. */
	dueDate: string | null;
	subtasks: { title: string; done: boolean }[];
};

/** One Google Tasks list from a Takeout export. */
export type ImportedTaskList = {
	name: string;
	tasks: ImportedTask[];
};
