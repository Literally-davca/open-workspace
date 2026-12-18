"use client";

import { useEffect, useRef, useState } from "react";
import { Download, FileText, Paperclip, Send, X } from "@/components/icons";
import { ChatMentionInput, ChatRichMessageText, type ChatMentionUser } from "@/components/workspace/chat-mention-input";
import { authFetch } from "@/lib/auth/client";
import { uploadImageFileToWorkspaceMedia } from "@/components/workspace/workspace-image-picker";

export type MeetChatAttachment = {
	id: string;
	url: string;
	filename: string;
	mimeType: string;
	sizeBytes: number;
};

export type MeetChatMessage = {
	id: string;
	senderId: string;
	senderName: string;
	body: string;
	attachments?: MeetChatAttachment[];
	createdAt: number;
};

type MeetChatPanelProps = {
	roomCode: string;
	messages: MeetChatMessage[];
	participants: ChatMentionUser[];
	isGuest: boolean;
	onSend: (msg: { body: string; attachments?: MeetChatAttachment[] }) => Promise<void> | void;
	onClose: () => void;
};

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MeetChatPanel({ roomCode, messages, participants, isGuest, onSend, onClose }: MeetChatPanelProps) {
	const [draft, setDraft] = useState("");
	const [pendingAttachments, setPendingAttachments] = useState<MeetChatAttachment[]>([]);
	const [uploading, setUploading] = useState(false);
	const [uploadError, setUploadError] = useState<string | null>(null);
	const listEndRef = useRef<HTMLDivElement | null>(null);
	const fileInputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		listEndRef.current?.scrollIntoView({ behavior: "smooth" });
	}, [messages.length]);

	async function handleFileSelect(files: FileList | null) {
		if (!files?.length || isGuest) return;
		setUploading(true);
		setUploadError(null);
		try {
			const uploaded: MeetChatAttachment[] = [];
			for (const file of Array.from(files)) {
				// Images go through the unified workspace media pipeline (magic-byte
				// validation, SVG sanitization), like every other surface; only
				// non-image files use the generic chat attachment store.
				if (file.type.startsWith("image/")) {
					const picked = await uploadImageFileToWorkspaceMedia(file, {
						contextType: "chat",
						contextId: `meet:${roomCode}`,
						alt: file.name,
					});
					uploaded.push({
						id: picked.id,
						url: picked.url,
						filename: file.name,
						mimeType: picked.mimeType || file.type,
						sizeBytes: file.size,
					});
					continue;
				}
				const form = new FormData();
				form.append("roomId", `meet:${roomCode}`);
				form.append("file", file);
				const res = await authFetch("/api/workspace/chat/attachments", {
					method: "POST",
					body: form,
					redirectOnUnauthorized: false,
				});
				const json = (await res.json()) as Partial<MeetChatAttachment> & { error?: string };
				if (!res.ok || !json.id || !json.url) {
					throw new Error(json.error ?? "Nahrání souboru selhalo");
				}
				uploaded.push({
					id: json.id,
					url: json.url,
					filename: json.filename || file.name,
					mimeType: json.mimeType || file.type,
					sizeBytes: json.sizeBytes ?? file.size,
				});
			}
			setPendingAttachments((prev) => [...prev, ...uploaded]);
		} catch (err) {
			setUploadError(err instanceof Error ? err.message : "Nahrání souboru selhalo");
		} finally {
			setUploading(false);
			if (fileInputRef.current) fileInputRef.current.value = "";
		}
	}

	async function submit() {
		const trimmed = draft.trim();
		if (!trimmed && pendingAttachments.length === 0) return;
		const attachments = pendingAttachments.length > 0 ? pendingAttachments : undefined;
		setDraft("");
		setPendingAttachments([]);
		await onSend({ body: trimmed, attachments });
	}

	return (
		<aside className="flex w-80 shrink-0 flex-col border-l border-white/10 bg-[#1a1b1e] text-white max-sm:absolute max-sm:inset-y-14 max-sm:right-0 max-sm:z-20 max-sm:w-full max-sm:max-w-xs max-sm:shadow-2xl">
			<div className="flex h-12 shrink-0 items-center justify-between border-b border-white/10 px-4">
				<h2 className="text-sm font-semibold">Chat schůzky</h2>
				<button
					type="button"
					onClick={onClose}
					aria-label="Zavřít chat"
					className="rounded-full p-1 text-neutral-300 hover:bg-white/10"
				>
					<X size={15} />
				</button>
			</div>

			<div className="flex-1 space-y-3 overflow-y-auto px-3 py-3">
				{messages.length === 0 ? (
					<p className="py-8 text-center text-xs text-neutral-400">
						Zprávy jsou viditelné všem účastníkům po dobu schůzky. Pomocí <code className="rounded bg-white/10 px-1">@</code> označíte účastníka{isGuest ? "" : " nebo soubor z Drive"}.
					</p>
				) : (
					messages.map((m) => (
						<div key={m.id} className="rounded-xl bg-white/5 px-3 py-2 text-xs">
							<div className="mb-1 flex items-baseline justify-between gap-2">
								<span className="truncate font-semibold text-emerald-300">{m.senderName}</span>
								<span className="shrink-0 text-[10px] text-neutral-400">
									{new Date(m.createdAt).toLocaleTimeString("cs-CZ", { hour: "2-digit", minute: "2-digit" })}
								</span>
							</div>
							{m.body && (
								<div className="whitespace-pre-wrap break-words text-neutral-100">
									<ChatRichMessageText text={m.body} />
								</div>
							)}
							{m.attachments && m.attachments.length > 0 && (
								<div className="mt-2 space-y-1.5">
									{m.attachments.map((att) =>
										att.mimeType.startsWith("image/") ? (
											<a
												key={att.id}
												href={att.url}
												target="_blank"
												rel="noreferrer"
												className="block overflow-hidden rounded-lg border border-white/10"
											>
												<img src={att.url} alt={att.filename} className="max-h-40 w-full object-cover" />
											</a>
										) : (
											<a
												key={att.id}
												href={att.url}
												target="_blank"
												rel="noreferrer"
												className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/25 px-2.5 py-1.5 text-[11px] hover:bg-black/40"
											>
												<FileText size={14} className="shrink-0 text-emerald-400" />
												<span className="min-w-0 flex-1 truncate">{att.filename}</span>
												<span className="shrink-0 text-neutral-400">{formatBytes(att.sizeBytes)}</span>
												<Download size={12} className="shrink-0 text-neutral-400" />
											</a>
										),
									)}
								</div>
							)}
						</div>
					))
				)}
				<div ref={listEndRef} />
			</div>

			<div className="border-t border-white/10 p-3">
				{pendingAttachments.length > 0 && (
					<div className="mb-2 flex flex-wrap gap-1.5">
						{pendingAttachments.map((att) => (
							<span
								key={att.id}
								className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-neutral-200"
							>
								<span className="max-w-[140px] truncate">{att.filename}</span>
								<button
									type="button"
									onClick={() => setPendingAttachments((prev) => prev.filter((a) => a.id !== att.id))}
									className="rounded-full p-0.5 hover:bg-white/15"
								>
									<X size={10} />
								</button>
							</span>
						))}
					</div>
				)}
				{uploadError && <p className="mb-1.5 text-[11px] text-red-400">{uploadError}</p>}

				<div className="flex items-end gap-1.5">
					{!isGuest && (
						<>
							<input
								ref={fileInputRef}
								type="file"
								multiple
								className="hidden"
								onChange={(e) => void handleFileSelect(e.target.files)}
							/>
							<button
								type="button"
								disabled={uploading}
								onClick={() => fileInputRef.current?.click()}
								title="Přiložit soubor (do 25 MB)"
								className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/10 text-neutral-200 hover:bg-white/20 disabled:opacity-40"
							>
								<Paperclip size={15} />
							</button>
						</>
					)}
					<div
						className="min-w-0 flex-1"
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.shiftKey) {
								e.preventDefault();
								void submit();
							}
						}}
					>
						<ChatMentionInput
							value={draft}
							onChange={setDraft}
							users={participants}
							allowDriveFiles={!isGuest}
							placeholder={isGuest ? "Napište zprávu (@účastník)…" : "Napište zprávu (@účastník, @soubor)…"}
							className="w-full rounded-lg border border-white/15 bg-[#131314] px-2.5 py-2 text-xs text-white placeholder:text-neutral-500 outline-none focus:border-emerald-500"
						/>
					</div>
					<button
						type="button"
						onClick={() => void submit()}
						disabled={!draft.trim() && pendingAttachments.length === 0}
						aria-label="Odeslat zprávu"
						className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40"
					>
						<Send size={15} />
					</button>
				</div>
			</div>
		</aside>
	);
}
