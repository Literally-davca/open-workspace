"use client";

import { AlignLeft, BellOff, CalendarDays, ChevronDown, Clock, FileText, FolderInput, Globe2, HelpCircle, Inbox, LoaderCircle, MailCheck, MailOpen, MailPlus, Note, PenLine, Reply, Search, Send, Server, Sparkles, Star, Tag, Trash2, Users, Wrench } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/design-system";
import type { AgentDraftAction, AgentEmailReference, AgentMessage, AgentTurnProps } from "./types";
import { agentActionProposal, agentToolGroupLabel, agentToolLabel, formatAgentDuration, draftFromToolContent, isAgentChangeAction, isAgentWritingAction, parseAgentToolContent } from "./utils";
import { AgentEmailLink } from "./email-link";

function emailReferences(value: Record<string, unknown>): AgentEmailReference[] {
	if (Array.isArray(value.emails)) return value.emails.filter((item): item is AgentEmailReference => !!item && typeof item === "object" && typeof item.id === "string");
	if (typeof value.id === "string" && typeof value.subject === "string") return [value as AgentEmailReference];
	return [];
}

const ROW = "flex w-fit max-w-full cursor-pointer list-none items-center gap-2 text-sm text-fg-muted [&::-webkit-details-marker]:hidden";

/** The first match wins, so the more exact names come first. */
const TOOL_ICONS: [RegExp, typeof Wrench][] = [
	[/^mcp_/, Server],
	[/search_docs/, HelpCircle],
	[/translate/, Globe2],
	[/summarize/, AlignLeft],
	[/proofread|improve/, PenLine],
	[/contact/, Users],
	[/calendar|event|meeting|booking/, CalendarDays],
	[/note/, Note],
	[/label/, Tag],
	[/template|file|attachment/, FileText],
	[/unsubscribe/, BellOff],
	[/follow_up|snooze|schedule/, Clock],
	[/star/, Star],
	[/folder|move/, FolderInput],
	[/discard|delete|trash/, Trash2],
	[/reply/, Reply],
	[/draft|edit/, PenLine],
	[/propose/, MailPlus],
	[/send/, Send],
	[/search/, Search],
	[/mark_/, MailCheck],
	[/list_/, Inbox],
	[/email|thread|mail/, MailOpen],
];

/** A step's icon, turning into a spinner while the step is running. */
function StepIcon({ icon: Icon, running }: { icon: typeof Wrench; running: boolean }) {
	return running ? <LoaderCircle size={14} className="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Icon size={14} className="shrink-0" aria-hidden="true" />;
}

function toolIcon(name: string | null | undefined) {
	return TOOL_ICONS.find(([pattern]) => pattern.test(name ?? ""))?.[1] ?? Wrench;
}

/** One stretch of thinking: closed until opened, with a spinner while it is still coming in. */
export function AgentThinking({ content, running, durationMs }: { content: string; running: boolean; durationMs?: number }) {
	const { t } = useLanguage();
	// Before any words arrive there is nothing to open.
	if (!content) return <p role="status" className="flex items-center gap-2 text-sm text-fg-muted"><StepIcon icon={Sparkles} running={running} />{t("agent.turn.thinking")}</p>;
	return <details className="group/thinking">
		<summary className={ROW}>
			<StepIcon icon={Sparkles} running={running} />
			<span className="truncate min-w-0">{running ? t("agent.turn.thinking") : durationMs === undefined ? t("agent.turn.thought") : t("agent.turn.thoughtFor", { duration: formatAgentDuration(durationMs) })}</span>
			<ChevronDown size={14} className="hidden shrink-0 group-open/thinking:block" aria-hidden="true" />
		</summary>
		<p className="ml-2 mt-2 whitespace-pre-wrap break-words border-l border-line pl-4 text-sm text-fg-muted">{content}</p>
	</details>;
}

