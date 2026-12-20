"use client";

import { useState } from "react";
import { ArrowDownToLine, Check, Copy, Download, Eye, HardDrive, Pencil, Play } from "@mailflare/plugin-sdk/host/components/icons";
import { formatAttachmentSize } from "../lib/email/reader/utils";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { useCurrentUser } from "@mailflare/plugin-sdk/host/hooks/use-current-user";
import type { MessageAttachmentCardProps } from "./message-attachment-card-types";
import { getAttachmentFileUrl } from "./message-attachment-viewer-utils";
import { getAttachmentVisual } from "./message-attachment-card-utils";
import { officeEditorPath, saveAttachmentToDrive } from "./message-attachment-save-utils";
import { tx } from "@mailflare/plugin-sdk/host/components/mail-i18n-fallback";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { openContextMenu } from "@mailflare/plugin-sdk/host/components/context-menu";

export function MessageAttachmentCard({
	attachment,
	messageId,
	onPreview,
	replyDraft,
}: MessageAttachmentCardProps) {
	const { t } = useLanguage();
	const user = useCurrentUser();
	const visual = getAttachmentVisual(attachment);
	const Icon = visual.icon;
	const previewUrl = getAttachmentFileUrl(messageId, attachment.id, "preview");
	const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
	const [editState, setEditState] = useState<"idle" | "working" | "done" | "error">("idle");
	const editable = officeEditorPath(attachment.filename, "x") !== null && user?.driveEnabled !== false;

	async function saveToDrive() {
		if (saveState === "saving" || saveState === "saved") return;
		setSaveState("saving");
		try {
			await saveAttachmentToDrive(messageId, attachment.id);
			setSaveState("saved");
		} catch {
			setSaveState("error");
		}
	}

	/**
	 * Edit an Office attachment: save it to Drive, prepare a reply draft that
	 * links the edited file, then open the native editor in a new tab.
	 */
	async function editAttachment() {
		if (editState === "working") return;
		setEditState("working");
		try {
			const itemId = await saveAttachmentToDrive(messageId, attachment.id);
			if (!itemId) throw new Error("no drive item");
			setSaveState("saved");
			const editorPath = officeEditorPath(attachment.filename, itemId);
			if (!editorPath) throw new Error("not editable");
			if (replyDraft?.from && replyDraft.to) {
				const subject = /^re:/i.test(replyDraft.subject) ? replyDraft.subject : `Re: ${replyDraft.subject}`;
				const link = `${window.location.origin}${editorPath}`;
				await authFetch("/api/drafts", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						mailboxId: replyDraft.mailboxId,
						from: replyDraft.from,
						to: replyDraft.to,
						subject,
						threadId: replyDraft.threadId ?? null,
						html: `<p>${tx(t, "mail.attachment.editedDraft", "I edited the attachment {filename}:", { filename: attachment.filename })}</p><p><a href="${link}">${attachment.filename}</a></p>`,
						text: `${tx(t, "mail.attachment.editedDraft", "I edited the attachment {filename}:", { filename: attachment.filename })} ${link}`,
					}),
				});
			}
			setEditState("done");
			window.open(editorPath, "_blank", "noopener");
		} catch {
			setEditState("error");
		}
	}

	return (
		<div
			onContextMenu={(event) => {
				event.preventDefault();
				event.stopPropagation();
				openContextMenu({
					x: event.clientX, y: event.clientY, label: attachment.filename,
					items: [
						{ label: t("contextMenu.open"), icon: <Eye size={16} />, onSelect: () => onPreview(attachment) },
						{
							label: t("attachment.download"), icon: <Download size={16} />,
							onSelect: () => {
								const link = document.createElement("a");
								link.href = getAttachmentFileUrl(messageId, attachment.id, "download");
								link.download = attachment.filename;
								link.click();
							},
						},
						...(editable ? [{ label: tx(t, "mail.attachment.edit", "Edit attachment"), icon: <Pencil size={16} />, onSelect: () => void editAttachment() }] : []),
						...(user?.driveEnabled !== false ? [{ label: t("attachment.saveToDrive"), icon: <HardDrive size={16} />, disabled: saveState === "saving" || saveState === "saved", onSelect: () => void saveToDrive() }] : []),
						{ label: t("contextMenu.copyName"), icon: <Copy size={16} />, onSelect: () => void navigator.clipboard?.writeText(attachment.filename).catch(() => undefined) },
					],
				});
			}}
			className="group flex w-full items-center gap-1 rounded-lg border border-neutral-200 p-2.5 transition-colors hover:border-blue-200 hover:bg-blue-50/40">
			<button
				type="button"
				onClick={() => onPreview(attachment)}
				className="flex min-w-0 flex-1 items-center gap-3 text-left"
			>
				{visual.thumbnail === "image" && (
					<img
						src={previewUrl}
						alt=""
						loading="lazy"
						className="h-14 w-14 shrink-0 rounded-md bg-neutral-100 object-cover"
					/>
				)}
				{visual.thumbnail === "video" && (
					<span className="relative h-14 w-14 shrink-0 overflow-hidden rounded-md bg-neutral-900">
						<video
							src={previewUrl}
							muted
							preload="metadata"
							playsInline
							className="h-full w-full object-cover"
						/>
						<span className="absolute inset-0 flex items-center justify-center bg-neutral-950/20">
							<Play className="h-5 w-5 fill-white text-white" />
						</span>
					</span>
				)}
				{visual.thumbnail === null && (
					<span className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-md ${visual.iconClassName}`}>
						<Icon className="h-6 w-6" />
					</span>
				)}
				<span className="min-w-0 flex-1 text-left">
					<span className="block truncate text-sm font-medium text-neutral-900">
						{attachment.filename}
					</span>
					<span className="mt-0.5 block truncate text-xs text-neutral-500">
						{t(visual.labelKey)} · {formatAttachmentSize(attachment.size)}
						{saveState === "saved" && <> · {t("attachment.savedToDrive")}</>}
						{saveState === "error" && <span className="text-red-600"> · {t("attachment.saveToDriveFailed")}</span>}
						{editState === "done" && <> · {tx(t, "mail.attachment.replyDraftReady", "Reply draft prepared")}</>}
						{editState === "error" && <span className="text-red-600"> · {tx(t, "mail.attachment.editFailed", "Could not open the editor")}</span>}
					</span>
				</span>
				<ArrowDownToLine className="h-4 w-4 shrink-0 text-neutral-400 transition-colors group-hover:text-blue-600" />
			</button>
			{editable && (
				<button
					type="button"
					onClick={() => void editAttachment()}
					disabled={editState === "working"}
					aria-label={tx(t, "mail.attachment.edit", "Edit attachment")}
					title={tx(t, "mail.attachment.edit", "Edit attachment")}
					className="shrink-0 rounded-md p-2 text-neutral-400 transition-colors hover:bg-blue-100/70 hover:text-blue-700 disabled:opacity-50"
				>
					<Pencil className="h-4 w-4" />
				</button>
			)}
			{user?.driveEnabled !== false && (
				<button
					type="button"
					onClick={() => void saveToDrive()}
					disabled={saveState === "saving" || saveState === "saved"}
					aria-label={t("attachment.saveToDrive")}
					title={saveState === "saved" ? t("attachment.savedToDrive") : t("attachment.saveToDrive")}
					className="shrink-0 rounded-md p-2 text-neutral-400 transition-colors hover:bg-blue-100/70 hover:text-blue-700 disabled:cursor-default disabled:text-emerald-600"
				>
					{saveState === "saved" ? <Check className="h-4 w-4" /> : <HardDrive className="h-4 w-4" />}
				</button>
			)}
		</div>
	);
}
