"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
	Activity,
	Calendar04,
	CheckCircle2,
	Copy,
	RefreshCw,
	UserPlus,
	ChevronDown,
	ChevronRight,
	Columns2,
	Image as ImageIcon,
	ListChecks,
	Mail,
	Pencil,
	Plus,
	Search,
	Star,
	Tag,
	Trash2,
	Users,
	X,
} from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { openContextMenu, type ContextMenuItem } from "@/components/context-menu";
import { Select, Checkbox, DateField, confirmDestructive } from "@/design-system";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { WorkspaceImagePicker } from "@/components/workspace/workspace-image-picker";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { memberInitials, memberLabel, type WorkspaceMember } from "@/lib/workspace/member-utils";
import { taskMatchesAssignmentFilter, type TaskAssignmentFilter } from "@/lib/workspace/task-assignee-utils";
import {
	applyBoardMove,
	bucketCards,
	keyboardBoardMove,
	myDaySection,
	PLAN_COLORS,
	PLAN_ICONS,
	TASK_PRIORITIES,
	type MyDaySection,
	type PlanColor,
	type PlanIcon,
	type TaskPlan,
	type TaskPriority,
} from "@/lib/workspace/planner-utils";
import { PLAN_COLOR_VAR, PlanCharts, PlanGlyph } from "@/components/workspace/task-planner";
import { LocationRemindersPanel } from "../keep/location-panel";
import { SaveAsTemplateButton, TemplateGallery } from "@/components/workspace/template-gallery";
import { planTemplateContentFromPlan } from "@/lib/workspace/planner-utils";
import type { TranslationKey } from "@/lib/i18n/types";

/** Display names for the built-in plan templates (ids from TASK_TEMPLATES). */
const PLAN_TEMPLATE_KEYS: Record<string, { name: TranslationKey; description: TranslationKey }> = {
	"tpl-task-onboarding": { name: "tasks.template.onboarding.name", description: "tasks.template.onboarding.description" },
	"tpl-task-sprint": { name: "tasks.template.sprint.name", description: "tasks.template.sprint.description" },
	"tpl-task-office-move": { name: "tasks.template.officeMove.name", description: "tasks.template.officeMove.description" },
	"tpl-task-marketing": { name: "tasks.template.marketing.name", description: "tasks.template.marketing.description" },
	"tpl-task-weekly": { name: "tasks.template.weekly.name", description: "tasks.template.weekly.description" },
};

type Subtask = { id: string; title: string; done: boolean };

type TaskPerson = { id: string; name: string; email: string };

type WorkspaceTask = {
	id: string;
	listName: string;
	title: string;
	notes: string;
	dueDate: string | null;
	completed: boolean;
	starred: boolean;
	subtasks: Subtask[];
	sourceUrl: string | null;
	ownerId: string;
	owner: TaskPerson | null;
	assigneeId: string | null;
	assignee: TaskPerson | null;
	planId: string | null;
	bucketId: string | null;
	priority: TaskPriority;
	labelIds: string[];
	position: number;
	myDayDate: string | null;
	mailThreadKey: string | null;
};

const DEFAULT_LIST = "My Tasks";
type View = "all" | "starred" | "myday" | `list:${string}` | `plan:${string}`;
type AssignmentView = TaskAssignmentFilter;
type PlanTab = "board" | "charts";

const listView = (name: string): View => `list:${name}`;
const planView = (id: string): View => `plan:${id}`;
const viewListName = (view: View): string | null => (view.startsWith("list:") ? view.slice(5) : null);
const viewPlanId = (view: View): string | null => (view.startsWith("plan:") ? view.slice(5) : null);

