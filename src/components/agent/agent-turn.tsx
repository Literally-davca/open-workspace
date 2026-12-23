"use client";

import { useState } from "react";
import { ChevronRight } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import type { AgentTurnProps } from "./types";
import { formatAgentDuration, groupAgentActivity, agentActionProposal } from "./utils";
import { AgentDraftActions, AgentPendingActions, AgentResultCard, AgentThinking, AgentToolActivity, AgentToolGroup } from "./tool-activity";
import { AgentMarkdown } from "./markdown";
import { EmailBatchCard } from "./email-batch-card";
import { AgentChoiceCard } from "./choice-card";
import { AgentBatchApprovalCard, AgentMemorySavedBadge } from "./batch-approval-card";

export function AgentTurnView({ turn, draftActions, onOpenDraft, onApproveDraft, onApproveAction, onAnswerChoice, onAdjustStyle, onUpdateItem, approvingId }: AgentTurnProps) {
	const { t } = useLanguage();
	const [workOpen, setWorkOpen] = useState(turn.running);
	const [prevRunning, setPrevRunning] = useState(turn.running);
	if (turn.running !== prevRunning) {
		setPrevRunning(turn.running);
		setWorkOpen(turn.running);
	}
	const turnDraftActions = draftActions.filter((action) => turn.activity.some((item) => item.id === action.messageId));
	// While the reply is being made there is always something in motion: the answer, a step, or thinking.
	const groups = groupAgentActivity(turn.activity);
	const thinkingLast = groups[groups.length - 1]?.[0]?.role === "reasoning";
	const waiting = turn.running && !turn.writing && !thinkingLast && !turn.activity.some((item) => item.toolState === "running");
	const workContent = <div className="mt-3 space-y-3">
		{groups.map((group, index) => {
			const item = group[0]!;
			if (item.role === "note") return <AgentMarkdown key={item.id} content={item.content} />;
			if (item.role === "reasoning") return <AgentThinking key={item.id} content={item.content} durationMs={item.durationMs} running={turn.running && index === groups.length - 1 && !turn.writing} />;
			return group.length > 1 ? <AgentToolGroup key={`${item.id}:group`} items={group} /> : <AgentToolActivity key={item.id} item={item} />;
		})}
		{waiting && <AgentThinking content="" running />}
		{!turn.running && !turn.activity.length && <p className="text-sm text-fg-muted">{t("agent.turn.noDetails")}</p>}
	</div>;
	return <div className="space-y-3 py-2">
		{turn.user && <div className="ml-auto w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-2xl bg-blue-100/65 px-4 py-3 text-sm leading-relaxed text-fg">{turn.user.content}</div>}
		{(turn.assistant || turn.activity.length > 0) && <div className="space-y-3">
			{turn.running ? workContent : <details open={workOpen} onToggle={(event) => setWorkOpen(event.currentTarget.open)} className="group/process"><summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 py-1 text-sm text-fg-muted [&::-webkit-details-marker]:hidden"><span>{turn.durationMs !== null ? t("agent.turn.workedFor", { duration: formatAgentDuration(turn.durationMs) }) : t("agent.turn.workDetails")}</span><ChevronRight size={14} className="shrink-0 transition-transform group-open/process:rotate-90" aria-hidden="true" /></summary>{workContent}</details>}
			{turn.assistant?.content && <AgentMarkdown content={turn.assistant.content} />}
			{turn.assistant?.error && <p role="alert" className="break-words text-sm leading-relaxed text-danger">{turn.assistant.error}</p>}
			{turn.activity.filter((item) => item.role === "tool" && item.toolName === "save_memory").map((item) => <AgentMemorySavedBadge key={`${item.id}:mem`} item={item} />)}
			{turn.activity.filter((item) => item.role === "tool" && item.toolName === "propose_emails").map((item) => <EmailBatchCard key={`${item.id}:emails`} item={item} onUpdate={onUpdateItem} />)}
			{turnDraftActions.map((action) => <AgentDraftActions key={action.draftId} action={action} onOpenDraft={onOpenDraft} onApproveDraft={onApproveDraft} approvingId={approvingId} />)}
			{turn.activity.filter((item) => item.role === "tool").map((item) => <AgentResultCard key={`${item.id}:result`} item={item} onApproveAction={onApproveAction} approvingId={approvingId} />)}
			{turn.activity.filter((item) => item.role === "tool" && item.toolName === "ask_user_choice").map((item) => <AgentChoiceCard key={`${item.id}:choice`} item={item} onAnswerChoice={onAnswerChoice} approvingId={approvingId} />)}
			{(() => {
				const pendingByTool = new Map<string, typeof turn.activity>();
				const individual: typeof turn.activity = [];
				for (const item of turn.activity) {
					if (item.role !== "tool") continue;
					const proposal = agentActionProposal(item.content);
					if (proposal?.status === "pending_approval" && item.toolName) {
						const bucket = pendingByTool.get(item.toolName) ?? [];
						bucket.push(item);
						pendingByTool.set(item.toolName, bucket);
					} else {
						individual.push(item);
					}
				}
				const batchedGroups: Array<{ toolName: string; items: typeof turn.activity }> = [];
				for (const [toolName, list] of pendingByTool.entries()) {
					if (list.length >= 4) batchedGroups.push({ toolName, items: list });
					else individual.push(...list);
				}
				return (
					<>
						{batchedGroups.map((g) => (
							<AgentBatchApprovalCard
								key={`batch:${g.toolName}:${g.items[0]?.id}`}
								toolName={g.toolName}
								items={g.items}
								onApproveOne={onApproveAction}
							/>
						))}
						{individual.map((item) => (
							<AgentPendingActions
								key={`${item.id}:actions`}
								item={item}
								onApproveAction={onApproveAction}
								onAdjustStyle={onAdjustStyle}
								approvingId={approvingId}
							/>
						))}
					</>
				);
			})()}
		</div>}
	</div>;
}
