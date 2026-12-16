"use client";

import { Input, Select } from "@mailflare/plugin-sdk/host/design-system";
import { X } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import type { TranslationKey } from "@mailflare/plugin-sdk/host/lib/i18n/types";

export type CalendarMember = { id: string; name: string; email: string; isMe?: boolean };

function initials(name: string, email: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (parts.length > 1) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
	return (parts[0]?.[0] ?? email[0] ?? "?").toUpperCase();
}

export function parseGuestEmails(guests: string): string[] {
	return [...new Set(guests.split(",").map((email) => email.trim().toLowerCase()).filter(Boolean))];
}

/**
 * Event participants: workspace members picked from a list (they get the event
 * in their own calendar with RSVP, no mail needed) plus free-form external
 * addresses (invited by email when the Email app is on). The value stays the
 * comma-separated address list the event API has always taken.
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
	const selected = parseGuestEmails(guests);
	const memberByEmail = new Map(members.map((member) => [member.email.toLowerCase(), member]));
	const available = members.filter((member) => !member.isMe && !selected.includes(member.email.toLowerCase()));
	const external = selected.filter((email) => !memberByEmail.has(email));

	function setSelected(emails: string[]) {
		onChange(emails.join(", "));
	}

	return (
		<div className="min-w-0 space-y-2">
			{selected.length > 0 && (
				<ul className="flex flex-wrap gap-1.5" aria-label={t("calendar.participants")}>
					{selected.map((email) => {
						const member = memberByEmail.get(email);
						const label = member?.name?.trim() || email;
						const status = responses[email];
						return (
							<li
								key={email}
								className="inline-flex items-center gap-1.5 rounded-full bg-neutral-100 py-0.5 pl-0.5 pr-1 text-xs font-medium text-neutral-700"
								title={email}
							>
								<span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-100 text-[10px] font-semibold text-blue-700">
									{initials(member?.name ?? "", email)}
								</span>
								<span className="max-w-40 truncate">{label}</span>
								{status && (
									<span className="text-neutral-500">
										{t(`calendar.guestResponse.${status}` as TranslationKey)}
									</span>
								)}
								<button
									type="button"
									aria-label={t("calendar.removeParticipant", { name: label })}
									onClick={() => setSelected(selected.filter((item) => item !== email))}
									className="rounded-full p-0.5 text-neutral-500 hover:bg-neutral-200 hover:text-neutral-800"
								>
									<X className="h-3.5 w-3.5" />
								</button>
							</li>
						);
					})}
				</ul>
			)}
			<div className="flex flex-wrap items-center gap-2">
				{available.length > 0 && (
					<Select
						value=""
						onChange={(event) => {
							if (event.target.value) setSelected([...selected, event.target.value]);
						}}
						aria-label={t("calendar.addParticipant")}
						containerClassName="contents"
						className={`${fieldClassName} border text-sm`}
					>
						<option value="">{t("calendar.addParticipant")}</option>
						{available.map((member) => (
							<option key={member.id} value={member.email.toLowerCase()}>
								{member.name?.trim() ? `${member.name} (${member.email})` : member.email}
							</option>
						))}
					</Select>
				)}
				<Input
					value={guests}
					onChange={(event) => onChange(event.target.value)}
					placeholder={t("calendar.addGuests")}
					aria-label={t("calendar.guestsLabel")}
					className={`${fieldClassName} min-w-44 flex-1`}
				/>
			</div>
			{!mailInvitesOn && external.length > 0 && (
				<p className="px-2 text-xs text-neutral-500">{t("calendar.externalGuestsHint")}</p>
			)}
		</div>
	);
}
