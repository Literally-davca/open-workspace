"use client";

import { Ban, Copy, Edit04, MailSend01, Trash2 } from "@mailflare/plugin-sdk/host/components/icons";
import { openContextMenu } from "@mailflare/plugin-sdk/host/components/context-menu";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { ListRow } from "@mailflare/plugin-sdk/host/components/ui/list";
import { Tooltip } from "@mailflare/plugin-sdk/host/components/ui/tooltip";
import { formatUserDate } from "@mailflare/plugin-sdk/host/lib/time/utils";
import { ContactAvatar } from "@mailflare/plugin-sdk/host/components/contacts/contact-avatar";
import type { ContactRowProps } from "./contacts-page-types";
import { CONTACT_COLUMNS } from "./contacts-page-utils";

export function ContactRow({ mailboxId, contact, onEmail, onEdit, onDelete }: ContactRowProps) {
	const { t } = useLanguage();
	const label = contact.displayName ?? contact.email;

	return (
		<ListRow
			className={`${CONTACT_COLUMNS} group px-4 py-4 sm:px-5 transition-colors hover:bg-blue-50/40`}
			onContextMenu={(event) => {
				event.preventDefault();
				event.stopPropagation();
				openContextMenu({
					x: event.clientX,
					y: event.clientY,
					label,
					items: [
						{ label: t("contacts.sendEmail", { name: label }), icon: <MailSend01 size={15} />, onSelect: () => onEmail(contact) },
						{ label: t("contacts.edit"), icon: <Edit04 size={15} />, onSelect: () => onEdit(contact) },
						{ separator: true },
						{ label: t("contextMenu.copyEmail"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(contact.email).catch(() => undefined) },
						{ label: t("contextMenu.copyName"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(label).catch(() => undefined) },
						{ separator: true },
						{ label: t("contacts.delete"), icon: <Trash2 size={15} />, danger: true, onSelect: () => onDelete(contact) },
					],
				});
			}}
		>
			<ContactAvatar
				mailboxId={mailboxId}
				address={contact.email}
				name={contact.displayName ?? ""}
				hasManagedAvatar={contact.hasAvatar}
			/>
			<div className="min-w-0">
				<p className="flex items-center gap-2 truncate text-sm font-semibold text-neutral-900">
					<span className="truncate">{label}</span>
					{contact.blocked && (
						<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">
							<Ban className="h-3 w-3" />
							{t("contact.blocked")}
						</span>
					)}
				</p>
				{contact.displayName && <p className="truncate no-font-mono text-sm text-neutral-500">{contact.email}</p>}
			</div>
			<span className="hidden text-sm text-neutral-500 md:block">
				{contact.lastSeenAt
					? formatUserDate(contact.lastSeenAt, { month: "short", day: "numeric", year: "numeric" })
					: "—"}
			</span>
			<div className="flex shrink-0 items-center gap-1 max-sm:opacity-100 sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
				<Tooltip label={t("contacts.sendEmail", { name: label })}>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={() => onEmail(contact)}
						aria-label={t("contacts.sendEmail", { name: label })}
					>
						<MailSend01 className="h-4 w-4" />
					</Button>
				</Tooltip>
				<Tooltip label={t("contacts.edit")}>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={() => onEdit(contact)}
						aria-label={t("contacts.edit")}
					>
						<Edit04 className="h-4 w-4" />
					</Button>
				</Tooltip>
				<Tooltip label={t("contacts.delete")}>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={() => onDelete(contact)}
						aria-label={t("contacts.delete")}
						className="hover:text-red-600"
					>
						<Trash2 className="h-4 w-4" />
					</Button>
				</Tooltip>
			</div>
		</ListRow>
	);
}
