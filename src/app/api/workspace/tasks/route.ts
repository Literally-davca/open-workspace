import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isOthersDraft } from "@/lib/email/draft-access";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { getMessageWithAccess } from "@/lib/mailboxes/access";
import { getRequestLocale } from "@/lib/i18n/server";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { orgAllowsModule } from "@/lib/admin/org";
import {
	createTaskFromMail,
	ensureTaskTables,
	unstarMailForCompletedTask,
	upsertPlannerRow,
} from "@/lib/workspace/planner-server";
import {
	TASK_TEMPLATES,
	canDeletePlannerTask,
	canEditPlannerTask,
	canManagePlan,
	isPlanColor,
	isPlanIcon,
	isTaskPriority,
	localizeTaskTemplate,
	parsePlanTemplateContent,
	type PlanColor,
	type PlanIcon,
	type PlanTemplateContent,
	type TaskPlan,
	type TaskPriority,
} from "@/lib/workspace/planner-utils";
import { sendPushContent } from "@/lib/push/server";
import { shouldNotifyAssignee } from "@/lib/workspace/task-assignee-utils";

const DEFAULT_LIST = "My Tasks";
/** Per-user ceilings so one account cannot grow the tables without bound. */
const MAX_TASKS_PER_USER = 10_000;
const MAX_LISTS_PER_USER = 100;
const MAX_PLANS_PER_USER = 100;
const MAX_BUCKETS_PER_PLAN = 30;
const MAX_LABELS_PER_PLAN = 50;
const MAX_MEMBERS_PER_PLAN = 100;
const DEFAULT_BUCKET_NAMES = ["To do", "In progress", "Done"];

/** A real calendar date in YYYY-MM-DD form (the regex alone accepts 2026-02-30). */
function isValidDueDate(value: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return false;
	const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Where a task links back to: an in-app path or an https URL. Anything else
 * (javascript:, data:, protocol-relative //host, backslash tricks) would be
 * rendered as a link href.
 */
function isValidSourceUrl(value: string): boolean {
	if (!value || /[\s\\]/.test(value) || [...value].some((char) => char.charCodeAt(0) < 0x20)) return false;
	if (value.startsWith("/")) return !value.startsWith("//");
	try {
		return new URL(value).protocol === "https:";
	} catch {
		return false;
	}
}

const dueDateSchema = z.string().refine(isValidDueDate, "Invalid due date").nullable().optional();
const sourceUrlSchema = z.string().max(500).refine(isValidSourceUrl, "Invalid source URL").nullable().optional();
const idSchema = z.string().trim().min(1).max(191);
const prioritySchema = z.enum(["low", "normal", "high", "urgent"]).optional();
const colorSchema = z.enum(["blue", "green", "amber", "red", "purple", "teal", "pink", "slate"]).optional();
const iconSchema = z.enum(["board", "rocket", "briefcase", "home", "heart", "star", "target", "list"]).optional();
const labelIdsSchema = z.array(idSchema).max(MAX_LABELS_PER_PLAN).optional();
const myDayDateSchema = z.string().refine(isValidDueDate, "Invalid My Day date").nullable().optional();

const subtaskSchema = z.object({
	id: z.string().min(1).max(64),
	title: z.string().trim().min(1).max(300),
	done: z.boolean(),
});

type Subtask = z.infer<typeof subtaskSchema>;

function parseSubtasks(raw: string | null | undefined): Subtask[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.flatMap((item) => {
			const result = subtaskSchema.safeParse(item);
			return result.success ? [result.data] : [];
		});
	} catch {
		return [];
	}
}

function parseLabelIds(raw: string | null | undefined): string[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
	} catch {
		return [];
	}
}

/** The assignee must be a live workspace account; returns their label or null. */
async function findAssignee(db: D1Database, assigneeId: string) {
	const row = await db
		.prepare(`SELECT id, name, email, disabled, deleted_at FROM users WHERE id = ? LIMIT 1`)
		.bind(assigneeId)
		.first<{ id: string; name: string | null; email: string; disabled: number | boolean | null; deleted_at: unknown }>()
		.catch(() => null);
	if (!row || row.disabled || row.deleted_at) return null;
	return { id: row.id, name: row.name ?? "", email: row.email };
}

async function notifyAssignee(env: ReturnType<typeof getEnv>, assigneeId: string, actorName: string, title: string) {
	await sendPushContent(env, [assigneeId], {
		title,
		body: `${actorName} assigned this task to you`,
		tag: "task-assigned",
		url: "/tasks",
	}).catch(() => undefined);
}

const assigneeSchema = z.string().trim().min(1).max(191).nullable().optional();

const createTaskSchema = z.object({
	title: z.string().trim().min(1).max(300),
	notes: z.string().max(4000).optional(),
	listName: z.string().trim().min(1).max(80).optional(),
	dueDate: dueDateSchema,
	starred: z.boolean().optional(),
	subtasks: z.array(subtaskSchema).max(100).optional(),
	sourceUrl: sourceUrlSchema,
	assigneeId: assigneeSchema,
	planId: idSchema.nullable().optional(),
	bucketId: idSchema.nullable().optional(),
	priority: prioritySchema,
	labelIds: labelIdsSchema,
	myDayDate: myDayDateSchema,
});

// Creating a list is a POST without a task title: { createList: "Name" }.
const createListSchema = z.object({
	createList: z.string().trim().min(1).max(80),
});

const createPlanSchema = z.object({
	createPlan: z.object({
		name: z.string().trim().min(1).max(120),
		color: colorSchema,
		icon: iconSchema,
		memberIds: z.array(idSchema).max(MAX_MEMBERS_PER_PLAN).optional(),
		/** Localized default bucket names from the client; English fallback server-side. */
		bucketNames: z.array(z.string().trim().min(1).max(80)).min(1).max(MAX_BUCKETS_PER_PLAN).optional(),
	}),
});

const createPlanFromTemplateSchema = z.object({
	createPlanFromTemplate: z.object({
		templateId: idSchema,
		name: z.string().trim().min(1).max(120).optional(),
	}),
});

const createBucketSchema = z.object({
	createBucket: z.object({ planId: idSchema, name: z.string().trim().min(1).max(80) }),
});

const createLabelSchema = z.object({
	createLabel: z.object({
		planId: idSchema,
		name: z.string().trim().min(1).max(60),
		color: colorSchema,
	}),
});

const fromMailSchema = z.object({
	fromMail: z.object({ messageId: idSchema }),
});

