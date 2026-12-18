/**
 * Pure Planner rules for OpenTasks (plans, buckets, labels, My Day, board
 * moves, progress stats, mail-flagged tasks), shared by the API, the page and
 * the tests. No I/O here: the server half lives in planner-server.ts.
 */

import type { TemplateCategory } from "./files";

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

/* ------------------------------------------------------------------ */
/* Plan templates                                                      */
/* ------------------------------------------------------------------ */

/** One task inside a plan template; labels are referenced by name, not id. */
export type PlanTemplateTask = {
	title: string;
	notes?: string;
	priority?: TaskPriority;
	labels?: string[];
	subtasks?: string[];
};

export type PlanTemplateBucket = { name: string; tasks: PlanTemplateTask[] };

/** What a task template stores in the shared templates table (kind "task"). */
export type PlanTemplateContent = {
	/** Suggested plan name when the creator does not type one. */
	name: string;
	color: PlanColor;
	icon: PlanIcon;
	labels: { name: string; color: PlanColor }[];
	buckets: PlanTemplateBucket[];
};

export type TaskTemplate = {
	id: string;
	name: string;
	description: string;
	category: TemplateCategory;
	content: PlanTemplateContent;
	/** Czech variant used when the creator's UI locale is cs. */
	cs?: { name: string; description: string; content: PlanTemplateContent };
};

/** Task template localized for the creator's locale (cs variant when present). */
export function localizeTaskTemplate(template: TaskTemplate, locale: string): TaskTemplate {
	if (locale !== "cs" || !template.cs) return template;
	return { ...template, name: template.cs.name, description: template.cs.description, content: template.cs.content };
}

export function planTemplateContent(template: TaskTemplate): string {
	return JSON.stringify(template.content);
}

const tplTask = (
	title: string,
	priority?: TaskPriority,
	labels?: string[],
	subtasks?: string[],
): PlanTemplateTask => ({
	title,
	...(priority ? { priority } : {}),
	...(labels?.length ? { labels } : {}),
	...(subtasks?.length ? { subtasks } : {}),
});

