"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AtSign, Copy, ExternalLink, Link2, Plus, Reply, Trash2, X } from "@/components/icons";
import { openContextMenu } from "@/components/context-menu";
import { ChatMentionInput, ChatRichMessageText } from "@/components/workspace/chat-mention-input";
import { WorkspaceImagePicker, imageFileFromClipboard, uploadImageFileToWorkspaceMedia } from "@/components/workspace/workspace-image-picker";
import { Download, File, Image as ImageIcon, Paperclip } from "@/components/icons";
import { Select, confirmDestructive } from "@/design-system";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

type ChatRoom = { id: string; kind: "space" | "dm"; name: string; description: string; canDelete?: boolean };
type ChatUser = { id: string; name: string; email: string };
type ChatReaction = { emoji: string; count: number; userIds: string[]; userNames: string[]; mine: boolean };
type ChatMsg = { id: string; roomId: string; threadId?: string | null; authorName: string; body: string; attachmentUrl: string | null; canDelete: boolean; createdAt: number; replyCount?: number; reactions?: ChatReaction[] };

// Mirrors CHAT_REACTION_EMOJIS in src/lib/workspace/chat.ts (server-only module).
const REACTION_EMOJIS = ["👍", "❤️", "😂", "🎉", "👀", "🙏", "🔥", "✅"];

