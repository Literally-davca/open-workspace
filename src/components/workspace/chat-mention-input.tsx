"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { File, Folder, Users } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { FileMentionText, type ResolvedFileMention } from "@/components/workspace/file-mentions";
import { authFetch } from "@/lib/auth/client";

export type ChatMentionUser = {
	id: string;
	name: string;
	email?: string;
};

/**
 * Renders chat message body with highlighted `@User` / `@all` / `@here` chips
 * AND existing `@[file:<id>]` Drive file mention chips.
 */
export function ChatRichMessageText({ text }: { text: string }) {
	// Split on @[user:id|Name], @all, @here
	const parts = text.split(/(@\[user:[^|\]]+\|[^\]]+\]|@(?:all|here)\b)/gi);
	return (
		<>
			{parts.map((part, idx) => {
				if (!part) return null;
				const userMatch = part.match(/^@\[user:([^|\]]+)\|([^\]]+)\]$/);
				if (userMatch) {
					return (
						<span
							key={idx}
							className="mx-0.5 inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300"
						>
							@{userMatch[2]}
						</span>
					);
				}
				if (/^@(?:all|here)$/i.test(part)) {
					return (
						<span
							key={idx}
							className="mx-0.5 inline-flex items-center rounded-full bg-amber-500/20 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:text-amber-300"
						>
							{part}
						</span>
					);
				}
				return (
					<Fragment key={idx}>
						<FileMentionText text={part} />
					</Fragment>
				);
			})}
		</>
	);
}

/**
 * Unified `@` input for OpenChat & OpenMeet:
 * Typing `@...` opens a 2-section picker:
 *   1. Users (room/workspace users + optional @all / @here)
 *   2. OW Drive files (when `allowDriveFiles` is true)
 */
export function ChatMentionInput({
	value,
	onChange,
	users,
	allowBroadcast = false,
	allowDriveFiles = true,
	placeholder,
	disabled = false,
	className = "",
}: {
	value: string;
	onChange: (next: string) => void;
	users: ChatMentionUser[];
	allowBroadcast?: boolean;
	allowDriveFiles?: boolean;
	placeholder?: string;
	disabled?: boolean;
	className?: string;
}) {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [mentionQuery, setMentionQuery] = useState<{ start: number; end: number; query: string } | null>(null);
	const [files, setFiles] = useState<ResolvedFileMention[]>([]);

	useEffect(() => {
		if (!mentionQuery || !allowDriveFiles) {
			setFiles([]);
			return;
		}
		let active = true;
		const timer = setTimeout(async () => {
			try {
				const res = await authFetch(`/api/workspace/file-mentions?q=${encodeURIComponent(mentionQuery.query)}`, {
					redirectOnUnauthorized: false,
				});
				if (res.ok && active) {
					const data = (await res.json()) as { files?: ResolvedFileMention[] };
					setFiles((data.files ?? []).slice(0, 6));
				}
			} catch {
				// ignore
			}
		}, 120);
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [mentionQuery, allowDriveFiles]);

	const detectAt = (text: string, caret: number) => {
		const before = text.slice(0, caret);
		const match = before.match(/(?:^|\s)@([^\s@]{0,40})$/);
		if (!match) {
			setMentionQuery(null);
			return;
		}
		const query = match[1] ?? "";
		const start = caret - query.length - 1;
		setMentionQuery({ start, end: caret, query });
	};

	const insertToken = (token: string) => {
		if (!mentionQuery) return;
		const next = `${value.slice(0, mentionQuery.start)}${token} ${value.slice(mentionQuery.end)}`;
		onChange(next);
		setMentionQuery(null);
		requestAnimationFrame(() => inputRef.current?.focus());
	};

	const q = mentionQuery?.query.toLowerCase() ?? "";
	const broadcastOptions: ChatMentionUser[] = allowBroadcast
		? [
				{ id: "__all__", name: "all", email: cs ? "Upozornit všechny v místnosti" : "Notify everyone in room" },
				{ id: "__here__", name: "here", email: cs ? "Upozornit aktivní členy" : "Notify active members" },
			]
		: [];
	const matchedUsers = [...broadcastOptions, ...users]
		.filter((u) => !q || u.name.toLowerCase().includes(q) || (u.email ?? "").toLowerCase().includes(q))
		.slice(0, 8);

	const showPicker = Boolean(mentionQuery && (matchedUsers.length > 0 || files.length > 0));

	return (
		<div className="relative min-w-0 flex-1">
			{showPicker && (
				<div className="absolute right-0 bottom-full left-0 z-40 mb-2 max-h-64 overflow-y-auto rounded-2xl border border-line bg-surface p-1.5 shadow-2xl">
					{matchedUsers.length > 0 && (
						<div className="mb-1">
							<p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
								{cs ? "Uživatelé" : "People"}
							</p>
							{matchedUsers.map((u) => (
								<button
									key={u.id}
									type="button"
									onMouseDown={(e) => {
										e.preventDefault();
										if (u.id === "__all__") insertToken("@all");
										else if (u.id === "__here__") insertToken("@here");
										else insertToken(`@[user:${u.id}|${u.name}]`);
									}}
									className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-fg hover:bg-surface-muted"
								>
									<Users size={13} className="shrink-0 text-emerald-600" />
									<span className="font-medium">@{u.name}</span>
									{u.email && <span className="truncate text-[11px] text-fg-muted">{u.email}</span>}
								</button>
							))}
						</div>
					)}

					{allowDriveFiles && files.length > 0 && (
						<div>
							<p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
								{cs ? "Soubory z OW Drive" : "OW Drive files"}
							</p>
							{files.map((f) => (
								<button
									key={f.id}
									type="button"
									onMouseDown={(e) => {
										e.preventDefault();
										insertToken(`@[file:${f.id}]`);
									}}
									className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-fg hover:bg-surface-muted"
								>
									{f.kind === "folder" ? (
										<Folder size={13} className="shrink-0 text-blue-600" />
									) : (
										<File size={13} className="shrink-0 text-blue-600" />
									)}
									<span className="truncate font-medium">{f.name}</span>
								</button>
							))}
						</div>
					)}
				</div>
			)}

			<input
				ref={inputRef}
				type="text"
				value={value}
				disabled={disabled}
				placeholder={placeholder}
				onChange={(e) => {
					onChange(e.target.value);
					detectAt(e.target.value, e.target.selectionStart ?? e.target.value.length);
				}}
				onKeyDown={(e) => {
					if (e.key === "Escape" && mentionQuery) {
						e.preventDefault();
						setMentionQuery(null);
					}
				}}
				className={className}
			/>
		</div>
	);
}
