"use client";

import Link from "next/link";
import { useState } from "react";
import toast from "react-hot-toast";
import { CalendarPlus2, CheckSquare2, Download, Printer } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { useVisibleApps } from "@mailflare/plugin-sdk/host/plugins/use-visible-apps";
import { downloadMessageSource, fetchMessageSource } from "./message-source-utils";

export type ThreadQuickActionsProps = {
	messageId: string;
	/** Subject as shown in the reader; used as the task / event title. */
	subject: string;
	/** Reader path of this message, stored on the task so it links back here. */
	sourceUrl: string;
	/** Sender as shown in the reader, for the task notes / event description. */
	fromLabel: string;
	/** Recipients as shown in the reader, for the printed header. */
	toLabel: string;
	/** Date as shown in the reader, for the printed header. */
	dateLabel: string;
	/** Plain-text body for printing; the HTML body is never injected into the print window. */
	bodyText: string;
};

type PendingAction = "task" | "event" | "eml" | null;

const chipClassName =
	"inline-flex min-h-8 items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 py-1 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800";

/**
 * Captured-mail actions under the thread subject: turn the message into a
 * task or a calendar event, download the original .eml, or print it.
 * The task/event chips only appear when that module is enabled for the
 * account; until the answer is known they stay hidden, like the right rail.
 */
export function ThreadQuickActions({ messageId, subject, sourceUrl, fromLabel, toLabel, dateLabel, bodyText }: ThreadQuickActionsProps) {
	const { t } = useLanguage();
	const visibleApps = useVisibleApps();
	const [pending, setPending] = useState<PendingAction>(null);
	const appIds = visibleApps ? new Set(visibleApps.map((app) => app.id)) : null;
	const title = subject.trim() || t("list.noSubject");

	function showCreatedToast(message: string, href: string, linkLabel: string) {
		toast((toastItem) => (
			<span className="flex items-center gap-3 text-sm">
				{message}
				<Link
					href={href}
					onClick={() => toast.dismiss(toastItem.id)}
					className="shrink-0 font-medium text-blue-600 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 dark:text-blue-400"
				>
					{linkLabel}
				</Link>
			</span>
		));
	}

	async function createTask() {
		setPending("task");
		try {
			const response = await authFetch("/api/workspace/tasks", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					title: title.slice(0, 300),
					notes: fromLabel,
					sourceUrl: sourceUrl.slice(0, 500),
				}),
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			showCreatedToast(t("thread.taskCreated"), "/tasks", t("thread.openTasks"));
		} catch {
			toast.error(t("thread.taskCreateFailed"));
		} finally {
			setPending(null);
		}
	}

	async function createEvent() {
		setPending("event");
		try {
			// Next full hour, half an hour long: a placeholder the user can move
			// in the calendar, instead of an event already in the past.
			const startsAt = new Date();
			startsAt.setMinutes(0, 0, 0);
			startsAt.setHours(startsAt.getHours() + 1);
			const endsAt = new Date(startsAt.getTime() + 30 * 60_000);
			const description = [fromLabel, new URL(sourceUrl, window.location.origin).href].filter(Boolean).join("\n");
			const response = await authFetch("/api/calendar/events", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					title: title.slice(0, 300),
					startsAt: startsAt.toISOString(),
					endsAt: endsAt.toISOString(),
					description,
				}),
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			showCreatedToast(t("thread.eventCreated"), "/calendar", t("thread.openCalendar"));
		} catch {
			toast.error(t("thread.eventCreateFailed"));
		} finally {
			setPending(null);
		}
	}

	async function downloadEml() {
		setPending("eml");
		try {
			const source = await fetchMessageSource(messageId, new AbortController().signal);
			downloadMessageSource(source, messageId);
		} catch {
			// The original is not retained for every message (the route 404s);
			// say so instead of downloading an error page as .eml.
			toast.error(t("thread.emlDownloadFailed"));
		} finally {
			setPending(null);
		}
	}

	function printMessage() {
		const printWindow = window.open("", "_blank", "width=800,height=900");
		if (!printWindow) {
			toast.error(t("thread.printBlocked"));
			return;
		}
		// Build the print document with textContent only: the message body is
		// untrusted, and the printout is always light, whatever the app theme.
		const doc = printWindow.document;
		doc.title = title;
		const style = doc.createElement("style");
		style.textContent = [
			"body{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#111;background:#fff;margin:40px;line-height:1.5}",
			"h1{font-size:20px;margin:0 0 16px}",
			".meta{font-size:13px;color:#444;border-bottom:1px solid #ddd;padding-bottom:12px;margin-bottom:16px}",
			".meta div{margin:2px 0}",
			"pre{white-space:pre-wrap;word-break:break-word;font:inherit;font-size:14px;margin:0}",
			"@media print{body{margin:0}}",
		].join("\n");
		doc.head.appendChild(style);
		const heading = doc.createElement("h1");
		heading.textContent = title;
		doc.body.appendChild(heading);
		const meta = doc.createElement("div");
		meta.className = "meta";
		for (const line of [fromLabel, toLabel, dateLabel]) {
			if (!line) continue;
			const row = doc.createElement("div");
			row.textContent = line;
			meta.appendChild(row);
		}
		doc.body.appendChild(meta);
		const body = doc.createElement("pre");
		body.textContent = bodyText;
		doc.body.appendChild(body);
		printWindow.focus();
		printWindow.print();
	}

	return (
		<div className="flex flex-wrap items-center gap-2 px-4 pb-3 sm:pl-[var(--reader-indent,30px)] sm:pr-6">
			{appIds?.has("app-tasks") && (
				<button type="button" className={chipClassName} title={t("thread.addToTasksTitle")} disabled={pending !== null} onClick={() => void createTask()}>
					<CheckSquare2 aria-hidden="true" className="h-3.5 w-3.5" />
					{t("thread.addToTasks")}
				</button>
			)}
			{appIds?.has("app-calendar") && (
				<button type="button" className={chipClassName} title={t("thread.addToCalendarTitle")} disabled={pending !== null} onClick={() => void createEvent()}>
					<CalendarPlus2 aria-hidden="true" className="h-3.5 w-3.5" />
					{t("thread.addToCalendar")}
				</button>
			)}
			<button type="button" className={chipClassName} title={t("thread.downloadEmlTitle")} aria-label={t("thread.downloadEml")} disabled={pending !== null} onClick={() => void downloadEml()}>
				<Download aria-hidden="true" className="h-3.5 w-3.5" />
				{t("thread.downloadEml")}
			</button>
			<button type="button" className={chipClassName} title={t("thread.printTitle")} aria-label={t("thread.print")} onClick={printMessage}>
				<Printer aria-hidden="true" className="h-3.5 w-3.5" />
				{t("thread.print")}
			</button>
		</div>
	);
}