const updatePlanSchema = z.object({
	updatePlan: z.object({
		id: idSchema,
		name: z.string().trim().min(1).max(120).optional(),
		color: colorSchema,
		icon: iconSchema,
		memberIds: z.array(idSchema).max(MAX_MEMBERS_PER_PLAN).optional(),
	}),
});

const updateBucketSchema = z.object({
	updateBucket: z.object({ id: idSchema, name: z.string().trim().min(1).max(80) }),
});

const updateLabelSchema = z.object({
	updateLabel: z.object({
		id: idSchema,
		name: z.string().trim().min(1).max(60).optional(),
		color: colorSchema,
	}),
});

const updateTaskSchema = z.object({
	id: z.string().min(1),
	title: z.string().trim().min(1).max(300).optional(),
	notes: z.string().max(4000).optional(),
	listName: z.string().trim().min(1).max(80).optional(),
	dueDate: dueDateSchema,
	completed: z.boolean().optional(),
	starred: z.boolean().optional(),
	subtasks: z.array(subtaskSchema).max(100).optional(),
	assigneeId: assigneeSchema,
	planId: idSchema.nullable().optional(),
	bucketId: idSchema.nullable().optional(),
	priority: prioritySchema,
	labelIds: labelIdsSchema,
	position: z.number().int().min(0).max(1_000_000_000).optional(),
	/** Full card order of the target bucket after a board move; renumbered server-side. */
	boardOrder: z.array(idSchema).max(1000).optional(),
	myDayDate: myDayDateSchema,
});

type TaskRow = {
	id: string;
	user_id: string;
	assignee_id: string | null;
	assignee_name: string | null;
	assignee_email: string | null;
	owner_name: string | null;
	owner_email: string | null;
	list_name: string;
	title: string;
	notes: string;
	due_date: string | null;
	completed: number;
	starred: number | null;
	subtasks: string | null;
	source_url: string | null;
	created_at: number;
	updated_at: number;
	plan_id: string | null;
	bucket_id: string | null;
	priority: string | null;
	label_ids: string | null;
	position: number | null;
	mail_thread_key: string | null;
	my_day_date: string | null;
};

function serializeTask(r: TaskRow) {
	return {
		id: r.id,
		listName: r.list_name,
		title: r.title,
		notes: r.notes,
		dueDate: r.due_date,
		completed: Boolean(r.completed),
		starred: Boolean(r.starred),
		subtasks: parseSubtasks(r.subtasks),
		sourceUrl: r.source_url,
		ownerId: r.user_id,
		owner: r.owner_email ? { id: r.user_id, name: r.owner_name ?? "", email: r.owner_email } : null,
		assigneeId: r.assignee_id ?? null,
		assignee: r.assignee_id && r.assignee_email
			? { id: r.assignee_id, name: r.assignee_name ?? "", email: r.assignee_email }
			: null,
		planId: r.plan_id ?? null,
		bucketId: r.bucket_id ?? null,
		priority: (isTaskPriority(r.priority) ? r.priority : "normal") as TaskPriority,
		labelIds: parseLabelIds(r.label_ids),
		position: Number(r.position ?? 0),
		myDayDate: r.my_day_date ?? null,
		mailThreadKey: r.mail_thread_key ?? null,
		createdAt: Number(r.created_at),
		updatedAt: Number(r.updated_at),
	};
}

