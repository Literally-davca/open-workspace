"use client";

import { Skeleton } from "@/components/ui/skeleton";
import { useLanguage } from "@/components/language-provider";
import { useSelectedMailbox } from "@/components/mailbox-provider";
import { EditableRow } from "@/design-system";
import { updateMailboxSignature } from "./utils";

export function MailboxSignatureForm() {
	const { t } = useLanguage();
	const { selectedMailbox, setSelectedMailbox, isLoading } = useSelectedMailbox();

	if (isLoading) return <Skeleton className="h-14 w-full" />;
	if (!selectedMailbox) return <p className="text-sm text-neutral-500">{t("settings.signature.selectInbox")}</p>;

	const mailbox = selectedMailbox;
	const signature = mailbox.signature ?? "";
	const address = `${mailbox.localPart}@${mailbox.hostname}`;
	const canManage = mailbox.permission === "full_access";

	async function save(next: string) {
		const saved = await updateMailboxSignature(mailbox.id, next);
		setSelectedMailbox({ ...mailbox, signature: saved });
	}

	return (
		<div className="space-y-4">
			<EditableRow
				id="mailboxSignature"
				multiline
				label={t("settings.signature.for", { address })}
				description={canManage ? t("settings.signature.hint") : t("settings.signature.needFullAccess")}
				info={canManage ? t("settings.signature.hintInfo") : undefined}
				value={signature}
				placeholder={t("settings.signature.placeholder")}
				disabled={!canManage}
				onSave={save}
			/>
		</div>
	);
}