export const TASK_TEMPLATES: TaskTemplate[] = [
	{
		id: "tpl-task-onboarding",
		category: "work",
		name: "Employee onboarding",
		description: "First-week plan: access, equipment, buddy, and training",
		content: {
			name: "Onboarding",
			color: "teal",
			icon: "heart",
			labels: [
				{ name: "HR", color: "pink" },
				{ name: "IT", color: "blue" },
				{ name: "Team", color: "green" },
			],
			buckets: [
				{
					name: "Before day one",
					tasks: [
						tplTask("Send the contract and paperwork", "high", ["HR"]),
						tplTask("Create accounts and access", "high", ["IT"], ["Email", "Chat", "Drive", "VPN"]),
						tplTask("Prepare laptop and equipment", "normal", ["IT"]),
						tplTask("Assign an onboarding buddy", "normal", ["Team"]),
					],
				},
				{
					name: "First week",
					tasks: [
						tplTask("Welcome meeting and office tour", "high", ["Team"]),
						tplTask("Introduce the team and key contacts", "normal", ["Team"]),
						tplTask("Product and process training", "normal", ["Team"]),
						tplTask("Set up payroll and benefits", "normal", ["HR"]),
					],
				},
				{
					name: "First month",
					tasks: [
						tplTask("Agree goals for the first 90 days", "high", ["Team"]),
						tplTask("First own project or ticket", "normal", ["Team"]),
						tplTask("Feedback check-in with manager", "normal", ["HR"]),
					],
				},
				{ name: "Done", tasks: [] },
			],
		},
		cs: {
			name: "Onboarding zaměstnance",
			description: "Plán prvního týdne: přístupy, vybavení, buddy a školení",
			content: {
				name: "Onboarding",
				color: "teal",
				icon: "heart",
				labels: [
					{ name: "HR", color: "pink" },
					{ name: "IT", color: "blue" },
					{ name: "Tým", color: "green" },
				],
				buckets: [
					{
						name: "Před nástupem",
						tasks: [
							tplTask("Poslat smlouvu a dokumenty", "high", ["HR"]),
							tplTask("Vytvořit účty a přístupy", "high", ["IT"], ["E-mail", "Chat", "Disk", "VPN"]),
							tplTask("Připravit notebook a vybavení", "normal", ["IT"]),
							tplTask("Přiřadit onboarding buddyho", "normal", ["Tým"]),
						],
					},
					{
						name: "První týden",
						tasks: [
							tplTask("Uvítací schůzka a prohlídka kanceláře", "high", ["Tým"]),
							tplTask("Představit tým a klíčové kontakty", "normal", ["Tým"]),
							tplTask("Školení produktu a procesů", "normal", ["Tým"]),
							tplTask("Nastavit mzdu a benefity", "normal", ["HR"]),
						],
					},
					{
						name: "První měsíc",
						tasks: [
							tplTask("Dohodnout cíle na prvních 90 dní", "high", ["Tým"]),
							tplTask("První vlastní projekt nebo úkol", "normal", ["Tým"]),
							tplTask("Zpětná vazba s manažerem", "normal", ["HR"]),
						],
					},
					{ name: "Hotovo", tasks: [] },
				],
			},
		},
	},
	{
		id: "tpl-task-sprint",
		category: "work",
		name: "Sprint board",
		description: "Backlog, in progress, review, and done for a two-week sprint",
		content: {
			name: "Sprint",
			color: "blue",
			icon: "rocket",
			labels: [
				{ name: "Feature", color: "blue" },
				{ name: "Bug", color: "red" },
				{ name: "Tech debt", color: "amber" },
			],
			buckets: [
				{
					name: "Backlog",
					tasks: [
						tplTask("Refine the top backlog items", "normal", ["Feature"]),
						tplTask("Estimate and prioritise bugs", "normal", ["Bug"]),
					],
				},
				{
					name: "To do",
					tasks: [
						tplTask("Sprint planning and goal", "high"),
						tplTask("Break the sprint goal into tickets", "high", ["Feature"]),
					],
				},
				{
					name: "In progress",
					tasks: [tplTask("Daily standup notes", "normal")],
				},
				{
					name: "Review",
					tasks: [tplTask("Code review and QA pass", "high")],
				},
				{
					name: "Done",
					tasks: [tplTask("Sprint demo and retrospective", "normal")],
				},
			],
		},
		cs: {
			name: "Sprint board",
			description: "Backlog, probíhá, review a hotovo pro dvoutýdenní sprint",
			content: {
				name: "Sprint",
				color: "blue",
				icon: "rocket",
				labels: [
					{ name: "Funkce", color: "blue" },
					{ name: "Chyba", color: "red" },
					{ name: "Technický dluh", color: "amber" },
				],
				buckets: [
					{
						name: "Backlog",
						tasks: [
							tplTask("Upřesnit nejdůležitější položky backlogu", "normal", ["Funkce"]),
							tplTask("Odhadnout a prioritizovat chyby", "normal", ["Chyba"]),
						],
					},
					{
						name: "K udělání",
						tasks: [
							tplTask("Plánování sprintu a cíl", "high"),
							tplTask("Rozdělit cíl sprintu na úkoly", "high", ["Funkce"]),
						],
					},
					{
						name: "Probíhá",
						tasks: [tplTask("Poznámky z denního standupu", "normal")],
					},
					{
						name: "Review",
						tasks: [tplTask("Code review a QA kontrola", "high")],
					},
					{
						name: "Hotovo",
						tasks: [tplTask("Demo sprintu a retrospektiva", "normal")],
					},
				],
			},
		},
	},
	{
		id: "tpl-task-office-move",
		category: "work",
		name: "Office move",
		description: "Lease, movers, IT setup, and the first day in the new place",
		content: {
			name: "Office move",
			color: "amber",
			icon: "briefcase",
			labels: [
				{ name: "Facilities", color: "amber" },
				{ name: "IT", color: "blue" },
				{ name: "Comms", color: "purple" },
			],
			buckets: [
				{
					name: "Planning",
					tasks: [
						tplTask("Confirm the new lease and move date", "urgent", ["Facilities"]),
						tplTask("Book the moving company", "high", ["Facilities"]),
						tplTask("Announce the move to the team", "normal", ["Comms"]),
						tplTask("Inventory furniture and equipment", "normal", ["Facilities"]),
					],
				},
				{
					name: "Packing",
					tasks: [
						tplTask("Order boxes and labels", "normal", ["Facilities"]),
						tplTask("Pack desks and shared areas", "normal"),
						tplTask("Back up and label IT equipment", "high", ["IT"]),
					],
				},
				{
					name: "Move week",
					tasks: [
						tplTask("Set up network and Wi-Fi", "urgent", ["IT"]),
						tplTask("Arrange desks and meeting rooms", "high", ["Facilities"]),
						tplTask("Update address everywhere", "normal", ["Comms"], ["Website", "Invoices", "Maps listing"]),
					],
				},
				{
					name: "Done",
					tasks: [tplTask("Hand back the old keys", "normal", ["Facilities"])],
				},
			],
		},
		cs: {
			name: "Stěhování kanceláře",
			description: "Nájem, stěhovací firma, IT a první den na novém místě",
			content: {
				name: "Stěhování kanceláře",
				color: "amber",
				icon: "briefcase",
				labels: [
					{ name: "Provoz", color: "amber" },
					{ name: "IT", color: "blue" },
					{ name: "Komunikace", color: "purple" },
				],
				buckets: [
					{
						name: "Plánování",
						tasks: [
							tplTask("Potvrdit nový nájem a termín stěhování", "urgent", ["Provoz"]),
							tplTask("Objednat stěhovací firmu", "high", ["Provoz"]),
							tplTask("Oznámit stěhování týmu", "normal", ["Komunikace"]),
							tplTask("Inventura nábytku a vybavení", "normal", ["Provoz"]),
						],
					},
					{
						name: "Balení",
						tasks: [
							tplTask("Objednat krabice a štítky", "normal", ["Provoz"]),
							tplTask("Zabalit stoly a společné prostory", "normal"),
							tplTask("Zálohovat a označit IT vybavení", "high", ["IT"]),
						],
					},
					{
						name: "Týden stěhování",
						tasks: [
							tplTask("Nastavit síť a Wi-Fi", "urgent", ["IT"]),
							tplTask("Uspořádat stoly a zasedačky", "high", ["Provoz"]),
							tplTask("Aktualizovat adresu všude", "normal", ["Komunikace"], ["Web", "Faktury", "Záznam v mapách"]),
						],
					},
					{
						name: "Hotovo",
						tasks: [tplTask("Vrátit staré klíče", "normal", ["Provoz"])],
					},
				],
			},
		},
	},
	{
		id: "tpl-task-marketing",
		category: "work",
		name: "Marketing campaign",
		description: "Brief, creative, channels, launch, and results",
		content: {
			name: "Marketing campaign",
			color: "purple",
			icon: "target",
			labels: [
				{ name: "Content", color: "purple" },
				{ name: "Design", color: "pink" },
				{ name: "Ads", color: "red" },
			],
			buckets: [
				{
					name: "Brief",
					tasks: [
						tplTask("Define the audience and goal", "high"),
						tplTask("Set the budget and timeline", "high"),
						tplTask("Research competitors", "normal"),
					],
				},
				{
					name: "Creative",
					tasks: [
						tplTask("Write the landing page copy", "high", ["Content"]),
						tplTask("Design banners and social posts", "normal", ["Design"]),
						tplTask("Prepare the email sequence", "normal", ["Content"]),
					],
				},
				{
					name: "Launch",
					tasks: [
						tplTask("Publish the landing page", "urgent"),
						tplTask("Start the ad campaigns", "high", ["Ads"]),
						tplTask("Announce on social channels", "normal", ["Content"]),
					],
				},
				{
					name: "Results",
					tasks: [
						tplTask("Weekly performance check", "normal", ["Ads"]),
						tplTask("Final report and lessons learned", "normal"),
					],
				},
			],
		},
		cs: {
			name: "Marketingová kampaň",
			description: "Zadání, kreativita, kanály, spuštění a výsledky",
			content: {
				name: "Marketingová kampaň",
				color: "purple",
				icon: "target",
				labels: [
					{ name: "Obsah", color: "purple" },
					{ name: "Design", color: "pink" },
					{ name: "Reklama", color: "red" },
				],
				buckets: [
					{
						name: "Zadání",
						tasks: [
							tplTask("Definovat publikum a cíl", "high"),
							tplTask("Nastavit rozpočet a harmonogram", "high"),
							tplTask("Průzkum konkurence", "normal"),
						],
					},
					{
						name: "Kreativita",
						tasks: [
							tplTask("Napsat text vstupní stránky", "high", ["Obsah"]),
							tplTask("Navrhnout bannery a příspěvky", "normal", ["Design"]),
							tplTask("Připravit e-mailovou sekvenci", "normal", ["Obsah"]),
						],
					},
					{
						name: "Spuštění",
						tasks: [
							tplTask("Zveřejnit vstupní stránku", "urgent"),
							tplTask("Spustit reklamní kampaně", "high", ["Reklama"]),
							tplTask("Oznámit na sociálních sítích", "normal", ["Obsah"]),
						],
					},
					{
						name: "Výsledky",
						tasks: [
							tplTask("Týdenní kontrola výkonu", "normal", ["Reklama"]),
							tplTask("Závěrečná zpráva a poučení", "normal"),
						],
					},
				],
			},
		},
	},
	{
		id: "tpl-task-weekly",
		category: "personal",
		name: "Weekly plan",
		description: "Priorities, meetings, errands, and a Friday review",
		content: {
			name: "Weekly plan",
			color: "green",
			icon: "list",
			labels: [
				{ name: "Focus", color: "green" },
				{ name: "Errands", color: "amber" },
			],
			buckets: [
				{
					name: "Top priorities",
					tasks: [
						tplTask("Pick the three most important outcomes", "high", ["Focus"]),
						tplTask("Block focus time in the calendar", "normal", ["Focus"]),
					],
				},
				{
					name: "Meetings",
					tasks: [tplTask("Prepare agendas and notes", "normal")],
				},
				{
					name: "Errands",
					tasks: [
						tplTask("Groceries and household", "low", ["Errands"]),
						tplTask("Bills and admin", "normal", ["Errands"]),
					],
				},
				{
					name: "Friday review",
					tasks: [
						tplTask("Review what got done", "normal"),
						tplTask("Plan next week", "normal", ["Focus"]),
					],
				},
			],
		},
		cs: {
			name: "Týdenní plán",
			description: "Priority, schůzky, pochůzky a páteční revize",
			content: {
				name: "Týdenní plán",
				color: "green",
				icon: "list",
				labels: [
					{ name: "Soustředění", color: "green" },
					{ name: "Pochůzky", color: "amber" },
				],
				buckets: [
					{
						name: "Hlavní priority",
						tasks: [
							tplTask("Vybrat tři nejdůležitější výsledky", "high", ["Soustředění"]),
							tplTask("Vyhradit čas na soustředěnou práci", "normal", ["Soustředění"]),
						],
					},
					{
						name: "Schůzky",
						tasks: [tplTask("Připravit agendy a poznámky", "normal")],
					},
					{
						name: "Pochůzky",
						tasks: [
							tplTask("Nákupy a domácnost", "low", ["Pochůzky"]),
							tplTask("Platby a administrativa", "normal", ["Pochůzky"]),
						],
					},
					{
						name: "Páteční revize",
						tasks: [
							tplTask("Zhodnotit, co se povedlo", "normal"),
							tplTask("Naplánovat příští týden", "normal", ["Soustředění"]),
						],
					},
				],
			},
		},
	},
];

