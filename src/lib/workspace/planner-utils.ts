/**
 * Pure Planner rules for OpenTasks (plans, buckets, labels, My Day, board
 * moves, progress stats, mail-flagged tasks), shared by the API, the page and
 * the tests. No I/O here: the server half lives in planner-server.ts.
 */

export type TaskPriority = "low" | "normal" | "high" | "urgent";
export const TASK_PRIORITIES: TaskPriority[] = ["low", "normal", "high", "urgent"];
export const PRIORITY_RANK: Record<TaskPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export function isTaskPriority(value: unknown): value is TaskPriority {
	return typeof value === "string" && (TASK_PRIORITIES as string[]).includes(value);
}

/** Plan accent colours: keys, not raw hex, so themes can remap them. */
export const PLAN_COLORS = ["blue", "green", "amber", "red", "purple", "teal", "pink", "slate"] as const;
export type PlanColor = (typeof PLAN_COLORS)[number];

/** Plan icons: keys the page maps to the shared icon set. */
export const PLAN_ICONS = ["board", "rocket", "briefcase", "home", "heart", "star", "target", "list"] as const;
export type PlanIcon = (typeof PLAN_ICONS)[number];

export const LABEL_COLORS = PLAN_COLORS;

export function isPlanColor(value: unknown): value is PlanColor {
	return typeof value === "string" && (PLAN_COLORS as readonly string[]).includes(value);
}

export function isPlanIcon(value: unknown): value is PlanIcon {
	return typeof value === "string" && (PLAN_ICONS as readonly string[]).includes(value);
}

export type PlanMemberRole = "owner" | "member";

export type PlanBucket = { id: string; planId: string; name: string; position: number };
export type PlanLabel = { id: string; planId: string; name: string; color: PlanColor };
export type PlanMember = { id: string; name: string; email: string; role: PlanMemberRole };
export type TaskPlan = {
	id: string;
	name: string;
	color: PlanColor;
	icon: PlanIcon;
	ownerId: string;
	members: PlanMember[];
	buckets: PlanBucket[];
	labels: PlanLabel[];
	createdAt: number;
	updatedAt: number;
};

/** The planner fields a task carries on top of the classic OpenTasks fields. */
export type PlannerTaskFields = {
	planId: string | null;
	bucketId: string | null;
	priority: TaskPriority;
	labelIds: string[];
	/** Sort key inside its bucket (board order); lower is higher on the board. */
	position: number;
	/** Date (YYYY-MM-DD) the current user added the task to My Day, if any. */
	myDayDate: string | null;
	/** Thread key of the flagged mail this task came from, if any. */
	mailThreadKey: string | null;
};

export const DEFAULT_PLANNER_FIELDS: PlannerTaskFields = {
	planId: null,
	bucketId: null,
	priority: "normal",
	labelIds: [],
	position: 0,
	myDayDate: null,
	mailThreadKey: null,
};

/* ------------------------------------------------------------------ */
/* Permissions                                                         */
/* ------------------------------------------------------------------ */

/** Plan members (owner included) see and edit the plan and its tasks; outsiders do not. */
export function isPlanMember(plan: Pick<TaskPlan, "ownerId" | "members">, userId: string): boolean {
	return plan.ownerId === userId || plan.members.some((member) => member.id === userId);
}

/** Only the owner manages members, renames/recolours the plan or deletes it. */
export function canManagePlan(plan: Pick<TaskPlan, "ownerId">, userId: string): boolean {
	return plan.ownerId === userId;
}

export type TaskAccess = {
	ownerId: string;
	assigneeId: string | null;
	planId: string | null;
};

/**
 * Who may see/edit a task: its owner, its assignee, or any member of its plan.
 * `planMemberIds` is the member list of the task's plan (empty for personal tasks).
 */
