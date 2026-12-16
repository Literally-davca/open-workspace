/** Pure assignment rules for workspace tasks, shared by the API and the page. */

export type TaskAssignment = {
	ownerId: string;
	assigneeId: string | null;
};

/** "all" = everything visible to me, "mine" = I created it, "assigned" = someone gave it to me. */
export type TaskAssignmentFilter = "all" | "mine" | "assigned";

export function taskMatchesAssignmentFilter(
	task: TaskAssignment,
	meId: string,
	filter: TaskAssignmentFilter,
): boolean {
	if (filter === "mine") return task.ownerId === meId;
	if (filter === "assigned") return task.assigneeId === meId && task.ownerId !== meId;
	return task.ownerId === meId || task.assigneeId === meId;
}

/** Who may change a task: its owner, or the person it is assigned to. */
export function canEditTask(task: TaskAssignment, userId: string): boolean {
	return task.ownerId === userId || task.assigneeId === userId;
}

/** Deleting stays with the owner, so an assignee cannot drop someone else's task. */
export function canDeleteTask(task: TaskAssignment, userId: string): boolean {
	return task.ownerId === userId;
}

/** A push is due when a task lands on someone other than the person acting. */
export function shouldNotifyAssignee(
	previousAssigneeId: string | null,
	nextAssigneeId: string | null,
	actorId: string,
): boolean {
	return nextAssigneeId !== null && nextAssigneeId !== actorId && nextAssigneeId !== previousAssigneeId;
}