/** Ceilings mirroring the tasks API, so a template can always be instantiated. */
export const MAX_PLAN_TEMPLATE_BUCKETS = 30;
export const MAX_PLAN_TEMPLATE_LABELS = 50;
export const MAX_PLAN_TEMPLATE_TASKS = 200;

const cleanText = (value: unknown, max: number): string | null =>
	typeof value === "string" && value.trim() && value.trim().length <= max ? value.trim() : null;

/**
 * Parses stored plan-template content, or null when it is not a usable plan
 * snapshot. Unknown label names on tasks are dropped rather than failing the
 * whole template; structural problems (no buckets, oversized lists) fail.
 */
export function parsePlanTemplateContent(content: string): PlanTemplateContent | null {
	if (!content.trim()) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(content);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
	const raw = parsed as Record<string, unknown>;
	const name = cleanText(raw.name, 120) ?? "";
	const color = isPlanColor(raw.color) ? raw.color : "blue";
	const icon = isPlanIcon(raw.icon) ? raw.icon : "board";
	if (!Array.isArray(raw.labels) || raw.labels.length > MAX_PLAN_TEMPLATE_LABELS) return null;
	const labels: PlanTemplateContent["labels"] = [];
	for (const entry of raw.labels) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
		const label = entry as Record<string, unknown>;
		const labelName = cleanText(label.name, 60);
		if (!labelName || labels.some((l) => l.name === labelName)) return null;
		labels.push({ name: labelName, color: isPlanColor(label.color) ? label.color : "blue" });
	}
	if (!Array.isArray(raw.buckets) || raw.buckets.length === 0 || raw.buckets.length > MAX_PLAN_TEMPLATE_BUCKETS) {
		return null;
	}
	const buckets: PlanTemplateBucket[] = [];
	let taskCount = 0;
	for (const entry of raw.buckets) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
		const bucket = entry as Record<string, unknown>;
		const bucketName = cleanText(bucket.name, 80);
		if (!bucketName || !Array.isArray(bucket.tasks)) return null;
		const tasks: PlanTemplateTask[] = [];
		for (const taskEntry of bucket.tasks) {
			if (!taskEntry || typeof taskEntry !== "object" || Array.isArray(taskEntry)) return null;
			const task = taskEntry as Record<string, unknown>;
			const title = cleanText(task.title, 300);
			if (!title) return null;
			taskCount += 1;
			if (taskCount > MAX_PLAN_TEMPLATE_TASKS) return null;
			const notes = typeof task.notes === "string" && task.notes.length <= 4000 ? task.notes : undefined;
			const taskLabels = Array.isArray(task.labels)
				? [...new Set(task.labels.filter((l): l is string => typeof l === "string" && labels.some((x) => x.name === l)))]
				: [];
			let subtasks: string[] | undefined;
			if (task.subtasks !== undefined) {
				if (!Array.isArray(task.subtasks) || task.subtasks.length > 100) return null;
				subtasks = [];
				for (const sub of task.subtasks) {
					const subTitle = cleanText(sub, 300);
					if (!subTitle) return null;
					subtasks.push(subTitle);
				}
			}
			tasks.push({
				title,
				...(notes ? { notes } : {}),
				...(isTaskPriority(task.priority) ? { priority: task.priority } : {}),
				...(taskLabels.length ? { labels: taskLabels } : {}),
				...(subtasks?.length ? { subtasks } : {}),
			});
		}
		buckets.push({ name: bucketName, tasks });
	}
	return { name, color, icon, labels, buckets };
}

