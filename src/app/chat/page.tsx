"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "@/components/icons";
import { AppsMenu } from "@/components/apps-menu";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

type ChatRoom = { id: string; kind: "space" | "dm"; name: string; description: string };
type ChatMsg = { id: string; roomId: string; authorName: string; body: string; attachmentUrl: string | null; canDelete: boolean; createdAt: number };

export default function WorkspaceChatPage() {
	const [rooms, setRooms] = useState<ChatRoom[]>([]);
	const [activeRoom, setActiveRoom] = useState<ChatRoom | null>(null);
	const [messages, setMessages] = useState<ChatMsg[]>([]);
	const [draft, setDraft] = useState("");
	const [newRoomName, setNewRoomName] = useState("");
	const [newRoomKind, setNewRoomKind] = useState<"space" | "dm">("space");
	const [showNewRoom, setShowNewRoom] = useState(false);

	const loadRooms = useCallback(async () => {
		const res = await authFetch("/api/workspace/chat/rooms");
		if (!res.ok) return;
		const data = (await res.json()) as { rooms?: ChatRoom[] };
		const list = data.rooms ?? [];
		setRooms(list);
		setActiveRoom((cur) => cur ?? list[0] ?? null);
	}, []);

	const loadMessages = useCallback(async (roomId: string) => {
		const res = await authFetch(`/api/workspace/chat/messages?roomId=${encodeURIComponent(roomId)}`, { redirectOnUnauthorized: false });
		if (res.ok) {
			const data = (await res.json()) as { messages?: ChatMsg[] };
			setMessages(data.messages ?? []);
		}
	}, []);

	useEffect(() => {
		void loadRooms();
	}, [loadRooms]);

	useEffect(() => {
		if (!activeRoom) return;
		void loadMessages(activeRoom.id);
		const timer = setInterval(() => {
			if (document.visibilityState === "visible") {
				void loadMessages(activeRoom.id);
			}
		}, 4000);
		return () => clearInterval(timer);
	}, [activeRoom, loadMessages]);

	async function sendMessage(e: React.FormEvent) {
		e.preventDefault();
		if (!activeRoom || !draft.trim()) return;
		const res = await authFetch("/api/workspace/chat/messages", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ roomId: activeRoom.id, body: draft.trim() }),
		});
		if (res.ok) {
			setDraft("");
			await loadMessages(activeRoom.id);
		}
	}

	async function createRoom(e: React.FormEvent) {
		e.preventDefault();
		if (!newRoomName.trim()) return;
		const res = await authFetch("/api/workspace/chat/rooms", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ kind: newRoomKind, name: newRoomName.trim() }),
		});
		if (res.ok) {
			const data = (await res.json()) as { room: ChatRoom };
			setNewRoomName("");
			setShowNewRoom(false);
			await loadRooms();
			setActiveRoom(data.room);
		}
	}

	async function deleteMsg(id: string) {
		if (!activeRoom) return;
		await authFetch(`/api/workspace/chat/messages?id=${encodeURIComponent(id)}`, { method: "DELETE" });
		await loadMessages(activeRoom.id);
	}

	const spaces = rooms.filter((r) => r.kind === "space");
	const dms = rooms.filter((r) => r.kind === "dm");

	return (
		<div className="flex h-dvh flex-col bg-[#f8f9fa] text-neutral-900">
			<header className="flex h-14 shrink-0 items-center justify-between border-b border-neutral-200 bg-white px-4">
				<Link href="/launch" className="flex items-center gap-2.5">
					<img src={WORKSPACE_APP_ICONS.chat} alt="" className="h-8 w-8" />
					<span className="text-lg font-medium tracking-tight">Chat</span>
				</Link>
				<AppsMenu user={null} />
			</header>

			<div className="flex min-h-0 flex-1">
				<aside className="flex w-64 shrink-0 flex-col border-r border-neutral-200 bg-white p-3">
					<button
						type="button"
						onClick={() => setShowNewRoom((v) => !v)}
						className="mb-4 flex items-center justify-center gap-2 rounded-full bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
					>
						<Plus size={14} /> New Space / DM
					</button>

					{showNewRoom && (
						<form onSubmit={(e) => void createRoom(e)} className="mb-4 space-y-2 rounded-xl border border-neutral-200 bg-neutral-50 p-2.5">
							<select
								value={newRoomKind}
								onChange={(e) => setNewRoomKind(e.target.value as "space" | "dm")}
								className="w-full rounded border border-neutral-200 bg-white px-2 py-1 text-xs"
							>
								<option value="space">Space (Channel)</option>
								<option value="dm">Direct Message</option>
							</select>
							<input
								required
								value={newRoomName}
								onChange={(e) => setNewRoomName(e.target.value)}
								placeholder="Name…"
								className="w-full rounded border border-neutral-200 bg-white px-2 py-1 text-xs outline-none"
							/>
							<button type="submit" className="w-full rounded bg-emerald-600 py-1 text-xs font-semibold text-white">
								Create
							</button>
						</form>
					)}

					<p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Spaces</p>
					<div className="mb-4 space-y-0.5">
						{spaces.map((r) => (
							<button
								key={r.id}
								type="button"
								onClick={() => setActiveRoom(r)}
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
									onClick={() => setActiveRoom(r)}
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
								{activeRoom ? `${activeRoom.kind === "space" ? "#" : ""}${activeRoom.name}` : "Select a room"}
							</h1>
							{activeRoom?.description && <p className="text-[11px] text-neutral-500">{activeRoom.description}</p>}
						</div>
					</div>

					<div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
						{messages.length === 0 ? (
							<p className="py-12 text-center text-sm text-neutral-400">No messages yet. Say hello!</p>
						) : (
							messages.map((m) => (
								<div key={m.id} className="group flex items-start justify-between gap-3 rounded-xl px-3 py-2 hover:bg-neutral-50">
									<div className="min-w-0">
										<div className="flex items-baseline gap-2">
											<span className="text-xs font-semibold text-neutral-900">{m.authorName}</span>
											<span className="text-[10px] text-neutral-400">
												{new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
											</span>
										</div>
										<p className="mt-0.5 whitespace-pre-wrap text-sm text-neutral-800">{m.body}</p>
										{m.attachmentUrl && (
											<a href={m.attachmentUrl} className="mt-1 inline-block text-xs font-medium text-blue-600 hover:underline">
												Attached file
											</a>
										)}
									</div>
									{m.canDelete && (
										<button
											type="button"
											onClick={() => void deleteMsg(m.id)}
											className="text-neutral-300 opacity-0 hover:text-red-600 group-hover:opacity-100"
										>
											<Trash2 size={14} />
										</button>
									)}
								</div>
							))
						)}
					</div>

					<form onSubmit={(e) => void sendMessage(e)} className="flex shrink-0 gap-2 border-t border-neutral-200 p-3">
						<input
							value={draft}
							onChange={(e) => setDraft(e.target.value)}
							placeholder={activeRoom ? `Message ${activeRoom.kind === "space" ? "#" : ""}${activeRoom.name}…` : "Select a room"}
							disabled={!activeRoom}
							className="min-w-0 flex-1 rounded-full border border-neutral-300 px-4 py-2 text-sm outline-none focus:border-emerald-600"
						/>
						<button
							type="submit"
							disabled={!activeRoom || !draft.trim()}
							className="rounded-full bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
						>
							Send
						</button>
					</form>
				</main>
			</div>
		</div>
	);
}
