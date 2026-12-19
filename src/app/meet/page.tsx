"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import {
	Activity,
	Calendar04 as Calendar,
	Check,
	Copy,
	ExternalLink,
	Link2,
	Pencil,
	Plus,
	ShieldCheck,
	Trash2,
	Users,
	Video,
	X,
} from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { confirmDestructive } from "@/components/ui/confirm-dialog";
import { openContextMenu } from "@/components/context-menu";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

type MeetRoomSummary = {
	code: string;
	title: string;
	allowGuests: boolean;
	lobbyEnabled: boolean;
	scheduledStart: number | null;
	scheduledEnd: number | null;
	calendarEventId: string | null;
	updatedAt: number;
};

type DiagnosticsResult = {
	ok: boolean;
	moduleEnabled: boolean;
	configured: boolean;
	browserUrl: string | null;
	internalUrl: string | null;
	internalReachable: boolean;
	internalStatus: number | null;
	internalError: string | null;
	latencyMs: number | null;
	requiredPorts: Array<{ port: string; purpose: string }>;
	hints: string[];
};

function generateRoomCode(): string {
	const part = () => Math.random().toString(36).slice(2, 6);
	return `${part()}-${part()}-${part()}`;
}

function defaultStartLocal(): string {
	const d = new Date(Date.now() + 30 * 60_000);
	d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function MeetLobbyPage() {
	const router = useRouter();
	const { t, locale } = useLanguage();
	const [code, setCode] = useState("");
	const [rooms, setRooms] = useState<MeetRoomSummary[]>([]);
	const [capabilities, setCapabilities] = useState<{ calendarEnabled: boolean; mailEnabled: boolean }>({
		calendarEnabled: true,
		mailEnabled: true,
	});
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const [creatingInstant, setCreatingInstant] = useState(false);

	// Schedule modal state
	const [showSchedule, setShowSchedule] = useState(false);
	const [schedTitle, setSchedTitle] = useState("");
	const [schedStart, setSchedStart] = useState(defaultStartLocal);
	const [schedDurationMin, setSchedDurationMin] = useState(45);
	const [schedAttendees, setSchedAttendees] = useState("");
	const [schedDescription, setSchedDescription] = useState("");
	const [schedAllowGuests, setSchedAllowGuests] = useState(true);
	const [schedLobby, setSchedLobby] = useState(false);
	const [schedAddCalendar, setSchedAddCalendar] = useState(true);
	const [schedSendMail, setSchedSendMail] = useState(true);
	const [schedSaving, setSchedSaving] = useState(false);
	const [schedResult, setSchedResult] = useState<string | null>(null);
	const [schedError, setSchedError] = useState<string | null>(null);

	// Rename inline state
	const [renamingCode, setRenamingCode] = useState<string | null>(null);
	const [renameDraft, setRenameDraft] = useState("");

	// Diagnostics state
	const [diagLoading, setDiagLoading] = useState(false);
	const [diag, setDiag] = useState<DiagnosticsResult | null>(null);

	const loadRooms = useCallback(async () => {
		try {
			const res = await authFetch("/api/workspace/meet/rooms", { redirectOnUnauthorized: false });
			if (!res.ok) return;
			const json = (await res.json()) as {
				rooms?: MeetRoomSummary[];
				capabilities?: { calendarEnabled: boolean; mailEnabled: boolean };
			};
			if (json.rooms) setRooms(json.rooms);
			if (json.capabilities) setCapabilities(json.capabilities);
		} catch {
			// Ignore for unauthenticated visitors
		}
	}, []);

	useEffect(() => {
		void loadRooms();
	}, [loadRooms]);

	async function startInstant() {
		setCreatingInstant(true);
		try {
			const res = await authFetch("/api/workspace/meet/rooms", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ allowGuests: true, lobbyEnabled: false }),
				redirectOnUnauthorized: false,
			});
			if (res.ok) {
				const json = (await res.json()) as { room?: { code: string } };
				if (json.room?.code) {
					router.push(`/meet/${json.room.code}`);
					return;
				}
			}
		} catch {
			// Fall back to ad-hoc room code
		} finally {
			setCreatingInstant(false);
		}
		router.push(`/meet/${generateRoomCode()}`);
	}

	function joinRoom(e: React.FormEvent) {
		e.preventDefault();
		const cleaned = code
			.trim()
			.replace(/^https?:\/\/[^/]+\/meet\//i, "")
			.toLowerCase()
			.replace(/[^a-z0-9-_]/g, "");
		if (cleaned.length >= 3) router.push(`/meet/${cleaned}`);
	}

	function copyText(key: string, text: string) {
		void navigator.clipboard?.writeText(text).then(() => {
			setCopiedKey(key);
			setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
		}).catch(() => undefined);
	}

	async function submitSchedule(e: React.FormEvent) {
		e.preventDefault();
		if (!schedTitle.trim()) return;
		setSchedSaving(true);
		setSchedError(null);
		setSchedResult(null);
		try {
			const start = new Date(schedStart);
			const end = new Date(start.getTime() + Math.max(10, schedDurationMin) * 60_000);
			const attendees = schedAttendees
				.split(/[,\s;]+/)
				.map((s) => s.trim())
				.filter((s) => s.includes("@"));
			const res = await authFetch("/api/workspace/meet/rooms", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					title: schedTitle.trim(),
					scheduledStart: start.toISOString(),
					scheduledEnd: end.toISOString(),
					description: schedDescription.trim() || undefined,
					attendees,
					allowGuests: schedAllowGuests,
					lobbyEnabled: schedLobby,
					addToCalendar: schedAddCalendar && capabilities.calendarEnabled,
					sendInvites: schedSendMail && capabilities.mailEnabled,
				}),
			});
			const json = (await res.json()) as {
				room?: MeetRoomSummary;
				calendarCreated?: boolean;
				emailsSent?: number;
				error?: string;
			};
			if (!res.ok || !json.room) {
				throw new Error(json.error ?? t("meet.lobby.scheduleFailed"));
			}
			const parts = [t("meet.lobby.scheduled", { title: json.room.title, code: json.room.code })];
			if (json.calendarCreated) parts.push(t("meet.lobby.scheduledCalendar"));
			if (json.emailsSent && json.emailsSent > 0) parts.push(t("meet.lobby.scheduledInvites", { count: json.emailsSent }));
			setSchedResult(parts.join(" "));
			setSchedTitle("");
			setSchedAttendees("");
			setSchedDescription("");
			// Close the dialog: leaving it open with a cleared form invited
			// a second submit that created a duplicate meeting. The result
			// is shown above the meeting list instead.
			setShowSchedule(false);
			void loadRooms();
		} catch (err) {
			setSchedError(err instanceof Error ? err.message : t("meet.lobby.scheduleFailed"));
		} finally {
			setSchedSaving(false);
		}
	}

	async function commitRename(roomCode: string) {
		const trimmed = renameDraft.trim();
		setRenamingCode(null);
		if (!trimmed) return;
		const res = await authFetch(`/api/workspace/meet/rooms/${encodeURIComponent(roomCode)}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: trimmed }),
		});
		if (res.ok) {
			setRooms((prev) => prev.map((r) => (r.code === roomCode ? { ...r, title: trimmed } : r)));
		}
	}

	async function deleteRoom(room: MeetRoomSummary) {
		if (!(await confirmDestructive(t("meet.lobby.deleteConfirm", { title: room.title })))) return;
		const res = await authFetch(`/api/workspace/meet/rooms/${encodeURIComponent(room.code)}`, { method: "DELETE" }).catch(() => null);
		if (res?.ok) {
			setRooms((prev) => prev.filter((r) => r.code !== room.code));
			setSchedError(null);
			setSchedResult(t("meet.lobby.deleted"));
		} else {
			setSchedResult(null);
			setSchedError(t("meet.lobby.deleteFailed"));
		}
	}

	async function runDiagnostics() {
		setDiagLoading(true);
		try {
			const res = await authFetch("/api/workspace/meet/diagnostics", { redirectOnUnauthorized: false });
			if (res.ok) {
				setDiag((await res.json()) as DiagnosticsResult);
			}
		} finally {
			setDiagLoading(false);
		}
	}

	const origin = typeof window !== "undefined" ? window.location.origin : "";

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<AppHeader
				separated
				className="lg:pr-[calc(var(--ep-right-rail-width)+0.5rem)] transition-[padding-right] duration-200 motion-reduce:transition-none"
				icon={WORKSPACE_APP_ICONS.meet}
				title={t("apps.meet")}
				href="/launch"
				search={<HeaderPaletteSearch />}
			/>

			<main className="mx-auto max-w-4xl px-4 py-12 lg:pr-[calc(var(--ep-right-rail-width)+1rem)]">
				<section className="flex flex-col items-center text-center">
					<img src={WORKSPACE_APP_ICONS.meet} alt="" className="mb-5 h-16 w-16" />
					<h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("meet.lobby.title")}</h1>
					<p className="mt-3 max-w-xl text-sm text-fg-secondary">{t("meet.lobby.subtitle")}</p>

					<div className="mt-8 flex flex-wrap items-center justify-center gap-3">
						<button
							type="button"
							disabled={creatingInstant}
							onClick={() => void startInstant()}
							className="inline-flex items-center gap-2 rounded-full bg-emerald-600 px-6 py-3 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
						>
							<Video size={16} />
							{t("meet.lobby.newMeeting")}
						</button>
						<button
							type="button"
							onClick={() => {
								setSchedResult(null);
								setSchedError(null);
								setShowSchedule(true);
							}}
							className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-5 py-3 text-sm font-semibold text-fg hover:bg-surface-hover"
						>
							<Calendar size={16} />
							{t("meet.lobby.schedule")}
						</button>
						<form onSubmit={joinRoom} className="flex items-center gap-2">
							<input
								value={code}
								onChange={(e) => setCode(e.target.value)}
								placeholder={t("meet.lobby.codePlaceholder")}
								className="h-11 w-56 rounded-full border border-line bg-surface px-4 text-sm outline-none focus:border-emerald-600"
							/>
							<button
								type="submit"
								disabled={code.trim().length < 3}
								className="h-11 rounded-full px-4 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-40 dark:text-emerald-300 dark:hover:bg-emerald-950"
							>
								{t("meet.lobby.join")}
							</button>
						</form>
					</div>
				</section>

				{schedResult && !showSchedule && (
					<p role="status" className="mx-auto mt-8 max-w-xl rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-center text-sm text-emerald-700 dark:text-emerald-300">{schedResult}</p>
				)}
				{schedError && !showSchedule && (
					<p role="alert" className="mx-auto mt-8 max-w-xl rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-center text-sm text-red-700 dark:text-red-300">{schedError}</p>
				)}

				{/* Scheduled & Recent meetings */}
				{rooms.length > 0 && (
					<section className="mt-12">
						<h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-fg-secondary">
							{t("meet.lobby.yourMeetings")}
						</h2>
						<div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
							{rooms.map((r) => {
								const link = origin ? `${origin}/meet/${r.code}` : `/meet/${r.code}`;
								return (
									<div
										key={r.code}
										className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
										onContextMenu={(event) => {
											if ((event.target as Element).closest("input, textarea, [contenteditable]")) return;
											event.preventDefault();
											event.stopPropagation();
											openContextMenu({
												x: event.clientX,
												y: event.clientY,
												label: r.title,
												items: [
													{ label: t("meet.lobby.join"), icon: <Video size={15} />, onSelect: () => router.push(`/meet/${r.code}`) },
													{ label: t("contextMenu.openInNewTab"), icon: <ExternalLink size={15} />, onSelect: () => window.open(link, "_blank", "noopener") },
													{ separator: true },
													{ label: t("meet.lobby.copyLink"), icon: <Link2 size={15} />, onSelect: () => copyText(`link-${r.code}`, link) },
													{ label: t("meet.lobby.copyCode"), icon: <Copy size={15} />, onSelect: () => copyText(`code-${r.code}`, r.code) },
													{ label: t("contextMenu.copyName"), icon: <Copy size={15} />, onSelect: () => copyText(`name-${r.code}`, r.title) },
													{ separator: true },
													{ label: t("meet.lobby.renameMeeting"), icon: <Pencil size={15} />, onSelect: () => { setRenamingCode(r.code); setRenameDraft(r.title); } },
													{ label: t("meet.lobby.deleteMeeting"), icon: <Trash2 size={15} />, danger: true, onSelect: () => void deleteRoom(r) },
												],
											});
										}}
									>
										<div className="min-w-0 flex-1">
											{renamingCode === r.code ? (
												<form
													onSubmit={(e) => {
														e.preventDefault();
														void commitRename(r.code);
													}}
													className="flex items-center gap-2"
												>
													<input
														autoFocus
														value={renameDraft}
														onChange={(e) => setRenameDraft(e.target.value)}
														onBlur={() => void commitRename(r.code)}
														className="h-8 w-64 rounded-lg border border-emerald-500 bg-canvas px-2.5 text-sm outline-none"
													/>
												</form>
											) : (
												<div className="flex items-center gap-2">
													<Link href={`/meet/${r.code}`} className="truncate text-sm font-semibold hover:underline">
														{r.title}
													</Link>
													<button
														type="button"
														onClick={() => {
															setRenamingCode(r.code);
															setRenameDraft(r.title);
														}}
														title={t("meet.lobby.renameMeeting")} aria-label={t("meet.lobby.renameMeeting")}
														className="rounded p-1 text-fg-muted hover:bg-surface-hover hover:text-fg"
													>
														<Pencil size={13} />
													</button>
												</div>
											)}
											<div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
												<code className="rounded bg-canvas px-1.5 py-0.5 font-mono text-[11px]">{r.code}</code>
												{r.scheduledStart && (
													<span className="inline-flex items-center gap-1">
														<Calendar size={12} />
														{new Date(r.scheduledStart).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
													</span>
												)}
												{r.allowGuests && (
													<span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
														<Users size={12} /> {r.lobbyEnabled ? t("meet.lobby.guestsAllowedLobby") : t("meet.lobby.guestsAllowed")}
													</span>
												)}
											</div>
										</div>
										<div className="flex shrink-0 items-center gap-1.5">
											<button
												type="button"
												onClick={() => copyText(`code-${r.code}`, r.code)}
												className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-xs font-medium hover:bg-surface-hover"
											>
												{copiedKey === `code-${r.code}` ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
												{copiedKey === `code-${r.code}` ? t("meet.lobby.codeCopied") : t("meet.lobby.copyCode")}
											</button>
											<button
												type="button"
												onClick={() => copyText(`link-${r.code}`, link)}
												className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-xs font-medium hover:bg-surface-hover"
											>
												{copiedKey === `link-${r.code}` ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
												{copiedKey === `link-${r.code}` ? t("meet.lobby.linkCopied") : t("meet.lobby.copyLink")}
											</button>
											<Link
												href={`/meet/${r.code}`}
												className="rounded-full bg-emerald-600 px-3.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700"
											>
												{t("meet.lobby.join")}
											</Link>
											<button type="button" onClick={() => void deleteRoom(r)} title={t("meet.lobby.deleteMeeting")} aria-label={`${t("meet.lobby.deleteMeeting")}: ${r.title}`} className="rounded-full border border-line p-1.5 text-fg-muted hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950">
												<Trash2 size={13} />
											</button>
										</div>
									</div>
								);
							})}
						</div>
					</section>
				)}

				{/* LiveKit Diagnostics */}
				<section
					data-ow-highlight="meet-diagnostics"
					className="mt-10 rounded-2xl border border-line bg-surface p-5"
				>
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div>
							<h2 className="flex items-center gap-2 text-sm font-semibold">
								<Activity size={16} className="text-emerald-600" />
								{t("meet.lobby.diagnostics")}
							</h2>
							<p className="mt-0.5 text-xs text-fg-secondary">
								{t("meet.lobby.diagnosticsHint")}
							</p>
						</div>
						<button
							type="button"
							disabled={diagLoading}
							onClick={() => void runDiagnostics()}
							className="inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas px-4 py-2 text-xs font-semibold hover:bg-surface-hover disabled:opacity-50"
						>
							<ShieldCheck size={14} />
							{diagLoading ? t("meet.lobby.testing") : t("meet.lobby.testConnection")}
						</button>
					</div>

					{diag && (
						<div className="mt-4 space-y-3 border-t border-line pt-4 text-xs">
							<div className="flex flex-wrap items-center gap-3">
								<span
									className={`rounded-full px-2.5 py-0.5 font-semibold ${
										diag.ok
											? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
											: "bg-red-500/15 text-red-700 dark:text-red-300"
									}`}
								>
									{diag.ok ? t("meet.lobby.signalingOk") : t("meet.lobby.connectionProblem")}
								</span>
								{diag.latencyMs != null && <span className="text-fg-secondary">{t("meet.lobby.latency", { ms: diag.latencyMs })}</span>}
								{diag.browserUrl && (
									<span className="text-fg-secondary">
										WS: <code className="rounded bg-canvas px-1">{diag.browserUrl}</code>
									</span>
								)}
							</div>
							<div className="grid gap-1.5 sm:grid-cols-2">
								{diag.requiredPorts.map((p) => (
									<div key={p.port} className="flex items-center justify-between rounded-lg border border-line bg-canvas px-2.5 py-1.5">
										<code className="font-mono font-semibold">{p.port}</code>
										<span className="text-fg-secondary">{p.purpose}</span>
									</div>
								))}
							</div>
							{diag.hints.length > 0 && (
								<ul className="list-disc space-y-1 pl-4 text-fg-secondary">
									{diag.hints.map((h, i) => (
										<li key={i}>{h}</li>
									))}
								</ul>
							)}
						</div>
					)}
				</section>
			</main>

			{/* Schedule Meeting Dialog */}
			{showSchedule && (
				<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
					<div className="w-full max-w-lg rounded-2xl border border-line bg-surface p-6 shadow-2xl">
						<div className="mb-4 flex items-center justify-between">
							<h2 className="flex items-center gap-2 text-base font-semibold">
								<Plus size={18} className="text-emerald-600" />
								{t("meet.lobby.scheduleTitle")}
							</h2>
							<button
								type="button"
								onClick={() => setShowSchedule(false)}
								className="rounded-full p-1 text-fg-muted hover:bg-surface-hover"
							>
								<X size={16} />
							</button>
						</div>

						<form onSubmit={submitSchedule} className="space-y-3.5 text-sm">
							<div>
								<label htmlFor="meet-sched-title" className="mb-1 block text-xs font-medium text-fg-secondary">{t("meet.lobby.meetingTitle")}</label>
								<input
									required
									id="meet-sched-title"
									value={schedTitle}
									onChange={(e) => setSchedTitle(e.target.value)}
									placeholder={t("meet.lobby.meetingTitlePlaceholder")}
									className="h-10 w-full rounded-lg border border-line bg-canvas px-3 text-sm outline-none focus:border-emerald-600"
								/>
							</div>
							<div className="grid gap-3 sm:grid-cols-2">
								<div>
									<label htmlFor="meet-sched-start" className="mb-1 block text-xs font-medium text-fg-secondary">{t("meet.lobby.start")}</label>
									<input
										type="datetime-local"
										required
										id="meet-sched-start"
										value={schedStart}
										onChange={(e) => setSchedStart(e.target.value)}
										className="h-10 w-full rounded-lg border border-line bg-canvas px-3 text-sm outline-none focus:border-emerald-600"
									/>
								</div>
								<div>
									<label htmlFor="meet-sched-duration" className="mb-1 block text-xs font-medium text-fg-secondary">{t("meet.lobby.duration")}</label>
									<select
										id="meet-sched-duration"
										aria-label={t("meet.lobby.duration")}
										value={schedDurationMin}
										onChange={(e) => setSchedDurationMin(Number(e.target.value))}
										className="h-10 w-full rounded-lg border border-line bg-canvas px-3 text-sm outline-none focus:border-emerald-600"
									>
										<option value={15}>{t("meet.lobby.durationMinutes", { count: 15 })}</option>
										<option value={30}>{t("meet.lobby.durationMinutes", { count: 30 })}</option>
										<option value={45}>{t("meet.lobby.durationMinutes", { count: 45 })}</option>
										<option value={60}>{t("meet.lobby.durationMinutes", { count: 60 })}</option>
										<option value={90}>{t("meet.lobby.durationMinutes", { count: 90 })}</option>
										<option value={120}>{t("meet.lobby.durationHours", { count: 2 })}</option>
									</select>
								</div>
							</div>
							<div>
								<label htmlFor="meet-sched-attendees" className="mb-1 block text-xs font-medium text-fg-secondary">
									{t("meet.lobby.attendees")}
								</label>
								<input
									id="meet-sched-attendees"
									value={schedAttendees}
									onChange={(e) => setSchedAttendees(e.target.value)}
									placeholder="jana@firma.cz, petr@firma.cz"
									className="h-10 w-full rounded-lg border border-line bg-canvas px-3 text-sm outline-none focus:border-emerald-600"
								/>
							</div>
							<div>
								<label htmlFor="meet-sched-note" className="mb-1 block text-xs font-medium text-fg-secondary">{t("meet.lobby.noteOptional")}</label>
								<textarea
									rows={2}
									id="meet-sched-note"
									value={schedDescription}
									onChange={(e) => setSchedDescription(e.target.value)}
									placeholder={t("meet.lobby.agendaPlaceholder")}
									className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm outline-none focus:border-emerald-600"
								/>
							</div>

							<div className="space-y-2 rounded-xl border border-line bg-canvas p-3 text-xs">
								<label className="flex items-center gap-2">
									<input
										type="checkbox"
										checked={schedAllowGuests}
										onChange={(e) => setSchedAllowGuests(e.target.checked)}
										className="accent-emerald-600"
									/>
									{t("meet.lobby.allowGuests")}
								</label>
								{schedAllowGuests && (
									<label className="flex items-center gap-2 pl-5">
										<input
											type="checkbox"
											checked={schedLobby}
											onChange={(e) => setSchedLobby(e.target.checked)}
											className="accent-emerald-600"
										/>
										{t("meet.lobby.lobby")}
									</label>
								)}
								{capabilities.calendarEnabled && (
									<label className="flex items-center gap-2">
										<input
											type="checkbox"
											checked={schedAddCalendar}
											onChange={(e) => setSchedAddCalendar(e.target.checked)}
											className="accent-emerald-600"
										/>
										{t("meet.lobby.addToCalendar")}
									</label>
								)}
								{capabilities.mailEnabled && (
									<label className="flex items-center gap-2">
										<input
											type="checkbox"
											checked={schedSendMail}
											onChange={(e) => setSchedSendMail(e.target.checked)}
											className="accent-emerald-600"
										/>
										{t("meet.lobby.sendInvites")}
									</label>
								)}
							</div>

							{schedError && <p className="text-xs text-red-600 dark:text-red-400">{schedError}</p>}
							{schedResult && (
								<div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
									{schedResult}
								</div>
							)}

							<div className="flex justify-end gap-2 pt-2">
								<button
									type="button"
									onClick={() => setShowSchedule(false)}
									className="rounded-full border border-line px-4 py-2 text-xs font-medium hover:bg-surface-hover"
								>
									{t("meet.lobby.close")}
								</button>
								<button
									type="submit"
									disabled={schedSaving}
									className="rounded-full bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
								>
									{schedSaving ? t("meet.lobby.saving") : t("meet.lobby.scheduleAction")}
								</button>
							</div>
						</form>
					</div>
				</div>
			)}
		</div>
	);
}