export function canEditPlannerTask(task: TaskAccess, userId: string, planMemberIds: readonly string[]): boolean {
	if (task.ownerId === userId || task.assigneeId === userId) return true;
	return task.planId !== null && planMemberIds.includes(userId);
}

/**
 * Deleting: the task owner, or a plan member for a plan task (Planner lets the
 * team drop cards). An assignee of a personal task still cannot delete it.
 */
export function canDeletePlannerTask(task: TaskAccess, userId: string, planMemberIds: readonly string[]): boolean {
	if (task.ownerId === userId) return true;
	return task.planId !== null && planMemberIds.includes(userId);
}

/* ------------------------------------------------------------------ */
/* Board moves                                                         */
/* ------------------------------------------------------------------ */

export type BoardCard = { id: string; bucketId: string | null; position: number };

/** Cards of one bucket in board order (position, then id for a stable tie-break). */
export function bucketCards<T extends BoardCard>(cards: readonly T[], bucketId: string | null): T[] {
	return cards
		.filter((card) => card.bucketId === bucketId)
		.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

/**
 * Moves a card to `targetIndex` inside `targetBucketId` and renumbers both the
 * source and target buckets (position = index * 1000). Returns new card objects
 * for every card whose bucket/position changed, so the caller can persist just
 * those. An out-of-range index clamps to the bucket ends; an unknown card or a
 * no-op move returns an empty list.
 */
export function applyBoardMove<T extends BoardCard>(
	cards: readonly T[],
	cardId: string,
	targetBucketId: string | null,
	targetIndex: number,
): T[] {
	const card = cards.find((item) => item.id === cardId);
	if (!card) return [];
	const sourceBucketId = card.bucketId;

	const target = bucketCards(cards, targetBucketId).filter((item) => item.id !== cardId);
	const index = Math.max(0, Math.min(targetIndex, target.length));
	target.splice(index, 0, card);

	const changed = new Map<string, T>();
	const renumber = (bucket: T[], bucketId: string | null) => {
		bucket.forEach((item, i) => {
			const position = i * 1000;
			if (item.bucketId !== bucketId || item.position !== position) {
				changed.set(item.id, { ...item, bucketId, position });
			}
		});
	};
	renumber(target, targetBucketId);
	if (sourceBucketId !== targetBucketId) {
		renumber(bucketCards(cards, sourceBucketId).filter((item) => item.id !== cardId), sourceBucketId);
	}
	return [...changed.values()];
}

/**
 * Keyboard alternative to drag & drop: move a card one bucket left/right
 * (keeping its row where possible) or one row up/down inside its bucket.
 */
export function keyboardBoardMove<T extends BoardCard>(
	cards: readonly T[],
	buckets: readonly { id: string }[],
	cardId: string,
	direction: "left" | "right" | "up" | "down",
): T[] {
	const card = cards.find((item) => item.id === cardId);
	if (!card || card.bucketId === null) return [];
	const bucketIndex = buckets.findIndex((bucket) => bucket.id === card.bucketId);
	if (bucketIndex < 0) return [];
	const rowIndex = bucketCards(cards, card.bucketId).findIndex((item) => item.id === cardId);

	if (direction === "up" || direction === "down") {
		const next = rowIndex + (direction === "up" ? -1 : 1);
		if (next < 0) return [];
		return applyBoardMove(cards, cardId, card.bucketId, next);
	}
	const nextBucket = buckets[bucketIndex + (direction === "left" ? -1 : 1)];
	if (!nextBucket) return [];
	return applyBoardMove(cards, cardId, nextBucket.id, rowIndex);
}

/* ------------------------------------------------------------------ */
/* My Day                                                              */
/* ------------------------------------------------------------------ */

export type MyDaySection = "overdue" | "today" | "assigned";

export type MyDayTask = {
	completed: boolean;
	dueDate: string | null;
	assigneeId: string | null;
	ownerId: string;
	myDayDate: string | null;
};

/**
 * Which My Day section a task belongs in (null = not in My Day): overdue work
 * first, then work due today or explicitly added to My Day today, then open
 * work assigned to me. A task lands in exactly one section. Dates are local
 * YYYY-MM-DD strings, compared lexicographically.
 */
export function myDaySection(task: MyDayTask, meId: string, today: string): MyDaySection | null {
	if (task.completed) return null;
	if (task.dueDate && task.dueDate < today) return "overdue";
	if (task.dueDate === today || task.myDayDate === today) return "today";
	if (task.assigneeId === meId && task.ownerId !== meId) return "assigned";
	return null;
}

export function isInMyDay(task: MyDayTask, meId: string, today: string): boolean {
	return myDaySection(task, meId, today) !== null;
}

/* ------------------------------------------------------------------ */
/* Mail-flagged tasks                                                  */
/* ------------------------------------------------------------------ */

/**
 * Idempotency key for a flagged mail: the whole thread maps to one task per
 * user, so flagging another message of the same thread reuses the task.
 */
export function mailThreadKey(threadId: string | null | undefined, messageId: string): string {
	const thread = (threadId ?? "").trim();
	return thread ? `thread:${thread}` : `message:${messageId}`;
}

/** Task title for a flagged mail: its subject, with a sane fallback. */
export function mailTaskTitle(subject: string | null | undefined, fallback: string): string {
	const title = (subject ?? "").replace(/\s+/g, " ").trim();
	return (title || fallback).slice(0, 300);
}

/** In-app link back to the flagged message (same shape push notifications use). */
export function mailTaskSourceUrl(messageId: string): string {
	return `/inbox/${encodeURIComponent(messageId)}`;
}

/* ------------------------------------------------------------------ */
/* Progress stats (charts)                                             */
/* ------------------------------------------------------------------ */

export type PlanStatsTask = {
	completed: boolean;
	dueDate: string | null;
	assigneeId: string | null;
	labelIds: string[];
};

export type PlanStats = {
	total: number;
	completed: number;
	remaining: number;
	overdue: number;
	/** Open + done per assignee; `assigneeId: null` is the unassigned slice. */
	byAssignee: { assigneeId: string | null; completed: number; remaining: number }[];
	/** Tasks carrying each label (a task with two labels counts in both). */
	byLabel: { labelId: string; completed: number; remaining: number }[];
};

export function planStats(tasks: readonly PlanStatsTask[], today: string): PlanStats {
	const stats: PlanStats = {
		total: tasks.length,
		completed: 0,
		remaining: 0,
		overdue: 0,
		byAssignee: [],
		byLabel: [],
	};
	const assignees = new Map<string | null, { assigneeId: string | null; completed: number; remaining: number }>();
	const labels = new Map<string, { labelId: string; completed: number; remaining: number }>();
	for (const task of tasks) {
		if (task.completed) stats.completed += 1;
		else {
			stats.remaining += 1;
			if (task.dueDate && task.dueDate < today) stats.overdue += 1;
		}
		const slice = assignees.get(task.assigneeId) ?? { assigneeId: task.assigneeId, completed: 0, remaining: 0 };
		if (task.completed) slice.completed += 1;
		else slice.remaining += 1;
		assignees.set(task.assigneeId, slice);
		for (const labelId of task.labelIds) {
			const labelSlice = labels.get(labelId) ?? { labelId, completed: 0, remaining: 0 };
			if (task.completed) labelSlice.completed += 1;
			else labelSlice.remaining += 1;
			labels.set(labelId, labelSlice);
		}
	}
	stats.byAssignee = [...assignees.values()].sort(
		(a, b) => b.completed + b.remaining - (a.completed + a.remaining),
	);
	stats.byLabel = [...labels.values()].sort((a, b) => b.completed + b.remaining - (a.completed + a.remaining));
	return stats;
}

/** Default buckets a new plan starts with (names are localized by the caller). */
export const DEFAULT_BUCKET_COUNT = 3;
