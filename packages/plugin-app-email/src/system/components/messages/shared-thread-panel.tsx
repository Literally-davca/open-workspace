"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { tx } from "@mailflare/plugin-sdk/host/components/mail-i18n-fallback";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";

type Member = { id: string; name: string; email: string };
type Presence = { userId: string; activity: string; name: string | null; email: string | null };
type State = {
	isShared: boolean;
	members: Member[];
	assignment: { assigneeUserId: string | null; status: string } | null;
	presence: Presence[];
};

/**
 * Shared-inbox collaboration bar: who owns this thread, its status, and a
 * collision warning when a teammate is viewing/replying at the same time.
 * Renders nothing for personal mailboxes. Internal notes stay in
 * ConversationNotes below it.
 */
export function SharedThreadPanel({ threadId, className }: { threadId: string; className?: string }) {
	const { t } = useLanguage();
	const [state, setState] = useState<State | null>(null);

	const load = useCallback(async () => {
		const response = await authFetch(`/api/mail/shared-status?threadId=${encodeURIComponent(threadId)}`);
		if (!response.ok) return;
		setState((await response.json()) as State);
	}, [threadId]);

	useEffect(() => {
		void load();
		// Presence heartbeat + refresh so collision warnings stay current.
		const heartbeat = async () => {
			const response = await authFetch("/api/mail/shared-status", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ threadId, activity: "viewing" }),
			}).catch(() => null);
			if (response?.ok) {
				const data = (await response.json()) as { presence: Presence[] };
				setState((current) => (current ? { ...current, presence: data.presence } : current));
			}
		};
		void heartbeat();
		const timer = window.setInterval(() => void heartbeat(), 30_000);
		return () => window.clearInterval(timer);
	}, [load, threadId]);

	if (!state?.isShared) return null;

	async function update(assigneeUserId: string | null, status: string) {
		const response = await authFetch("/api/mail/shared-status", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ threadId, assigneeUserId, status }),
		});
		if (response.ok) void load();
	}

	const status = state.assignment?.status ?? "open";
	const assignee = state.assignment?.assigneeUserId ?? "";
	return (
		<div className={className}>
			<div className="flex flex-wrap items-center gap-3 rounded-xl border border-blue-100 bg-blue-50/60 px-3 py-2 text-sm">
				<span className="font-medium">{tx(t, "mail.shared.title", "Shared inbox")}</span>
				<label className="flex items-center gap-1.5">
					{tx(t, "mail.shared.assignee", "Assigned to")}
					<select
						value={assignee}
						onChange={(event) => void update(event.target.value || null, status)}
						className="h-8 rounded-lg border border-neutral-300 bg-white px-1"
					>
						<option value="">{tx(t, "mail.shared.unassigned", "Unassigned")}</option>
						{state.members.map((member) => (
							<option key={member.id} value={member.id}>{member.name || member.email}</option>
						))}
					</select>
				</label>
				<label className="flex items-center gap-1.5">
					{tx(t, "mail.shared.status", "Status")}
					<select
						value={status}
						onChange={(event) => void update(assignee || null, event.target.value)}
						className="h-8 rounded-lg border border-neutral-300 bg-white px-1"
					>
						<option value="open">{tx(t, "mail.shared.statusOpen", "Open")}</option>
						<option value="pending">{tx(t, "mail.shared.statusPending", "Pending")}</option>
						<option value="resolved">{tx(t, "mail.shared.statusResolved", "Resolved")}</option>
					</select>
				</label>
				{state.presence.length > 0 && (
					<span role="status" className="text-amber-700">
						{tx(t, "mail.shared.collision", "{names} is also in this thread — check before replying.", {
							names: state.presence.map((person) => person.name || person.email || "").filter(Boolean).join(", "),
						})}
					</span>
				)}
			</div>
		</div>
	);
}

/** Start a 1:1 Meet call with the sender; they get the invite by mail. */
export function MeetCallButton({ email, name }: { email: string; name?: string }) {
	const { t } = useLanguage();
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	if (!email.includes("@")) return null;
	async function start() {
		setBusy(true);
		setFailed(false);
		try {
			const response = await authFetch("/api/workspace/meet/rooms", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					title: tx(t, "mail.meet.title", "Call with {name}", { name: name || email }),
					attendees: [email],
					allowGuests: true,
					lobbyEnabled: false,
					sendInvites: true,
				}),
			});
			const data = (await response.json()) as { room?: { code: string } };
			if (!response.ok || !data.room?.code) throw new Error("meet failed");
			window.open(`/meet/${data.room.code}`, "_blank", "noopener");
		} catch {
			setFailed(true);
		} finally {
			setBusy(false);
		}
	}
	return (
		<span className="inline-flex items-center gap-2">
			<button
				type="button"
				disabled={busy}
				onClick={() => void start()}
				className="rounded-full border border-neutral-300 px-3 py-1 text-xs font-medium hover:bg-neutral-50 disabled:opacity-50"
			>
				{tx(t, "mail.meet.start", "Video call")}
			</button>
			{failed && (
				<span role="alert" className="text-xs text-red-600">
					{tx(t, "mail.meet.failed", "Could not start the call.")}
				</span>
			)}
		</span>
	);
}