/** Several tool calls in a row, folded into one line that names them, with the first call's icon. */
export function AgentToolGroup({ items }: { items: AgentMessage[] }) {
	const { t } = useLanguage();
	const running = items.some((item) => item.toolState === "running");
	return <details className="group/tools">
		<summary className={ROW}>
			<StepIcon icon={toolIcon(items[0]!.toolName)} running={running} />
			<span className="truncate min-w-0">{agentToolGroupLabel(items, t)}</span>
			<ChevronDown size={14} className="hidden shrink-0 group-open/tools:block" aria-hidden="true" />
		</summary>
		<div className="ml-2 mt-3 space-y-3 border-l border-line pl-4">{items.map((item) => <AgentToolActivity key={item.id} item={item} />)}</div>
	</details>;
}

export function AgentToolActivity({ item }: { item: AgentMessage }) {
	const { t } = useLanguage();
	const display = agentToolLabel(item.toolName, item.toolState, item.content, t, item.detail);
	const result = parseAgentToolContent(item.content);
	const emails = result ? emailReferences(result) : [];
	return <details className="group/tool">
		<summary className={ROW}>
			<StepIcon icon={toolIcon(item.toolName)} running={item.toolState === "running"} />
			<span className="truncate min-w-0">{display.label}</span>
			<ChevronDown size={14} className="hidden shrink-0 group-open/tool:block" aria-hidden="true" />
		</summary>
		<div className="mt-2 space-y-2 pl-6 text-xs text-fg-muted">
			<p>{display.description}</p>
			{emails.length > 0 && <ul className="space-y-1.5">{emails.map((email) => <li key={email.id} className="break-words"><AgentEmailLink email={email} className="font-medium text-blue-700 hover:underline" />{email.from && <span className="text-neutral-500"> · {email.from}</span>}{email.snippet && <p className="line-clamp-2 text-neutral-500">{email.snippet}</p>}</li>)}</ul>}
			{result && Object.entries(result).filter(([key, value]) => !["emails", "text", "attachments", "result", "id", "subject", "from", "snippet", "url", "reviewUrl", "action", "status", "serverId", "serverUrl", "saved", "note", "body", "threadTruncated", "contentTrust", "summary", "revisedText", "tone", "source", "truncated"].includes(key) && value !== null && typeof value !== "object").map(([key, value]) => <p key={key} className="break-words"><span className="text-neutral-500">{key.replace(/([A-Z])/g, " $1")}: </span>{String(value)}</p>)}
			{Array.isArray(result?.templates) && result.templates.length > 0 && <p className="break-words">{result.templates.join(", ")}</p>}
			{typeof result?.summary === "string" && <p className="whitespace-pre-wrap break-words">{result.summary}</p>}
			{Array.isArray(result?.keyPoints) && result.keyPoints.length > 0 && <ul className="list-disc space-y-1 pl-4">{result.keyPoints.map((point: string, index: number) => <li key={index} className="break-words">{point}</li>)}</ul>}
			{Array.isArray(result?.actionItems) && result.actionItems.length > 0 && <div><p className="font-medium">{t("agent.writing.actionItems")}</p><ul className="list-disc space-y-1 pl-4">{result.actionItems.map((point: string, index: number) => <li key={index} className="break-words">{point}</li>)}</ul></div>}
			{typeof result?.revisedText === "string" && <p className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words">{result.revisedText}</p>}
			{typeof result?.body === "string" && <p className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words">{result.body}</p>}
			{typeof result?.text === "string" && <p className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words">{result.text}</p>}
			{Array.isArray(result?.attachments) && result.attachments.length > 0 && <p>{t("agent.activity.attachments", { list: result.attachments.map((file: { filename?: string }) => file.filename || t("agent.activity.attachment")).join(", ") })}</p>}
			{!result && item.content && <p className="whitespace-pre-wrap break-words">{item.content}</p>}
		</div>
	</details>;
}

export function AgentDraftActions({ action, onOpenDraft, onApproveDraft, approvingId }: { action: AgentDraftAction } & Pick<AgentTurnProps, "onOpenDraft" | "onApproveDraft" | "approvingId">) {
	const { t } = useLanguage();
	return <div className="flex flex-wrap items-center justify-end gap-3 text-xs">
		<button type="button" onClick={() => onOpenDraft(action.draftId)} className="text-blue-700 hover:underline">{t("agent.activity.editDraft")}</button>
		<button type="button" className="rounded-lg bg-blue-600 px-3 py-2 font-medium text-white disabled:opacity-50" disabled={approvingId === action.draftId} onClick={() => onApproveDraft(action.draftId, action.revision)}>{action.scheduledAt ? t("agent.activity.schedule") : t("agent.activity.approveSend")}</button>
	</div>;
}

export function AgentPendingActions({ item, onApproveAction, onAdjustStyle, approvingId }: Pick<AgentTurnProps, "onApproveAction" | "onAdjustStyle" | "approvingId"> & { item: AgentMessage }) {
	const { t } = useLanguage();
	const proposal = agentActionProposal(item.content);
	if (proposal?.link && /^https?:\/\//i.test(proposal.link)) return <p className="text-xs"><a href={proposal.link} target="_blank" rel="noopener noreferrer" className="break-all font-medium underline">{t("agent.action.finishUnsubscribe")}</a></p>;
	if (proposal?.status !== "pending_approval" || draftFromToolContent(item.content)) return null;
	if (isAgentChangeAction(proposal.action)) return <div className="space-y-2 text-xs">
		<p className="font-medium">{t(`agent.action.${proposal.action}`)}</p>
		{proposal.emails && <ul className="space-y-1">{proposal.emails.map((email) => <li key={email.id}><AgentEmailLink email={email} className="font-medium underline" /></li>)}</ul>}
		<pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3">{JSON.stringify(proposal.changes, null, 2)}</pre>
		<div className="flex justify-end"><Button type="button" size="sm" disabled={!item.recordId || approvingId === item.id} onClick={() => onApproveAction(item)}>{approvingId === item.id ? t("agent.activity.approving") : t("agent.action.approve")}</Button></div>
	</div>;
	if (isAgentWritingAction(proposal.action)) {
		const changes = proposal.changes ?? {};
		const proposedText = typeof changes.body === "string" ? changes.body : typeof changes.revisedText === "string" ? changes.revisedText : "";
		const edits = Array.isArray(changes.changes) ? changes.changes.filter((edit): edit is { before?: string; after?: string; reason?: string } => !!edit && typeof edit === "object") : [];
		const target = changes.target && typeof changes.target === "object" ? changes.target as { kind?: string; subject?: string | null; title?: string } : null;
		return <div className="space-y-2 text-xs">
			<p className="font-medium">{t(`agent.writing.${proposal.action}`)}{typeof changes.tone === "string" && (["formal", "friendly", "concise", "assertive", "apologetic", "enthusiastic"] as const).includes(changes.tone as never) ? ` · ${t(`agent.writing.tone.${changes.tone as "formal" | "friendly" | "concise" | "assertive" | "apologetic" | "enthusiastic"}`)}` : ""}{target?.kind === "note" && target.title ? ` · ${target.title}` : target?.kind === "draft" && target.subject ? ` · ${target.subject}` : ""}</p>
			{proposal.emails && <ul className="space-y-1">{proposal.emails.map((email) => <li key={email.id}><AgentEmailLink email={email} className="font-medium underline" /></li>)}</ul>}
			{proposedText && <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3">{proposedText}</pre>}
			{edits.length > 0 && <div className="space-y-1">
				<p className="font-medium">{t("agent.writing.changes")}</p>
				<ul className="list-disc space-y-1 pl-4">{edits.map((edit, index) => <li key={index} className="break-words">{edit.before && <span className="line-through">{edit.before}</span>}{edit.before && edit.after ? " → " : ""}{edit.after}{edit.reason ? <span className="text-neutral-500"> ({edit.reason})</span> : null}</li>)}</ul>
			</div>}
			<p className="text-neutral-500">{proposal.action === "draft_reply_with_tone" ? t("agent.writing.notSent") : t("agent.writing.notApplied")}</p>
			<div className="flex flex-wrap items-center justify-end gap-2">
				{(["more_formal", "more_casual", "shorter"] as const).map((adjustment) => <Button key={adjustment} type="button" variant="outline" size="sm" disabled={!item.recordId || approvingId === item.id} onClick={() => onAdjustStyle(item, adjustment)}>{t(`agent.writing.adjust.${adjustment}`)}</Button>)}
				<Button type="button" size="sm" disabled={!item.recordId || approvingId === item.id} onClick={() => onApproveAction(item)}>{approvingId === item.id ? t("agent.activity.approving") : proposal.action === "draft_reply_with_tone" ? t("agent.writing.approveDraft") : t("agent.writing.approveApply")}</Button>
			</div>
		</div>;
	}
	if (proposal.action === "mcp_call_tool") return <div className="space-y-2 text-xs">
		<p className="break-words font-medium">{t("agent.mcp.approvalTitle", { server: proposal.server ?? "", tool: proposal.tool ?? "" })}</p>
		<pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3">{JSON.stringify(proposal.changes, null, 2)}</pre>
		<div className="flex flex-wrap items-center justify-end gap-3">
			<Button type="button" variant="ghost" size="sm" disabled={!item.recordId || approvingId === item.id} onClick={() => onApproveAction(item, "deny")}>{t("agent.mcp.deny")}</Button>
			{proposal.saved && <Button type="button" variant="outline" size="sm" disabled={!item.recordId || approvingId === item.id} onClick={() => onApproveAction(item, "always")}>{t("agent.mcp.alwaysAllow")}</Button>}
			<Button type="button" size="sm" disabled={!item.recordId || approvingId === item.id} onClick={() => onApproveAction(item)}>{approvingId === item.id ? t("agent.activity.approving") : t("agent.mcp.run")}</Button>
		</div>
	</div>;
	if (proposal.action === "set_recipient_writing_rule") {
		const changes = proposal.changes ?? {};
		return <div className="space-y-2 text-xs">
			<p className="font-medium">{t(changes.remove ? "agent.style.ruleRemove" : "agent.style.ruleSave", { recipient: String(changes.recipient ?? "") })}</p>
			{!changes.remove && <p className="text-neutral-500">{[changes.addressForm && changes.addressForm !== "neutral" ? t(`agent.style.address.${String(changes.addressForm)}` as Parameters<typeof t>[0]) : "", changes.greeting, changes.signOff, Number(changes.formalityShift) ? `${t("agent.style.formality")} ${Number(changes.formalityShift) > 0 ? "+" : ""}${changes.formalityShift}` : "", changes.language, changes.notes].filter(Boolean).join(" · ")}</p>}
			<div className="flex justify-end"><Button type="button" size="sm" disabled={!item.recordId || approvingId === item.id} onClick={() => onApproveAction(item)}>{approvingId === item.id ? t("agent.activity.approving") : t("agent.action.approve")}</Button></div>
		</div>;
	}
	const summary = typeof proposal.changes?.summary === "string" ? proposal.changes.summary : null;
	return <div className="space-y-2 rounded-2xl border border-line bg-surface p-3 text-xs">
		<p className="font-medium">{summary ?? proposal.action}</p>
		{proposal.emails && <ul className="space-y-1">{proposal.emails.map((email) => <li key={email.id}><AgentEmailLink email={email} className="text-blue-700 hover:underline" /></li>)}</ul>}
		{proposal.changes && <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-3">{JSON.stringify(proposal.changes, null, 2)}</pre>}
		<div className="flex flex-wrap items-center justify-end gap-2">
			<Button type="button" variant="ghost" size="sm" disabled={!item.recordId || approvingId === item.id} onClick={() => onApproveAction(item, "deny")}>{t("agent.mcp.deny")}</Button>
			<Button type="button" size="sm" disabled={!item.recordId || approvingId === item.id} onClick={() => onApproveAction(item)}>{approvingId === item.id ? t("agent.activity.approving") : proposal.action === "edit_draft" ? t("agent.calendarReview.confirmUpdate") : proposal.action === "discard_draft" ? t("agent.activity.approveDiscard") : proposal.action === "mark_email_read" ? t("agent.activity.approveStatus") : proposal.action === "move_email" || proposal.action === "move_emails" ? t("agent.activity.approveMove", { destination: proposal.destination }) : t("agent.action.approve")}</Button>
		</div>
	</div>;
}

/**
 * Inline result card/chart for an approved (or auto-run) write tool, plus
 * Undo when the tool declared a safe inverse. Renders only the structured
 * `result.card` / `result.chart` shapes — never raw HTML from a tool.
 */
export function AgentResultCard({ item, onApproveAction, approvingId }: Pick<AgentTurnProps, "onApproveAction" | "approvingId"> & { item: AgentMessage }) {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	let parsed: Record<string, unknown>;
	try {
		parsed = JSON.parse(item.content) as Record<string, unknown>;
	} catch {
		return null;
	}
	const status = typeof parsed.status === "string" ? parsed.status : null;
	const result = (parsed.result && typeof parsed.result === "object" ? parsed.result : parsed) as Record<string, unknown>;
	const card = result.card && typeof result.card === "object" ? result.card as { title?: unknown; subtitle?: unknown; url?: unknown } : null;
	const chart = result.chart && typeof result.chart === "object" ? result.chart as { title?: unknown; series?: unknown } : null;
	const series = Array.isArray(chart?.series)
		? chart.series.filter((row): row is { label: string; value: number } =>
			!!row && typeof row === "object" && typeof (row as { label?: unknown }).label === "string" && typeof (row as { value?: unknown }).value === "number")
		: [];
	const hasUndo = status === "approved" && !!result.undo && typeof result.undo === "object";
	if (!card && !series.length && !hasUndo && status !== "denied" && status !== "undone") return null;
	const max = Math.max(1, ...series.map((row) => Math.abs(row.value)));
	const title = typeof card?.title === "string" ? card.title : null;
	const subtitle = typeof card?.subtitle === "string" ? card.subtitle : null;
	const url = typeof card?.url === "string" && card.url.startsWith("/") ? card.url : null;
	return (
		<div className="space-y-2 rounded-2xl border border-line bg-surface p-3 text-xs">
			{status === "denied" ? <p className="text-fg-muted">{isCs ? "Akce byla zamítnuta." : "Action denied."}</p> : null}
			{status === "undone" ? <p className="text-fg-muted">{isCs ? "Akce byla vrácena zpět." : "Action undone."}</p> : null}
			{title ? (
				<p className="font-medium">
					{url ? <a href={url} className="text-blue-700 hover:underline">{title}</a> : title}
				</p>
			) : null}
			{subtitle ? <p className="text-fg-muted">{subtitle}</p> : null}
			{series.length ? (
				<div className="space-y-1">
					{typeof chart?.title === "string" ? <p className="font-medium">{chart.title}</p> : null}
					{series.slice(0, 12).map((row, index) => (
						<div key={`${row.label}-${index}`} className="flex items-center gap-2">
							<span className="w-28 shrink-0 truncate text-fg-muted">{row.label}</span>
							<span className="h-2.5 rounded-full bg-blue-500/70" style={{ width: `${Math.max(2, Math.round((Math.abs(row.value) / max) * 100))}%` }} />
							<span className="shrink-0 font-medium">{row.value}</span>
						</div>
					))}
				</div>
			) : null}
			{hasUndo ? (
				<div className="flex justify-end">
					<Button type="button" variant="outline" size="sm" disabled={!item.recordId || approvingId === item.id} onClick={() => onApproveAction(item, "undo")}>
						{isCs ? "Vrátit zpět" : "Undo"}
					</Button>
				</div>
			) : null}
		</div>
	);
}
