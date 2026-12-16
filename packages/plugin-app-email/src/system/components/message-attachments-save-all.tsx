"use client";

import { useState } from "react";
import { HardDrive } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { useCurrentUser } from "@mailflare/plugin-sdk/host/hooks/use-current-user";
import { saveAllAttachmentsToDrive, type SaveAllSummary } from "./message-attachment-save-utils";

/** "Save all to Drive" for the attachments header; hidden when Drive is off for the user. */
export function MessageAttachmentsSaveAll({ messageId, attachmentIds }: { messageId: string; attachmentIds: string[] }) {
	const { t } = useLanguage();
	const user = useCurrentUser();
	const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
	const [summary, setSummary] = useState<SaveAllSummary | null>(null);

	if (user?.driveEnabled === false || attachmentIds.length === 0) return null;

	async function saveAll() {
		if (progress) return;
		setSummary(null);
		setProgress({ done: 0, total: attachmentIds.length });
		try {
			setSummary(await saveAllAttachmentsToDrive(messageId, attachmentIds, (done, total) => setProgress({ done, total })));
		} finally {
			setProgress(null);
		}
	}

	return (
		<span className="inline-flex items-center gap-2">
			{summary && (
				<span role="status" className={`text-xs ${summary.failed ? "text-red-600" : "text-emerald-600"}`}>
					{summary.failed
						? t("attachment.saveAllPartial", { saved: summary.saved, failed: summary.failed })
						: t("attachment.savedAllToDrive", { count: summary.saved })}
				</span>
			)}
			<button
				type="button"
				disabled={!!progress}
				onClick={() => void saveAll()}
				className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700 disabled:opacity-50"
			>
				<HardDrive className="h-3.5 w-3.5" />
				{progress
					? t("attachment.savingAllToDrive", { done: progress.done, total: progress.total })
					: t("attachment.saveAllToDrive")}
			</button>
		</span>
	);
}