export default function WorkspaceChatPage() {
	const { t } = useLanguage();
	const [rooms, setRooms] = useState<ChatRoom[]>([]);
	const [loadingRooms, setLoadingRooms] = useState(true);
	const [users, setUsers] = useState<ChatUser[]>([]);
	const [activeRoom, setActiveRoom] = useState<ChatRoom | null>(null);
	const [messages, setMessages] = useState<ChatMsg[]>([]);
	const [draft, setDraft] = useState("");
	const [pendingAttachmentUrl, setPendingAttachmentUrl] = useState<string | null>(null);
	const [pendingAttachmentName, setPendingAttachmentName] = useState<string | null>(null);
	const [uploadingFile, setUploadingFile] = useState(false);
	const [imagePickerOpen, setImagePickerOpen] = useState(false);

	async function uploadAnyChatFile(file: File) {
		if (!activeRoom) return;
		if (file.type.startsWith("image/")) {
			const picked = await uploadImageFileToWorkspaceMedia(file, { contextType: "chat", contextId: activeRoom.id, alt: file.name });
			setPendingAttachmentUrl(picked.url);
			setPendingAttachmentName(file.name);
			return;
		}
		setUploadingFile(true);
		try {
			const fd = new FormData();
			fd.append("file", file);
			fd.append("roomId", activeRoom.id);
			const res = await authFetch("/api/workspace/chat/attachments", { method: "POST", body: fd });
			const data = (await res.json().catch(() => ({}))) as { url?: string; filename?: string };
			if (res.ok && data.url) {
				setPendingAttachmentUrl(data.url);
				setPendingAttachmentName(data.filename || file.name);
			}
		} finally {
			setUploadingFile(false);
		}
	}
	const [newRoomName, setNewRoomName] = useState("");
	const [newRoomKind, setNewRoomKind] = useState<"space" | "dm">("space");
	const [recipientUserId, setRecipientUserId] = useState("");
	const [roomError, setRoomError] = useState<string | null>(null);
	const [showNewRoom, setShowNewRoom] = useState(false);
	// Thread panel (spaces only): the parent message plus its replies.
	const [threadParent, setThreadParent] = useState<ChatMsg | null>(null);
	const [threadMessages, setThreadMessages] = useState<ChatMsg[]>([]);
	const [threadDraft, setThreadDraft] = useState("");
	const [reactionPickerFor, setReactionPickerFor] = useState<string | null>(null);
	const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
	// Which room the loaded messages belong to, and guards against stale
	// responses: a slow fetch/poll for the previous room must never paint
	// its history under the newly opened (e.g. just created) space.
	const [messagesRoomId, setMessagesRoomId] = useState<string | null>(null);
	const [deleteRoomError, setDeleteRoomError] = useState<string | null>(null);
	const activeRoomIdRef = useRef<string | null>(null);
	const threadKeyRef = useRef<string | null>(null);

	const selectRoom = useCallback((room: ChatRoom | null) => {
		if (activeRoomIdRef.current !== (room?.id ?? null)) {
			setMessages([]);
			setMessagesRoomId(null);
			setThreadParent(null);
			setThreadMessages([]);
			threadKeyRef.current = null;
			setReactionPickerFor(null);
			setPendingAttachmentUrl(null);
			setPendingAttachmentName(null);
		}
		activeRoomIdRef.current = room?.id ?? null;
		setActiveRoom(room);
	}, []);

	const loadRooms = useCallback(async () => {
		const res = await authFetch("/api/workspace/chat/rooms").catch(() => null);
		setLoadingRooms(false);
		if (!res?.ok) return;
		const data = (await res.json()) as { rooms?: ChatRoom[]; users?: ChatUser[] };
		const list = data.rooms ?? [];
		setRooms(list);
		setUsers(data.users ?? []);
		const current = list.find((r) => r.id === activeRoomIdRef.current);
		if (current) {
			// Refresh flags (e.g. canDelete) without switching rooms.
			setActiveRoom((cur) => (cur && cur.id === current.id ? { ...cur, ...current } : cur));
		} else {
			// First load, or the open room was deleted elsewhere: move to
			// the first room instead of keeping its stale history on screen.
			selectRoom(list[0] ?? null);
		}
	}, [selectRoom]);

	const loadMessages = useCallback(async (roomId: string) => {
		const res = await authFetch(`/api/workspace/chat/messages?roomId=${encodeURIComponent(roomId)}`, { redirectOnUnauthorized: false }).catch(() => null);
		// The user switched rooms while this was in flight: drop the result
		// instead of showing the previous room's history in the new one.
		if (!res || activeRoomIdRef.current !== roomId) return;
		if (res.ok) {
			const data = (await res.json()) as { messages?: ChatMsg[] };
			if (activeRoomIdRef.current !== roomId) return;
			setMessages((data.messages ?? []).filter((m) => m.roomId === roomId));
			setMessagesRoomId(roomId);
		} else if (res.status === 403 || res.status === 404) {
			setMessages([]);
			setMessagesRoomId(roomId);
		}
	}, []);

	useEffect(() => {
		void loadRooms();
		// Rooms created in another tab/device appear without a reload.
		const reload = () => { if (document.visibilityState === "visible") void loadRooms(); };
		window.addEventListener("focus", reload);
		document.addEventListener("visibilitychange", reload);
		return () => {
			window.removeEventListener("focus", reload);
			document.removeEventListener("visibilitychange", reload);
		};
	}, [loadRooms]);

	const loadThread = useCallback(async (roomId: string, parentId: string) => {
		const res = await authFetch(`/api/workspace/chat/messages?roomId=${encodeURIComponent(roomId)}&threadId=${encodeURIComponent(parentId)}`, { redirectOnUnauthorized: false }).catch(() => null);
		if (!res?.ok || threadKeyRef.current !== `${roomId}:${parentId}`) return;
		const data = (await res.json()) as { messages?: ChatMsg[] };
		if (threadKeyRef.current !== `${roomId}:${parentId}`) return;
		setThreadMessages((data.messages ?? []).filter((m) => m.roomId === roomId && m.threadId === parentId));
	}, []);

	const activeRoomId = activeRoom?.id ?? null;
	useEffect(() => {
		if (!activeRoomId) return;
		void loadMessages(activeRoomId);
		const timer = setInterval(() => {
			if (document.visibilityState === "visible") {
				void loadMessages(activeRoomId);
				if (threadParent && threadParent.roomId === activeRoomId) void loadThread(activeRoomId, threadParent.id);
			}
		}, 4000);
		return () => clearInterval(timer);
	}, [activeRoomId, loadMessages, loadThread, threadParent]);

	// Switching rooms closes the thread panel: its parent lives in the old room.
	useEffect(() => {
		setThreadParent((cur) => {
			if (cur && cur.roomId !== activeRoomId) {
				threadKeyRef.current = null;
				return null;
			}
			return cur;
		});
		setReactionPickerFor(null);
	}, [activeRoomId]);

	function closeThread() {
		threadKeyRef.current = null;
		setThreadParent(null);
		setThreadMessages([]);
	}

	function openThread(message: ChatMsg) {
		if (!activeRoom || activeRoom.kind !== "space") return;
		threadKeyRef.current = `${activeRoom.id}:${message.id}`;
		setThreadParent(message);
		setThreadMessages([]);
		setThreadDraft("");
		void loadThread(activeRoom.id, message.id);
	}

	async function sendThreadReply(e: React.FormEvent) {
		e.preventDefault();
		if (!activeRoom || !threadParent || !threadDraft.trim()) return;
		const roomId = activeRoom.id;
		const parentId = threadParent.id;
		const body = threadDraft.trim();
		setThreadDraft("");
		const res = await authFetch("/api/workspace/chat/messages", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ roomId, threadId: parentId, body }),
		}).catch(() => null);
		if (res?.ok) {
			await Promise.all([loadThread(roomId, parentId), loadMessages(roomId)]);
		} else {
			setThreadDraft(body);
		}
	}

	async function toggleReaction(messageId: string, emoji: string) {
		setReactionPickerFor(null);
		const res = await authFetch("/api/workspace/chat/reactions", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ messageId, emoji }),
		}).catch(() => null);
		if (!res?.ok) return;
		const data = (await res.json()) as { reactions?: ChatReaction[] };
		const apply = (list: ChatMsg[]) => list.map((m) => (m.id === messageId ? { ...m, reactions: data.reactions ?? [] } : m));
		setMessages(apply);
		setThreadMessages(apply);
		setThreadParent((cur) => (cur && cur.id === messageId ? { ...cur, reactions: data.reactions ?? [] } : cur));
	}

	async function sendMessage(e: React.FormEvent) {
		e.preventDefault();
		if (!activeRoom || (!draft.trim() && !pendingAttachmentUrl)) return;
		const roomId = activeRoom.id;
		const body = draft.trim() || (pendingAttachmentName ? `[${pendingAttachmentName}]` : "[attachment]");
		const attachmentUrl = pendingAttachmentUrl;
		// Optimistic: show the message immediately instead of after the POST
		// plus a refetch; the refetch below replaces it with the stored row.
		const optimisticId = `optimistic-${Date.now()}`;
		setMessages((prev) => [...prev, {
			id: optimisticId, roomId, authorName: t("common.you"), body,
			attachmentUrl, canDelete: false, createdAt: Date.now(), replyCount: 0, reactions: [],
		}]);
		setDraft("");
		setPendingAttachmentUrl(null);
		setPendingAttachmentName(null);
		const res = await authFetch("/api/workspace/chat/messages", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ roomId, body, attachmentUrl }),
		}).catch(() => null);
		if (res?.ok) {
			await loadMessages(roomId);
		} else {
			// Send failed: drop the optimistic row and restore the draft.
			setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
			setDraft(body);
			setPendingAttachmentUrl(attachmentUrl);
		}
	}

	async function createRoom(e: React.FormEvent) {
		e.preventDefault();
		setRoomError(null);
		if (newRoomKind === "space" && !newRoomName.trim()) return;
		if (newRoomKind === "dm" && !recipientUserId) {
			setRoomError("Select a recipient to start a Direct Message.");
			return;
		}
		const res = await authFetch("/api/workspace/chat/rooms", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				kind: newRoomKind,
				name: newRoomName.trim() || undefined,
				recipientUserId: newRoomKind === "dm" ? recipientUserId : undefined,
			}),
		});
		if (res.ok) {
			const data = (await res.json()) as { room: ChatRoom };
			setNewRoomName("");
			setRecipientUserId("");
			setShowNewRoom(false);
			await loadRooms();
			selectRoom(data.room);
		} else {
			const err = (await res.json().catch(() => ({}))) as { error?: string };
			setRoomError(err.error || "Could not create room.");
		}
	}

	async function deleteRoom(room: ChatRoom) {
		if (!(await confirmDestructive(t("chat.deleteSpaceConfirm", { name: room.name })))) return;
		setDeleteRoomError(null);
		const res = await authFetch(`/api/workspace/chat/rooms?id=${encodeURIComponent(room.id)}`, { method: "DELETE" }).catch(() => null);
		if (!res?.ok) {
			const err = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
			setDeleteRoomError(err?.error || t("chat.deleteSpaceFailed"));
			return;
		}
		const remaining = rooms.filter((r) => r.id !== room.id);
		setRooms(remaining);
		if (activeRoomIdRef.current === room.id) selectRoom(remaining[0] ?? null);
		await loadRooms();
	}

	async function deleteMsg(id: string) {
		if (!activeRoom) return;
		await authFetch(`/api/workspace/chat/messages?id=${encodeURIComponent(id)}`, { method: "DELETE" });
		if (threadParent?.id === id) closeThread();
		await loadMessages(activeRoom.id);
		if (threadParent && threadParent.id !== id) await loadThread(activeRoom.id, threadParent.id);
	}

	// Reaction chips + picker, shared by the room list and the thread panel.
	// Works in spaces and DMs alike; the title names who reacted.
	const reactionRow = (m: ChatMsg) => (
		<div className="relative mt-1 flex flex-wrap items-center gap-1">
			{(m.reactions ?? []).map((reaction) => (
				<button
					key={reaction.emoji}
					type="button"
					title={reaction.userNames.join(", ")}
					aria-pressed={reaction.mine}
					aria-label={`${reaction.emoji} ${reaction.count}: ${reaction.userNames.join(", ")}`}
					onClick={() => void toggleReaction(m.id, reaction.emoji)}
					className={`rounded-full border px-1.5 py-0.5 text-xs leading-none transition-colors ${reaction.mine ? "border-emerald-500 bg-emerald-50" : "border-neutral-200 bg-white hover:bg-neutral-50"}`}
				>
					{reaction.emoji} {reaction.count}
				</button>
			))}
			<button
				type="button"
				title={t("chat.reaction.add")}
				aria-label={t("chat.reaction.add")}
				aria-expanded={reactionPickerFor === m.id}
				onClick={() => setReactionPickerFor((cur) => (cur === m.id ? null : m.id))}
				className="rounded-full border border-transparent px-1.5 py-0.5 text-xs leading-none text-neutral-400 opacity-0 transition-opacity hover:border-neutral-200 hover:bg-white focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
			>
				🙂+
			</button>
			{reactionPickerFor === m.id && (
				<div className="absolute bottom-full left-0 z-20 mb-1 flex gap-0.5 rounded-full border border-neutral-200 bg-white p-1 shadow-lg" role="menu" aria-label={t("chat.reaction.add")}>
					{REACTION_EMOJIS.map((emoji) => (
						<button key={emoji} type="button" role="menuitem" aria-label={emoji} onClick={() => void toggleReaction(m.id, emoji)} className="rounded-full px-1.5 py-1 text-base leading-none hover:bg-neutral-100">
							{emoji}
						</button>
					))}
				</div>
			)}
		</div>
	);


	const roomContextMenu = (r: ChatRoom) => (event: React.MouseEvent) => {
		event.preventDefault();
		event.stopPropagation();
		openContextMenu({
			x: event.clientX,
			y: event.clientY,
			label: r.name,
			items: [
				{ label: t("contextMenu.open"), icon: <ExternalLink size={15} />, onSelect: () => { selectRoom(r); setMobileMenuOpen(false); } },
				{ label: t("contextMenu.copyName"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(r.name).catch(() => undefined) },
				{ separator: true },
				{ label: "New Space / DM", icon: <Plus size={15} />, onSelect: () => setShowNewRoom(true) },
				...(r.canDelete
					? [{ separator: true } as const, { label: t("chat.deleteSpace"), icon: <Trash2 size={15} />, danger: true, onSelect: () => void deleteRoom(r) }]
					: []),
			],
		});
	};
	// Render only messages that belong to the open room, whatever state
	// a stale fetch may have left behind.
	const visibleMessages = activeRoom ? messages.filter((m) => m.roomId === activeRoom.id) : [];
	const visibleThreadMessages = threadParent && activeRoom
		? threadMessages.filter((m) => m.roomId === activeRoom.id && m.threadId === threadParent.id)
		: [];
	const spaces = rooms.filter((r) => r.kind === "space");
	const dms = rooms.filter((r) => r.kind === "dm");

	return (
		<div className="flex h-dvh flex-col bg-canvas text-fg">
			<AppHeader
				separated
				className="lg:pr-[calc(var(--ep-right-rail-width)+0.5rem)] transition-[padding-right] duration-200 motion-reduce:transition-none"
				leading={(
					<button
						type="button"
						onClick={() => setMobileMenuOpen((v) => !v)}
						aria-label="Toggle channels list"
						aria-expanded={mobileMenuOpen}
						className="whitespace-nowrap rounded-full border border-line px-3 py-1 text-xs font-medium text-fg-body hover:bg-surface-muted md:hidden"
					>
						{mobileMenuOpen ? "Close" : "Spaces"}
					</button>
				)}
				icon={WORKSPACE_APP_ICONS.chat}
				title={t("apps.chat")}
				href="/chat"
				search={<HeaderPaletteSearch />}
			/>

			{/* Reserve exactly the rail width (3rem, or 0 when hidden): pr-11
			    left the Send button partly under the fixed side panel. */}
			<div className="relative flex min-h-0 flex-1 transition-[padding-right] duration-200 motion-reduce:transition-none lg:pr-(--ep-right-rail-width)">
				<aside className={`${mobileMenuOpen ? "fixed inset-x-0 top-16 bottom-0 z-30 flex" : "hidden"} flex-col border-r border-neutral-200 bg-white p-3 md:static md:flex md:w-64 md:shrink-0`}>
					<button
						type="button"
						onClick={() => setShowNewRoom((v) => !v)}
						className="mb-4 flex items-center justify-center gap-2 whitespace-nowrap rounded-full bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
					>
						<Plus size={14} /> New Space / DM
					</button>

					{deleteRoomError && <p className="mb-4 rounded-xl border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] text-red-700" role="alert">{deleteRoomError}</p>}
					{showNewRoom && (
						<form onSubmit={(e) => void createRoom(e)} className="mb-4 space-y-2 rounded-xl border border-neutral-200 bg-neutral-50 p-2.5">
							<Select
								value={newRoomKind}
								onChange={(e) => {
									setNewRoomKind(e.target.value as "space" | "dm");
									setRoomError(null);
								}}
								containerClassName="w-full" className="py-1 text-xs"
							>
								<option value="space">Space (Channel)</option>
								<option value="dm">Direct Message</option>
							</Select>
							{newRoomKind === "dm" ? (
								users.length === 0 ? (
									<p className="text-[11px] text-neutral-500">No other workspace users yet. Add a user in Admin first.</p>
								) : (
									<Select
										required
										value={recipientUserId}
										onChange={(e) => setRecipientUserId(e.target.value)}
										containerClassName="w-full" className="py-1 text-xs"
									>
										<option value="">Select recipient…</option>
										{users.map((u) => (
											<option key={u.id} value={u.id}>
												{u.name} ({u.email})
											</option>
										))}
									</Select>
								)
							) : (
								<input
									required
									value={newRoomName}
									onChange={(e) => setNewRoomName(e.target.value)}
									placeholder="Space name…"
									className="w-full rounded border border-neutral-200 bg-white px-2 py-1 text-xs outline-none"
								/>
							)}
							{roomError && <p className="text-[11px] text-red-600">{roomError}</p>}
							<button
								type="submit"
								disabled={newRoomKind === "dm" && users.length === 0}
								className="w-full whitespace-nowrap rounded bg-emerald-600 py-1 text-xs font-semibold text-white disabled:opacity-50"
							>
								Create
							</button>
						</form>
					)}

					<p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Spaces</p>
					{loadingRooms && rooms.length === 0 && (
						<div className="mb-4 space-y-1.5 px-2.5" aria-busy="true">
							<div className="h-4 w-3/4 animate-pulse rounded bg-neutral-200" />
							<div className="h-4 w-1/2 animate-pulse rounded bg-neutral-200" />
						</div>
					)}
					<div className="mb-4 space-y-0.5">
						{spaces.map((r) => (
							<button
								key={r.id}
								type="button"
								onClick={() => {
									selectRoom(r);
									setMobileMenuOpen(false);
								}}
								onContextMenu={roomContextMenu(r)}
								className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm ${
									activeRoom?.id === r.id ? "bg-emerald-50 font-semibold text-emerald-900" : "text-neutral-700 hover:bg-neutral-100"
								}`}
							>
								<span className="text-neutral-400">#</span>
								<span className="truncate">{r.name}</span>
							</button>
						))}
					</div>

					<p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Direct Messages</p>
					<div className="space-y-0.5">
						{dms.length === 0 ? (
							<p className="px-2.5 py-1 text-xs text-neutral-400">No DMs yet</p>
						) : (
							dms.map((r) => (
								<button
									key={r.id}
									type="button"
									onClick={() => {
									selectRoom(r);
									setMobileMenuOpen(false);
								}}
								onContextMenu={roomContextMenu(r)}
									className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm ${
										activeRoom?.id === r.id ? "bg-emerald-50 font-semibold text-emerald-900" : "text-neutral-700 hover:bg-neutral-100"
									}`}
								>
									<span className="truncate">{r.name}</span>
								</button>
							))
						)}
					</div>
				</aside>

				<main className="flex min-w-0 flex-1 flex-col bg-white">
					<div className="flex h-12 shrink-0 items-center justify-between border-b border-neutral-200 px-5">
						<div>
							<h1 className="text-sm font-semibold text-neutral-900">
								{activeRoom ? `${activeRoom.kind === "space" ? "#" : ""}${activeRoom.name}` : t("chat.selectRoom")}
							</h1>
							{activeRoom?.description && <p className="text-[11px] text-neutral-500">{activeRoom.description}</p>}
						</div>
						{activeRoom?.canDelete && (
							<button
								type="button"
								onClick={() => void deleteRoom(activeRoom)}
								title={t("chat.deleteSpace")}
								aria-label={t("chat.deleteSpace")}
								className="rounded-full p-1.5 text-neutral-400 hover:bg-red-50 hover:text-red-600"
							>
								<Trash2 size={15} />
							</button>
						)}
					</div>

					<div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
						{visibleMessages.length === 0 ? (
							<p className="py-12 text-center text-sm text-neutral-400">
								{activeRoom && messagesRoomId !== activeRoom.id ? t("chat.loadingMessages") : "No messages yet. Say hello!"}
							</p>
						) : (
							visibleMessages.map((m) => (
								<div
									key={m.id}
									className="group flex items-start justify-between gap-3 rounded-xl px-3 py-2 hover:bg-neutral-50"
									onContextMenu={(event) => {
										event.preventDefault();
										event.stopPropagation();
										openContextMenu({
											x: event.clientX,
											y: event.clientY,
											label: m.authorName,
											items: [
												// Spaces reply in a thread; DMs have no threads, so
												// reply there quotes into the draft instead.
												activeRoom?.kind === "space"
													? { label: t("chat.thread.reply"), icon: <Reply size={15} />, onSelect: () => openThread(m) }
													: { label: t("contextMenu.reply"), icon: <Reply size={15} />, onSelect: () => setDraft((cur) => `${m.body.split("\n").map((line) => `> ${line}`).join("\n")}\n${cur}`) },
												...(users.find((u) => u.name === m.authorName)
													? [{ label: t("contextMenu.mentionAuthor"), icon: <AtSign size={15} />, onSelect: () => { const author = users.find((u) => u.name === m.authorName)!; setDraft((cur) => `@[user:${author.id}|${author.name}] ${cur}`); } }]
													: []),
												{ label: t("chat.copyMessage"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(m.body).catch(() => undefined) },
												...(m.attachmentUrl
													? [
															{ separator: true } as const,
															{ label: t("contextMenu.openAttachment"), icon: <ExternalLink size={15} />, onSelect: () => window.open(m.attachmentUrl!, "_blank", "noopener") },
															{ label: t("contextMenu.downloadAttachment"), icon: <Download size={15} />, onSelect: () => { const a = document.createElement("a"); a.href = m.attachmentUrl!; a.download = ""; document.body.appendChild(a); a.click(); a.remove(); } },
															{ label: t("contextMenu.copyAttachmentLink"), icon: <Link2 size={15} />, onSelect: () => void navigator.clipboard?.writeText(new URL(m.attachmentUrl!, window.location.origin).href).catch(() => undefined) },
														]
													: []),
												...(m.canDelete
													? [{ separator: true } as const, { label: t("chat.deleteMessage"), icon: <Trash2 size={15} />, danger: true, onSelect: () => void deleteMsg(m.id) }]
													: []),
											],
										});
									}}
								>
									<div className="min-w-0">
										<div className="flex items-baseline gap-2">
											<span className="text-xs font-semibold text-neutral-900">{m.authorName}</span>
											<span className="text-[10px] text-neutral-400">
												{new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
											</span>
										</div>
										<p className="mt-0.5 whitespace-pre-wrap text-sm text-neutral-800"><ChatRichMessageText text={m.body} /></p>
										{m.attachmentUrl && (
											m.attachmentUrl.startsWith("/api/workspace/media/") || /\.(png|jpe?g|webp|gif|avif|svg)(\?|$)/i.test(m.attachmentUrl) ? (
												<a href={m.attachmentUrl} target="_blank" rel="noreferrer" className="mt-1.5 block max-w-xs overflow-hidden rounded-xl border border-neutral-200">
													{/* eslint-disable-next-line @next/next/no-img-element */}
													<img src={m.attachmentUrl} alt="" className="max-h-60 w-full object-contain bg-neutral-50" />
												</a>
											) : (
												<a
													href={m.attachmentUrl}
													download
													className="mt-1.5 inline-flex items-center gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs font-medium text-neutral-800 hover:bg-neutral-100"
												>
													<File size={14} className="shrink-0 text-blue-600" />
													<span className="max-w-[220px] truncate">
														{(() => {
															try {
																return new URL(m.attachmentUrl, "https://x").searchParams.get("name") || "Attached file";
															} catch {
																return "Attached file";
															}
														})()}
													</span>
													<Download size={13} className="shrink-0 text-neutral-500" />
												</a>
											)
										)}
										{reactionRow(m)}
										{activeRoom?.kind === "space" && (
											<button
												type="button"
												onClick={() => openThread(m)}
												className={`mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium transition-opacity ${(m.replyCount ?? 0) > 0 ? "text-emerald-700 hover:bg-emerald-50" : "text-neutral-400 opacity-0 hover:bg-neutral-100 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"}`}
											>
												<Reply size={12} />
												{(m.replyCount ?? 0) > 0
													? m.replyCount === 1
														? t("chat.thread.repliesOne")
														: t("chat.thread.replies", { count: m.replyCount ?? 0 })
													: t("chat.thread.reply")}
											</button>
										)}
									</div>
									{m.canDelete && (
										<button
											type="button"
											onClick={() => void deleteMsg(m.id)}
											title={t("chat.deleteMessage")}
											aria-label={t("chat.deleteMessage")}
											className="rounded p-0.5 text-neutral-400 opacity-0 transition-opacity hover:text-red-600 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
										>
											<Trash2 size={14} />
										</button>
									)}
								</div>
							))
						)}
					</div>

					<form
						onSubmit={(e) => void sendMessage(e)}
						onPaste={(e) => {
							if (!activeRoom) return;
							const file = imageFileFromClipboard(e.clipboardData);
							if (!file) return;
							e.preventDefault();
							void uploadImageFileToWorkspaceMedia(file, { contextType: "chat", contextId: activeRoom.id, alt: file.name })
								.then((picked) => setPendingAttachmentUrl(picked.url))
								.catch(() => undefined);
						}}
						onDragOver={(e) => {
							if (activeRoom && e.dataTransfer.types.includes("Files")) e.preventDefault();
						}}
						onDrop={(e) => {
							if (!activeRoom) return;
							const file = e.dataTransfer.files?.[0];
							if (!file) return;
							e.preventDefault();
							void uploadAnyChatFile(file);
						}}
						className="flex shrink-0 flex-col gap-2 border-t border-neutral-200 p-3"
					>
						{pendingAttachmentUrl && (
							<div className="flex items-center gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-1.5">
								{pendingAttachmentUrl.startsWith("/api/workspace/media/") ? (
									/* eslint-disable-next-line @next/next/no-img-element */
									<img src={pendingAttachmentUrl} alt="" className="h-12 w-12 rounded-lg object-cover" />
								) : (
									<span className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
										<File size={18} />
									</span>
								)}
								<span className="flex-1 truncate text-xs text-neutral-700">{pendingAttachmentName || "Attachment"}</span>
								<button
									type="button"
									onClick={() => { setPendingAttachmentUrl(null); setPendingAttachmentName(null); }}
									className="rounded-full px-2 py-0.5 text-xs text-neutral-500 hover:bg-neutral-200"
								>
									×
								</button>
							</div>
						)}
						<div className="flex items-start gap-2">
							<label
								title="Attach file (max 25 MB)"
								className={`shrink-0 cursor-pointer rounded-full border border-neutral-300 p-2 text-neutral-600 hover:bg-neutral-100 ${!activeRoom || uploadingFile ? "pointer-events-none opacity-40" : ""}`}
							>
								<Paperclip size={16} />
								<input
									type="file"
									className="hidden"
									disabled={!activeRoom || uploadingFile}
									onChange={(e) => {
										const file = e.target.files?.[0];
										e.target.value = "";
										if (file) void uploadAnyChatFile(file);
									}}
								/>
							</label>
							<button
								type="button"
								disabled={!activeRoom}
								onClick={() => setImagePickerOpen(true)}
								title="Insert image"
								className="shrink-0 rounded-full border border-neutral-300 p-2 text-neutral-600 hover:bg-neutral-100 disabled:opacity-40"
							>
								<ImageIcon size={16} />
							</button>
							<ChatMentionInput
								value={draft}
								onChange={setDraft}
								users={users}
								allowBroadcast={activeRoom?.kind === "space"}
								allowDriveFiles
								placeholder={activeRoom ? t("chat.messageRoom", { room: `${activeRoom.kind === "space" ? "#" : ""}${activeRoom.name}` }) : t("chat.selectRoom")}
								disabled={!activeRoom}
								className="w-full rounded-full border border-neutral-300 px-4 py-2 text-sm outline-none focus:border-emerald-600 disabled:opacity-50"
							/>
							<button
								type="submit"
								disabled={!activeRoom || (!draft.trim() && !pendingAttachmentUrl)}
								className="shrink-0 rounded-full bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
							>
								Send
							</button>
						</div>
					</form>
					<WorkspaceImagePicker
						open={imagePickerOpen}
						onClose={() => setImagePickerOpen(false)}
						contextType="chat"
						contextId={activeRoom?.id}
						onPick={(img) => setPendingAttachmentUrl(img.url)}
					/>
				</main>
				{threadParent && activeRoom?.kind === "space" && (
					<aside className="absolute inset-0 z-30 flex flex-col bg-white sm:static sm:w-80 sm:shrink-0 sm:border-l sm:border-neutral-200" aria-label={t("chat.thread.title")}>
						<div className="flex h-12 shrink-0 items-center justify-between border-b border-neutral-200 px-4">
							<h2 className="text-sm font-semibold text-neutral-900">{t("chat.thread.title")}</h2>
							<button type="button" onClick={closeThread} title={t("chat.thread.close")} aria-label={t("chat.thread.close")} className="rounded-full p-1 text-neutral-500 hover:bg-neutral-100">
								<X size={16} />
							</button>
						</div>
						<div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
							<div className="group rounded-xl bg-neutral-50 px-3 py-2">
								<div className="flex items-baseline gap-2">
									<span className="text-xs font-semibold text-neutral-900">{threadParent.authorName}</span>
									<span className="text-[10px] text-neutral-400">{new Date(threadParent.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
								</div>
								<p className="mt-0.5 whitespace-pre-wrap text-sm text-neutral-800"><ChatRichMessageText text={threadParent.body} /></p>
								{reactionRow(threadParent)}
							</div>
							{visibleThreadMessages.length === 0 ? (
								<p className="py-6 text-center text-sm text-neutral-400">{t("chat.thread.empty")}</p>
							) : (
								visibleThreadMessages.map((m) => (
									<div key={m.id} className="group flex items-start justify-between gap-3 rounded-xl px-3 py-2 hover:bg-neutral-50">
										<div className="min-w-0">
											<div className="flex items-baseline gap-2">
												<span className="text-xs font-semibold text-neutral-900">{m.authorName}</span>
												<span className="text-[10px] text-neutral-400">{new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
											</div>
											<p className="mt-0.5 whitespace-pre-wrap text-sm text-neutral-800"><ChatRichMessageText text={m.body} /></p>
											{m.attachmentUrl && (
												<a href={m.attachmentUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline">
													<File size={13} /> {t("contextMenu.openAttachment")}
												</a>
											)}
											{reactionRow(m)}
										</div>
										{m.canDelete && (
											<button type="button" onClick={() => void deleteMsg(m.id)} title={t("chat.deleteMessage")} aria-label={t("chat.deleteMessage")} className="rounded p-0.5 text-neutral-400 opacity-0 transition-opacity hover:text-red-600 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
												<Trash2 size={14} />
											</button>
										)}
									</div>
								))
							)}
						</div>
						<form onSubmit={(e) => void sendThreadReply(e)} className="flex shrink-0 items-start gap-2 border-t border-neutral-200 p-3">
							<ChatMentionInput
								value={threadDraft}
								onChange={setThreadDraft}
								users={users}
								allowBroadcast
								allowDriveFiles
								placeholder={t("chat.thread.placeholder")}
								className="w-full rounded-full border border-neutral-300 px-4 py-2 text-sm outline-none focus:border-emerald-600"
							/>
							<button type="submit" disabled={!threadDraft.trim()} className="shrink-0 rounded-full bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40">
								{t("chat.thread.send")}
							</button>
						</form>
					</aside>
				)}
			</div>
		</div>
	);
}
