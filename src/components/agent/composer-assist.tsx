"use client";

/*
 * Composer @ mentions and / commands (patch46 segment A).
 * - Typing `@` searches workspace items (Drive/mail/calendar/contacts/
 *   Keep/Tasks/Forms via /api/workspace/search, which already enforces
 *   module-enabled + ownership) and inserts `@Title (href)` so the model
 *   can open the item with its tools. The mention is plain text: the
 *   server never trusts it as authorization.
 * - Typing `/` at the start offers prompt templates that expand into the
 *   composer; nothing runs until the user sends.
 */

import { useEffect, useRef, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";

type MentionItem = { id: string; category: string; title: string; subtitle: string; href: string };

const SLASH_COMMANDS: { id: string; cs: [string, string]; en: [string, string] }[] = [
	{ id: "summarize", cs: ["Shrnout", "Shrň následující text do stručných bodů:\n"], en: ["Summarize", "Summarize the following text in concise bullet points:\n"] },
	{ id: "tasks", cs: ["Úkoly z textu", "Vytáhni z následujícího textu úkoly a navrhni je vytvořit:\n"], en: ["Tasks from text", "Extract tasks from the following text and propose creating them:\n"] },
	{ id: "email", cs: ["Návrh e-mailu", "Navrhni zdvořilý e-mail na téma: "], en: ["Draft an email", "Draft a polite email about: "] },
	{ id: "translate", cs: ["Přeložit", "Přelož následující text do angličtiny:\n"], en: ["Translate", "Translate the following text into Czech:\n"] },
	{ id: "day", cs: ["Přehled dne", "Udělej mi přehled dne: dnešní události, úkoly a důležité nepřečtené e-maily."], en: ["Day overview", "Give me a day overview: today's events, tasks and important unread email."] },
	{ id: "crm", cs: ["CRM přehled", "Shrň stav CRM: nové leady, otevřené příležitosti a čekající tickety."], en: ["CRM overview", "Summarize CRM: new leads, open opportunities and waiting tickets."] },
	{ id: "stock", cs: ["Sklad", "Které položky na skladě jsou pod minimálním stavem?"], en: ["Stock", "Which warehouse items are below their minimum stock level?"] },
];

export function ComposerAssist({
	value,
	onChange,
}: {
	value: string;
	onChange: (next: string) => void;
}) {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [mentions, setMentions] = useState<MentionItem[]>([]);
	const [dismissedFor, setDismissedFor] = useState<string | null>(null);
	const requestRef = useRef(0);

	const mentionMatch = /(?:^|\s)@([^\s@]{0,60})$/.exec(value);
	const mentionQuery = mentionMatch ? mentionMatch[1] : null;
	const slashMatch = /^\/(\w{0,24})$/.exec(value);
	const slashQuery = slashMatch ? slashMatch[1].toLowerCase() : null;

	useEffect(() => {
		if (mentionQuery === null || mentionQuery.length < 1) {
			setMentions([]);
			return;
		}
		const request = ++requestRef.current;
		const timer = setTimeout(async () => {
			try {
				const res = await authFetch(`/api/workspace/search?q=${encodeURIComponent(mentionQuery)}&scope=all`, { redirectOnUnauthorized: false });
				if (!res.ok || request !== requestRef.current) return;
				const data = (await res.json()) as { results?: MentionItem[] };
				setMentions((data.results ?? []).slice(0, 8));
			} catch {
				if (request === requestRef.current) setMentions([]);
			}
		}, 180);
		return () => clearTimeout(timer);
	}, [mentionQuery]);

	if (dismissedFor === value) return null;

	if (slashQuery !== null) {
		const commands = SLASH_COMMANDS.filter((cmd) => cmd.id.startsWith(slashQuery));
		if (!commands.length) return null;
		return (
			<div className="mx-auto mb-1.5 w-full max-w-3xl px-4" role="listbox" aria-label={isCs ? "Příkazy" : "Commands"}>
				<div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-md">
					{commands.map((cmd) => {
						const [label, prompt] = isCs ? cmd.cs : cmd.en;
						return (
							<button
								key={cmd.id}
								type="button"
								role="option"
								aria-selected="false"
								className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-muted"
								onMouseDown={(event) => {
									event.preventDefault();
									onChange(prompt);
								}}
							>
								<span className="font-mono text-xs text-fg-muted">/{cmd.id}</span>
								<span>{label}</span>
							</button>
						);
					})}
				</div>
			</div>
		);
	}

	if (mentionQuery === null || !mentions.length) return null;
	return (
		<div className="mx-auto mb-1.5 w-full max-w-3xl px-4" role="listbox" aria-label={isCs ? "Zmínky" : "Mentions"}>
			<div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-md">
				{mentions.map((item) => (
					<button
						key={`${item.category}-${item.id}`}
						type="button"
						role="option"
						aria-selected="false"
						className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-muted"
						onMouseDown={(event) => {
							event.preventDefault();
							onChange(value.replace(/@[^\s@]{0,60}$/, `@${item.title} (${item.href}) `));
							setMentions([]);
							setDismissedFor(null);
						}}
					>
						<span className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 text-[11px] font-medium text-fg-muted">{item.category}</span>
						<span className="min-w-0">
							<span className="block truncate font-medium">{item.title}</span>
							{item.subtitle ? <span className="block truncate text-xs text-fg-muted">{item.subtitle}</span> : null}
						</span>
					</button>
				))}
			</div>
		</div>
	);
}
