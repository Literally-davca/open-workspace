"use client";

import { Input } from "@mailflare/plugin-sdk/host/design-system";
import { X } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { useState } from "react";
import type { TranslationKey } from "@mailflare/plugin-sdk/host/lib/i18n/types";

export type CalendarMember = { id: string; name: string; email: string; isMe?: boolean };

function initials(name: string, email: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (parts.length > 1) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
	return (parts[0]?.[0] ?? email[0] ?? "?").toUpperCase();
}

export function parseGuestEmails(guests: string): string[] {
	return [...new Set(guests.split(/[,;\s]+/).map((email) => email.trim().toLowerCase()).filter(Boolean))];
}

/**
 * Event participants in a single field: typing filters workspace members
 * (they get the event in their own calendar with RSVP, no mail needed) and
 * Enter/comma commits a free-form external address (invited by email when
 * the Email app is on). Picked people show as chips above the field. The
 * value stays the comma-separated address list the event API has always
 * taken; the field itself only holds the address being typed, so the same
 * list is never shown in two parallel inputs.
 */
export function ParticipantsField({
	guests,
	onChange,
	members,
	mailInvitesOn,
	responses,
	fieldClassName,
}: {
	guests: string;
	onChange: (guests: string) => void;
	members: CalendarMember[];
	mailInvitesOn: boolean;
	/** Guest address -> accepted/tentative/declined, for the chips. */
	responses: Record<string, string>;
	fieldClassName: string;
}) {
	const { t } = useLanguage();
	const [draft, setDraft] = useState("");
	const [focused, setFocused] = useState(false);
	const selected = parseGuestEmails(guests);
	const memberByEmail = new Map(members.map((member) => [member.email.toLowerCase(), member]));
	const needle = draft.trim().toLowerCase();
	const suggestions = members
		.filter((member) => !member.isMe && !selected.includes(member.email.toLowerCase()))
		.filter(
			(member) =>
				needle === "" ||
				member.name.toLowerCase().includes(needle) ||
				member.email.toLowerCase().includes(needle),
		)
		.slice(0, 6);
	const external = selected.filter((email) => !memberByEmail.has(email));

	function setSelected(emails: string[]) {
		onChange([...new Set(emails)].join(", "));
	}

	function commitDraft() {
		const typed = parseGuestEmails(draft);
		if (typed.length === 0) return;
		setSelected([...selected, ...typed]);
		setDraft("");
	}

	return (
		<div className="relative min-w-0 space-y-2">
			{selected.length > 0 && (
				<ul className="flex flex-wrap gap-1.5" aria-label={t("calendar.participants")}>
					{selected.map((email) => {
						const member = memberByEmail.get(email);
						const label = member?.name?.trim() || email;
						const status = responses[email];
						return (
							<li
								key={email}
								className="inline-flex items-center gap-1.5 rounded-full bg-neutral-100 py-0.5 pl-0.5 pr-1 text-xs font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
								title={email}
							>
								<span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-100 text-[10px] font-semibold text-blue-700">
									{initials(member?.name ?? "", email)}
								</span>
								<span className="max-w-40 truncate">{label}</span>
								{status && (
									<span className="text-neutral-500 dark:text-neutral-400">
										{t(`calendar.guestResponse.${status}` as TranslationKey)}
									</span>
								)}
								<button
									type="button"
									aria-label={t("calendar.removeParticipant", { name: label })}
									onClick={() => setSelected(selected.filter((item) => item !== email))}
									className="rounded-full p-0.5 text-neutral-500 hover:bg-neutral-200 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-700 dark:hover:text-neutral-100"
								>
									<X className="h-3.5 w-3.5" />
								</button>
							</li>
						);
					})}
				</ul>
			)}
			<Input
				value={draft}
				onChange={(event) => {
					const value = event.target.value;
					// A separator commits the address(es) typed so far, like
					// pasting a comma-separated list into the field.
					if (/[,;]/.test(value)) {
						const typed = parseGuestEmails(value);
						if (typed.length > 0) setSelected([...selected, ...typed]);
						setDraft("");
					} else {
						setDraft(value);
					}
				}}
				onFocus={() => setFocused(true)}
				onBlur={() => {
					setFocused(false);
					commitDraft();
				}}
				onKeyDown={(event) => {
					if (event.key === "Enter") {
						event.preventDefault();
						commitDraft();
					} else if (event.key === "Backspace" && draft === "" && selected.length > 0) {
						setSelected(selected.slice(0, -1));
					}
				}}
				placeholder={t("calendar.addGuests")}
				aria-label={t("calendar.guestsLabel")}
				aria-expanded={focused && suggestions.length > 0}
				className={`${fieldClassName} w-full`}
			/>
			{focused && suggestions.length > 0 && (
				<ul
					aria-label={t("calendar.addParticipant")}
					className="absolute inset-x-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-xl border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
				>
					{suggestions.map((member) => (
						<li key={member.id}>
							<button
								type="button"
								// Keep focus in the field so several people can be added in a row.
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => {
									setSelected([...selected, member.email.toLowerCase()]);
									setDraft("");
								}}
								className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-neutral-700 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-800"
							>
								<span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-100 text-[10px] font-semibold text-blue-700">
									{initials(member.name, member.email)}
								</span>
								<span className="min-w-0 truncate">
									{member.name?.trim() ? `${member.name} (${member.email})` : member.email}
								</span>
							</button>
						</li>
					))}
				</ul>
			)}
			{!mailInvitesOn && external.length > 0 && (
				<p className="px-2 text-xs text-neutral-500 dark:text-neutral-400">{t("calendar.externalGuestsHint")}</p>
			)}
		</div>
	);
}
