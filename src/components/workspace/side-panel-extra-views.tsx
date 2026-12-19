"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ExternalLink, File, Plus, RefreshCw, Star } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Select } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import type { SidePanelItem } from "@/app/api/profile/side-panel/route";

export function DriveMiniView() {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	const [files, setFiles] = useState<Array<{ id: string; name: string; kind: string; starred?: boolean; href?: string }>>([]);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		let active = true;
		void authFetch("/api/workspace/files", { redirectOnUnauthorized: false })
			.then((r) => (r.ok ? r.json() : { files: [] }))
			.then((raw) => {
				const data = raw as { files?: Array<{ id: string; name: string; docKind?: string; starred?: boolean }> };
				if (!active) return;
				const mapped = (data.files ?? []).slice(0, 25).map((f) => ({
					id: f.id,
					name: f.name,
					kind: f.docKind ?? "doc",
					starred: Boolean(f.starred),
					href: f.docKind === "sheet" ? `/sheets/${f.id}` : f.docKind === "slide" ? `/slides/${f.id}` : `/docs/${f.id}`,
				}));
				setFiles(mapped);
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, []);

	if (loading) return <p className="p-4 text-xs text-fg-muted">{cs ? "Načítám soubory…" : "Loading files…"}</p>;
	if (files.length === 0) return <p className="p-4 text-xs text-fg-muted">{cs ? "Žádné nedávné dokumenty." : "No recent documents."}</p>;

	return (
		<div className="divide-y divide-line">
			{files.map((f) => (
				<Link
					key={f.id}
					href={f.href || "/drive"}
					className="flex items-center gap-2.5 px-4 py-2.5 text-xs text-fg hover:bg-surface-subtle"
				>
					<File size={14} className="shrink-0 text-fg-muted" />
					<span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
					{f.starred && <Star size={12} className="shrink-0 text-amber-500" />}
				</Link>
			))}
		</div>
	);
}

export function ChatMiniView() {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	const [rooms, setRooms] = useState<Array<{ id: string; name: string; kind: string }>>([]);
	const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
	const [messages, setMessages] = useState<Array<{ id: string; authorName: string; body: string }>>([]);
	const [draft, setDraft] = useState("");
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		let active = true;
		void authFetch("/api/workspace/chat/rooms", { redirectOnUnauthorized: false })
			.then((r) => (r.ok ? r.json() : { rooms: [] }))
			.then((raw) => {
				const data = raw as { rooms?: Array<{ id: string; name: string; kind: string }> };
				if (!active) return;
				const list = data.rooms ?? [];
				setRooms(list);
				if (list[0]) setActiveRoomId(list[0].id);
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, []);

	const loadMessages = useCallback(async (roomId: string) => {
		const res = await authFetch(`/api/workspace/chat/messages?roomId=${encodeURIComponent(roomId)}`, { redirectOnUnauthorized: false });
		if (res.ok) {
			const data = (await res.json()) as { messages?: Array<{ id: string; authorName: string; body: string }> };
			setMessages((data.messages ?? []).slice(-20));
		}
	}, []);

	useEffect(() => {
		if (activeRoomId) void loadMessages(activeRoomId);
	}, [activeRoomId, loadMessages]);

	const send = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!activeRoomId || !draft.trim()) return;
		const res = await authFetch("/api/workspace/chat/messages", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ roomId: activeRoomId, body: draft.trim() }),
		});
		if (res.ok) {
			setDraft("");
			await loadMessages(activeRoomId);
		}
	};

	if (loading) return <p className="p-4 text-xs text-fg-muted">{cs ? "Načítám chat…" : "Loading chat…"}</p>;
	if (rooms.length === 0) return <p className="p-4 text-xs text-fg-muted">{cs ? "Zatím žádné místnosti." : "No chat rooms yet."}</p>;

	return (
		<div className="flex h-full flex-col">
			<div className="flex gap-1 overflow-x-auto border-b border-line p-2">
				{rooms.map((r) => (
					<button
						key={r.id}
						type="button"
						onClick={() => setActiveRoomId(r.id)}
						className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium ${
							activeRoomId === r.id ? "bg-emerald-600 text-white" : "bg-surface-subtle text-fg-muted hover:text-fg"
						}`}
					>
						{r.kind === "space" ? "#" : ""}
						{r.name}
					</button>
				))}
			</div>
			<div className="flex-1 space-y-2 overflow-y-auto p-3">
				{messages.map((m) => (
					<div key={m.id} className="rounded-xl bg-surface-subtle p-2 text-xs">
						<p className="font-semibold text-fg">{m.authorName}</p>
						<p className="mt-0.5 whitespace-pre-wrap text-fg-body">{m.body}</p>
					</div>
				))}
			</div>
			<form onSubmit={(e) => void send(e)} className="flex gap-1.5 border-t border-line p-2">
				<input
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
					placeholder={cs ? "Napsat zprávu…" : "Write a message…"}
					className="min-w-0 flex-1 rounded-full border border-line bg-surface px-3 py-1.5 text-xs text-fg outline-none focus:border-emerald-600"
				/>
				<button type="submit" disabled={!draft.trim()} className="rounded-full bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40">
					{cs ? "Odeslat" : "Send"}
				</button>
			</form>
		</div>
	);
}

export function MailMiniView() {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	const [items, setItems] = useState<Array<{ id: string; subject: string; from: string; unread?: boolean }>>([]);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		let active = true;
		void authFetch("/api/messages?folder=inbox&limit=15", { redirectOnUnauthorized: false })
			.then((r) => (r.ok ? r.json() : { messages: [] }))
			.then((raw) => {
				const data = raw as { messages?: Array<{ id: string; subject?: string; fromName?: string; fromAddress?: string; isRead?: boolean }> };
				if (!active) return;
				setItems(
					(data.messages ?? []).slice(0, 15).map((m) => ({
						id: m.id,
						subject: m.subject || (cs ? "(bez předmětu)" : "(no subject)"),
						from: m.fromName || m.fromAddress || "",
						unread: m.isRead === false,
					})),
				);
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, [cs]);

	if (loading) return <p className="p-4 text-xs text-fg-muted">{cs ? "Načítám poštu…" : "Loading mail…"}</p>;
	if (items.length === 0) return <p className="p-4 text-xs text-fg-muted">{cs ? "Doručená pošta je prázdná." : "Inbox is empty."}</p>;

	return (
		<div className="divide-y divide-line">
			{items.map((m) => (
				<Link
					key={m.id}
					href={`/inbox?message=${encodeURIComponent(m.id)}`}
					className="block px-4 py-2.5 hover:bg-surface-subtle"
				>
					<p className={`truncate text-xs ${m.unread ? "font-bold text-fg" : "font-medium text-fg-body"}`}>
						{m.subject}
					</p>
					<p className="truncate text-[11px] text-fg-muted">{m.from}</p>
				</Link>
			))}
		</div>
	);
}

export function CustomLinkIframeView({
	item,
}: {
	item: Extract<SidePanelItem, { kind: "custom-link" }>;
}) {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	const [nonce, setNonce] = useState(0);

	return (
		<div className="flex h-full flex-col">
			<div className="flex items-center justify-between gap-2 border-b border-line bg-surface-subtle px-3 py-1.5 text-[11px]">
				<span className="truncate text-fg-muted">{item.url}</span>
				<div className="flex shrink-0 items-center gap-1">
					<button
						type="button"
						onClick={() => setNonce((n) => n + 1)}
						title={cs ? "Obnovit" : "Reload"}
						className="rounded-md p-1 text-fg-muted hover:bg-surface hover:text-fg"
					>
						<RefreshCw size={12} />
					</button>
					<a
						href={item.url}
						target="_blank"
						rel="noreferrer"
						className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 font-medium text-fg hover:bg-surface-muted"
					>
						<ExternalLink size={11} />
						{cs ? "Otevřít" : "Open"}
					</a>
				</div>
			</div>
			<iframe
				key={`${item.id}-${nonce}`}
				src={item.url}
				title={item.label}
				sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
				referrerPolicy="no-referrer"
				className="min-h-0 w-full flex-1 border-0 bg-white"
			/>
			<p className="border-t border-line bg-surface-subtle px-3 py-1.5 text-[10px] text-fg-muted">
				{cs
					? "Pokud web blokuje vložení do panelu, použijte tlačítko „Otevřít“ výše."
					: "If this site blocks embedding, click Open above."}
			</p>
		</div>
	);
}

export function AddCustomLinkForm({
	onAdd,
}: {
	onAdd: (item: Extract<SidePanelItem, { kind: "custom-link" }>) => void;
}) {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	const [label, setLabel] = useState("");
	const [url, setUrl] = useState("");
	const [emoji, setEmoji] = useState("🔗");
	const [openMode, setOpenMode] = useState<"new-tab" | "iframe">("new-tab");

	const submit = (e: React.FormEvent) => {
		e.preventDefault();
		const cleanLabel = label.trim();
		const rawUrl = url.trim();
		if (!cleanLabel || !rawUrl) return;
		const normalizedUrl = /^(https?:\/\/|\/)/i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
		onAdd({
			kind: "custom-link",
			id: `clink-${Date.now()}`,
			label: cleanLabel,
			url: normalizedUrl,
			iconType: emoji.trim() ? "emoji" : "favicon",
			iconValue: emoji.trim() || "🔗",
			openMode,
		});
		setLabel("");
		setUrl("");
	};

	return (
		<form onSubmit={submit} className="space-y-2 border-t border-line pt-3">
			<p className="text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
				{cs ? "Přidat vlastní odkaz" : "Add custom link"}
			</p>
			<div className="flex gap-1.5">
				<input
					value={emoji}
					onChange={(e) => setEmoji(e.target.value.slice(0, 4))}
					className="w-10 rounded-lg border border-line bg-surface-subtle px-1.5 py-1 text-center text-xs"
					title="Emoji"
				/>
				<input
					value={label}
					onChange={(e) => setLabel(e.target.value)}
					placeholder={cs ? "Název (např. Jira)" : "Label"}
					className="min-w-0 flex-1 rounded-lg border border-line bg-surface-subtle px-2 py-1 text-xs text-fg outline-none focus:border-accent"
				/>
			</div>
			<input
				value={url}
				onChange={(e) => setUrl(e.target.value)}
				placeholder="https://… nebo /cesta"
				className="w-full rounded-lg border border-line bg-surface-subtle px-2 py-1 text-xs text-fg outline-none focus:border-accent"
			/>
			<div className="flex items-center justify-between gap-2">
				<Select
					value={openMode}
					onChange={(e) => setOpenMode(e.target.value as "new-tab" | "iframe")}
					containerClassName="bg-surface-subtle"
					className="py-1 text-[11px]"
				>
					<option value="new-tab">{cs ? "Nová záložka" : "New tab"}</option>
					<option value="iframe">{cs ? "V panelu (iframe)" : "In panel (iframe)"}</option>
				</Select>
				<button
					type="submit"
					disabled={!label.trim() || !url.trim()}
					className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40"
				>
					<Plus size={12} />
					{cs ? "Přidat" : "Add"}
				</button>
			</div>
		</form>
	);
}