/** Bucket and task titles as plain-text preview lines for the gallery card. */
export function planTemplatePreviewLines(content: string, maxLines = 6): string[] {
	const parsed = parsePlanTemplateContent(content);
	if (!parsed) return [];
	const lines: string[] = [];
	for (const bucket of parsed.buckets) {
		lines.push(bucket.name);
		for (const task of bucket.tasks) lines.push(`· ${task.title}`);
	}
	return lines.map((line) => line.replace(/\s+/g, " ").trim().slice(0, 120)).slice(0, maxLines);
}

export type PlanSnapshotTask = {
	title: string;
	notes?: string;
	completed?: boolean;
	bucketId: string | null;
	priority?: TaskPriority;
	labelIds?: string[];
	subtasks?: { title: string }[];
	position?: number;
};

/**
 * Snapshot of an existing plan as template content ("save as template").
 * Only open tasks are kept — a template is a starting structure, not a copy
 * of finished work — and assignees/dates never carry over.
 */
export function planTemplateContentFromPlan(
	plan: Pick<TaskPlan, "name" | "color" | "icon" | "buckets" | "labels">,
	tasks: readonly PlanSnapshotTask[],
): PlanTemplateContent {
	// Clamp everything to parsePlanTemplateContent's ceilings, so a snapshot
	// of a large plan is always storable instead of being refused on save:
	// the task ceiling is across all buckets, labels are deduped by name and
	// long texts are truncated to the parser's limits.
	const clamp = (value: string, max: number) => value.trim().slice(0, max);
	const labels: PlanTemplateContent["labels"] = [];
	const labelNameById = new Map<string, string>();
	for (const label of plan.labels) {
		const name = clamp(label.name, 60);
		if (!name) continue;
		if (labels.some((entry) => entry.name === name)) {
			labelNameById.set(label.id, name);
			continue;
		}
		if (labels.length >= MAX_PLAN_TEMPLATE_LABELS) break;
		labels.push({ name, color: label.color });
		labelNameById.set(label.id, name);
	}
	let taskBudget = MAX_PLAN_TEMPLATE_TASKS;
	const buckets = [...plan.buckets]
		.sort((a, b) => a.position - b.position)
		.slice(0, MAX_PLAN_TEMPLATE_BUCKETS)
		.map((bucket) => {
			const open = tasks
				.filter((task) => task.bucketId === bucket.id && !task.completed && task.title.trim())
				.sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
				.slice(0, taskBudget);
			taskBudget -= open.length;
			return {
				name: clamp(bucket.name, 80) || "Bucket",
				tasks: open.map((task) => {
					const taskLabels = [...new Set((task.labelIds ?? []).flatMap((id) => {
						const name = labelNameById.get(id);
						return name ? [name] : [];
					}))];
					const subtasks = (task.subtasks ?? [])
						.map((sub) => clamp(sub.title, 300))
						.filter(Boolean)
						.slice(0, 100);
					return {
						title: clamp(task.title, 300),
						...(task.notes ? { notes: task.notes.slice(0, 4000) } : {}),
						...(task.priority && task.priority !== "normal" ? { priority: task.priority } : {}),
						...(taskLabels.length ? { labels: taskLabels } : {}),
						...(subtasks.length ? { subtasks } : {}),
					};
				}),
			};
		});
	const name = clamp(plan.name, 120);
	return {
		name,
		color: plan.color,
		icon: plan.icon,
		labels,
		buckets: buckets.length ? buckets : [{ name: name || "Plan", tasks: [] }],
	};
}
