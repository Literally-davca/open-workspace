"use client";

/*
 * OpenAutomate UI, shared by the sub-routes (plan phase 4):
 *   /automate            flow list (+ inline editor for a new/template draft)
 *   /automate/[id]       the dedicated flow editor
 *   /automate/templates  templates + AI flow proposals
 *   /automate/runs       run history across my flows
 *   /automate/approvals  pending approvals
 * Definitions are edited as the same JSON the server validates; nothing here
 * can create a shape the catalog does not describe.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import {
	ArrowDown,
	ArrowUp,
	Check,
	Copy,
	Pencil,
	Play,
	Plus,
	RefreshCw,
	Sparkles,
	Trash2,
	X,
} from "@/components/icons";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { openContextMenu } from "@/components/context-menu";
import { useLanguage } from "@/components/language-provider";
import { Checkbox, confirmDestructive, confirmDialog, Select, Switch } from "@/design-system";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import {
	AUTOMATE_TEMPLATES,
	CONDITION_OPERATORS,
	STEP_CATALOG,
	TRIGGER_CATALOG,
	definitionSendsMail,
	validateCodeSyntax,
	type AutomateConditionOperator,
	type AutomateDefinition,
	type AutomateField,
	type AutomateStep,
	type AutomateStepType,
	type AutomateTriggerType,
} from "@/lib/automate/definition";
import type { TranslationKey } from "@/lib/i18n/types";

type Flow = {
	id: string;
	ownerId: string;
	name: string;
	description: string;
	enabled: boolean;
	definition: AutomateDefinition | null;
	triggerType: string;
	hasWebhookToken: boolean;
	lastRunAt: number | null;
	updatedAt: number;
	sharedViewerIds: string[];
};

type Approval = {
	id: string;
	runId: string;
	flowId: string;
	flowName: string;
	title: string;
	details: string;
	expiresAt: number;
	createdAt: number;
};

type StepResult = {
	stepId: string;
	type: string;
	status: string;
	durationMs: number;
	input: Record<string, string>;
	output?: Record<string, unknown>;
	error?: string;
	note?: string;
};

type Run = {
	id: string;
	flowId?: string;
	flowName?: string;
	status: string;
	triggerType: string;
	steps: StepResult[];
	error: string | null;
	startedAt: number;
	durationMs: number | null;
};

type Draft = {
	flowId: string | null;
	name: string;
	description: string;
	enabled: boolean;
	definition: AutomateDefinition;
	shareEmails: string;
	readOnly: boolean;
};

const emptyDefinition = (): AutomateDefinition => ({
	version: 1,
	trigger: { type: "manual", params: {} },
	steps: [],
	variables: {},
});

const inputClass =
	"w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-fg outline-none transition-colors focus:border-accent";
const labelClass = "mb-1 block text-xs font-medium text-fg-secondary";
const primaryButton =
	"inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-fill transition-[transform,background-color] duration-150 hover:bg-primary-hover active:scale-[0.97] disabled:opacity-50";
const ghostButton =
	"inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-surface-muted active:scale-[0.97] disabled:opacity-50";

export type AutomateView = "flows" | "editor" | "templates" | "runs" | "approvals";

export function AutomateApp({ view = "flows", flowId }: { view?: AutomateView; flowId?: string }) {
	const router = useRouter();
	const { t, locale } = useLanguage();
	const cs = locale === "cs";
	const pick = useCallback((entry: { en: string; cs: string }) => (cs ? entry.cs : entry.en), [cs]);

	const [flows, setFlows] = useState<Flow[]>([]);
	const [approvals, setApprovals] = useState<Approval[]>([]);
	const [meId, setMeId] = useState("");
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [draft, setDraft] = useState<Draft | null>(null);
	const [dirty, setDirty] = useState(false);
	const [saving, setSaving] = useState(false);
	const [running, setRunning] = useState(false);
	const [runs, setRuns] = useState<Run[]>([]);
	const [runsLoading, setRunsLoading] = useState(false);
	const [runsError, setRunsError] = useState(false);
	const [openRunId, setOpenRunId] = useState<string | null>(null);
	const runsSectionRef = useRef<HTMLElement | null>(null);
	const [webhookToken, setWebhookToken] = useState("");
	const [aiDescription, setAiDescription] = useState("");
	const [aiBusy, setAiBusy] = useState(false);
	const [addStepType, setAddStepType] = useState<AutomateStepType>("create_task");

	// The inline banner lives at the top of a long editor, so an error from
	// Save/Run at the bottom (e.g. a code-step timeout) landed off-screen.
	// Every error/notice therefore also goes through a toast, which is
	// visible wherever the page is scrolled; the banner stays as the
	// persistent copy.
	const showError = useCallback((message: string) => {
		setError(message);
		setNotice("");
		toast.error(message, { id: "automate-error" });
	}, []);
	const showNotice = useCallback((message: string) => {
		setNotice(message);
		setError("");
		toast.success(message, { id: "automate-notice" });
	}, []);

	const load = useCallback(async () => {
		try {
			const response = await authFetch("/api/workspace/automate");
			if (!response.ok) throw new Error("load failed");
			const data = (await response.json()) as { flows: Flow[]; approvals: Approval[]; meId: string };
			setFlows(data.flows);
			setApprovals(data.approvals);
			setMeId(data.meId);
			setError("");
		} catch {
			showError(t("automate.loadError"));
		} finally {
			setLoading(false);
		}
	}, [showError, t]);

	useEffect(() => {
		void load();
	}, [load]);

	const loadRuns = useCallback(async (flowId: string): Promise<Run[] | null> => {
		setRunsLoading(true);
		try {
			const response = await authFetch(`/api/workspace/automate/${flowId}/runs?limit=30`);
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const data = (await response.json()) as { runs: Run[] };
			setRuns(data.runs);
			setRunsError(false);
			return data.runs;
		} catch {
			// A failed history load must not look like "no runs yet".
			setRunsError(true);
			return null;
		} finally {
			setRunsLoading(false);
		}
	}, []);

	const openFlow = useCallback(
		(flow: Flow) => {
			setDraft({
				flowId: flow.id,
				name: flow.name,
				description: flow.description,
				enabled: flow.enabled,
				definition: flow.definition ?? emptyDefinition(),
				shareEmails: "",
				readOnly: flow.ownerId !== meId,
			});
			setDirty(false);
			setWebhookToken("");
			setNotice("");
			setRuns([]);
			setRunsError(false);
			setOpenRunId(null);
			void loadRuns(flow.id);
		},
		[loadRuns, meId],
	);

	const startDraft = useCallback((name: string, definition: AutomateDefinition) => {
		setDraft({
			flowId: null,
			name,
			description: "",
			enabled: false,
			definition: JSON.parse(JSON.stringify(definition)) as AutomateDefinition,
			shareEmails: "",
			readOnly: false,
		});
		setDirty(true);
		setRuns([]);
		setRunsError(false);
		setOpenRunId(null);
		setWebhookToken("");
		setNotice("");
	}, []);

	const [allRuns, setAllRuns] = useState<Run[]>([]);
	const [allRunsLoading, setAllRunsLoading] = useState(false);

	// /automate/[id]: open the addressed flow once the list has loaded.
	const openedFlowIdRef = useRef("");
	useEffect(() => {
		if (view !== "editor" || !flowId || loading || openedFlowIdRef.current === flowId) return;
		const flow = flows.find((item) => item.id === flowId);
		if (flow) {
			openedFlowIdRef.current = flowId;
			openFlow(flow);
		}
	}, [view, flowId, loading, flows, openFlow]);

	// /automate/runs: recent runs across my flows (bounded fan-out).
	useEffect(() => {
		if (view !== "runs" || loading) return;
		let cancelled = false;
		setAllRunsLoading(true);
		void (async () => {
			const mine = flows.filter((flow) => flow.ownerId === meId).slice(0, 20);
			const batches = await Promise.all(mine.map(async (flow) => {
				const response = await authFetch(`/api/workspace/automate/${flow.id}/runs?limit=10`).catch(() => null);
				if (!response?.ok) return [] as Run[];
				const data = (await response.json().catch(() => ({}))) as { runs?: Run[] };
				return (data.runs ?? []).map((run) => ({ ...run, flowId: flow.id, flowName: flow.name }));
			}));
			if (!cancelled) {
				setAllRuns(batches.flat().sort((a, b) => b.startedAt - a.startedAt).slice(0, 100));
				setAllRunsLoading(false);
			}
		})();
		return () => { cancelled = true; };
	}, [view, loading, flows, meId]);


	// Leaving with unsaved changes warns first: browser-level navigation via
	// beforeunload, in-app flow switches via confirmDiscard below.
	useEffect(() => {
		if (!dirty) return;
		const onBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = "";
		};
		window.addEventListener("beforeunload", onBeforeUnload);
		return () => window.removeEventListener("beforeunload", onBeforeUnload);
	}, [dirty]);

	const confirmDiscard = useCallback(async () => {
		if (!dirty) return true;
		return confirmDialog(t("automate.discardConfirm"));
	}, [dirty, t]);

	const mutate = useCallback((change: (draft: Draft) => Draft) => {
		setDraft((current) => (current ? change(current) : current));
		setDirty(true);
	}, []);

	const triggerEntry = useMemo(
		() => TRIGGER_CATALOG.find((entry) => entry.type === draft?.definition.trigger.type) ?? TRIGGER_CATALOG[0],
		[draft],
	);

	async function save() {
		if (!draft || draft.readOnly) return;
		// Broken App Script code must not save (the server rejects it too);
		// point at the offending step instead of failing at the top banner.
		const badStepIndex = draft.definition.steps.findIndex(
			(step) => step.type === "code" && step.params.code && validateCodeSyntax(step.params.code),
		);
		if (badStepIndex >= 0) {
			const step = draft.definition.steps[badStepIndex];
			showError(t("automate.codeSyntaxError", {
				step: badStepIndex + 1,
				message: validateCodeSyntax(step.params.code) ?? "",
			}));
			const card = document.getElementById(`automate-step-${badStepIndex}`);
			card?.scrollIntoView({ behavior: "smooth", block: "center" });
			card?.querySelector("textarea")?.focus({ preventScroll: true });
			return;
		}
		setSaving(true);
		setError("");
		try {
			const payload = {
				name: draft.name,
				description: draft.description,
				enabled: draft.enabled,
				definition: draft.definition,
				...(draft.shareEmails.trim()
					? { sharedWithEmails: draft.shareEmails.split(/[,\s]+/).filter(Boolean) }
					: {}),
			};
			const response = await authFetch(
				draft.flowId ? `/api/workspace/automate/${draft.flowId}` : "/api/workspace/automate",
				{
					method: draft.flowId ? "PATCH" : "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload),
				},
			);
			const data = (await response.json().catch(() => ({}))) as {
				flow?: Flow;
				webhookToken?: string;
				error?: string;
			};
			if (!response.ok || !data.flow) throw new Error(data.error ?? t("automate.saveError"));
			if (data.webhookToken) setWebhookToken(data.webhookToken);
			setDirty(false);
			// Upsert into the list from the save response itself, so the list
			// is never stale even if the reload below fails or is slow; the
			// reload then reconciles shares/approvals.
			const savedFlow = data.flow;
			setFlows((current) => [savedFlow, ...current.filter((item) => item.id !== savedFlow.id)]);
			await load();
			openFlow(savedFlow);
			// openFlow clears the notice, so set it after reopening.
			showNotice(t("automate.saved"));
			if (data.webhookToken) setWebhookToken(data.webhookToken);
		} catch (saveError) {
			showError(saveError instanceof Error ? saveError.message : t("automate.saveError"));
		} finally {
			setSaving(false);
		}
	}

	async function toggleEnabled(flow: Flow, enabled: boolean) {
		if (flow.ownerId !== meId) return;
		setFlows((current) => current.map((item) => (item.id === flow.id ? { ...item, enabled } : item)));
		if (draft?.flowId === flow.id) setDraft({ ...draft, enabled });
		const response = await authFetch(`/api/workspace/automate/${flow.id}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ enabled }),
		}).catch(() => null);
		if (!response?.ok) {
			showError(t("automate.saveError"));
			void load();
		}
	}

	async function reportRun(flowId: string, data: { status?: string; run?: Run | null }) {
		const run = data.run ?? null;
		const status = data.status ?? run?.status ?? "";
		await loadRuns(flowId);
		await load();
		if (run) setOpenRunId(run.id);
		if (status === "failed" || status === "rejected") {
			// The run error (e.g. "Code step timed out after 5s") is the
			// headline, not a "finished" notice at the top of the page.
			showError(run?.error || t("automate.runStarted", { status: statusLabel(status) }));
		} else {
			showNotice(t("automate.runStarted", { status: statusLabel(status) }));
		}
		requestAnimationFrame(() => {
			runsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
		});
	}

	async function runTest() {
		if (!draft?.flowId) return;
		setRunning(true);
		setError("");
		try {
			const response = await authFetch(`/api/workspace/automate/${draft.flowId}/run`, { method: "POST" });
			const data = (await response.json().catch(() => ({}))) as { status?: string; error?: string; run?: Run | null };
			if (!response.ok) throw new Error(data.error ?? t("automate.saveError"));
			await reportRun(draft.flowId, data);
		} catch (runError) {
			showError(runError instanceof Error ? runError.message : t("automate.saveError"));
		} finally {
			setRunning(false);
		}
	}

	async function deleteFlow() {
		if (!draft?.flowId || draft.readOnly) return;
		if (!(await confirmDestructive(t("automate.deleteConfirm")))) return;
		const response = await authFetch(`/api/workspace/automate/${draft.flowId}`, { method: "DELETE" }).catch(() => null);
		if (response?.ok) {
			setFlows((current) => current.filter((item) => item.id !== draft.flowId));
			setDraft(null);
			setRuns([]);
			await load();
		} else {
			showError(t("automate.saveError"));
		}
	}

	async function runFlowNow(flow: Flow) {
		const response = await authFetch(`/api/workspace/automate/${flow.id}/run`, { method: "POST" }).catch(() => null);
		const data = (await response?.json().catch(() => ({}))) as { status?: string; error?: string; run?: Run | null };
		if (response?.ok) {
			if (draft?.flowId === flow.id) {
				await reportRun(flow.id, data);
			} else if (data.status === "failed" || data.status === "rejected") {
				showError(data.run?.error || t("automate.runStarted", { status: statusLabel(data.status) }));
				await load();
			} else {
				showNotice(t("automate.runStarted", { status: statusLabel(data.status ?? "") }));
				await load();
			}
		} else {
			showError(data.error ?? t("automate.saveError"));
		}
	}

	async function deleteFlowById(flow: Flow) {
		if (flow.ownerId !== meId) return;
		if (!(await confirmDestructive(t("automate.deleteConfirm")))) return;
		const response = await authFetch(`/api/workspace/automate/${flow.id}`, { method: "DELETE" }).catch(() => null);
		if (response?.ok) {
			setFlows((current) => current.filter((item) => item.id !== flow.id));
			if (draft?.flowId === flow.id) { setDraft(null); setRuns([]); }
			await load();
		} else {
			showError(t("automate.saveError"));
		}
	}

	async function rotateToken() {
		if (!draft?.flowId) return;
		const response = await authFetch(`/api/workspace/automate/${draft.flowId}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ rotateWebhookToken: true }),
		}).catch(() => null);
		const data = (await response?.json().catch(() => ({}))) as { webhookToken?: string };
		if (data.webhookToken) setWebhookToken(data.webhookToken);
		else showError(t("automate.saveError"));
	}

	async function proposeWithAi() {
		if (!aiDescription.trim()) return;
		if (!(await confirmDiscard())) return;
		setAiBusy(true);
		setError("");
		try {
			const response = await authFetch("/api/workspace/automate/ai-propose", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ description: aiDescription, locale }),
			});
			const data = (await response.json().catch(() => ({}))) as {
				name?: string;
				definition?: AutomateDefinition;
				error?: string;
			};
			if (!response.ok || !data.definition) throw new Error(data.error ?? t("automate.aiError"));
			startDraft(data.name ?? t("automate.newFlow"), data.definition);
			showNotice(t("automate.aiDraftNote"));
		} catch (aiError) {
			showError(aiError instanceof Error ? aiError.message : t("automate.aiError"));
		} finally {
			setAiBusy(false);
		}
	}

	async function decide(approval: Approval, decision: "approved" | "rejected") {
		const response = await authFetch("/api/workspace/automate/approvals", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ approvalId: approval.id, decision }),
		}).catch(() => null);
		if (response?.ok) {
			await load();
			if (draft?.flowId) await loadRuns(draft.flowId);
		} else {
			showError(t("automate.saveError"));
		}
	}

	async function retry(run: Run) {
		const response = await authFetch(`/api/workspace/automate/runs/${run.id}/retry`, { method: "POST" }).catch(() => null);
		const data = (await response?.json().catch(() => ({}))) as { status?: string; error?: string; run?: Run | null };
		if (response?.ok && draft?.flowId) {
			await reportRun(draft.flowId, data);
		} else {
			showError(data.error ?? t("automate.saveError"));
		}
	}

	function statusLabel(status: string): string {
		const key = `automate.status.${status}` as TranslationKey;
		const label = t(key);
		return label === key ? status : label;
	}

	function formatDate(ms: number | null): string {
		if (!ms) return t("automate.neverRan");
		return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));
	}

	function renderField(
		fieldDef: AutomateField,
		value: string,
		onChange: (value: string) => void,
		disabled: boolean,
		options: { invalid?: boolean; code?: boolean } = {},
	) {
		const common = { value, disabled, "aria-label": pick(fieldDef) } as const;
		if (fieldDef.kind === "select") {
			return (
				<Select {...common} onChange={(event) => onChange(event.target.value)} className="w-full py-1.5 text-sm">
					{(fieldDef.options ?? []).map((option) => (
						<option key={option.value} value={option.value}>
							{pick(option)}
						</option>
					))}
				</Select>
			);
		}
		if (fieldDef.kind === "textarea") {
			return (
				<textarea
					{...common}
					rows={options.code ? 8 : 3}
					placeholder={fieldDef.placeholder}
					onChange={(event) => onChange(event.target.value)}
					aria-invalid={options.invalid || undefined}
					spellCheck={options.code ? false : undefined}
					className={`${inputClass}${options.code ? " font-mono text-[13px] leading-relaxed" : ""}${options.invalid ? " border-danger focus:border-danger" : ""}`}
				/>
			);
		}
		return (
			<input
				{...common}
				type={fieldDef.kind === "number" ? "number" : fieldDef.kind === "time" ? "time" : "text"}
				placeholder={fieldDef.placeholder}
				onChange={(event) => onChange(event.target.value)}
				className={inputClass}
			/>
		);
	}

	function updateStep(index: number, change: (step: AutomateStep) => AutomateStep) {
		mutate((current) => ({
			...current,
			definition: {
				...current.definition,
				steps: current.definition.steps.map((step, i) => (i === index ? change(step) : step)),
			},
		}));
	}

	const myFlows = flows.filter((flow) => flow.ownerId === meId);
	const sharedFlows = flows.filter((flow) => flow.ownerId !== meId);
	const sendsMail = draft ? definitionSendsMail(draft.definition) : false;

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader
				sticky
				icon={WORKSPACE_APP_ICONS.automate}
				title={t("apps.automate")}
				href="/automate"
				search={<HeaderPaletteSearch placeholder={t("tasks.searchWorkspace")} />}
			/>
			<div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 max-md:pb-24 sm:px-6 lg:flex-row lg:gap-6 lg:py-6">
				{/* ---------------------------------------------------------- list */}
				<aside className="lg:w-80 lg:shrink-0">
					<p className="mb-3 text-sm text-fg-muted">{t("automate.subtitle")}</p>
					<nav aria-label={t("apps.automate")} className="mb-4 flex flex-wrap gap-1.5 lg:flex-col lg:items-stretch">
						{([
							{ href: "/automate", label: t("automate.myFlows"), active: view === "flows" || view === "editor" },
							{ href: "/automate/templates", label: t("automate.templates"), active: view === "templates" },
							{ href: "/automate/runs", label: t("automate.runs"), active: view === "runs" },
							{ href: "/automate/approvals", label: `${t("automate.approvals")}${approvals.length ? ` (${approvals.length})` : ""}`, active: view === "approvals" },
						] as const).map((item) => (
							<Link
								key={item.href}
								href={item.href}
								aria-current={item.active ? "page" : undefined}
								className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors lg:rounded-xl ${item.active ? "bg-accent-tint text-accent-strong" : "text-fg-secondary hover:bg-surface-muted"}`}
							>
								{item.label}
							</Link>
						))}
					</nav>
					<button type="button" className={primaryButton} onClick={() => void confirmDiscard().then((ok) => { if (ok) startDraft(t("automate.newFlow"), emptyDefinition()); })}>
						<Plus size={14} /> {t("automate.newFlow")}
					</button>

					{(view === "flows" || view === "editor") && approvals.length > 0 && (
						<section className="ep-popover-in mt-5 rounded-2xl border border-line bg-surface p-3 shadow-sm">
							<h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">
								{t("automate.approvals")} ({approvals.length})
							</h2>
							<div className="space-y-3">
								{approvals.map((approval) => (
									<div key={approval.id} className="rounded-xl bg-surface-subtle p-3" onContextMenu={(event) => {
										event.preventDefault(); event.stopPropagation();
										openContextMenu({ x: event.clientX, y: event.clientY, label: approval.title, items: [
											{ label: t("automate.approve"), icon: <Check size={15} />, onSelect: () => void decide(approval, "approved") },
											{ label: t("contextMenu.copyDetails"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText([approval.title, approval.details].filter(Boolean).join("\n")).catch(() => undefined) },
											{ separator: true },
											{ label: t("automate.reject"), icon: <X size={15} />, danger: true, onSelect: () => void decide(approval, "rejected") },
										] });
									}}>
										<p className="text-sm font-medium text-fg">{approval.title}</p>
										<p className="text-xs text-fg-muted">
											{approval.flowName} · {t("automate.approvalExpires", { date: formatDate(approval.expiresAt) })}
										</p>
										{approval.details && (
											<p className="mt-1 whitespace-pre-wrap text-xs text-fg-secondary">{approval.details}</p>
										)}
										<div className="mt-2 flex gap-2">
											<button type="button" className={primaryButton} onClick={() => void decide(approval, "approved")}>
												<Check size={14} /> {t("automate.approve")}
											</button>
											<button type="button" className={ghostButton} onClick={() => void decide(approval, "rejected")}>
												<X size={14} /> {t("automate.reject")}
											</button>
										</div>
									</div>
								))}
							</div>
						</section>
					)}

					{(view === "flows" || view === "editor") && (
					<section className="mt-5">
						<h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("automate.myFlows")}</h2>
						{loading && <p className="text-sm text-fg-muted">{t("automate.loading")}</p>}
						{!loading && flows.length === 0 && <p className="text-sm text-fg-muted">{t("automate.emptyFlows")}</p>}
						<div className="space-y-2">
							{[...myFlows, ...sharedFlows].map((flow) => {
								const entry = TRIGGER_CATALOG.find((item) => item.type === flow.triggerType);
								const active = draft?.flowId === flow.id;
								return (
									<div
										key={flow.id}
										className={`rounded-2xl border p-3 transition-colors ${active ? "border-accent bg-accent-tint" : "border-line bg-surface hover:bg-surface-subtle"}`}
										onContextMenu={(event) => {
											event.preventDefault();
											event.stopPropagation();
											const own = flow.ownerId === meId;
											openContextMenu({
												x: event.clientX, y: event.clientY, label: flow.name,
												items: [
													{ label: t("contextMenu.open"), icon: <Pencil size={15} />, onSelect: () => void confirmDiscard().then((ok) => { if (ok) router.push(`/automate/${flow.id}`); }) },
													...(own ? [{ label: t("automate.runTest"), icon: <Play size={15} />, onSelect: () => void runFlowNow(flow) }] : []),
													{ label: t("contextMenu.copyName"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(flow.name).catch(() => undefined) },
													...(own ? [
														{ separator: true } as const,
														{ label: flow.enabled ? t("automate.disabled") : t("automate.enabled"), icon: <Check size={15} />, onSelect: () => void toggleEnabled(flow, !flow.enabled) },
														{ label: t("contextMenu.duplicate"), icon: <Copy size={15} />, onSelect: () => void confirmDiscard().then((ok) => { if (ok) startDraft(t("drive.copyOf", { name: flow.name }), flow.definition ?? emptyDefinition()); }) },
														{ label: t("common.delete"), icon: <Trash2 size={15} />, danger: true, onSelect: () => void deleteFlowById(flow) },
													] : []),
												],
											});
										}}
									>
										<div className="flex items-start gap-2">
											<button type="button" className="min-w-0 flex-1 text-left" onClick={() => void confirmDiscard().then((ok) => { if (ok) router.push(`/automate/${flow.id}`); })}>
												<span className="block truncate text-sm font-medium text-fg">{flow.name}</span>
												<span className="block text-xs text-fg-muted">
													{entry ? pick(entry) : flow.triggerType}
													{flow.ownerId !== meId ? ` · ${t("automate.readOnly")}` : ""}
												</span>
												<span className="block text-xs text-fg-muted">
													{flow.lastRunAt ? t("automate.lastRun", { date: formatDate(flow.lastRunAt) }) : t("automate.neverRan")}
												</span>
											</button>
											<Switch
												checked={flow.enabled}
												disabled={flow.ownerId !== meId}
												aria-label={`${flow.name}: ${flow.enabled ? t("automate.enabled") : t("automate.disabled")}`}
												onCheckedChange={(enabled) => void toggleEnabled(flow, enabled)}
											/>
										</div>
									</div>
								);
							})}
						</div>
					</section>
					)}

					{(view === "flows" || view === "templates") && (
					<>
					<section className="mt-5">
						<h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("automate.templates")}</h2>
						<div className="space-y-2">
							{AUTOMATE_TEMPLATES.map((template) => (
								<button
									key={template.id}
									type="button"
									className="w-full rounded-2xl border border-line bg-surface p-3 text-left transition-[transform,background-color] duration-150 hover:bg-surface-subtle active:scale-[0.99]"
									onClick={() => void confirmDiscard().then((ok) => { if (ok) startDraft(cs ? template.flowNameCs : template.flowNameEn, template.definition); })}
								>
									<span className="block text-sm font-medium text-fg">{pick(template)}</span>
									<span className="block text-xs text-fg-muted">{cs ? template.descriptionCs : template.descriptionEn}</span>
								</button>
							))}
						</div>
					</section>

					<section className="mt-5 rounded-2xl border border-line bg-surface p-3 shadow-sm">
						<h2 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">
							<Sparkles size={14} /> {t("automate.aiTitle")}
						</h2>
						<textarea
							value={aiDescription}
							onChange={(event) => setAiDescription(event.target.value)}
							placeholder={t("automate.aiPlaceholder")}
							rows={3}
							className={inputClass}
							aria-label={t("automate.aiTitle")}
						/>
						<button type="button" className={`${primaryButton} mt-2`} disabled={aiBusy || !aiDescription.trim()} onClick={() => void proposeWithAi()}>
							<Sparkles size={14} /> {aiBusy ? t("automate.aiProposing") : t("automate.aiPropose")}
						</button>
					</section>
					</>
					)}
				</aside>

				{/* -------------------------------------------------------- editor */}
				<main className="min-w-0 flex-1">
					{error && (
						<p role="alert" className="ep-popover-in mb-3 rounded-xl bg-danger-tint px-3 py-2 text-sm text-danger">
							{error}
						</p>
					)}
					{notice && (
						<p className="ep-popover-in mb-3 rounded-xl bg-accent-tint px-3 py-2 text-sm text-accent-strong">{notice}</p>
					)}
					{view === "approvals" && (
						<section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
							<h2 className="mb-3 text-sm font-semibold text-fg">{t("automate.approvals")} ({approvals.length})</h2>
							{loading && <p className="text-sm text-fg-muted">{t("automate.loading")}</p>}
							{!loading && approvals.length === 0 && <p className="text-sm text-fg-muted">{t("automate.noRuns")}</p>}
							<div className="space-y-3">
								{approvals.map((approval) => (
									<div key={approval.id} className="rounded-xl bg-surface-subtle p-3">
										<p className="text-sm font-medium text-fg">{approval.title}</p>
										<p className="text-xs text-fg-muted">
											{approval.flowName} · {t("automate.approvalExpires", { date: formatDate(approval.expiresAt) })}
										</p>
										{approval.details && <p className="mt-1 whitespace-pre-wrap text-xs text-fg-secondary">{approval.details}</p>}
										<div className="mt-2 flex gap-2">
											<button type="button" className={primaryButton} onClick={() => void decide(approval, "approved")}>
												<Check size={14} /> {t("automate.approve")}
											</button>
											<button type="button" className={ghostButton} onClick={() => void decide(approval, "rejected")}>
												<X size={14} /> {t("automate.reject")}
											</button>
										</div>
									</div>
								))}
							</div>
						</section>
					)}
					{view === "runs" && (
						<section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
							<h2 className="mb-3 text-sm font-semibold text-fg">{t("automate.runs")}</h2>
							{(loading || allRunsLoading) && <p className="text-sm text-fg-muted">{t("automate.loading")}</p>}
							{!loading && !allRunsLoading && allRuns.length === 0 && <p className="text-sm text-fg-muted">{t("automate.noRuns")}</p>}
							<div className="space-y-2">
								{allRuns.map((run) => (
									<div key={`${run.flowId}-${run.id}`} className="rounded-xl bg-surface-subtle p-3">
										<div className="flex flex-wrap items-center gap-2 text-sm">
											<span className={`rounded-full px-2 py-0.5 text-xs font-medium ${run.status === "succeeded" ? "bg-accent-tint text-accent-strong" : run.status === "failed" || run.status === "rejected" ? "bg-danger-tint text-danger" : "bg-surface-muted text-fg-secondary"}`}>
												{statusLabel(run.status)}
											</span>
											{run.flowId ? (
												<Link href={`/automate/${run.flowId}`} className="font-medium text-fg hover:underline">{run.flowName}</Link>
											) : (
												<span className="font-medium text-fg">{run.flowName}</span>
											)}
											<span className="text-fg-secondary">{formatDate(run.startedAt)}</span>
											{run.durationMs !== null && <span className="text-xs text-fg-muted">{(run.durationMs / 1000).toFixed(1)} s</span>}
										</div>
										{run.error && <p className="mt-1 text-xs text-danger">{run.error}</p>}
									</div>
								))}
							</div>
						</section>
					)}
					{(view === "flows" || view === "editor" || view === "templates") && !draft && (
						<div className="flex min-h-80 flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-surface px-6 py-12 text-center lg:min-h-[calc(100dvh-10rem)]">
							<img src={WORKSPACE_APP_ICONS.automate} alt="" className="h-14 w-14" />
							<p className="mt-4 max-w-md text-base font-medium text-fg">{t("automate.selectFlow")}</p>
							<p className="mt-1 max-w-md text-sm text-fg-muted">{flows.length === 0 ? t("automate.emptyFlows") : t("automate.subtitle")}</p>
							<button type="button" className={`${primaryButton} mt-5`} onClick={() => void confirmDiscard().then((ok) => { if (ok) startDraft(t("automate.newFlow"), emptyDefinition()); })}>
								<Plus size={14} /> {t("automate.newFlow")}
							</button>
						</div>
					)}

					{(view === "flows" || view === "editor" || view === "templates") && draft && (
						<div className="ep-popover-in space-y-4">
							<section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
								<div className="flex flex-wrap items-center gap-3">
									<div className="min-w-56 flex-1">
										<label className={labelClass} htmlFor="automate-name">{t("automate.name")}</label>
										<input
											id="automate-name"
											value={draft.name}
											disabled={draft.readOnly}
											onChange={(event) => mutate((current) => ({ ...current, name: event.target.value }))}
											className={inputClass}
										/>
									</div>
									<label className="flex items-center gap-2 text-sm text-fg-body">
										<Switch
											checked={draft.enabled}
											disabled={draft.readOnly}
											aria-label={t("automate.enabled")}
											onCheckedChange={(enabled) => mutate((current) => ({ ...current, enabled }))}
										/>
										{draft.enabled ? t("automate.enabled") : t("automate.disabled")}
									</label>
									{dirty && <span className="text-xs text-fg-muted">{t("automate.unsaved")}</span>}
									{draft.readOnly && (
										<span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-fg-secondary">
											{t("automate.readOnly")}
										</span>
									)}
								</div>
								<div className="mt-3">
									<label className={labelClass} htmlFor="automate-description">{t("automate.description")}</label>
									<input
										id="automate-description"
										value={draft.description}
										disabled={draft.readOnly}
										onChange={(event) => mutate((current) => ({ ...current, description: event.target.value }))}
										className={inputClass}
									/>
								</div>
								{!draft.readOnly && (
									<div className="mt-3">
										<label className={labelClass} htmlFor="automate-share">{t("automate.shareWith")}</label>
										<input
											id="automate-share"
											value={draft.shareEmails}
											onChange={(event) => mutate((current) => ({ ...current, shareEmails: event.target.value }))}
											className={inputClass}
											placeholder="colleague@example.com"
										/>
									</div>
								)}
								{sendsMail && (
									<p className="mt-3 rounded-xl bg-surface-muted px-3 py-2 text-xs text-fg-secondary">
										{t("automate.sendsMailWarning")}
									</p>
								)}
							</section>

							{/* trigger */}
							<section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
								<h2 className="mb-2 text-sm font-semibold text-fg">{t("automate.trigger")}</h2>
								<Select
									value={draft.definition.trigger.type}
									disabled={draft.readOnly}
									aria-label={t("automate.trigger")}
									className="w-full py-1.5 text-sm sm:w-80"
									onChange={(event) =>
										mutate((current) => ({
											...current,
											definition: {
												...current.definition,
												trigger: {
													type: event.target.value as AutomateTriggerType,
													params: (event.target.value === "schedule"
														? { mode: "daily", time: "08:00", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
														: {}) as Record<string, string>,
												},
											},
										}))
									}
								>
									{TRIGGER_CATALOG.map((entry) => (
										<option key={entry.type} value={entry.type}>{pick(entry)}</option>
									))}
								</Select>
								<p className="mt-1 text-xs text-fg-muted">{cs ? triggerEntry.descriptionCs : triggerEntry.descriptionEn}</p>
								<div className="mt-3 grid gap-3 sm:grid-cols-2">
									{triggerEntry.fields
										.filter((fieldDef) => {
											if (draft.definition.trigger.type !== "schedule") return true;
											const mode = draft.definition.trigger.params.mode ?? "daily";
											if (fieldDef.key === "time") return mode === "daily" || mode === "weekly";
											if (fieldDef.key === "weekdays") return mode === "weekly";
											if (fieldDef.key === "everyMinutes") return mode === "interval";
											if (fieldDef.key === "cron") return mode === "cron";
											return true;
										})
										.map((fieldDef) => (
											<div key={fieldDef.key}>
												<label className={labelClass}>{pick(fieldDef)}{fieldDef.required ? " *" : ""}</label>
												{renderField(
													fieldDef,
													draft.definition.trigger.params[fieldDef.key] ?? "",
													(value) =>
														mutate((current) => ({
															...current,
															definition: {
																...current.definition,
																trigger: {
																	...current.definition.trigger,
																	params: { ...current.definition.trigger.params, [fieldDef.key]: value },
																},
															},
														})),
													draft.readOnly,
												)}
											</div>
										))}
								</div>
								{triggerEntry.outputs && triggerEntry.outputs.length > 0 && (
									<p className="mt-3 text-xs text-fg-muted">
										{t("automate.variablesAvailable", { list: triggerEntry.outputs.map((name) => `{{${name}}}`).join(" ") })}
									</p>
								)}
								{draft.definition.trigger.type === "webhook" && draft.flowId && (
									<div className="mt-3 space-y-2">
										<div>
											<label className={labelClass}>{t("automate.webhookUrl")}</label>
											<input
												readOnly
												value={`${typeof window !== "undefined" ? window.location.origin : ""}/api/workspace/automate/webhook/${draft.flowId}`}
												className={inputClass}
												onFocus={(event) => event.target.select()}
											/>
										</div>
										{webhookToken ? (
											<div>
												<label className={labelClass}>{t("automate.webhookTokenOnce")}</label>
												<input readOnly value={webhookToken} className={inputClass} onFocus={(event) => event.target.select()} />
												<p className="mt-1 text-xs text-fg-muted">{t("automate.webhookTokenHint")}</p>
											</div>
										) : (
											!draft.readOnly && (
												<button type="button" className={ghostButton} onClick={() => void rotateToken()}>
													<RefreshCw size={14} /> {t("automate.rotateToken")}
												</button>
											)
										)}
									</div>
								)}
							</section>

							{/* steps */}
							<section>
								<h2 className="mb-2 text-sm font-semibold text-fg">{t("automate.steps")}</h2>
								{draft.definition.steps.length === 0 && (
									<p className="mb-2 text-sm text-fg-muted">{t("automate.noSteps")}</p>
								)}
								<div className="space-y-3">
									{draft.definition.steps.map((step, index) => {
										const entry = STEP_CATALOG.find((item) => item.type === step.type) ?? STEP_CATALOG[0];
										const codeSyntaxError = step.type === "code" && step.params.code
											? validateCodeSyntax(step.params.code)
											: null;
										return (
											<article
												key={`${step.id}-${index}`}
												id={`automate-step-${index}`}
												className="ep-popover-in scroll-mt-24 rounded-2xl border border-line bg-surface p-4 shadow-sm"
											>
												<div className="flex flex-wrap items-center gap-2">
													<span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-tint text-xs font-semibold text-accent-strong">
														{index + 1}
													</span>
													<Select
														value={step.type}
														disabled={draft.readOnly}
														aria-label={pick(entry)}
														className="py-1.5 text-sm"
														onChange={(event) =>
															updateStep(index, (current) => ({
																...current,
																type: event.target.value as AutomateStepType,
																params: {},
															}))
														}
													>
														{STEP_CATALOG.map((item) => (
															<option key={item.type} value={item.type}>{pick(item)}</option>
														))}
													</Select>
													<span className="text-xs text-fg-muted">{"{{steps."}{step.id}{".…}}"}</span>
													<span className="ml-auto flex gap-1">
														<button
															type="button"
															className={ghostButton}
															disabled={draft.readOnly || index === 0}
															aria-label={t("automate.moveUp")}
															onClick={() =>
																mutate((current) => {
																	const steps = [...current.definition.steps];
																	[steps[index - 1], steps[index]] = [steps[index], steps[index - 1]];
																	return { ...current, definition: { ...current.definition, steps } };
																})
															}
														>
															<ArrowUp size={14} />
														</button>
														<button
															type="button"
															className={ghostButton}
															disabled={draft.readOnly || index === draft.definition.steps.length - 1}
															aria-label={t("automate.moveDown")}
															onClick={() =>
																mutate((current) => {
																	const steps = [...current.definition.steps];
																	[steps[index], steps[index + 1]] = [steps[index + 1], steps[index]];
																	return { ...current, definition: { ...current.definition, steps } };
																})
															}
														>
															<ArrowDown size={14} />
														</button>
														<button
															type="button"
															className={ghostButton}
															disabled={draft.readOnly}
															aria-label={t("automate.removeStep")}
															onClick={() =>
																mutate((current) => ({
																	...current,
																	definition: {
																		...current.definition,
																		steps: current.definition.steps.filter((_, i) => i !== index),
																	},
																}))
															}
														>
															<Trash2 size={14} />
														</button>
													</span>
												</div>
												<p className="mt-1 text-xs text-fg-muted">{cs ? entry.descriptionCs : entry.descriptionEn}</p>
												<div className="mt-3 grid gap-3 sm:grid-cols-2">
													{entry.fields.map((fieldDef) => (
														<div key={fieldDef.key} className={fieldDef.kind === "textarea" ? "sm:col-span-2" : ""}>
															<label className={labelClass}>{pick(fieldDef)}{fieldDef.required ? " *" : ""}</label>
															{renderField(
																fieldDef,
																step.params[fieldDef.key] ?? "",
																(value) =>
																	updateStep(index, (current) => ({
																		...current,
																		params: { ...current.params, [fieldDef.key]: value },
																	})),
																draft.readOnly,
																step.type === "code" && fieldDef.key === "code"
																	? { code: true, invalid: Boolean(codeSyntaxError) }
																	: {},
															)}
															{step.type === "code" && fieldDef.key === "code" && codeSyntaxError && (
																<p role="alert" className="mt-1 text-xs text-danger">
																	{t("automate.codeSyntaxError", { step: index + 1, message: codeSyntaxError })}
																</p>
															)}
														</div>
													))}
												</div>
												<div className="mt-3 rounded-xl bg-surface-subtle p-3">
													<label className="flex items-center gap-2 text-xs font-medium text-fg-secondary">
														<Checkbox
															checked={Boolean(step.condition)}
															disabled={draft.readOnly}
															onChange={(event) =>
																updateStep(index, (current) => ({
																	...current,
																	condition: event.target.checked
																		? { left: "{{trigger.subject}}", operator: "contains", right: "" }
																		: undefined,
																}))
															}
														/>
														{t("automate.stepCondition")}
													</label>
													{step.condition && (
														<div className="mt-2 grid gap-2 sm:grid-cols-3">
															<input
																value={step.condition.left}
																disabled={draft.readOnly}
																aria-label={t("automate.conditionLeft")}
																placeholder="{{trigger.subject}}"
																onChange={(event) =>
																	updateStep(index, (current) => ({
																		...current,
																		condition: { ...current.condition!, left: event.target.value },
																	}))
																}
																className={inputClass}
															/>
															<Select
																value={step.condition.operator}
																disabled={draft.readOnly}
																aria-label={t("automate.conditionOperator")}
																className="py-1.5 text-sm"
																onChange={(event) =>
																	updateStep(index, (current) => ({
																		...current,
																		condition: {
																			...current.condition!,
																			operator: event.target.value as AutomateConditionOperator,
																		},
																	}))
																}
															>
																{CONDITION_OPERATORS.map((operator) => (
																	<option key={operator} value={operator}>{operator.replace(/_/g, " ")}</option>
																))}
															</Select>
															<input
																value={step.condition.right ?? ""}
																disabled={draft.readOnly}
																aria-label={t("automate.conditionRight")}
																onChange={(event) =>
																	updateStep(index, (current) => ({
																		...current,
																		condition: { ...current.condition!, right: event.target.value },
																	}))
																}
																className={inputClass}
															/>
														</div>
													)}
												</div>
											</article>
										);
									})}
								</div>
								{!draft.readOnly && (
									<div className="mt-3 flex flex-wrap items-center gap-2">
										<Select
											value={addStepType}
											aria-label={t("automate.addStep")}
											className="py-1.5 text-sm"
											onChange={(event) => setAddStepType(event.target.value as AutomateStepType)}
										>
											{STEP_CATALOG.map((item) => (
												<option key={item.type} value={item.type}>{pick(item)}</option>
											))}
										</Select>
										<button
											type="button"
											className={ghostButton}
											onClick={() =>
												mutate((current) => {
													const base = addStepType.replace(/[^A-Za-z0-9_]/g, "");
													let id = `${base}${current.definition.steps.length + 1}`;
													while (current.definition.steps.some((step) => step.id === id)) id = `${id}_`;
													return {
														...current,
														definition: {
															...current.definition,
															steps: [...current.definition.steps, { id, type: addStepType, params: {} }],
														},
													};
												})
											}
										>
											<Plus size={14} /> {t("automate.addStep")}
										</button>
									</div>
								)}
							</section>

							{/* variables */}
							<section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
								<label className={labelClass} htmlFor="automate-variables">{t("automate.variables")}</label>
								<textarea
									id="automate-variables"
									rows={2}
									disabled={draft.readOnly}
									value={Object.entries(draft.definition.variables).map(([name, value]) => `${name}=${value}`).join("\n")}
									onChange={(event) => {
										const variables: Record<string, string> = {};
										for (const line of event.target.value.split("\n")) {
											const eq = line.indexOf("=");
											if (eq > 0) variables[line.slice(0, eq).trim()] = line.slice(eq + 1);
										}
										mutate((current) => ({ ...current, definition: { ...current.definition, variables } }));
									}}
									className={inputClass}
									placeholder="recipient=team@example.com"
								/>
								<p className="mt-1 text-xs text-fg-muted">{t("automate.variablesHint")}</p>
							</section>

							{/* actions */}
							{!draft.readOnly && (
								<div className="flex flex-wrap items-center gap-2">
									<button type="button" className={primaryButton} disabled={saving} onClick={() => void save()}>
										{saving ? t("automate.saving") : t("automate.save")}
									</button>
									<button
										type="button"
										className={ghostButton}
										disabled={running || !draft.flowId || dirty}
										onClick={() => void runTest()}
									>
										<Play size={14} /> {running ? t("automate.running") : t("automate.runTest")}
									</button>
									{draft.flowId && (
										<button type="button" className={ghostButton} onClick={() => void deleteFlow()}>
											<Trash2 size={14} /> {t("automate.deleteFlow")}
										</button>
									)}
								</div>
							)}

							{/* runs */}
							{!draft.flowId && (
								<section className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
									<h2 className="mb-2 text-sm font-semibold text-fg">{t("automate.runs")}</h2>
									<p className="text-sm text-fg-muted">{t("automate.runsSaveFirst")}</p>
								</section>
							)}
							{draft.flowId && (
								<section ref={runsSectionRef} className="scroll-mt-24 rounded-2xl border border-line bg-surface p-4 shadow-sm">
									<div className="mb-2 flex items-center gap-2">
										<h2 className="text-sm font-semibold text-fg">{t("automate.runs")}</h2>
										<button
											type="button"
											className={`${ghostButton} ml-auto`}
											disabled={runsLoading}
											onClick={() => void loadRuns(draft.flowId!)}
										>
											<RefreshCw size={14} /> {t("automate.refreshRuns")}
										</button>
									</div>
									{runsLoading && runs.length === 0 && (
										<p className="text-sm text-fg-muted">{t("automate.loading")}</p>
									)}
									{runsError && (
										<p role="alert" className="mb-2 rounded-xl bg-danger-tint px-3 py-2 text-sm text-danger">
											{t("automate.runsLoadError")}
										</p>
									)}
									{!runsLoading && !runsError && runs.length === 0 && (
										<p className="text-sm text-fg-muted">{t("automate.noRuns")}</p>
									)}
									<div className="space-y-2">
										{runs.map((run) => (
											<div key={run.id} className="rounded-xl bg-surface-subtle p-3" onContextMenu={(event) => {
												event.preventDefault(); event.stopPropagation();
												openContextMenu({ x: event.clientX, y: event.clientY, label: `${statusLabel(run.status)} · ${formatDate(run.startedAt)}`, items: [
													{ label: openRunId === run.id ? t("contextMenu.closePanel") : t("contextMenu.openPanel"), icon: <Pencil size={15} />, onSelect: () => setOpenRunId(openRunId === run.id ? null : run.id) },
													{ label: t("contextMenu.copyDetails"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(JSON.stringify(run, null, 2)).catch(() => undefined) },
													...(!draft.readOnly ? [{ separator: true } as const, { label: t("automate.retry"), icon: <RefreshCw size={15} />, onSelect: () => void retry(run) }] : []),
												] });
											}}>
												<div className="flex flex-wrap items-center gap-2 text-sm">
													<span
														className={`rounded-full px-2 py-0.5 text-xs font-medium ${
															run.status === "succeeded"
																? "bg-accent-tint text-accent-strong"
																: run.status === "failed" || run.status === "rejected"
																	? "bg-danger-tint text-danger"
																	: "bg-surface-muted text-fg-secondary"
														}`}
													>
														{statusLabel(run.status)}
													</span>
													<span className="text-fg-secondary">{formatDate(run.startedAt)}</span>
													{run.triggerType && (
														<span className="text-xs text-fg-muted">
															{(() => {
																const entry = TRIGGER_CATALOG.find((item) => item.type === run.triggerType);
																return entry ? pick(entry) : run.triggerType;
															})()}
														</span>
													)}
													{run.durationMs !== null && (
														<span className="text-xs text-fg-muted">{(run.durationMs / 1000).toFixed(1)} s</span>
													)}
													<span className="ml-auto flex gap-1">
														<button
															type="button"
															className={ghostButton}
															onClick={() => setOpenRunId(openRunId === run.id ? null : run.id)}
														>
															{openRunId === run.id ? "−" : "+"}
														</button>
														{!draft.readOnly && (
															<button type="button" className={ghostButton} onClick={() => void retry(run)}>
																<RefreshCw size={14} /> {t("automate.retry")}
															</button>
														)}
													</span>
												</div>
												{run.error && <p className="mt-1 text-xs text-danger">{run.error}</p>}
												{openRunId === run.id && (
													<div className="ep-popover-in mt-2 space-y-2">
														{run.steps.length === 0 && (
															<p className="text-xs text-fg-muted">{t("automate.noStepResults")}</p>
														)}
														{run.steps.map((stepResult, index) => (
															<div key={`${stepResult.stepId}-${index}`} className="rounded-lg bg-surface p-2 text-xs">
																<p className="font-medium text-fg">
																	{stepResult.stepId} · {stepResult.type} · {statusLabel(stepResult.status)} ·{" "}
																	{(stepResult.durationMs / 1000).toFixed(1)} s
																</p>
																{stepResult.note && <p className="text-fg-muted">{stepResult.note}</p>}
																{stepResult.error && <p className="text-danger">{stepResult.error}</p>}
																<p className="mt-1 font-medium text-fg-secondary">{t("automate.stepInput")}</p>
																<pre className="overflow-x-auto whitespace-pre-wrap break-words text-fg-muted">
																	{JSON.stringify(stepResult.input, null, 2)}
																</pre>
																{stepResult.output && (
																	<>
																		<p className="mt-1 font-medium text-fg-secondary">{t("automate.stepOutput")}</p>
																		<pre className="overflow-x-auto whitespace-pre-wrap break-words text-fg-muted">
																			{JSON.stringify(stepResult.output, null, 2)}
																		</pre>
																	</>
																)}
															</div>
														))}
													</div>
												)}
											</div>
										))}
									</div>
								</section>
							)}
						</div>
					)}
				</main>
			</div>
		</div>
	);
}