async function requireTasksUser(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "tasks"))) {
		return { env, user: null, error: NextResponse.json({ error: "Tasks module is disabled" }, { status: 403 }) };
	}
	try {
		const user = await requireUser(env, request);
		if (!(await orgAllowsModule(env.DB, user.id, "tasks"))) {
			return { env, user: null, error: NextResponse.json({ error: "Tasks is disabled for your organization unit" }, { status: 403 }) };
		}
		return { env, user, error: null };
	} catch {
		return { env, user: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

/** Planner columns ride along via the side tables; `?` binds the My Day user. */
const TASK_SELECT = `SELECT t.id, t.user_id, t.list_name, t.title, t.notes, t.due_date, t.completed, t.starred,
		t.subtasks, t.source_url, t.assignee_id, t.created_at, t.updated_at,
		a.name AS assignee_name, a.email AS assignee_email, o.name AS owner_name, o.email AS owner_email,
		p.plan_id, p.bucket_id, p.priority, p.label_ids, p.position, p.mail_thread_key,
		md.day AS my_day_date
	 FROM ep_tasks t
	 LEFT JOIN users a ON a.id = t.assignee_id
	 LEFT JOIN users o ON o.id = t.user_id
	 LEFT JOIN ep_task_planner p ON p.task_id = t.id
	 LEFT JOIN ep_task_my_day md ON md.task_id = t.id AND md.user_id = ?`;

type PlanRow = {
	id: string;
	name: string;
	color: string;
	icon: string;
	owner_id: string;
	created_at: number;
	updated_at: number;
};

/** Member ids of a plan, or null when the plan does not exist. */
async function planMemberIds(db: D1Database, planId: string): Promise<string[] | null> {
	const plan = await db
		.prepare(`SELECT id FROM ep_task_plans WHERE id = ? LIMIT 1`)
		.bind(planId)
		.first<{ id: string }>();
	if (!plan) return null;
	const { results } = await db
		.prepare(`SELECT user_id FROM ep_task_plan_members WHERE plan_id = ? LIMIT ${MAX_MEMBERS_PER_PLAN + 1}`)
		.bind(planId)
		.all<{ user_id: string }>();
	return (results ?? []).map((row) => row.user_id);
}

/** The plan row plus its members, but only when `userId` is a member (outsiders see nothing). */
async function loadPlanForMember(db: D1Database, planId: string, userId: string) {
	const plan = await db
		.prepare(`SELECT id, name, color, icon, owner_id, created_at, updated_at FROM ep_task_plans WHERE id = ? LIMIT 1`)
		.bind(planId)
		.first<PlanRow>();
	if (!plan) return null;
	const memberIds = (await planMemberIds(db, planId)) ?? [];
	if (plan.owner_id !== userId && !memberIds.includes(userId)) return null;
	return { plan, memberIds };
}

/** Every plan the user belongs to, with members, buckets and labels. */
async function loadPlans(db: D1Database, userId: string): Promise<TaskPlan[]> {
	const { results: planRows } = await db
		.prepare(
			`SELECT p.id, p.name, p.color, p.icon, p.owner_id, p.created_at, p.updated_at
			 FROM ep_task_plans p
			 JOIN ep_task_plan_members m ON m.plan_id = p.id AND m.user_id = ?
			 ORDER BY p.created_at ASC LIMIT ${MAX_PLANS_PER_USER}`,
		)
		.bind(userId)
		.all<PlanRow>();
	const plans = planRows ?? [];
	if (plans.length === 0) return [];
	const memberPlans = `SELECT plan_id FROM ep_task_plan_members WHERE user_id = ?`;

	const { results: memberRows } = await db
		.prepare(
			`SELECT m.plan_id, m.user_id, m.role, u.name, u.email
			 FROM ep_task_plan_members m LEFT JOIN users u ON u.id = m.user_id
			 WHERE m.plan_id IN (${memberPlans}) LIMIT 2000`,
		)
		.bind(userId)
		.all<{ plan_id: string; user_id: string; role: string; name: string | null; email: string | null }>();
	const { results: bucketRows } = await db
		.prepare(
			`SELECT id, plan_id, name, position FROM ep_task_buckets
			 WHERE plan_id IN (${memberPlans}) ORDER BY position ASC, created_at ASC LIMIT 2000`,
		)
		.bind(userId)
		.all<{ id: string; plan_id: string; name: string; position: number }>();
	const { results: labelRows } = await db
		.prepare(
			`SELECT id, plan_id, name, color FROM ep_task_labels
			 WHERE plan_id IN (${memberPlans}) ORDER BY created_at ASC LIMIT 2000`,
		)
		.bind(userId)
		.all<{ id: string; plan_id: string; name: string; color: string }>();

	return plans.map((plan) => ({
		id: plan.id,
		name: plan.name,
		color: (isPlanColor(plan.color) ? plan.color : "blue") as PlanColor,
		icon: (isPlanIcon(plan.icon) ? plan.icon : "board") as PlanIcon,
		ownerId: plan.owner_id,
		members: (memberRows ?? [])
			.filter((row) => row.plan_id === plan.id)
			.map((row) => ({
				id: row.user_id,
				name: row.name ?? "",
				email: row.email ?? "",
				role: row.role === "owner" ? ("owner" as const) : ("member" as const),
			})),
		buckets: (bucketRows ?? [])
			.filter((row) => row.plan_id === plan.id)
			.map((row) => ({ id: row.id, planId: row.plan_id, name: row.name, position: Number(row.position) })),
		labels: (labelRows ?? [])
			.filter((row) => row.plan_id === plan.id)
			.map((row) => ({
				id: row.id,
				planId: row.plan_id,
				name: row.name,
				color: (isPlanColor(row.color) ? row.color : "blue") as PlanColor,
			})),
		createdAt: Number(plan.created_at),
		updatedAt: Number(plan.updated_at),
	}));
}

/** Validates bucket + labels against a plan; returns an error response or the resolved bucket id. */
async function resolveBucketAndLabels(
	db: D1Database,
	planId: string,
	bucketId: string | null | undefined,
	labelIds: string[] | undefined,
): Promise<{ bucketId: string | null } | { error: NextResponse }> {
	let resolvedBucketId: string | null = bucketId ?? null;
	if (resolvedBucketId) {
		const bucket = await db
			.prepare(`SELECT id FROM ep_task_buckets WHERE id = ? AND plan_id = ? LIMIT 1`)
			.bind(resolvedBucketId, planId)
			.first<{ id: string }>();
		if (!bucket) return { error: NextResponse.json({ error: "Bucket not found" }, { status: 400 }) };
	} else {
		const first = await db
			.prepare(`SELECT id FROM ep_task_buckets WHERE plan_id = ? ORDER BY position ASC, created_at ASC LIMIT 1`)
			.bind(planId)
			.first<{ id: string }>();
		resolvedBucketId = first?.id ?? null;
	}
	if (labelIds && labelIds.length > 0) {
		const { results } = await db
			.prepare(`SELECT id FROM ep_task_labels WHERE plan_id = ? LIMIT ${MAX_LABELS_PER_PLAN + 1}`)
			.bind(planId)
			.all<{ id: string }>();
		const known = new Set((results ?? []).map((row) => row.id));
		if (labelIds.some((labelId) => !known.has(labelId))) {
			return { error: NextResponse.json({ error: "Label not found" }, { status: 400 }) };
		}
	}
	return { bucketId: resolvedBucketId };
}

async function nextBucketPosition(db: D1Database, planId: string, bucketId: string | null): Promise<number> {
	// Two shapes instead of a nullable parameter: Postgres cannot infer the
	// type of a bare `? IS NULL` bind.
	const row = bucketId
		? await db
				.prepare(
					`SELECT MAX(position) AS max_position FROM ep_task_planner WHERE plan_id = ? AND bucket_id = ?`,
				)
				.bind(planId, bucketId)
				.first<{ max_position: number | null }>()
		: await db
				.prepare(
					`SELECT MAX(position) AS max_position FROM ep_task_planner WHERE plan_id = ? AND bucket_id IS NULL`,
				)
				.bind(planId)
				.first<{ max_position: number | null }>();
	return Number(row?.max_position ?? -1000) + 1000;
}

async function setMyDay(db: D1Database, userId: string, taskId: string, day: string | null): Promise<void> {
	if (day === null) {
		await db.prepare(`DELETE FROM ep_task_my_day WHERE user_id = ? AND task_id = ?`).bind(userId, taskId).run();
		return;
	}
	const existing = await db
		.prepare(`SELECT task_id FROM ep_task_my_day WHERE user_id = ? AND task_id = ? LIMIT 1`)
		.bind(userId, taskId)
		.first<{ task_id: string }>();
	if (existing) {
		await db
			.prepare(`UPDATE ep_task_my_day SET day = ? WHERE user_id = ? AND task_id = ?`)
			.bind(day, userId, taskId)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_task_my_day (user_id, task_id, day, created_at) VALUES (?, ?, ?, ?)`)
			.bind(userId, taskId, day, Date.now())
			.run();
	}
}

async function readBody(request: Request): Promise<unknown | null> {
	try {
		return await readJsonBody(request, 64 * 1024);
	} catch {
		return null;
	}
}

export async function GET(request: Request) {
	const auth = await requireTasksUser(request);
	if (auth.error) return auth.error;
	const { env } = auth;
	const user = auth.user!;
	await ensureTaskTables(env.DB);
	// Mine, tasks assigned to me, and tasks of plans I belong to.
	const { results } = await env.DB
		.prepare(
			`${TASK_SELECT}
			 WHERE t.user_id = ? OR t.assignee_id = ?
			    OR p.plan_id IN (SELECT plan_id FROM ep_task_plan_members WHERE user_id = ?)
			 ORDER BY t.completed ASC, t.due_date ASC, t.updated_at DESC
			 LIMIT 1000`,
		)
		.bind(user.id, user.id, user.id, user.id)
		.all<TaskRow>();

	const tasks = (results ?? []).map(serializeTask);
	const plans = await loadPlans(env.DB, user.id);

	const { results: listRows } = await env.DB
		.prepare(`SELECT name FROM ep_task_lists WHERE user_id = ? ORDER BY created_at ASC LIMIT 100`)
		.bind(user.id)
		.all<{ name: string }>();
	const lists = [DEFAULT_LIST];
	for (const name of [...(listRows ?? []).map((r) => r.name), ...tasks.filter((t) => t.ownerId === user.id && !t.planId).map((t) => t.listName)]) {
		if (name && !lists.includes(name)) lists.push(name);
	}

	return NextResponse.json({ tasks, lists, plans, meId: user.id }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const auth = await requireTasksUser(request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { env } = auth;
	const user = auth.user!;
	await ensureTaskTables(env.DB);

	const rawBody = await readBody(request);
	if (rawBody === null) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });

	const listParsed = createListSchema.safeParse(rawBody);
	if (listParsed.success) {
		const name = listParsed.data.createList;
		const existing = await env.DB
			.prepare(`SELECT id FROM ep_task_lists WHERE user_id = ? AND name = ? LIMIT 1`)
			.bind(user.id, name)
			.first<{ id: string }>();
		if (!existing) {
			const countRow = await env.DB
				.prepare(`SELECT COUNT(*) AS total FROM ep_task_lists WHERE user_id = ?`)
				.bind(user.id)
				.first<{ total: number }>();
			if (Number(countRow?.total ?? 0) >= MAX_LISTS_PER_USER) {
				return NextResponse.json({ error: "Too many task lists" }, { status: 409 });
			}
			await env.DB
				.prepare(`INSERT INTO ep_task_lists (id, user_id, name, created_at) VALUES (?, ?, ?, ?)`)
				.bind(newId("lst"), user.id, name, Date.now())
				.run();
		}
		return NextResponse.json({ list: { name } }, { status: existing ? 200 : 201 });
	}

	const planParsed = createPlanSchema.safeParse(rawBody);
	if (planParsed.success) {
		const input = planParsed.data.createPlan;
		const countRow = await env.DB
			.prepare(`SELECT COUNT(*) AS total FROM ep_task_plans WHERE owner_id = ?`)
			.bind(user.id)
			.first<{ total: number }>();
		if (Number(countRow?.total ?? 0) >= MAX_PLANS_PER_USER) {
			return NextResponse.json({ error: "Too many plans" }, { status: 409 });
		}
		const memberIds = [...new Set((input.memberIds ?? []).filter((id) => id !== user.id))];
		for (const memberId of memberIds) {
			if (!(await findAssignee(env.DB, memberId))) {
				return NextResponse.json({ error: "Plan member not found" }, { status: 400 });
			}
		}
		const planId = newId("pln");
		const now = Date.now();
		await env.DB
			.prepare(
				`INSERT INTO ep_task_plans (id, name, color, icon, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(planId, input.name, input.color ?? "blue", input.icon ?? "board", user.id, now, now)
			.run();
		await env.DB
			.prepare(`INSERT INTO ep_task_plan_members (plan_id, user_id, role, added_at) VALUES (?, ?, 'owner', ?)`)
			.bind(planId, user.id, now)
			.run();
		for (const memberId of memberIds) {
			await env.DB
				.prepare(`INSERT INTO ep_task_plan_members (plan_id, user_id, role, added_at) VALUES (?, ?, 'member', ?)`)
				.bind(planId, memberId, now)
				.run();
		}
		const bucketNames = input.bucketNames?.length ? input.bucketNames : DEFAULT_BUCKET_NAMES;
		for (const [index, name] of bucketNames.entries()) {
			await env.DB
				.prepare(`INSERT INTO ep_task_buckets (id, plan_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)`)
				.bind(newId("bkt"), planId, name, index * 1000, now)
				.run();
		}
		const plans = await loadPlans(env.DB, user.id);
		return NextResponse.json({ plan: plans.find((plan) => plan.id === planId) ?? null }, { status: 201 });
	}

	const fromTemplateParsed = createPlanFromTemplateSchema.safeParse(rawBody);
	if (fromTemplateParsed.success) {
		const input = fromTemplateParsed.data.createPlanFromTemplate;
		// Built-in plan template, or the caller's own / workspace-shared custom
		// template (kind "task"); anything else is refused, never silently blank.
		const locale = await getRequestLocale();
		const builtin = TASK_TEMPLATES.find((tpl) => tpl.id === input.templateId);
		let content: PlanTemplateContent | null = null;
		let templateName = "";
		if (builtin) {
			const tpl = localizeTaskTemplate(builtin, locale);
			content = tpl.content;
			templateName = tpl.name;
		} else {
			let row: { name: string; content: string } | null = null;
			try {
				row = await env.DB
					.prepare(
						`SELECT name, content FROM ep_workspace_templates
						 WHERE id = ? AND kind = 'task' AND (owner_id = ? OR is_shared = 1) LIMIT 1`,
					)
					.bind(input.templateId, user.id)
					.first<{ name: string; content: string }>();
			} catch {
				row = null;
			}
			content = row ? parsePlanTemplateContent(row.content) : null;
			templateName = row?.name ?? "";
		}
		if (!content) {
			return NextResponse.json({ error: "Template not found" }, { status: 404 });
		}
		const planCountRow = await env.DB
			.prepare(`SELECT COUNT(*) AS total FROM ep_task_plans WHERE owner_id = ?`)
			.bind(user.id)
			.first<{ total: number }>();
		if (Number(planCountRow?.total ?? 0) >= MAX_PLANS_PER_USER) {
			return NextResponse.json({ error: "Too many plans" }, { status: 409 });
		}
		const templateTaskCount = content.buckets.reduce((sum, bucket) => sum + bucket.tasks.length, 0);
		const taskCountRow = await env.DB
			.prepare(`SELECT COUNT(*) AS total FROM ep_tasks WHERE user_id = ?`)
			.bind(user.id)
			.first<{ total: number }>();
		if (Number(taskCountRow?.total ?? 0) + templateTaskCount > MAX_TASKS_PER_USER) {
			return NextResponse.json({ error: "Too many tasks" }, { status: 409 });
		}
		const planId = newId("pln");
		const now = Date.now();
		const planName = (input.name?.trim() || content.name || templateName || "Plan").slice(0, 120);
		await env.DB
			.prepare(
				`INSERT INTO ep_task_plans (id, name, color, icon, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(planId, planName, content.color, content.icon, user.id, now, now)
			.run();
		await env.DB
			.prepare(`INSERT INTO ep_task_plan_members (plan_id, user_id, role, added_at) VALUES (?, ?, 'owner', ?)`)
			.bind(planId, user.id, now)
			.run();
		const labelIdByName = new Map<string, string>();
		for (const label of content.labels) {
			const labelId = newId("lbl");
			labelIdByName.set(label.name, labelId);
			await env.DB
				.prepare(`INSERT INTO ep_task_labels (id, plan_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)`)
				.bind(labelId, planId, label.name, label.color, now)
				.run();
		}
		for (const [bucketIndex, bucket] of content.buckets.entries()) {
			const bucketId = newId("bkt");
			await env.DB
				.prepare(`INSERT INTO ep_task_buckets (id, plan_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)`)
				.bind(bucketId, planId, bucket.name, bucketIndex * 1000, now)
				.run();
			for (const [taskIndex, task] of bucket.tasks.entries()) {
				const taskId = newId("tsk");
				const subtasks = (task.subtasks ?? []).map((title, subIndex) => ({
					id: `${taskId}-${subIndex}`,
					title,
					done: false,
				}));
				await env.DB
					.prepare(
						`INSERT INTO ep_tasks (id, user_id, list_name, title, notes, due_date, completed, starred, subtasks, source_url, assignee_id, created_at, updated_at)
						 VALUES (?, ?, ?, ?, ?, NULL, 0, 0, ?, NULL, NULL, ?, ?)`,
					)
					.bind(taskId, user.id, DEFAULT_LIST, task.title, task.notes ?? "", JSON.stringify(subtasks), now, now)
					.run();
				await upsertPlannerRow(env.DB, taskId, {
					planId,
					bucketId,
					priority: task.priority ?? "normal",
					labelIds: (task.labels ?? []).flatMap((name) => {
						const labelId = labelIdByName.get(name);
						return labelId ? [labelId] : [];
					}),
					position: taskIndex * 1000,
				});
			}
		}
		const plans = await loadPlans(env.DB, user.id);
		return NextResponse.json(
			{ plan: plans.find((plan) => plan.id === planId) ?? null, taskCount: templateTaskCount },
			{ status: 201 },
		);
	}

	const bucketParsed = createBucketSchema.safeParse(rawBody);
	if (bucketParsed.success) {
		const { planId, name } = bucketParsed.data.createBucket;
		if (!(await loadPlanForMember(env.DB, planId, user.id))) {
			return NextResponse.json({ error: "Plan not found" }, { status: 404 });
		}
		const countRow = await env.DB
			.prepare(`SELECT COUNT(*) AS total, MAX(position) AS max_position FROM ep_task_buckets WHERE plan_id = ?`)
			.bind(planId)
			.first<{ total: number; max_position: number | null }>();
		if (Number(countRow?.total ?? 0) >= MAX_BUCKETS_PER_PLAN) {
			return NextResponse.json({ error: "Too many buckets" }, { status: 409 });
		}
		const bucket = {
			id: newId("bkt"),
			planId,
			name,
			position: Number(countRow?.max_position ?? -1000) + 1000,
		};
		await env.DB
			.prepare(`INSERT INTO ep_task_buckets (id, plan_id, name, position, created_at) VALUES (?, ?, ?, ?, ?)`)
			.bind(bucket.id, planId, name, bucket.position, Date.now())
			.run();
		return NextResponse.json({ bucket }, { status: 201 });
	}

	const labelParsed = createLabelSchema.safeParse(rawBody);
	if (labelParsed.success) {
		const { planId, name, color } = labelParsed.data.createLabel;
		if (!(await loadPlanForMember(env.DB, planId, user.id))) {
			return NextResponse.json({ error: "Plan not found" }, { status: 404 });
		}
		const countRow = await env.DB
			.prepare(`SELECT COUNT(*) AS total FROM ep_task_labels WHERE plan_id = ?`)
			.bind(planId)
			.first<{ total: number }>();
		if (Number(countRow?.total ?? 0) >= MAX_LABELS_PER_PLAN) {
			return NextResponse.json({ error: "Too many labels" }, { status: 409 });
		}
		const label = { id: newId("lbl"), planId, name, color: color ?? "blue" };
		await env.DB
			.prepare(`INSERT INTO ep_task_labels (id, plan_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)`)
			.bind(label.id, planId, name, label.color, Date.now())
			.run();
		return NextResponse.json({ label }, { status: 201 });
	}

	const fromMailParsed = fromMailSchema.safeParse(rawBody);
	if (fromMailParsed.success) {
		const { messageId } = fromMailParsed.data.fromMail;
		const found = await getMessageWithAccess(getDb(env), user, messageId).catch(() => null);
		if (!found || isOthersDraft(found.message, user.id)) {
			return NextResponse.json({ error: "Message not found" }, { status: 404 });
		}
		const result = await createTaskFromMail(env.DB, user.id, {
			id: found.message.id,
			subject: found.message.subject,
			threadId: found.message.threadId,
			fromAddr: found.message.fromAddr,
		});
		return NextResponse.json(result, { status: result.created ? 201 : 200 });
	}

	const parsed = createTaskSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid task payload" }, { status: 400 });
	}

	const taskCountRow = await env.DB
		.prepare(`SELECT COUNT(*) AS total FROM ep_tasks WHERE user_id = ?`)
		.bind(user.id)
		.first<{ total: number }>();
	if (Number(taskCountRow?.total ?? 0) >= MAX_TASKS_PER_USER) {
		return NextResponse.json({ error: "Too many tasks" }, { status: 409 });
	}

	let planId: string | null = null;
	let bucketId: string | null = null;
	let memberIds: string[] = [];
	if (parsed.data.planId) {
		const loaded = await loadPlanForMember(env.DB, parsed.data.planId, user.id);
		if (!loaded) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
		planId = parsed.data.planId;
		memberIds = loaded.memberIds;
		const resolved = await resolveBucketAndLabels(env.DB, planId, parsed.data.bucketId, parsed.data.labelIds);
		if ("error" in resolved) return resolved.error;
		bucketId = resolved.bucketId;
	} else if (parsed.data.labelIds?.length) {
		return NextResponse.json({ error: "Labels need a plan" }, { status: 400 });
	}

	let assignee: { id: string; name: string; email: string } | null = null;
	if (parsed.data.assigneeId) {
		assignee = await findAssignee(env.DB, parsed.data.assigneeId);
		if (!assignee) return NextResponse.json({ error: "Assignee not found" }, { status: 400 });
		if (planId && !memberIds.includes(assignee.id)) {
			return NextResponse.json({ error: "Assignee is not a plan member" }, { status: 400 });
		}
	}
	const id = newId("tsk");
	const now = Date.now();
	const listName = parsed.data.listName ?? DEFAULT_LIST;
	const subtasks = parsed.data.subtasks ?? [];
	await env.DB
		.prepare(
			`INSERT INTO ep_tasks (id, user_id, list_name, title, notes, due_date, completed, starred, subtasks, source_url, assignee_id, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			id,
			user.id,
			listName,
			parsed.data.title,
			parsed.data.notes ?? "",
			parsed.data.dueDate ?? null,
			parsed.data.starred ? 1 : 0,
			JSON.stringify(subtasks),
			parsed.data.sourceUrl ?? null,
			assignee?.id ?? null,
			now,
			now,
		)
		.run();
	const priority = parsed.data.priority ?? "normal";
	const labelIds = parsed.data.labelIds ?? [];
	const position = planId ? await nextBucketPosition(env.DB, planId, bucketId) : 0;
	await upsertPlannerRow(env.DB, id, { planId, bucketId, priority, labelIds, position });
	if (parsed.data.myDayDate) await setMyDay(env.DB, user.id, id, parsed.data.myDayDate);
	if (assignee && shouldNotifyAssignee(null, assignee.id, user.id)) {
		await notifyAssignee(env, assignee.id, user.name?.trim() || user.email, parsed.data.title);
	}

	return NextResponse.json(
		{
			task: {
				id,
				listName,
				title: parsed.data.title,
				notes: parsed.data.notes ?? "",
				dueDate: parsed.data.dueDate ?? null,
				completed: false,
				starred: Boolean(parsed.data.starred),
				subtasks,
				sourceUrl: parsed.data.sourceUrl ?? null,
				ownerId: user.id,
				owner: { id: user.id, name: user.name ?? "", email: user.email },
				assigneeId: assignee?.id ?? null,
				assignee,
				planId,
				bucketId,
				priority,
				labelIds,
				position,
				myDayDate: parsed.data.myDayDate ?? null,
				mailThreadKey: null,
				createdAt: now,
				updatedAt: now,
			},
		},
		{ status: 201 },
	);
}

export async function PUT(request: Request) {
	const auth = await requireTasksUser(request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { env } = auth;
	const user = auth.user!;
	await ensureTaskTables(env.DB);

	const rawBody = await readBody(request);
	if (rawBody === null) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });

	const planParsed = updatePlanSchema.safeParse(rawBody);
	if (planParsed.success) {
		const input = planParsed.data.updatePlan;
		const loaded = await loadPlanForMember(env.DB, input.id, user.id);
		if (!loaded) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
		if (!canManagePlan({ ownerId: loaded.plan.owner_id }, user.id)) {
			return NextResponse.json({ error: "Only the plan owner can change the plan" }, { status: 403 });
		}
		if (input.memberIds) {
			const memberIds = [...new Set(input.memberIds.filter((id) => id !== loaded.plan.owner_id))];
			for (const memberId of memberIds) {
				if (!(await findAssignee(env.DB, memberId))) {
					return NextResponse.json({ error: "Plan member not found" }, { status: 400 });
				}
			}
			// Members who leave lose their assignments in this plan too, so a
			// removed member cannot keep seeing plan tasks as their assignee.
			const removedIds = loaded.memberIds.filter(
				(id) => id !== loaded.plan.owner_id && !memberIds.includes(id),
			);
			for (const removedId of removedIds) {
				await env.DB
					.prepare(
						`UPDATE ep_tasks SET assignee_id = NULL WHERE assignee_id = ?
						 AND id IN (SELECT task_id FROM ep_task_planner WHERE plan_id = ?)`,
					)
					.bind(removedId, input.id)
					.run();
			}
			await env.DB
				.prepare(`DELETE FROM ep_task_plan_members WHERE plan_id = ? AND role <> 'owner'`)
				.bind(input.id)
				.run();
			for (const memberId of memberIds) {
				await env.DB
					.prepare(`INSERT INTO ep_task_plan_members (plan_id, user_id, role, added_at) VALUES (?, ?, 'member', ?)`)
					.bind(input.id, memberId, Date.now())
					.run();
			}
		}
		await env.DB
			.prepare(`UPDATE ep_task_plans SET name = ?, color = ?, icon = ?, updated_at = ? WHERE id = ?`)
			.bind(
				input.name ?? loaded.plan.name,
				input.color ?? loaded.plan.color,
				input.icon ?? loaded.plan.icon,
				Date.now(),
				input.id,
			)
			.run();
		const plans = await loadPlans(env.DB, user.id);
		return NextResponse.json({ plan: plans.find((plan) => plan.id === input.id) ?? null });
	}

	const bucketParsed = updateBucketSchema.safeParse(rawBody);
	if (bucketParsed.success) {
		const { id, name } = bucketParsed.data.updateBucket;
		const bucket = await env.DB
			.prepare(`SELECT id, plan_id FROM ep_task_buckets WHERE id = ? LIMIT 1`)
			.bind(id)
			.first<{ id: string; plan_id: string }>();
		if (!bucket || !(await loadPlanForMember(env.DB, bucket.plan_id, user.id))) {
			return NextResponse.json({ error: "Bucket not found" }, { status: 404 });
		}
		await env.DB.prepare(`UPDATE ep_task_buckets SET name = ? WHERE id = ?`).bind(name, id).run();
		return NextResponse.json({ ok: true });
	}

	const labelParsed = updateLabelSchema.safeParse(rawBody);
	if (labelParsed.success) {
		const input = labelParsed.data.updateLabel;
		const label = await env.DB
			.prepare(`SELECT id, plan_id, name, color FROM ep_task_labels WHERE id = ? LIMIT 1`)
			.bind(input.id)
			.first<{ id: string; plan_id: string; name: string; color: string }>();
		if (!label || !(await loadPlanForMember(env.DB, label.plan_id, user.id))) {
			return NextResponse.json({ error: "Label not found" }, { status: 404 });
		}
		await env.DB
			.prepare(`UPDATE ep_task_labels SET name = ?, color = ? WHERE id = ?`)
			.bind(input.name ?? label.name, input.color ?? label.color, input.id)
			.run();
		return NextResponse.json({ ok: true });
	}

	const parsed = updateTaskSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid task update" }, { status: 400 });
	}

	const existing = await env.DB
		.prepare(`${TASK_SELECT} WHERE t.id = ? LIMIT 1`)
		.bind(user.id, parsed.data.id)
		.first<TaskRow>();
	if (!existing) {
		return NextResponse.json({ error: "Task not found" }, { status: 404 });
	}
	const currentMemberIds = existing.plan_id ? ((await planMemberIds(env.DB, existing.plan_id)) ?? []) : [];
	const access = { ownerId: existing.user_id, assigneeId: existing.assignee_id, planId: existing.plan_id };
	if (!canEditPlannerTask(access, user.id, currentMemberIds)) {
		// Outsiders get the same answer as for a missing task.
		return NextResponse.json({ error: "Task not found" }, { status: 404 });
	}

	// Resolve the target plan (unchanged, detached, or moved into another plan).
	let planId = existing.plan_id ?? null;
	let bucketId = existing.bucket_id ?? null;
	let memberIds = currentMemberIds;
	if (parsed.data.planId !== undefined && parsed.data.planId !== existing.plan_id) {
		if (parsed.data.planId === null) {
			planId = null;
			bucketId = null;
			memberIds = [];
		} else {
			const loaded = await loadPlanForMember(env.DB, parsed.data.planId, user.id);
			if (!loaded) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
			planId = parsed.data.planId;
			memberIds = loaded.memberIds;
			bucketId = null;
		}
	}
	const labelIds = parsed.data.labelIds ?? parseLabelIds(existing.label_ids);
	if (planId) {
		const resolved = await resolveBucketAndLabels(
			env.DB,
			planId,
			parsed.data.bucketId !== undefined ? parsed.data.bucketId : bucketId,
			// Labels from another plan do not travel with the card.
			parsed.data.labelIds ?? (planId === existing.plan_id ? labelIds : []),
		);
		if ("error" in resolved) return resolved.error;
		bucketId = resolved.bucketId;
	} else if (parsed.data.labelIds?.length) {
		return NextResponse.json({ error: "Labels need a plan" }, { status: 400 });
	}
	const nextLabelIds = planId ? (parsed.data.labelIds ?? (planId === existing.plan_id ? labelIds : [])) : [];

	let assigneeId = existing.assignee_id ?? null;
	if (parsed.data.assigneeId !== undefined) {
		if (parsed.data.assigneeId === null) {
			assigneeId = null;
		} else {
			const assignee = await findAssignee(env.DB, parsed.data.assigneeId);
			if (!assignee) return NextResponse.json({ error: "Assignee not found" }, { status: 400 });
			if (planId && !memberIds.includes(assignee.id)) {
				return NextResponse.json({ error: "Assignee is not a plan member" }, { status: 400 });
			}
			assigneeId = assignee.id;
		}
	}
	const now = Date.now();
	await env.DB
		.prepare(
			`UPDATE ep_tasks
			 SET title = ?, notes = ?, list_name = ?, due_date = ?, completed = ?, starred = ?, subtasks = ?, assignee_id = ?, updated_at = ?
			 WHERE id = ?`,
		)
		.bind(
			parsed.data.title ?? existing.title,
			parsed.data.notes !== undefined ? parsed.data.notes : existing.notes,
			parsed.data.listName ?? existing.list_name,
			parsed.data.dueDate !== undefined ? parsed.data.dueDate : existing.due_date,
			parsed.data.completed !== undefined ? (parsed.data.completed ? 1 : 0) : existing.completed,
			parsed.data.starred !== undefined ? (parsed.data.starred ? 1 : 0) : (existing.starred ?? 0),
			parsed.data.subtasks !== undefined ? JSON.stringify(parsed.data.subtasks) : existing.subtasks,
			assigneeId,
			now,
			parsed.data.id,
		)
		.run();

	const priority = parsed.data.priority ?? (isTaskPriority(existing.priority) ? existing.priority : "normal");
	let position = parsed.data.position ?? Number(existing.position ?? 0);
	if (planId && bucketId !== existing.bucket_id && parsed.data.position === undefined && !parsed.data.boardOrder) {
		position = await nextBucketPosition(env.DB, planId, bucketId);
	}
	await upsertPlannerRow(env.DB, parsed.data.id, { planId, bucketId, priority, labelIds: nextLabelIds, position });

	// Board move: renumber the whole target bucket in the order the client saw.
	if (parsed.data.boardOrder && planId) {
		const order = [...new Set(parsed.data.boardOrder)];
		if (!order.includes(parsed.data.id)) order.push(parsed.data.id);
		const { results } = await env.DB
			.prepare(`SELECT task_id, bucket_id FROM ep_task_planner WHERE plan_id = ? LIMIT 2000`)
			.bind(planId)
			.all<{ task_id: string; bucket_id: string | null }>();
		const bucketByTask = new Map((results ?? []).map((row) => [row.task_id, row.bucket_id]));
		for (const [index, taskId] of order.entries()) {
			// Only the moved card may change bucket; boardOrder renumbers the
			// target bucket, it must not drag cards in from other buckets.
			if (taskId !== parsed.data.id && bucketByTask.get(taskId) !== bucketId) continue;
			await env.DB
				.prepare(`UPDATE ep_task_planner SET bucket_id = ?, position = ?, updated_at = ? WHERE task_id = ?`)
				.bind(bucketId, index * 1000, now, taskId)
				.run();
		}
	}

	if (parsed.data.myDayDate !== undefined) {
		await setMyDay(env.DB, user.id, parsed.data.id, parsed.data.myDayDate);
	}
	if (shouldNotifyAssignee(existing.assignee_id ?? null, assigneeId, user.id)) {
		await notifyAssignee(env, assigneeId!, user.name?.trim() || user.email, parsed.data.title ?? existing.title);
	}
	// The owner hears when their assignee finishes the task.
	if (parsed.data.completed === true && !existing.completed && existing.user_id !== user.id) {
		await sendPushContent(env, [existing.user_id], {
			title: parsed.data.title ?? existing.title,
			body: `${user.name?.trim() || user.email} completed this task`,
			tag: "task-completed",
			url: "/tasks",
		}).catch(() => undefined);
	}
	// Finishing a flagged-mail task takes the flag off the mail thread again.
	if (parsed.data.completed === true && !existing.completed && existing.mail_thread_key) {
		await unstarMailForCompletedTask(env.DB, parsed.data.id).catch(() => undefined);
	}

	return NextResponse.json({ ok: true, updatedAt: now });
}

export async function DELETE(request: Request) {
	const auth = await requireTasksUser(request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { env } = auth;
	const user = auth.user!;
	await ensureTaskTables(env.DB);
	const params = new URL(request.url).searchParams;

	const planId = params.get("plan")?.trim();
	if (planId) {
		const loaded = await loadPlanForMember(env.DB, planId, user.id);
		if (!loaded) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
		if (!canManagePlan({ ownerId: loaded.plan.owner_id }, user.id)) {
			return NextResponse.json({ error: "Only the plan owner can delete the plan" }, { status: 403 });
		}
		// Tasks survive as personal tasks of their owners; only the plan goes.
		await env.DB
			.prepare(`UPDATE ep_task_planner SET plan_id = NULL, bucket_id = NULL, label_ids = '[]' WHERE plan_id = ?`)
			.bind(planId)
			.run();
		await env.DB.prepare(`DELETE FROM ep_task_buckets WHERE plan_id = ?`).bind(planId).run();
		await env.DB.prepare(`DELETE FROM ep_task_labels WHERE plan_id = ?`).bind(planId).run();
		await env.DB.prepare(`DELETE FROM ep_task_plan_members WHERE plan_id = ?`).bind(planId).run();
		await env.DB.prepare(`DELETE FROM ep_task_plans WHERE id = ?`).bind(planId).run();
		return NextResponse.json({ ok: true });
	}

	const bucketId = params.get("bucket")?.trim();
	if (bucketId) {
		const bucket = await env.DB
			.prepare(`SELECT id, plan_id FROM ep_task_buckets WHERE id = ? LIMIT 1`)
			.bind(bucketId)
			.first<{ id: string; plan_id: string }>();
		if (!bucket || !(await loadPlanForMember(env.DB, bucket.plan_id, user.id))) {
			return NextResponse.json({ error: "Bucket not found" }, { status: 404 });
		}
		const fallback = await env.DB
			.prepare(
				`SELECT id FROM ep_task_buckets WHERE plan_id = ? AND id <> ? ORDER BY position ASC, created_at ASC LIMIT 1`,
			)
			.bind(bucket.plan_id, bucketId)
			.first<{ id: string }>();
		await env.DB
			.prepare(`UPDATE ep_task_planner SET bucket_id = ? WHERE plan_id = ? AND bucket_id = ?`)
			.bind(fallback?.id ?? null, bucket.plan_id, bucketId)
			.run();
		await env.DB.prepare(`DELETE FROM ep_task_buckets WHERE id = ?`).bind(bucketId).run();
		return NextResponse.json({ ok: true });
	}

	const labelId = params.get("label")?.trim();
	if (labelId) {
		const label = await env.DB
			.prepare(`SELECT id, plan_id FROM ep_task_labels WHERE id = ? LIMIT 1`)
			.bind(labelId)
			.first<{ id: string; plan_id: string }>();
		if (!label || !(await loadPlanForMember(env.DB, label.plan_id, user.id))) {
			return NextResponse.json({ error: "Label not found" }, { status: 404 });
		}
		const { results } = await env.DB
			.prepare(`SELECT task_id, label_ids FROM ep_task_planner WHERE plan_id = ? LIMIT 2000`)
			.bind(label.plan_id)
			.all<{ task_id: string; label_ids: string | null }>();
		for (const row of results ?? []) {
			const ids = parseLabelIds(row.label_ids);
			if (!ids.includes(labelId)) continue;
			await env.DB
				.prepare(`UPDATE ep_task_planner SET label_ids = ? WHERE task_id = ?`)
				.bind(JSON.stringify(ids.filter((id) => id !== labelId)), row.task_id)
				.run();
		}
		await env.DB.prepare(`DELETE FROM ep_task_labels WHERE id = ?`).bind(labelId).run();
		return NextResponse.json({ ok: true });
	}

	// ?list=Name removes an (empty) list; tasks in it are never deleted, so a
	// list that still has tasks is refused instead of silently reappearing.
	const listName = params.get("list")?.trim();
	if (listName) {
		if (listName === DEFAULT_LIST) {
			return NextResponse.json({ error: "The default list cannot be deleted" }, { status: 400 });
		}
		const remaining = await env.DB
			.prepare(`SELECT id FROM ep_tasks WHERE user_id = ? AND list_name = ? LIMIT 1`)
			.bind(user.id, listName)
			.first<{ id: string }>();
		if (remaining) {
			return NextResponse.json({ error: "List still has tasks" }, { status: 409 });
		}
		await env.DB.prepare(`DELETE FROM ep_task_lists WHERE user_id = ? AND name = ?`).bind(user.id, listName).run();
		return NextResponse.json({ ok: true });
	}

	const id = params.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	const existing = await env.DB
		.prepare(`${TASK_SELECT} WHERE t.id = ? LIMIT 1`)
		.bind(user.id, id)
		.first<TaskRow>();
	if (!existing) return NextResponse.json({ ok: true });
	const memberIds = existing.plan_id ? ((await planMemberIds(env.DB, existing.plan_id)) ?? []) : [];
	if (
		!canDeletePlannerTask(
			{ ownerId: existing.user_id, assigneeId: existing.assignee_id, planId: existing.plan_id },
			user.id,
			memberIds,
		)
	) {
		return NextResponse.json({ error: "Task not found" }, { status: 404 });
	}
	await env.DB.prepare(`DELETE FROM ep_task_planner WHERE task_id = ?`).bind(id).run();
	await env.DB.prepare(`DELETE FROM ep_task_my_day WHERE task_id = ?`).bind(id).run();
	await env.DB.prepare(`DELETE FROM ep_task_mail_links WHERE task_id = ?`).bind(id).run();
	await env.DB.prepare(`DELETE FROM ep_tasks WHERE id = ?`).bind(id).run();
	return NextResponse.json({ ok: true });
}