function localDateString(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

type PlanDraft = { name: string; color: PlanColor; icon: PlanIcon; memberIds: string[] };

export default function TasksPage() {
	const { t, locale } = useLanguage();
	const [tasks, setTasks] = useState<WorkspaceTask[]>([]);
	const [lists, setLists] = useState<string[]>([DEFAULT_LIST]);
	const [plans, setPlans] = useState<TaskPlan[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [view, setView] = useState<View>("all");
	const [planTab, setPlanTab] = useState<PlanTab>("board");
	const [query, setQuery] = useState("");
	const [showCompleted, setShowCompleted] = useState(true);

	const [title, setTitle] = useState("");
	const [notes, setNotes] = useState("");
	const [taskImagePickerTarget, setTaskImagePickerTarget] = useState<"create" | "edit" | null>(null);
	const [dueDate, setDueDate] = useState("");
	const [newPriority, setNewPriority] = useState<TaskPriority>("normal");
	const [newListOpen, setNewListOpen] = useState(false);
	const [newListName, setNewListName] = useState("");
	const [assignment, setAssignment] = useState<AssignmentView>("all");
	const [members, setMembers] = useState<WorkspaceMember[]>([]);
	const [meId, setMeId] = useState("");
	const [newAssigneeId, setNewAssigneeId] = useState("");
	const [subtaskDrafts, setSubtaskDrafts] = useState<Record<string, string>>({});
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editDraft, setEditDraft] = useState({
		title: "",
		notes: "",
		dueDate: "",
		listName: DEFAULT_LIST,
		assigneeId: "",
		priority: "normal" as TaskPriority,
		planId: "",
		bucketId: "",
		labelIds: [] as string[],
	});

	const [planDraft, setPlanDraft] = useState<PlanDraft | null>(null);
	const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
	const [cardDrafts, setCardDrafts] = useState<Record<string, string>>({});
	const [newBucketName, setNewBucketName] = useState("");
	const [renamingBucketId, setRenamingBucketId] = useState<string | null>(null);
	const [bucketRenameDraft, setBucketRenameDraft] = useState("");
	const [newLabelName, setNewLabelName] = useState("");
	const [newLabelColor, setNewLabelColor] = useState<PlanColor>("blue");
	const [dragTaskId, setDragTaskId] = useState<string | null>(null);
	const [dropBucketId, setDropBucketId] = useState<string | null>(null);
	const [expandedCardId, setExpandedCardId] = useState<string | null>(null);
	const [showPlanTemplates, setShowPlanTemplates] = useState(false);
	const [creatingTemplateId, setCreatingTemplateId] = useState<string | null>(null);
	const [templateReloadKey, setTemplateReloadKey] = useState(0);

	const today = localDateString(new Date());
	const activePlanId = viewPlanId(view);
	const activePlan = plans.find((plan) => plan.id === activePlanId) ?? null;

	const listLabel = useCallback(
		(name: string) => (name === DEFAULT_LIST ? t("tasks.defaultList") : name),
		[t],
	);

	const reload = useCallback(async () => {
		setLoading(true);
		try {
			const res = await authFetch("/api/workspace/tasks");
			if (!res.ok) throw new Error("load failed");
			const data = (await res.json()) as {
				tasks?: WorkspaceTask[];
				lists?: string[];
				plans?: TaskPlan[];
				meId?: string;
			};
			setTasks(data.tasks ?? []);
			setPlans(data.plans ?? []);
			if (data.meId) setMeId(data.meId);
			setLists(data.lists?.length ? data.lists : [DEFAULT_LIST]);
			setError(null);
		} catch {
			setError(t("tasks.errorLoad"));
		} finally {
			setLoading(false);
		}
	}, [t]);

	useEffect(() => {
		void reload();
	}, [reload]);

	useEffect(() => {
		let active = true;
		authFetch("/api/workspace/members")
			.then(async (res) => (res.ok ? ((await res.json()) as { members?: WorkspaceMember[] }) : null))
			.then((data) => {
				if (active && data?.members) setMembers(data.members);
			})
			.catch(() => undefined);
		return () => {
			active = false;
		};
	}, []);

	/** Applies a patch locally first, then persists it; reloads on failure. */
	const patchTask = useCallback(
		async (task: WorkspaceTask, patch: Partial<WorkspaceTask> & { boardOrder?: string[] }) => {
			const { boardOrder: _boardOrder, ...localPatch } = patch;
			setTasks((prev) => prev.map((item) => (item.id === task.id ? { ...item, ...localPatch } : item)));
			try {
				const res = await authFetch("/api/workspace/tasks", {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ id: task.id, ...patch }),
				});
				if (!res.ok) throw new Error("save failed");
				setError(null);
			} catch {
				setError(t("tasks.errorSave"));
				await reload();
			}
		},
		[reload, t],
	);

	async function createTask(input: {
		title: string;
		notes?: string;
		listName?: string;
		dueDate?: string | null;
		starred?: boolean;
		assigneeId?: string | null;
		planId?: string | null;
		bucketId?: string | null;
		priority?: TaskPriority;
		myDayDate?: string | null;
		subtasks?: Subtask[];
		labelIds?: string[];
		sourceUrl?: string | null;
	}) {
		const res = await authFetch("/api/workspace/tasks", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(input),
		});
		if (!res.ok) throw new Error("save failed");
		const data = (await res.json()) as { task?: WorkspaceTask };
		if (data.task) setTasks((prev) => [data.task as WorkspaceTask, ...prev]);
		return data.task ?? null;
	}

	async function onCreate(e: React.FormEvent) {
		e.preventDefault();
		if (!title.trim()) return;
		try {
			await createTask({
				title: title.trim(),
				notes: notes.trim(),
				listName: viewListName(view) ?? DEFAULT_LIST,
				dueDate: dueDate || null,
				starred: view === "starred",
				assigneeId: newAssigneeId || null,
				planId: activePlan?.id ?? null,
				bucketId: activePlan?.buckets[0]?.id ?? null,
				priority: newPriority,
				myDayDate: view === "myday" ? today : null,
			});
			setTitle("");
			setNotes("");
			setDueDate("");
			setNewAssigneeId("");
			setNewPriority("normal");
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function onCreateCard(plan: TaskPlan, bucketId: string) {
		const text = (cardDrafts[bucketId] ?? "").trim();
		if (!text) return;
		setCardDrafts((prev) => ({ ...prev, [bucketId]: "" }));
		try {
			await createTask({ title: text, planId: plan.id, bucketId });
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function onCreateList(e: React.FormEvent) {
		e.preventDefault();
		const name = newListName.trim();
		if (!name) return;
		try {
			const res = await authFetch("/api/workspace/tasks", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ createList: name }),
			});
			if (!res.ok) throw new Error("save failed");
			setLists((prev) => (prev.includes(name) ? prev : [...prev, name]));
			setNewListName("");
			setNewListOpen(false);
			setView(listView(name));
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function deleteList(name: string) {
		try {
			const res = await authFetch(`/api/workspace/tasks?list=${encodeURIComponent(name)}`, { method: "DELETE" });
			if (!res.ok) throw new Error("save failed");
			setLists((prev) => prev.filter((item) => item !== name));
			if (view === listView(name)) setView("all");
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function deleteTask(id: string) {
		if (!(await confirmDestructive(t("tasks.deleteConfirm")))) return;
		setTasks((prev) => prev.filter((item) => item.id !== id));
		try {
			const res = await authFetch(`/api/workspace/tasks?id=${encodeURIComponent(id)}`, { method: "DELETE" });
			if (!res.ok) throw new Error("save failed");
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
			await reload();
		}
	}

	/* ------------------------------ plans ------------------------------ */

	async function savePlanDraft(e: React.FormEvent) {
		e.preventDefault();
		if (!planDraft || !planDraft.name.trim()) return;
		try {
			const res = editingPlanId
				? await authFetch("/api/workspace/tasks", {
						method: "PUT",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ updatePlan: { id: editingPlanId, ...planDraft, name: planDraft.name.trim() } }),
					})
				: await authFetch("/api/workspace/tasks", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							createPlan: {
								...planDraft,
								name: planDraft.name.trim(),
								bucketNames: [t("tasks.bucketTodo"), t("tasks.bucketInProgress"), t("tasks.bucketDone")],
							},
						}),
					});
			if (!res.ok) throw new Error("save failed");
			const data = (await res.json()) as { plan?: TaskPlan | null };
			if (data.plan) {
				const saved = data.plan;
				setPlans((prev) =>
					prev.some((plan) => plan.id === saved.id)
						? prev.map((plan) => (plan.id === saved.id ? saved : plan))
						: [...prev, saved],
				);
				setView(planView(saved.id));
				setPlanTab("board");
			}
			setPlanDraft(null);
			setEditingPlanId(null);
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function deletePlan(plan: TaskPlan) {
		try {
			const res = await authFetch(`/api/workspace/tasks?plan=${encodeURIComponent(plan.id)}`, { method: "DELETE" });
			if (!res.ok) throw new Error("save failed");
			setPlans((prev) => prev.filter((item) => item.id !== plan.id));
			setTasks((prev) =>
				prev.map((task) =>
					task.planId === plan.id ? { ...task, planId: null, bucketId: null, labelIds: [] } : task,
				),
			);
			setPlanDraft(null);
			setEditingPlanId(null);
			setView("all");
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function createPlanFromTemplate(templateId: string) {
		if (creatingTemplateId) return;
		setCreatingTemplateId(templateId);
		try {
			const res = await authFetch("/api/workspace/tasks", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ createPlanFromTemplate: { templateId } }),
			});
			if (!res.ok) throw new Error("save failed");
			const data = (await res.json()) as { plan?: TaskPlan | null };
			await reload();
			if (data.plan) {
				setView(planView(data.plan.id));
				setPlanTab("board");
			}
			setShowPlanTemplates(false);
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		} finally {
			setCreatingTemplateId(null);
		}
	}

	async function createBucket(plan: TaskPlan) {
		const name = newBucketName.trim();
		if (!name) return;
		try {
			const res = await authFetch("/api/workspace/tasks", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ createBucket: { planId: plan.id, name } }),
			});
			if (!res.ok) throw new Error("save failed");
			const data = (await res.json()) as { bucket?: TaskPlan["buckets"][number] };
			if (data.bucket) {
				const bucket = data.bucket;
				setPlans((prev) =>
					prev.map((item) => (item.id === plan.id ? { ...item, buckets: [...item.buckets, bucket] } : item)),
				);
			}
			setNewBucketName("");
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function renameBucket(plan: TaskPlan, bucketId: string) {
		const name = bucketRenameDraft.trim();
		setRenamingBucketId(null);
		if (!name) return;
		setPlans((prev) =>
			prev.map((item) =>
				item.id === plan.id
					? { ...item, buckets: item.buckets.map((b) => (b.id === bucketId ? { ...b, name } : b)) }
					: item,
			),
		);
		try {
			const res = await authFetch("/api/workspace/tasks", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ updateBucket: { id: bucketId, name } }),
			});
			if (!res.ok) throw new Error("save failed");
		} catch {
			setError(t("tasks.errorSave"));
			await reload();
		}
	}

	async function deleteBucket(plan: TaskPlan, bucketId: string) {
		try {
			const res = await authFetch(`/api/workspace/tasks?bucket=${encodeURIComponent(bucketId)}`, {
				method: "DELETE",
			});
			if (!res.ok) throw new Error("save failed");
			const fallback = plan.buckets.find((bucket) => bucket.id !== bucketId)?.id ?? null;
			setPlans((prev) =>
				prev.map((item) =>
					item.id === plan.id ? { ...item, buckets: item.buckets.filter((b) => b.id !== bucketId) } : item,
				),
			);
			setTasks((prev) =>
				prev.map((task) => (task.bucketId === bucketId ? { ...task, bucketId: fallback } : task)),
			);
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function createLabel(plan: TaskPlan) {
		const name = newLabelName.trim();
		if (!name) return;
		try {
			const res = await authFetch("/api/workspace/tasks", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ createLabel: { planId: plan.id, name, color: newLabelColor } }),
			});
			if (!res.ok) throw new Error("save failed");
			const data = (await res.json()) as { label?: TaskPlan["labels"][number] };
			if (data.label) {
				const label = data.label;
				setPlans((prev) =>
					prev.map((item) => (item.id === plan.id ? { ...item, labels: [...item.labels, label] } : item)),
				);
			}
			setNewLabelName("");
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	async function deleteLabel(plan: TaskPlan, labelId: string) {
		try {
			const res = await authFetch(`/api/workspace/tasks?label=${encodeURIComponent(labelId)}`, {
				method: "DELETE",
			});
			if (!res.ok) throw new Error("save failed");
			setPlans((prev) =>
				prev.map((item) =>
					item.id === plan.id ? { ...item, labels: item.labels.filter((l) => l.id !== labelId) } : item,
				),
			);
			setTasks((prev) =>
				prev.map((task) => ({ ...task, labelIds: task.labelIds.filter((id) => id !== labelId) })),
			);
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	/** Board move (drag, drop or Alt+arrows): optimistic renumber, then persist the bucket order. */
	function moveCard(plan: TaskPlan, taskId: string, targetBucketId: string, targetIndex: number) {
		const planTasks = tasks.filter((task) => task.planId === plan.id);
		const changed = applyBoardMove(planTasks, taskId, targetBucketId, targetIndex);
		if (changed.length === 0) return;
		const changedById = new Map(changed.map((card) => [card.id, card]));
		const nextTasks = tasks.map((task) => changedById.get(task.id) ?? task);
		setTasks(nextTasks);
		const boardOrder = bucketCards(
			nextTasks.filter((task) => task.planId === plan.id),
			targetBucketId,
		).map((card) => card.id);
		const moved = nextTasks.find((task) => task.id === taskId);
		if (moved) void patchTask(moved, { bucketId: targetBucketId, position: moved.position, boardOrder });
	}

	function keyboardMove(plan: TaskPlan, task: WorkspaceTask, direction: "left" | "right" | "up" | "down") {
		const planTasks = tasks.filter((item) => item.planId === plan.id);
		const changed = keyboardBoardMove(planTasks, plan.buckets, task.id, direction);
		if (changed.length === 0) return;
		const moved = changed.find((card) => card.id === task.id);
		if (!moved?.bucketId) return;
		const targetIndex = bucketCards(
			planTasks.map((item) => changed.find((card) => card.id === item.id) ?? item),
			moved.bucketId,
		).findIndex((card) => card.id === task.id);
		moveCard(plan, task.id, moved.bucketId, targetIndex);
	}

	function startEdit(task: WorkspaceTask) {
		setEditingId(task.id);
		setEditDraft({
			title: task.title,
			notes: task.notes,
			dueDate: task.dueDate ?? "",
			listName: task.listName,
			assigneeId: task.assigneeId ?? "",
			priority: task.priority,
			planId: task.planId ?? "",
			bucketId: task.bucketId ?? "",
			labelIds: task.labelIds,
		});
	}

	async function saveEdit(task: WorkspaceTask) {
		if (!editDraft.title.trim()) return;
		setEditingId(null);
		const planChanged = (editDraft.planId || null) !== task.planId;
		const targetPlan = plans.find((plan) => plan.id === editDraft.planId) ?? null;
		const assigneePool = targetPlan ? targetPlan.members : members;
		const assignee = assigneePool.find((member) => member.id === editDraft.assigneeId) ?? null;
		await patchTask(task, {
			title: editDraft.title.trim(),
			notes: editDraft.notes.trim(),
			dueDate: editDraft.dueDate || null,
			listName: editDraft.listName,
			assigneeId: editDraft.assigneeId || null,
			assignee: assignee ? { id: assignee.id, name: assignee.name, email: assignee.email } : null,
			priority: editDraft.priority,
			planId: editDraft.planId || null,
			bucketId: targetPlan
				? planChanged
					? (targetPlan.buckets[0]?.id ?? null)
					: editDraft.bucketId || (targetPlan.buckets[0]?.id ?? null)
				: null,
			labelIds: targetPlan && !planChanged ? editDraft.labelIds : [],
		});
	}

	function addSubtask(task: WorkspaceTask) {
		const text = (subtaskDrafts[task.id] ?? "").trim();
		if (!text) return;
		setSubtaskDrafts((prev) => ({ ...prev, [task.id]: "" }));
		const subtask: Subtask = {
			id: `st_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
			title: text,
			done: false,
		};
		void patchTask(task, { subtasks: [...task.subtasks, subtask] });
	}

	const matchesQuery = useCallback(
		(task: WorkspaceTask) => {
			const q = query.trim().toLowerCase();
			if (!q) return true;
			return (
				task.title.toLowerCase().includes(q) ||
				task.notes.toLowerCase().includes(q) ||
				task.listName.toLowerCase().includes(q) ||
				task.subtasks.some((s) => s.title.toLowerCase().includes(q)) ||
				(task.assignee ? memberLabel(task.assignee).toLowerCase().includes(q) : false)
			);
		},
		[query],
	);

	const visibleTasks = useMemo(() => {
		return tasks.filter((task) => {
			if (!matchesQuery(task)) return false;
			// The assignment filter narrows every view, My Day and plans
			// included; only "all" is a no-op there, because in a plan it must
			// keep other members' cards (the classic views below additionally
			// hide foreign tasks under "all", staying personal).
			const assignmentNarrows = assignment !== "all" && meId !== "" && !taskMatchesAssignmentFilter(task, meId, assignment);
			if (view === "myday") return meId ? myDaySection(task, meId, today) !== null && !assignmentNarrows : false;
			const onlyPlan = viewPlanId(view);
			if (onlyPlan !== null) return task.planId === onlyPlan && !assignmentNarrows;
			// Classic list views stay personal; plan cards live on their board (and in My Day).
			if (task.planId) return false;
			if (meId && !taskMatchesAssignmentFilter(task, meId, assignment)) return false;
			if (view === "starred" && !task.starred) return false;
			const onlyList = viewListName(view);
			if (onlyList !== null && task.listName !== onlyList) return false;
			return true;
		});
	}, [tasks, view, assignment, meId, matchesQuery, today]);

	const activeTasks = visibleTasks.filter((task) => !task.completed);
	const completedTasks = visibleTasks.filter((task) => task.completed);
	const openCount = (predicate: (task: WorkspaceTask) => boolean) =>
		tasks.filter((task) => !task.completed && predicate(task)).length;
	const myDayCount = meId ? openCount((task) => myDaySection(task, meId, today) !== null) : 0;
	const assignmentCount = (filter: TaskAssignmentFilter) =>
		openCount((task) => {
			if (meId && filter !== "all" && !taskMatchesAssignmentFilter(task, meId, filter)) return false;
			if (view === "myday") return meId ? myDaySection(task, meId, today) !== null : false;
			const onlyPlan = viewPlanId(view);
			if (onlyPlan !== null) return task.planId === onlyPlan;
			return !task.planId && (!meId || taskMatchesAssignmentFilter(task, meId, filter));
		});

	const viewTitle =
		view === "all"
			? t("tasks.all")
			: view === "starred"
				? t("tasks.starred")
				: view === "myday"
					? t("tasks.myDay")
					: activePlan
						? activePlan.name
						: listLabel(viewListName(view) ?? DEFAULT_LIST);

	function dueChip(task: WorkspaceTask) {
		if (!task.dueDate) return null;
		const due = new Date(`${task.dueDate}T00:00:00`);
		const todayDate = new Date(`${today}T00:00:00`);
		const diffDays = Math.round((due.getTime() - todayDate.getTime()) / 86_400_000);
		const formatted = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(due);
		let label = formatted;
		let tone = "bg-surface-muted text-fg-secondary";
		if (diffDays === 0) {
			label = t("tasks.dueToday");
			tone = "bg-accent-tint text-accent-strong";
		} else if (diffDays === 1) {
			label = t("tasks.dueTomorrow");
		} else if (diffDays === -1) {
			label = t("tasks.dueYesterday");
			tone = "bg-danger-tint text-danger";
		} else if (diffDays < 0) {
			label = t("tasks.dueOverdue", { date: formatted });
			tone = "bg-danger-tint text-danger";
		}
		return (
			<span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>
				<Calendar04 size={12} /> {label}
			</span>
		);
	}

	const priorityLabel = (priority: TaskPriority) =>
		priority === "urgent"
			? t("tasks.priorityUrgent")
			: priority === "high"
				? t("tasks.priorityHigh")
				: priority === "low"
					? t("tasks.priorityLow")
					: t("tasks.priorityNormal");

	function priorityChip(task: WorkspaceTask) {
		if (task.priority === "normal") return null;
		const tone =
			task.priority === "urgent"
				? "bg-danger-tint text-danger"
				: task.priority === "high"
					? "bg-warning-tint text-warning"
					: "bg-surface-muted text-fg-muted";
		return (
			<span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{priorityLabel(task.priority)}</span>
		);
	}

	function labelChips(task: WorkspaceTask) {
		if (!task.planId || task.labelIds.length === 0) return null;
		const plan = plans.find((item) => item.id === task.planId);
		if (!plan) return null;
		return task.labelIds.flatMap((labelId) => {
			const label = plan.labels.find((item) => item.id === labelId);
			if (!label) return [];
			return [
				<span
					key={label.id}
					className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-fg-secondary"
					style={{ background: `color-mix(in oklch, ${PLAN_COLOR_VAR[label.color]} 18%, transparent)` }}
				>
					<span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: PLAN_COLOR_VAR[label.color] }} />
					{label.name}
				</span>,
			];
		});
	}

	const navItem = (active: boolean) =>
		`flex min-w-0 shrink-0 items-center gap-2 rounded-full px-3 py-2 text-sm transition-colors lg:w-full lg:max-w-full lg:rounded-r-full lg:rounded-l-none lg:py-2.5 lg:pl-5 lg:pr-3 ${
			active ? "bg-accent-selected font-medium text-accent-strong" : "text-fg-body hover:bg-canvas-hover"
		}`;
	const navBadge = "ml-auto shrink-0 rounded-full bg-surface-muted px-1.5 text-xs text-fg-muted";

	const assigneeOptions = (currentId: string, pool: WorkspaceMember[] = members) => (
		<>
			<option value="">{t("tasks.unassigned")}</option>
			{pool.map((member) => (
				<option key={member.id} value={member.id}>
					{member.id === meId ? t("tasks.assignToMe", { name: memberLabel(member) }) : memberLabel(member)}
				</option>
			))}
			{currentId && !pool.some((member) => member.id === currentId) && (
				<option value={currentId}>{currentId}</option>
			)}
		</>
	);

	function personChip(person: TaskPerson, label: string) {
		return (
			<span className="inline-flex items-center gap-1.5 rounded-full bg-surface-muted py-0.5 pl-0.5 pr-2 text-xs font-medium text-fg-secondary" title={person.email}>
				<span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full bg-accent-tint text-[10px] font-semibold text-accent-strong">
					{memberInitials(person)}
				</span>
				{label}
			</span>
		);
	}

	function myDayButton(task: WorkspaceTask) {
		const inMyDay = task.myDayDate === today;
		return (
			<button
				type="button"
				onClick={() => void patchTask(task, { myDayDate: inMyDay ? null : today })}
				title={inMyDay ? t("tasks.removeFromMyDay") : t("tasks.addToMyDay")}
				aria-label={inMyDay ? t("tasks.removeFromMyDay") : t("tasks.addToMyDay")}
				aria-pressed={inMyDay}
				className={`rounded-full p-1.5 transition-colors hover:bg-surface-muted ${
					inMyDay ? "text-accent" : "text-fg-subtle hover:text-fg-muted"
				}`}
			>
				<Calendar04 size={15} />
			</button>
		);
	}

	function renderChecklist(task: WorkspaceTask) {
		return (
			<>
				{task.subtasks.length > 0 && (
					<div className="mt-2 space-y-1 pl-1">
						{task.subtasks.map((subtask) => (
							<div key={subtask.id} className="group flex items-center gap-2 text-sm">
								<Checkbox
									checked={subtask.done}
									onChange={() =>
										void patchTask(task, {
											subtasks: task.subtasks.map((s) =>
												s.id === subtask.id ? { ...s, done: !s.done } : s,
											),
										})
									}
									className="shrink-0 accent-blue-600"
								/>
								<span className={subtask.done ? "text-fg-muted line-through" : "text-fg-body"}>
									{subtask.title}
								</span>
								<button
									type="button"
									onClick={() =>
										void patchTask(task, {
											subtasks: task.subtasks.filter((s) => s.id !== subtask.id),
										})
									}
									title={t("tasks.deleteSubtask")}
									aria-label={t("tasks.deleteSubtask")}
									className="text-fg-subtle opacity-0 transition-opacity hover:text-danger focus:opacity-100 group-hover:opacity-100"
								>
									<X size={13} />
								</button>
							</div>
						))}
					</div>
				)}
				<div className="mt-2 flex max-w-xs items-center gap-1">
					<input
						value={subtaskDrafts[task.id] ?? ""}
						onChange={(e) => setSubtaskDrafts((prev) => ({ ...prev, [task.id]: e.target.value }))}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								addSubtask(task);
							}
						}}
						placeholder={t("tasks.addSubtaskPlaceholder")}
						aria-label={t("tasks.addSubtask")}
						className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1 text-xs text-fg outline-none placeholder:text-fg-subtle hover:border-line focus:border-accent focus:bg-surface"
					/>
					{(subtaskDrafts[task.id] ?? "").trim() && (
						<button
							type="button"
							onClick={() => addSubtask(task)}
							title={t("tasks.addSubtask")}
							aria-label={t("tasks.addSubtask")}
							className="shrink-0 rounded-full p-1 text-accent hover:bg-accent-tint"
						>
							<Plus size={14} />
						</button>
					)}
				</div>
			</>
		);
	}

	function renderEditForm(task: WorkspaceTask) {
		const draftPlan = plans.find((plan) => plan.id === editDraft.planId) ?? null;
		return (
			<form
				onSubmit={(e) => {
					e.preventDefault();
					void saveEdit(task);
				}}
				className="space-y-2 rounded-xl border border-line bg-surface-subtle p-3"
			>
				<input
					value={editDraft.title}
					onChange={(e) => setEditDraft((d) => ({ ...d, title: e.target.value }))}
					aria-label={t("tasks.titleLabel")}
					className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-fg outline-none focus:border-accent"
				/>
				<div className="flex items-center gap-2">
					<input
						value={editDraft.notes}
						onChange={(e) => setEditDraft((d) => ({ ...d, notes: e.target.value }))}
						placeholder={t("tasks.detailsPlaceholder")}
						aria-label={t("tasks.notesLabel")}
						className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-fg outline-none focus:border-accent"
					/>
					<button
						type="button"
						onClick={() => setTaskImagePickerTarget("edit")}
						title="Attach image"
						className="shrink-0 rounded-lg border border-line bg-surface p-2 text-fg-muted hover:bg-surface-muted hover:text-fg"
					>
						<ImageIcon size={14} />
					</button>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<DateField
						value={editDraft.dueDate}
						onChange={(e) => setEditDraft((d) => ({ ...d, dueDate: e.target.value }))}
						aria-label={t("tasks.dueDate")}
						containerClassName="w-auto" className="h-8 text-xs text-fg-secondary"
					/>
					<Select
						value={editDraft.listName}
						onChange={(e) => setEditDraft((d) => ({ ...d, listName: e.target.value }))}
						aria-label={t("tasks.listLabel")}
						className="py-1.5 text-xs text-fg-secondary"
					>
						{lists.map((name) => (
							<option key={name} value={name}>
								{listLabel(name)}
							</option>
						))}
					</Select>
					<Select
						value={editDraft.assigneeId}
						onChange={(e) => setEditDraft((d) => ({ ...d, assigneeId: e.target.value }))}
						aria-label={t("tasks.assignee")}
						className="py-1.5 text-xs text-fg-secondary"
					>
						{assigneeOptions(editDraft.assigneeId, draftPlan ? draftPlan.members : members)}
					</Select>
					<Select
						value={editDraft.priority}
						onChange={(e) => setEditDraft((d) => ({ ...d, priority: e.target.value as TaskPriority }))}
						aria-label={t("tasks.priority")}
						className="py-1.5 text-xs text-fg-secondary"
					>
						{TASK_PRIORITIES.map((priority) => (
							<option key={priority} value={priority}>
								{priorityLabel(priority)}
							</option>
						))}
					</Select>
					<Select
						value={editDraft.planId}
						onChange={(e) =>
							setEditDraft((d) => ({ ...d, planId: e.target.value, bucketId: "", labelIds: [] }))
						}
						aria-label={t("tasks.planLabel")}
						className="py-1.5 text-xs text-fg-secondary"
					>
						<option value="">{t("tasks.noPlan")}</option>
						{plans.map((plan) => (
							<option key={plan.id} value={plan.id}>
								{plan.name}
							</option>
						))}
					</Select>
					{draftPlan && (
						<Select
							value={editDraft.bucketId || (draftPlan.buckets[0]?.id ?? "")}
							onChange={(e) => setEditDraft((d) => ({ ...d, bucketId: e.target.value }))}
							aria-label={t("tasks.bucketLabel")}
							className="py-1.5 text-xs text-fg-secondary"
						>
							{draftPlan.buckets.map((bucket) => (
								<option key={bucket.id} value={bucket.id}>
									{bucket.name}
								</option>
							))}
						</Select>
					)}
					<button
						type="submit"
						className="rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-fill hover:bg-primary-hover"
					>
						{t("tasks.save")}
					</button>
					<button
						type="button"
						onClick={() => setEditingId(null)}
						className="rounded-full px-3 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted"
					>
						{t("tasks.cancel")}
					</button>
				</div>
				{draftPlan && draftPlan.labels.length > 0 && (
					<div className="flex flex-wrap items-center gap-2" aria-label={t("tasks.labels")}>
						<Tag size={13} className="text-fg-muted" />
						{draftPlan.labels.map((label) => {
							const selected = editDraft.labelIds.includes(label.id);
							return (
								<button
									key={label.id}
									type="button"
									aria-pressed={selected}
									onClick={() =>
										setEditDraft((d) => ({
											...d,
											labelIds: selected
												? d.labelIds.filter((id) => id !== label.id)
												: [...d.labelIds, label.id],
										}))
									}
									className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium transition-opacity ${
										selected ? "text-fg" : "text-fg-muted opacity-60 hover:opacity-100"
									}`}
									style={{
										background: `color-mix(in oklch, ${PLAN_COLOR_VAR[label.color]} ${selected ? 30 : 14}%, transparent)`,
									}}
								>
									<span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: PLAN_COLOR_VAR[label.color] }} />
									{label.name}
								</button>
							);
						})}
					</div>
				)}
			</form>
		);
	}

	async function duplicateTask(task: WorkspaceTask) {
		try {
			await createTask({
				title: task.title,
				notes: task.notes,
				listName: task.listName,
				dueDate: task.dueDate,
				starred: task.starred,
				assigneeId: task.assigneeId,
				planId: task.planId,
				bucketId: task.bucketId,
				priority: task.priority,
				myDayDate: task.myDayDate,
				subtasks: task.subtasks.map((subtask) => ({ ...subtask, id: `st_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}` })),
				labelIds: task.labelIds,
				sourceUrl: task.sourceUrl,
			});
			setError(null);
		} catch {
			setError(t("tasks.errorSave"));
		}
	}

	// Right-click menu for a task row; the same handlers as the row buttons
	// and the edit form (due/assignee/priority quick picks, rest via Edit).
	function taskContextMenu(task: WorkspaceTask) {
		return (event: React.MouseEvent) => {
			if (editingId === task.id) return;
			event.preventDefault();
			event.stopPropagation();
			const tomorrow = localDateString(new Date(Date.now() + 86_400_000));
			const inMyDay = task.myDayDate === today;
			const pool = task.planId ? (plans.find((plan) => plan.id === task.planId)?.members ?? members) : members;
			const me = pool.find((member) => member.id === meId);
			const canDelete = !meId || task.ownerId === meId || !!task.planId;
			const items: ContextMenuItem[] = [
				{
					label: task.completed ? t("tasks.markActive") : t("tasks.markDone"),
					icon: <CheckCircle2 size={16} />,
					onSelect: () => void patchTask(task, { completed: !task.completed }),
				},
				{ label: t("tasks.edit"), icon: <Pencil size={16} />, onSelect: () => startEdit(task) },
				{
					label: inMyDay ? t("tasks.removeFromMyDay") : t("tasks.addToMyDay"),
					icon: <Calendar04 size={16} />,
					onSelect: () => void patchTask(task, { myDayDate: inMyDay ? null : today }),
				},
				{ separator: true },
				{ label: `${t("tasks.dueDate")}: ${t("tasks.dueToday")}`, shortcut: task.dueDate === today ? "✓" : undefined, onSelect: () => void patchTask(task, { dueDate: today }) },
				{ label: `${t("tasks.dueDate")}: ${t("tasks.dueTomorrow")}`, shortcut: task.dueDate === tomorrow ? "✓" : undefined, onSelect: () => void patchTask(task, { dueDate: tomorrow }) },
				...(task.dueDate ? [{ label: t("contextMenu.clearDueDate"), onSelect: () => void patchTask(task, { dueDate: null }) }] : []),
				{ separator: true },
				...(task.assigneeId
					? [{ label: t("contextMenu.unassign"), icon: <UserPlus size={16} />, onSelect: () => void patchTask(task, { assigneeId: null, assignee: null }) }]
					: me
						? [{ label: t("contextMenu.assignToMe"), icon: <UserPlus size={16} />, onSelect: () => void patchTask(task, { assigneeId: me.id, assignee: { id: me.id, name: me.name, email: me.email } }) }]
						: []),
				...(["urgent", "high", "normal"] as TaskPriority[]).map((priority) => ({
					label: `${t("tasks.priority")}: ${priorityLabel(priority)}`,
					shortcut: task.priority === priority ? "✓" : undefined,
					onSelect: () => void patchTask(task, { priority }),
				})),
				{ separator: true },
				{ label: t("contextMenu.duplicate"), icon: <Copy size={16} />, onSelect: () => void duplicateTask(task) },
				...(canDelete ? [{ label: t("tasks.delete"), icon: <Trash2 size={16} />, danger: true, onSelect: () => void deleteTask(task.id) }] : []),
			];
			openContextMenu({ x: event.clientX, y: event.clientY, items, label: task.title });
		};
	}

	// Kanban card menu: task actions plus move-to-bucket.
	function cardContextMenu(plan: TaskPlan, task: WorkspaceTask) {
		return (event: React.MouseEvent) => {
			event.preventDefault();
			event.stopPropagation();
			const inMyDay = task.myDayDate === today;
			const items: ContextMenuItem[] = [
				{
					label: task.completed ? t("tasks.markActive") : t("tasks.markDone"),
					icon: <CheckCircle2 size={16} />,
					onSelect: () => void patchTask(task, { completed: !task.completed }),
				},
				{ label: t("tasks.edit"), icon: <Pencil size={16} />, onSelect: () => startEdit(task) },
				{
					label: inMyDay ? t("tasks.removeFromMyDay") : t("tasks.addToMyDay"),
					icon: <Calendar04 size={16} />,
					onSelect: () => void patchTask(task, { myDayDate: inMyDay ? null : today }),
				},
				{
					label: task.starred ? t("tasks.unstar") : t("tasks.star"),
					icon: <Star size={16} className={task.starred ? "fill-amber-400 text-amber-500" : ""} />,
					onSelect: () => void patchTask(task, { starred: !task.starred }),
				},
				{ separator: true },
				...plan.buckets
					.filter((bucket) => bucket.id !== task.bucketId)
					.slice(0, 6)
					.map((bucket) => ({
						label: t("contextMenu.moveTo", { name: bucket.name }),
						icon: <Columns2 size={16} />,
						onSelect: () => moveCard(plan, task.id, bucket.id, bucketCards(tasks.filter((item) => item.planId === plan.id), bucket.id).length),
					})),
				{ separator: true },
				{ label: t("contextMenu.duplicate"), icon: <Copy size={16} />, onSelect: () => void duplicateTask(task) },
				{ label: t("tasks.delete"), icon: <Trash2 size={16} />, danger: true, onSelect: () => void deleteTask(task.id) },
			];
			openContextMenu({ x: event.clientX, y: event.clientY, items, label: task.title });
		};
	}

	function renderTask(task: WorkspaceTask) {
		const doneSubtasks = task.subtasks.filter((s) => s.done).length;
		const taskPlan = task.planId ? plans.find((plan) => plan.id === task.planId) : null;
		return (
			<div key={task.id} data-task-item={task.id} onContextMenu={taskContextMenu(task)} className="flex items-start gap-2 py-3 sm:gap-3">
				<button
					type="button"
					onClick={() => void patchTask(task, { completed: true })}
					title={t("tasks.markDone")}
					aria-label={t("tasks.markDone")}
					className="mt-0.5 shrink-0 text-fg-muted transition-colors hover:text-accent"
				>
					<span className="block h-5 w-5 rounded-full border-2 border-current" />
				</button>

				<div className="min-w-0 flex-1">
					{editingId === task.id ? (
						renderEditForm(task)
					) : (
						<>
							<p className="text-sm font-medium text-fg">{task.title}</p>
							{task.notes && <p className="mt-0.5 text-xs text-fg-muted">{task.notes}</p>}
							<div className="mt-1.5 flex flex-wrap items-center gap-2">
								{dueChip(task)}
								{priorityChip(task)}
								{labelChips(task)}
								{task.assignee && personChip(task.assignee, t("tasks.assignedTo", { name: memberLabel(task.assignee) }))}
								{task.owner && meId && task.ownerId !== meId && personChip(task.owner, t("tasks.assignedBy", { name: memberLabel(task.owner) }))}
								{view === "all" && !task.planId && (
									<span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs text-fg-secondary">
										{listLabel(task.listName)}
									</span>
								)}
								{taskPlan && view === "myday" && (
									<button
										type="button"
										onClick={() => setView(planView(taskPlan.id))}
										className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-fg-secondary hover:bg-surface-strong"
									>
										<span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: PLAN_COLOR_VAR[taskPlan.color] }} />
										{taskPlan.name}
									</button>
								)}
								{task.subtasks.length > 0 && (
									<span className="text-xs text-fg-muted">
										{t("tasks.subtasksProgress", { done: doneSubtasks, total: task.subtasks.length })}
									</span>
								)}
								{task.sourceUrl && (
									<Link href={task.sourceUrl} className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
										{task.mailThreadKey && <Mail size={12} />}
										{task.mailThreadKey ? t("tasks.flaggedMail") : t("tasks.linkedItem")}
									</Link>
								)}
							</div>
							{renderChecklist(task)}
						</>
					)}
				</div>

				<div className="flex shrink-0 items-center gap-0.5">
					{myDayButton(task)}
					<button
						type="button"
						onClick={() => void patchTask(task, { starred: !task.starred })}
						title={task.starred ? t("tasks.unstar") : t("tasks.star")}
						aria-label={task.starred ? t("tasks.unstar") : t("tasks.star")}
						aria-pressed={task.starred}
						className={`rounded-full p-1.5 transition-colors hover:bg-surface-muted ${
							task.starred ? "text-amber-500" : "text-fg-subtle hover:text-fg-muted"
						}`}
					>
						<Star size={16} weight={task.starred ? "fill" : "regular"} />
					</button>
					<button
						type="button"
						onClick={() => startEdit(task)}
						title={t("tasks.edit")}
						aria-label={t("tasks.edit")}
						className="rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-surface-muted hover:text-fg-muted"
					>
						<Pencil size={15} />
					</button>
					{(!meId || task.ownerId === meId || task.planId) && (
					<button
						type="button"
						onClick={() => void deleteTask(task.id)}
						title={t("tasks.delete")}
						aria-label={t("tasks.delete")}
						className="rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-surface-muted hover:text-danger"
					>
						<Trash2 size={15} />
					</button>
					)}
				</div>
			</div>
		);
	}

	function renderCard(plan: TaskPlan, task: WorkspaceTask) {
		const doneSubtasks = task.subtasks.filter((s) => s.done).length;
		const expanded = expandedCardId === task.id;
		if (editingId === task.id) {
			return (
				<div key={task.id} className="rounded-xl border border-line bg-surface p-2 shadow-2xs">
					{renderEditForm(task)}
				</div>
			);
		}
		return (
			<article
				key={task.id}
				data-task-item={task.id}
				onContextMenu={cardContextMenu(plan, task)}
				draggable
				tabIndex={0}
				aria-label={`${task.title}. ${t("tasks.moveCardHint")}`}
				onDragStart={(e) => {
					setDragTaskId(task.id);
					e.dataTransfer.effectAllowed = "move";
					e.dataTransfer.setData("text/plain", task.id);
				}}
				onDragEnd={() => {
					setDragTaskId(null);
					setDropBucketId(null);
				}}
				onDragOver={(e) => {
					if (dragTaskId && dragTaskId !== task.id && task.bucketId) {
						e.preventDefault();
						setDropBucketId(task.bucketId);
					}
				}}
				onDrop={(e) => {
					e.preventDefault();
					e.stopPropagation();
					const draggedId = dragTaskId ?? e.dataTransfer.getData("text/plain");
					if (!draggedId || draggedId === task.id || !task.bucketId) return;
					const siblings = bucketCards(tasks.filter((item) => item.planId === plan.id), task.bucketId);
					const index = siblings.findIndex((item) => item.id === task.id);
					moveCard(plan, draggedId, task.bucketId, index < 0 ? siblings.length : index);
					setDragTaskId(null);
					setDropBucketId(null);
				}}
				onKeyDown={(e) => {
					if (!e.altKey) return;
					const direction =
						e.key === "ArrowLeft"
							? "left"
							: e.key === "ArrowRight"
								? "right"
								: e.key === "ArrowUp"
									? "up"
									: e.key === "ArrowDown"
										? "down"
										: null;
					if (!direction) return;
					e.preventDefault();
					keyboardMove(plan, task, direction);
				}}
				className={`cursor-grab rounded-xl border border-line bg-surface p-3 shadow-2xs transition-[opacity,box-shadow] duration-150 motion-reduce:transition-none active:cursor-grabbing ${
					dragTaskId === task.id ? "opacity-50" : ""
				} ${task.completed ? "opacity-70" : ""}`}
			>
				<div className="flex items-start gap-2">
					<button
						type="button"
						onClick={() => void patchTask(task, { completed: !task.completed })}
						title={task.completed ? t("tasks.markActive") : t("tasks.markDone")}
						aria-label={task.completed ? t("tasks.markActive") : t("tasks.markDone")}
						className="mt-0.5 shrink-0 text-fg-muted transition-colors hover:text-accent"
					>
						{task.completed ? (
							<CheckCircle2 size={18} className="text-accent" />
						) : (
							<span className="block h-[18px] w-[18px] rounded-full border-2 border-current" />
						)}
					</button>
					<p className={`min-w-0 flex-1 text-sm font-medium ${task.completed ? "text-fg-muted line-through" : "text-fg"}`}>
						{task.title}
					</p>
					{myDayButton(task)}
				</div>
				{task.notes && <p className="mt-1 pl-7 text-xs text-fg-muted">{task.notes}</p>}
				<div className="mt-2 flex flex-wrap items-center gap-1.5 pl-7">
					{labelChips(task)}
					{priorityChip(task)}
					{dueChip(task)}
					{task.subtasks.length > 0 && (
						<button
							type="button"
							onClick={() => setExpandedCardId(expanded ? null : task.id)}
							aria-expanded={expanded}
							className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-fg-secondary hover:bg-surface-strong"
						>
							<ListChecks size={12} />
							{t("tasks.subtasksProgress", { done: doneSubtasks, total: task.subtasks.length })}
						</button>
					)}
					{task.sourceUrl && (
						<Link href={task.sourceUrl} className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
							{task.mailThreadKey && <Mail size={12} />}
							{task.mailThreadKey ? t("tasks.flaggedMail") : t("tasks.linkedItem")}
						</Link>
					)}
					<span className="ml-auto flex items-center gap-0.5">
						{task.assignee && (
							<span
								title={memberLabel(task.assignee)}
								className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-tint text-[10px] font-semibold text-accent-strong"
							>
								{memberInitials(task.assignee)}
							</span>
						)}
						<button
							type="button"
							onClick={() => startEdit(task)}
							title={t("tasks.edit")}
							aria-label={t("tasks.edit")}
							className="rounded-full p-1 text-fg-subtle transition-colors hover:bg-surface-muted hover:text-fg-muted"
						>
							<Pencil size={14} />
						</button>
						<button
							type="button"
							onClick={() => void deleteTask(task.id)}
							title={t("tasks.delete")}
							aria-label={t("tasks.delete")}
							className="rounded-full p-1 text-fg-subtle transition-colors hover:bg-surface-muted hover:text-danger"
						>
							<Trash2 size={14} />
						</button>
					</span>
				</div>
				{expanded && <div className="pl-7">{renderChecklist(task)}</div>}
				{!expanded && task.subtasks.length === 0 && (
					<button
						type="button"
						onClick={() => setExpandedCardId(task.id)}
						className="mt-1 pl-9 text-xs text-fg-subtle hover:text-fg-muted"
					>
						{t("tasks.addSubtaskPlaceholder")}
					</button>
				)}
			</article>
		);
	}

	function renderBoard(plan: TaskPlan) {
		const planTasks = visibleTasks;
		return (
			<div>
				<p className="mb-3 text-xs text-fg-muted">{t("tasks.moveCardHint")}</p>
				{planTasks.length === 0 && (query.trim() || assignment !== "all") && (
					<p className="mb-3 text-center text-sm text-fg-muted">
						{query.trim() ? t("tasks.emptySearch", { query: query.trim() }) : t("tasks.emptyFilter")}
					</p>
				)}
				<div className="flex items-start gap-3 overflow-x-auto pb-20 pr-1">
					{plan.buckets.map((bucket) => {
						const cards = bucketCards(planTasks, bucket.id);
						return (
							<section
								key={bucket.id}
								aria-label={bucket.name}
							onContextMenu={(event) => {
								if ((event.target as Element).closest("[data-task-item], input, textarea, [contenteditable]")) return;
								event.preventDefault();
								event.stopPropagation();
								openContextMenu({
									x: event.clientX, y: event.clientY, label: bucket.name,
									items: [
										{ label: t("contextMenu.addToBucket"), icon: <Plus size={16} />, onSelect: () => document.getElementById(`card-input-${bucket.id}`)?.focus() },
										{ label: t("tasks.renameBucket"), icon: <Pencil size={16} />, onSelect: () => { setRenamingBucketId(bucket.id); setBucketRenameDraft(bucket.name); } },
										{ separator: true },
										{ label: t("tasks.deleteBucket"), icon: <Trash2 size={16} />, danger: true, onSelect: () => void deleteBucket(plan, bucket.id) },
									],
								});
							}}
								onDragOver={(e) => {
									if (dragTaskId) {
										e.preventDefault();
										setDropBucketId(bucket.id);
									}
								}}
								onDrop={(e) => {
									e.preventDefault();
									const draggedId = dragTaskId ?? e.dataTransfer.getData("text/plain");
									if (draggedId) moveCard(plan, draggedId, bucket.id, cards.length);
									setDragTaskId(null);
									setDropBucketId(null);
								}}
								className={`flex min-w-52 max-w-80 shrink grow basis-64 flex-col rounded-2xl border p-2 transition-colors duration-150 motion-reduce:transition-none ${
									dropBucketId === bucket.id && dragTaskId
										? "border-accent bg-accent-tint"
										: "border-line bg-surface-subtle"
								}`}
							>
								<header className="group flex items-center gap-1 px-1 py-1">
									{renamingBucketId === bucket.id ? (
										<input
											autoFocus
											value={bucketRenameDraft}
											onChange={(e) => setBucketRenameDraft(e.target.value)}
											onBlur={() => void renameBucket(plan, bucket.id)}
											onKeyDown={(e) => {
												if (e.key === "Enter") void renameBucket(plan, bucket.id);
												if (e.key === "Escape") setRenamingBucketId(null);
											}}
											aria-label={t("tasks.renameBucket")}
											maxLength={80}
											className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 py-1 text-sm font-medium text-fg outline-none focus:border-accent"
										/>
									) : (
										<>
											<h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{bucket.name}</h2>
											<span className="rounded-full bg-surface-muted px-1.5 text-xs text-fg-muted">{cards.length}</span>
											<button
												type="button"
												onClick={() => {
													setRenamingBucketId(bucket.id);
													setBucketRenameDraft(bucket.name);
												}}
												title={t("tasks.renameBucket")}
												aria-label={t("tasks.renameBucket")}
												className="rounded-full p-1 text-fg-subtle opacity-0 transition-opacity hover:text-fg-muted focus:opacity-100 group-hover:opacity-100"
											>
												<Pencil size={13} />
											</button>
											<button
												type="button"
												onClick={() => void deleteBucket(plan, bucket.id)}
												title={t("tasks.deleteBucket")}
												aria-label={t("tasks.deleteBucket")}
												className="rounded-full p-1 text-fg-subtle opacity-0 transition-opacity hover:text-danger focus:opacity-100 group-hover:opacity-100"
											>
												<Trash2 size={13} />
											</button>
										</>
									)}
								</header>
								<div className="flex min-h-10 flex-col gap-2">
									{cards.length === 0 && (
										<p className="px-1 py-3 text-center text-xs text-fg-subtle">{t("tasks.bucketEmpty")}</p>
									)}
									{cards.map((task) => renderCard(plan, task))}
								</div>
								<form
									className="mt-2 flex items-center gap-1"
									onSubmit={(e) => {
										e.preventDefault();
										void onCreateCard(plan, bucket.id);
									}}
								>
									<input
										id={`card-input-${bucket.id}`}
								value={cardDrafts[bucket.id] ?? ""}
										onChange={(e) => setCardDrafts((prev) => ({ ...prev, [bucket.id]: e.target.value }))}
										placeholder={t("tasks.addCardPlaceholder")}
										aria-label={t("tasks.addCardPlaceholder")}
										maxLength={300}
										className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1.5 text-sm text-fg outline-none placeholder:text-fg-subtle hover:border-line focus:border-accent focus:bg-surface"
									/>
									{(cardDrafts[bucket.id] ?? "").trim() && (
										<button
											type="submit"
											title={t("tasks.add")}
											aria-label={t("tasks.add")}
											className="shrink-0 rounded-full bg-primary p-1.5 text-on-fill hover:bg-primary-hover"
										>
											<Plus size={14} />
										</button>
									)}
								</form>
							</section>
						);
					})}
					<form
						className="flex min-w-40 max-w-56 shrink basis-44 items-center gap-1 rounded-2xl border border-dashed border-line p-2"
						onSubmit={(e) => {
							e.preventDefault();
							void createBucket(plan);
						}}
					>
						<input
							value={newBucketName}
							onChange={(e) => setNewBucketName(e.target.value)}
							placeholder={t("tasks.bucketNamePlaceholder")}
							aria-label={t("tasks.newBucket")}
							maxLength={80}
							className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1.5 text-sm text-fg outline-none placeholder:text-fg-subtle focus:border-accent focus:bg-surface"
						/>
						<button
							type="submit"
							title={t("tasks.newBucket")}
							aria-label={t("tasks.newBucket")}
							className="shrink-0 rounded-full p-1.5 text-accent hover:bg-accent-tint"
						>
							<Plus size={16} />
						</button>
					</form>
				</div>
			</div>
		);
	}

	function renderPlanLabels(plan: TaskPlan) {
		return (
			<div className="mb-4 flex flex-wrap items-center gap-2">
				<span className="inline-flex items-center gap-1 text-xs font-medium text-fg-muted">
					<Tag size={13} /> {t("tasks.labels")}
				</span>
				{plan.labels.map((label) => (
					<span
						key={label.id}
						className="group inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-fg-secondary"
						style={{ background: `color-mix(in oklch, ${PLAN_COLOR_VAR[label.color]} 18%, transparent)` }}
					>
						<span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: PLAN_COLOR_VAR[label.color] }} />
						{label.name}
						<button
							type="button"
							onClick={() => void deleteLabel(plan, label.id)}
							title={t("tasks.deleteLabel")}
							aria-label={t("tasks.deleteLabel")}
							className="text-fg-subtle opacity-0 transition-opacity hover:text-danger focus:opacity-100 group-hover:opacity-100"
						>
							<X size={11} />
						</button>
					</span>
				))}
				<form
					className="flex items-center gap-1"
					onSubmit={(e) => {
						e.preventDefault();
						void createLabel(plan);
					}}
				>
					<input
						value={newLabelName}
						onChange={(e) => setNewLabelName(e.target.value)}
						placeholder={t("tasks.labelNamePlaceholder")}
						aria-label={t("tasks.newLabel")}
						maxLength={60}
						className="w-32 rounded-full border border-line bg-surface px-2.5 py-1 text-xs text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
					/>
					<Select
						value={newLabelColor}
						onChange={(e) => setNewLabelColor(e.target.value as PlanColor)}
						aria-label={t("tasks.planColor")}
						className="py-1 text-xs text-fg-secondary"
					>
						{PLAN_COLORS.map((color) => (
							<option key={color} value={color}>
								{t(`tasks.color${color[0].toUpperCase()}${color.slice(1)}` as never)}
							</option>
						))}
					</Select>
					<button
						type="submit"
						title={t("tasks.newLabel")}
						aria-label={t("tasks.newLabel")}
						className="shrink-0 rounded-full p-1 text-accent hover:bg-accent-tint"
					>
						<Plus size={14} />
					</button>
				</form>
			</div>
		);
	}

	function renderPlanForm() {
		if (!planDraft) return null;
		const editingPlan = editingPlanId ? plans.find((plan) => plan.id === editingPlanId) : null;
		return (
			<form
				onSubmit={(e) => void savePlanDraft(e)}
				className="mb-4 space-y-3 rounded-2xl border border-line bg-surface-subtle p-4"
			>
				<h2 className="text-base font-medium text-fg">{editingPlan ? t("tasks.editPlan") : t("tasks.newPlan")}</h2>
				<input
					autoFocus
					required
					value={planDraft.name}
					onChange={(e) => setPlanDraft((d) => (d ? { ...d, name: e.target.value } : d))}
					placeholder={t("tasks.planNamePlaceholder")}
					aria-label={t("tasks.planName")}
					maxLength={120}
					className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium text-fg outline-none placeholder:font-normal placeholder:text-fg-subtle focus:border-accent"
				/>
				<div className="flex flex-wrap items-center gap-4">
					<div className="flex items-center gap-1.5" role="radiogroup" aria-label={t("tasks.planColor")}>
						{PLAN_COLORS.map((color) => (
							<button
								key={color}
								type="button"
								role="radio"
								aria-checked={planDraft.color === color}
								title={t(`tasks.color${color[0].toUpperCase()}${color.slice(1)}` as never)}
								aria-label={t(`tasks.color${color[0].toUpperCase()}${color.slice(1)}` as never)}
								onClick={() => setPlanDraft((d) => (d ? { ...d, color } : d))}
								className={`h-6 w-6 rounded-full transition-transform duration-150 motion-reduce:transition-none ${
									planDraft.color === color ? "scale-110 ring-2 ring-accent ring-offset-2 ring-offset-surface-subtle" : "hover:scale-105"
								}`}
								style={{ background: PLAN_COLOR_VAR[color] }}
							/>
						))}
					</div>
					<div className="flex items-center gap-1" role="radiogroup" aria-label={t("tasks.planIcon")}>
						{PLAN_ICONS.map((icon) => (
							<button
								key={icon}
								type="button"
								role="radio"
								aria-checked={planDraft.icon === icon}
								aria-label={icon}
								onClick={() => setPlanDraft((d) => (d ? { ...d, icon } : d))}
								className={`rounded-full p-2 transition-colors ${
									planDraft.icon === icon ? "bg-accent-selected text-accent-strong" : "text-fg-muted hover:bg-surface-muted"
								}`}
							>
								<PlanGlyph icon={icon} size={17} />
							</button>
						))}
					</div>
				</div>
				<fieldset>
					<legend className="mb-1.5 inline-flex items-center gap-1 text-xs font-medium text-fg-muted">
						<Users size={13} /> {t("tasks.planMembers")}
					</legend>
					<div className="flex flex-wrap gap-2">
						{members
							.filter((member) => member.id !== meId && member.id !== editingPlan?.ownerId)
							.map((member) => {
								const selected = planDraft.memberIds.includes(member.id);
								return (
									<button
										key={member.id}
										type="button"
										aria-pressed={selected}
										onClick={() =>
											setPlanDraft((d) =>
												d
													? {
															...d,
															memberIds: selected
																? d.memberIds.filter((id) => id !== member.id)
																: [...d.memberIds, member.id],
														}
													: d,
											)
										}
										className={`inline-flex items-center gap-1.5 rounded-full py-1 pl-1 pr-2.5 text-xs font-medium transition-colors ${
											selected ? "bg-accent-selected text-accent-strong" : "bg-surface-muted text-fg-secondary hover:bg-surface-strong"
										}`}
									>
										<span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full bg-accent-tint text-[10px] font-semibold text-accent-strong">
											{memberInitials(member)}
										</span>
										{memberLabel(member)}
									</button>
								);
							})}
					</div>
				</fieldset>
				<div className="flex flex-wrap items-center gap-2">
					<button
						type="submit"
						className="rounded-full bg-primary px-4 py-2 text-xs font-semibold text-on-fill hover:bg-primary-hover"
					>
						{editingPlan ? t("tasks.save") : t("tasks.createPlan")}
					</button>
					<button
						type="button"
						onClick={() => {
							setPlanDraft(null);
							setEditingPlanId(null);
						}}
						className="rounded-full px-3 py-2 text-xs font-medium text-fg-muted hover:bg-surface-muted"
					>
						{t("tasks.cancel")}
					</button>
					{editingPlan && (
						<span className="ml-auto flex items-center gap-2">
							<span className="hidden max-w-72 text-xs text-fg-muted sm:block">{t("tasks.deletePlanHint")}</span>
							<button
								type="button"
								onClick={() => void deletePlan(editingPlan)}
								className="inline-flex items-center gap-1 rounded-full px-3 py-2 text-xs font-medium text-danger hover:bg-danger-tint"
							>
								<Trash2 size={13} /> {t("tasks.deletePlan")}
							</button>
						</span>
					)}
				</div>
			</form>
		);
	}

	function renderMyDay() {
		const sections: { key: MyDaySection; title: string }[] = [
			{ key: "overdue", title: t("tasks.myDayOverdue") },
			{ key: "today", title: t("tasks.myDayToday") },
			{ key: "assigned", title: t("tasks.myDayAssigned") },
		];
		const grouped = sections.map((section) => ({
			...section,
			items: activeTasks.filter((task) => meId && myDaySection(task, meId, today) === section.key),
		}));
		if (grouped.every((section) => section.items.length === 0)) {
			return (
				<p className="py-8 text-center text-sm text-fg-muted">
					{query.trim()
						? t("tasks.emptySearch", { query: query.trim() })
						: assignment !== "all"
							? t("tasks.emptyFilter")
							: t("tasks.myDayEmpty")}
				</p>
			);
		}
		return (
			<div>
				{grouped
					.filter((section) => section.items.length > 0)
					.map((section) => (
						<section key={section.key} className="mb-4">
							<h2
								className={`mb-1 text-sm font-semibold ${
									section.key === "overdue" ? "text-danger" : "text-fg"
								}`}
							>
								{section.title}
								<span className="ml-2 rounded-full bg-surface-muted px-1.5 text-xs font-normal text-fg-muted">
									{section.items.length}
								</span>
							</h2>
							<div className="divide-y divide-line-subtle">{section.items.map(renderTask)}</div>
						</section>
					))}
			</div>
		);
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<AppHeader
				sticky
				className="lg:pr-[calc(var(--ep-right-rail-width)+0.5rem)] transition-[padding-right] duration-200 motion-reduce:transition-none"
				icon={WORKSPACE_APP_ICONS.tasks}
				title={t("apps.tasks")}
				href="/tasks"
				search={<HeaderPaletteSearch placeholder={t("tasks.searchWorkspace")} />}
			/>

			<div
				className={`mx-auto flex flex-col gap-4 px-4 py-4 max-md:pb-24 sm:px-6 lg:flex-row lg:gap-6 lg:py-6 lg:pr-[calc(var(--ep-right-rail-width)+1.5rem)] lg:transition-[padding-right] lg:duration-200 lg:motion-reduce:transition-none ${
					activePlan ? "max-w-none" : "max-w-6xl"
				}`}
			>
				{/* w-72, not w-64: at 16rem the assignment segmented control below
				    ("Created by me" / "Assigned to me" + counts) was wider than the
				    sidebar and its right end was clipped by the main card. */}
				<aside aria-label={t("tasks.myLists")} className="min-w-0 lg:w-72 lg:shrink-0">
					<nav className="flex min-w-0 max-w-full flex-wrap gap-1 pb-1 lg:flex-col lg:flex-nowrap lg:pr-4">
						<button type="button" onClick={() => setView("myday")} className={navItem(view === "myday")}>
							<Calendar04 size={17} className="shrink-0" />
							<span className="whitespace-nowrap">{t("tasks.myDay")}</span>
							<span className={navBadge}>{myDayCount}</span>
						</button>
						<button type="button" onClick={() => setView("all")} className={navItem(view === "all")}>
							<ListChecks size={17} className="shrink-0" />
							<span className="whitespace-nowrap">{t("tasks.all")}</span>
							<span className={navBadge}>{openCount((task) => !task.planId)}</span>
						</button>
						<button type="button" onClick={() => setView("starred")} className={navItem(view === "starred")}>
							<Star size={17} className="shrink-0" />
							<span className="whitespace-nowrap">{t("tasks.starred")}</span>
							<span className={navBadge}>{openCount((task) => task.starred && !task.planId)}</span>
						</button>

						{/* Assignment is a filter on top of the view above, not another
						    view: a segmented control, so only one nav item is ever
						    highlighted as the current view. */}
						{/* Full-width row of its own below lg (the nav wraps), so the
						    three chips are never cut off in a horizontal strip; on lg
						    min-w-0 + wrap keeps long locale labels inside the sidebar. */}
						<div className="flex basis-full items-center gap-1 rounded-full border border-line bg-surface p-1 shadow-2xs lg:mx-3 lg:mt-1 lg:grid lg:min-w-0 lg:max-w-full lg:basis-auto lg:grid-cols-1 lg:self-stretch lg:rounded-2xl" role="group" aria-label={t("tasks.assignee")}>
							{(["all", "mine", "assigned"] as const).map((filter) => (
								<button
									key={filter}
									type="button"
									onClick={() => setAssignment(filter)}
									aria-pressed={assignment === filter}
									className={`flex min-w-0 flex-1 items-center justify-center gap-1 rounded-full px-2 py-1 text-center text-[11px] leading-4 transition-[background-color,color,transform] duration-150 ease-[var(--ep-ease-out)] motion-reduce:transition-none active:scale-[0.97] lg:justify-between lg:text-left ${
										assignment === filter ? "bg-accent-tint font-semibold text-accent-strong ring-1 ring-inset ring-accent/40" : "text-fg-muted hover:bg-surface-muted hover:text-fg"
									}`}
								>
									<span className="min-w-0">{filter === "all" ? t("tasks.filterAll") : filter === "mine" ? t("tasks.filterMine") : t("tasks.filterAssigned")}</span>
									<span className="ml-1 shrink-0 rounded-full bg-surface-muted px-1 text-[10px] tabular-nums text-fg-muted">{assignmentCount(filter)}</span>
								</button>
							))}
						</div>
						<div className="mx-2 hidden border-t border-line lg:my-2 lg:block" />
						<p className="hidden px-5 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-fg-muted lg:block">
							{t("tasks.myLists")}
						</p>

						{lists.map((name) => {
							const count = openCount((task) => !task.planId && task.listName === name);
							const total = tasks.filter((task) => !task.planId && task.listName === name).length;
							return (
								<div key={name} className="group relative flex shrink-0 items-center lg:w-full" onContextMenu={(event) => {
								event.preventDefault();
								openContextMenu({
									x: event.clientX, y: event.clientY, label: listLabel(name),
									items: [
										{ label: t("contextMenu.open"), onSelect: () => setView(listView(name)) },
										{ label: t("tasks.newList"), icon: <Plus size={16} />, onSelect: () => setNewListOpen(true) },
										...(name !== DEFAULT_LIST && total === 0 ? [{ separator: true } as ContextMenuItem, { label: t("tasks.deleteList"), icon: <Trash2 size={16} />, danger: true, onSelect: () => void deleteList(name) }] : []),
									],
								});
							}}>
									<button type="button" onClick={() => setView(listView(name))} className={navItem(view === listView(name))}>
										<CheckCircle2 size={16} className="shrink-0" />
										<span className="min-w-0 max-w-40 truncate">{listLabel(name)}</span>
										<span className={navBadge}>{count}</span>
									</button>
									{name !== DEFAULT_LIST && total === 0 && (
										<button
											type="button"
											onClick={() => void deleteList(name)}
											title={t("tasks.deleteList")}
											aria-label={t("tasks.deleteList")}
											className="absolute right-1 rounded-full p-1 text-fg-subtle opacity-0 transition-opacity hover:text-danger focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
										>
											<Trash2 size={13} />
										</button>
									)}
								</div>
							);
						})}

						{newListOpen ? (
							<form onSubmit={(e) => void onCreateList(e)} className="flex shrink-0 items-center gap-1 lg:w-full lg:pl-3">
								<input
									autoFocus
									value={newListName}
									onChange={(e) => setNewListName(e.target.value)}
									placeholder={t("tasks.newListPlaceholder")}
									aria-label={t("tasks.newList")}
									maxLength={80}
									className="w-36 min-w-0 rounded-full border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent lg:flex-1"
								/>
								<button
									type="submit"
									title={t("tasks.createList")}
									aria-label={t("tasks.createList")}
									className="shrink-0 rounded-full bg-primary p-2 text-on-fill hover:bg-primary-hover"
								>
									<Plus size={15} />
								</button>
								<button
									type="button"
									onClick={() => setNewListOpen(false)}
									title={t("tasks.cancel")}
									aria-label={t("tasks.cancel")}
									className="shrink-0 rounded-full p-2 text-fg-muted hover:bg-surface-muted"
								>
									<X size={15} />
								</button>
							</form>
						) : (
							<button
								type="button"
								onClick={() => setNewListOpen(true)}
								className={`${navItem(false)} font-medium text-accent hover:bg-accent-tint`}
							>
								<Plus size={16} className="shrink-0" />
								<span className="whitespace-nowrap">{t("tasks.newList")}</span>
							</button>
						)}

						<div className="mx-2 hidden border-t border-line lg:my-2 lg:block" />
						<p className="hidden px-5 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-fg-muted lg:block">
							{t("tasks.plans")}
						</p>
						{plans.map((plan) => (
							<button
								key={plan.id}
								type="button"
								onClick={() => {
									setView(planView(plan.id));
									setPlanTab("board");
								}}
								onContextMenu={(event) => {
									event.preventDefault();
									openContextMenu({
										x: event.clientX, y: event.clientY, label: plan.name,
										items: [
											{ label: t("contextMenu.open"), onSelect: () => { setView(planView(plan.id)); setPlanTab("board"); } },
											...(plan.ownerId === meId ? [{
												label: t("tasks.editPlan"), icon: <Pencil size={16} />,
												onSelect: () => {
													setEditingPlanId(plan.id);
													setPlanDraft({ name: plan.name, color: plan.color, icon: plan.icon, memberIds: plan.members.filter((member) => member.role !== "owner").map((member) => member.id) });
												},
											}] : []),
											{ label: t("tasks.newPlan"), icon: <Plus size={16} />, onSelect: () => { setEditingPlanId(null); setPlanDraft({ name: "", color: "blue", icon: "board", memberIds: [] }); } },
											...(plan.ownerId === meId ? [{ separator: true } as ContextMenuItem, { label: t("tasks.deletePlan"), icon: <Trash2 size={16} />, danger: true, onSelect: () => void deletePlan(plan) }] : []),
										],
									});
								}}
								className={navItem(view === planView(plan.id))}
							>
								<span
									aria-hidden="true"
									className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-on-fill"
									style={{ background: PLAN_COLOR_VAR[plan.color] }}
								>
									<PlanGlyph icon={plan.icon} size={14} />
								</span>
								<span className="min-w-0 max-w-36 truncate">{plan.name}</span>
								<span className={navBadge}>{openCount((task) => task.planId === plan.id)}</span>
							</button>
						))}
						<button
							type="button"
							onClick={() => {
								setEditingPlanId(null);
								setPlanDraft({ name: "", color: "blue", icon: "board", memberIds: [] });
							}}
							className={`${navItem(false)} font-medium text-accent hover:bg-accent-tint`}
						>
							<Plus size={16} className="shrink-0" />
							<span className="whitespace-nowrap">{t("tasks.newPlan")}</span>
						</button>
						<button
							type="button"
							onClick={() => setShowPlanTemplates((open) => !open)}
							aria-expanded={showPlanTemplates}
							className={`${navItem(false)} font-medium text-accent hover:bg-accent-tint`}
						>
							<ListChecks size={16} className="shrink-0" />
							<span className="whitespace-nowrap">{t("tasks.planTemplates")}</span>
						</button>
					</nav>
				</aside>

				<main
					className="min-w-0 flex-1 rounded-2xl border border-line bg-surface p-4 shadow-2xs sm:p-5"
					onContextMenu={(event) => {
						if ((event.target as Element).closest("[data-task-item], input, textarea, select, [contenteditable], button, a")) return;
						event.preventDefault();
						openContextMenu({
							x: event.clientX, y: event.clientY, label: viewTitle,
							items: [
								...(!activePlan || planTab === "board" ? [{ label: t("contextMenu.newTask"), icon: <Plus size={16} />, onSelect: () => document.getElementById("tasks-new-title")?.focus() }] : []),
								{ label: t("tasks.newList"), icon: <ListChecks size={16} />, onSelect: () => setNewListOpen(true) },
								{ label: t("tasks.newPlan"), icon: <Columns2 size={16} />, onSelect: () => { setEditingPlanId(null); setPlanDraft({ name: "", color: "blue", icon: "board", memberIds: [] }); } },
								{ separator: true },
								{ label: t("tasks.completedSection", { count: completedTasks.length }), shortcut: showCompleted ? "✓" : undefined, onSelect: () => setShowCompleted((value) => !value) },
								{ label: t("contextMenu.reload"), icon: <RefreshCw size={16} />, onSelect: () => void reload() },
							],
						});
					}}
				>
					<div className="mb-4 flex flex-wrap items-center justify-between gap-2">
						<h1 className="flex items-center gap-2 text-xl font-medium">
							{activePlan && (
								<span
									aria-hidden="true"
									className="flex h-8 w-8 items-center justify-center rounded-xl text-on-fill"
									style={{ background: PLAN_COLOR_VAR[activePlan.color] }}
								>
									<PlanGlyph icon={activePlan.icon} size={17} />
								</span>
							)}
							{viewTitle}
						</h1>
						<span className="text-sm text-fg-muted">
							{t("tasks.counts", { active: activeTasks.length, completed: completedTasks.length })}
						</span>
					</div>

					{error && (
						<p role="alert" className="mb-4 rounded-xl border border-danger-line bg-danger-tint px-3 py-2 text-sm text-danger">
							{error}
						</p>
					)}

					<LocationRemindersPanel targetKind="task" targets={tasks.filter((task) => !task.completed).map((task) => ({ id: task.id, title: task.title }))} />

					{renderPlanForm()}

					{showPlanTemplates && (
						<section className="mb-4 rounded-2xl border border-line bg-surface-subtle p-4">
							<h2 className="mb-4 text-base font-medium text-fg">{t("tasks.planTemplates")}</h2>
							<TemplateGallery
								kind="task"
								creatingId={creatingTemplateId}
								onUse={(tpl) => void createPlanFromTemplate(tpl.id)}
								nameKeys={PLAN_TEMPLATE_KEYS}
								reloadKey={templateReloadKey}
							/>
						</section>
					)}

					{activePlan && (
						<div className="mb-4 flex flex-wrap items-center gap-3">
							<div className="flex rounded-full bg-surface-muted p-0.5" role="tablist" aria-label={activePlan.name}>
								<button
									type="button"
									role="tab"
									aria-selected={planTab === "board"}
									onClick={() => setPlanTab("board")}
									className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
										planTab === "board" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted hover:text-fg"
									}`}
								>
									<Columns2 size={15} /> {t("tasks.board")}
								</button>
								<button
									type="button"
									role="tab"
									aria-selected={planTab === "charts"}
									onClick={() => setPlanTab("charts")}
									className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
										planTab === "charts" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted hover:text-fg"
									}`}
								>
									<Activity size={15} /> {t("tasks.charts")}
								</button>
							</div>
							<div className="flex items-center gap-1" aria-label={t("tasks.planMembers")}>
								{activePlan.members.map((member) => (
									<span
										key={member.id}
										title={`${memberLabel(member)}${member.role === "owner" ? ` · ${t("tasks.planOwner")}` : ""}`}
										className="flex h-7 w-7 items-center justify-center rounded-full bg-accent-tint text-[11px] font-semibold text-accent-strong ring-2 ring-surface"
									>
										{memberInitials(member)}
									</span>
								))}
							</div>
							<SaveAsTemplateButton
								kind="task"
								label={t("tasks.savePlanAsTemplate")}
								defaultName={activePlan.name}
								getContent={() =>
									JSON.stringify(
										planTemplateContentFromPlan(
											activePlan,
											tasks.filter((task) => task.planId === activePlan.id),
										),
									)
								}
								onSaved={() => setTemplateReloadKey((key) => key + 1)}
								className="ml-auto whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium text-fg-muted transition-[transform,background-color] duration-150 hover:bg-surface-muted active:scale-[0.97]"
							/>
							{activePlan.ownerId === meId && (
								<button
									type="button"
									onClick={() => {
										setEditingPlanId(activePlan.id);
										setPlanDraft({
											name: activePlan.name,
											color: activePlan.color,
											icon: activePlan.icon,
											memberIds: activePlan.members
												.filter((member) => member.role !== "owner")
												.map((member) => member.id),
										});
									}}
									className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted"
								>
									<Pencil size={13} /> {t("tasks.editPlan")}
								</button>
							)}
						</div>
					)}

					{activePlan && renderPlanLabels(activePlan)}

					{(!activePlan || planTab === "board") && (
						<form onSubmit={(e) => void onCreate(e)} className="mb-4 space-y-2 rounded-xl border border-line bg-surface-subtle p-3">
							<div className="flex flex-wrap items-center gap-2">
								<input
									id="tasks-new-title"
								required
									value={title}
									onChange={(e) => setTitle(e.target.value)}
									placeholder={t("tasks.addPlaceholder")}
									maxLength={300}
									className="min-w-0 flex-1 basis-48 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium text-fg outline-none placeholder:font-normal placeholder:text-fg-subtle focus:border-accent"
								/>
								<DateField
									value={dueDate}
									onChange={(e) => setDueDate(e.target.value)}
									aria-label={t("tasks.dueDate")}
									containerClassName="w-auto" className="h-9 text-xs text-fg-secondary"
								/>
								<Select
									value={newAssigneeId}
									onChange={(e) => setNewAssigneeId(e.target.value)}
									aria-label={t("tasks.assignee")}
									className="h-9 text-xs text-fg-secondary"
								>
									{assigneeOptions(newAssigneeId, activePlan ? activePlan.members : members)}
								</Select>
								<Select
									value={newPriority}
									onChange={(e) => setNewPriority(e.target.value as TaskPriority)}
									aria-label={t("tasks.priority")}
									className="h-9 text-xs text-fg-secondary"
								>
									{TASK_PRIORITIES.map((priority) => (
										<option key={priority} value={priority}>
											{priorityLabel(priority)}
										</option>
									))}
								</Select>
								<button
									type="submit"
									className="inline-flex items-center gap-1 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-on-fill hover:bg-primary-hover"
								>
									<Plus size={14} /> {t("tasks.add")}
								</button>
							</div>
							<input
								value={notes}
								onChange={(e) => setNotes(e.target.value)}
								placeholder={t("tasks.detailsPlaceholder")}
								className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
							/>
						</form>
					)}

					<div className="relative mb-2">
						<Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-subtle" />
						<input
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder={t("tasks.searchPlaceholder")}
							aria-label={t("tasks.searchPlaceholder")}
							className="w-full rounded-full border border-line bg-surface-subtle py-2 pl-9 pr-9 text-sm text-fg outline-none placeholder:text-fg-subtle focus:border-accent focus:bg-surface"
						/>
						{query && (
							<button
								type="button"
								onClick={() => setQuery("")}
								title={t("tasks.cancel")}
								aria-label={t("tasks.cancel")}
								className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-fg-muted hover:bg-surface-muted"
							>
								<X size={14} />
							</button>
						)}
					</div>

					{loading ? (
						<p className="py-6 text-sm text-fg-muted">{t("tasks.loading")}</p>
					) : activePlan ? (
						planTab === "charts" ? (
							<PlanCharts plan={activePlan} tasks={visibleTasks} today={today} t={t} />
						) : (
							renderBoard(activePlan)
						)
					) : view === "myday" ? (
						renderMyDay()
					) : (
						<>
							{activeTasks.length === 0 ? (
								<p className="py-8 text-center text-sm text-fg-muted">
									{query.trim()
										? t("tasks.emptySearch", { query: query.trim() })
										: assignment !== "all"
											? t("tasks.emptyFilter")
											: view === "starred"
												? t("tasks.emptyStarred")
												: completedTasks.length === 0
													? t("tasks.emptyList")
													: t("tasks.empty")}
								</p>
							) : (
								<div className="divide-y divide-line-subtle">{activeTasks.map(renderTask)}</div>
							)}

							{completedTasks.length > 0 && (
								<section className="mt-2 border-t border-line pt-2">
									<button
										type="button"
										onClick={() => setShowCompleted((v) => !v)}
										aria-expanded={showCompleted}
										className="flex items-center gap-1.5 py-2 text-sm font-medium text-fg-muted hover:text-fg"
									>
										{showCompleted ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
										{t("tasks.completedSection", { count: completedTasks.length })}
									</button>
									{showCompleted && (
										<div className="divide-y divide-line-subtle">
											{completedTasks.map((task) => (
												<div key={task.id} data-task-item={task.id} onContextMenu={taskContextMenu(task)} className="flex items-center gap-3 py-2.5 opacity-75">
													<button
														type="button"
														onClick={() => void patchTask(task, { completed: false })}
														title={t("tasks.markActive")}
														aria-label={t("tasks.markActive")}
														className="shrink-0 text-accent"
													>
														<CheckCircle2 size={20} />
													</button>
													<span className="min-w-0 flex-1 truncate text-sm text-fg-muted line-through">
														{task.title}
													</span>
													{task.assignee && personChip(task.assignee, memberLabel(task.assignee))}
													{task.starred && <Star size={15} weight="fill" className="shrink-0 text-amber-500" />}
													{(!meId || task.ownerId === meId) && (
													<button
														type="button"
														onClick={() => void deleteTask(task.id)}
														title={t("tasks.delete")}
														aria-label={t("tasks.delete")}
														className="shrink-0 rounded-full p-1.5 text-fg-subtle hover:bg-surface-muted hover:text-danger"
													>
														<Trash2 size={15} />
													</button>
													)}
												</div>
											))}
										</div>
									)}
								</section>
							)}
						</>
					)}
				</main>
			</div>
			<WorkspaceImagePicker
				open={taskImagePickerTarget !== null}
				onClose={() => setTaskImagePickerTarget(null)}
				contextType="task"
				onPick={(img) => {
					const token = `![${img.alt || "image"}](${img.url})`;
					if (taskImagePickerTarget === "edit") {
						setEditDraft((d) => ({ ...d, notes: d.notes ? `${d.notes}\n${token}` : token }));
					} else {
						setNotes((prev) => (prev ? `${prev}\n${token}` : token));
					}
				}}
			/>
		</div>
	);
}
