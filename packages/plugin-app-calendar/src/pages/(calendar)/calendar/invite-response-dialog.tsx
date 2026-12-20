"use client";

import { useState } from "react";
import toast from "react-hot-toast";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@mailflare/plugin-sdk/host/components/ui/dialog";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { useVisibleApps } from "@mailflare/plugin-sdk/host/plugins/use-visible-apps";
import { formatEventRange } from "./utils";
import type { CalendarEvent } from "./types";

type Answer = "accepted" | "tentative" | "declined";

export function InviteResponseDialog({ event, onClose, onAnswered }: { event: CalendarEvent | null; onClose: () => void; onAnswered: () => void }) {
	const { t } = useLanguage();
	const [pending, setPending] = useState<Answer | null>(null);
	// The message link is only offered once Mail is known to be on: with the
	// Email app off (or not known yet) /inbox would be a dead link, and the
	// invitation is answered right here instead.
	const visibleApps = useVisibleApps();
	const mailOn = visibleApps?.some((app) => app.id === "app-email") ?? false;

	// A workspace invitation (`internal:<organizerEventId>`) is answered in the
	// calendar itself; a mailed one through its message.
	const internal = event?.inviteMessageId?.startsWith("internal:") ?? false;

	async function respond(answer: Answer) {
		if (!event?.inviteMessageId) return;
		setPending(answer);
		try {
			const seriesId = event.id.includes("@") ? event.id.slice(0, event.id.lastIndexOf("@")) : event.id;
			const url = internal ? `/api/calendar/events/${seriesId}/rsvp` : `/api/messages/${event.inviteMessageId}/invite`;
			const response = await authFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ response: answer }) });
			const data = await response.json().catch(() => ({})) as { error?: string };
			if (!response.ok) throw new Error(data.error ?? t("invite.failed"));
			toast.success(answer === "declined" ? t("invite.declined") : t("invite.added"));
			onAnswered();
			onClose();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : t("invite.failed"));
		} finally {
			setPending(null);
		}
	}

	return (
		<Dialog open={event !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
			<DialogContent className="max-h-[calc(100vh-4rem)] w-[min(480px,calc(100vw-32px))] overflow-y-auto">
				{event && (
					<>
						<DialogHeader>
							<DialogTitle className="break-words">{event.title}</DialogTitle>
							<DialogDescription>{t("invite.pending")}</DialogDescription>
						</DialogHeader>
						<div className="space-y-1 text-sm text-neutral-700">
							<p>{formatEventRange(event)}</p>
						{event.inviteSender && <p className="break-words text-neutral-600">{t("calendar.invitedBy", { name: event.inviteSender })}</p>}
							{event.location && <p className="break-words text-neutral-600">{event.location}</p>}
							{event.description && <p className="whitespace-pre-wrap break-words text-neutral-600">{event.description}</p>}
						</div>
						<div className="flex flex-wrap items-center gap-2">
							<Button disabled={pending !== null} onClick={() => void respond("accepted")}>{t("invite.accept")}</Button>
							<Button disabled={pending !== null} onClick={() => void respond("tentative")} variant="outline">{t("invite.maybe")}</Button>
							<Button disabled={pending !== null} onClick={() => void respond("declined")} variant="outline">{t("invite.decline")}</Button>
							{!internal && mailOn && <a href={`/inbox/${event.inviteMessageId}`} className="text-sm font-medium text-blue-700 hover:underline">{t("invite.openMessage")}</a>}
						</div>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}
