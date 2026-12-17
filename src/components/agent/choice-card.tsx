"use client";

import { useLanguage } from "@/components/language-provider";
import { Button } from "@/design-system";
import type { AgentMessage } from "./types";
import { parseAgentChoice } from "./utils";

/**
 * The buttons for an ask_user_choice question: permission, yes/no, or a pick
 * from variants. The pick goes to the server, which validates it against the
 * offered options and audits it; the card then shows what was chosen.
 */
export function AgentChoiceCard({ item, onAnswerChoice, approvingId }: { item: AgentMessage; onAnswerChoice: (item: AgentMessage, optionId: string) => void; approvingId: string | null }) {
	const { t } = useLanguage();
	const choice = parseAgentChoice(item.content);
	if (!choice) return null;
	const answered = choice.status === "answered";
	const picked = choice.options.find((option) => option.id === choice.answerOptionId);
	return <div className="space-y-2 rounded-2xl border border-line bg-surface-subtle p-3 text-sm" role="group" aria-label={choice.title}>
		<p className="font-medium">{choice.title}</p>
		{choice.detail && <p className="whitespace-pre-wrap break-words text-fg-muted">{choice.detail}</p>}
		{answered
			? <p className="text-fg-muted">{t("agent.choice.answered", { label: picked?.label ?? choice.answerOptionId ?? "" })}</p>
			: <div className="flex flex-wrap gap-2">
				{choice.options.map((option, index) => (
					<Button key={option.id} type="button" size="sm" variant={index === 0 ? "default" : "outline"}
						disabled={!item.recordId || approvingId === item.id}
						onClick={() => onAnswerChoice(item, option.id)}>
						{option.label}
					</Button>
				))}
			</div>}
		{!answered && choice.options.some((option) => option.detail) && <ul className="space-y-0.5 text-xs text-fg-muted">
			{choice.options.filter((option) => option.detail).map((option) => <li key={option.id}><span className="font-medium">{option.label}:</span> {option.detail}</li>)}
		</ul>}
	</div>;
}
