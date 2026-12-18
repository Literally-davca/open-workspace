"use client";

import { useCallback, useEffect, useState } from "react";
import { ShieldCheck } from "@/components/icons";
import { HelpLink } from "@/components/help/help-link";
import { authFetch } from "@/lib/auth/client";
import { useLanguage } from "@/components/language-provider";
import { Select } from "@/components/ui/select";
import { confirmDestructive } from "@/design-system";

type MfaPolicyState = {
	enforcement: "off" | "admins" | "all";
	graceDays: number;
	enforcedSince: string | null;
	totpEncryptionReady: boolean;
};

type UserQuota = { id: string; email: string; name: string; role: string; usedBytes: number; quotaBytes: number | null };
type SharedDriveQuota = { id: string; name: string; usedBytes: number; quotaBytes: number | null };
type SessionItem = { id: string; userId: string; email: string; name: string; createdAt: string; expiresAt: string };

const GB = 1024 * 1024 * 1024;

function fmtBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < GB) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / GB).toFixed(2)} GB`;
}

function bytesToGbInput(bytes: number | null): string {
	if (bytes === null || bytes === undefined) return "";
	return String(Math.round((bytes / GB) * 100) / 100);
}

export default function AdminWorkspaceSecurityPage() {
	const { t } = useLanguage();
	const [mfaPolicy, setMfaPolicy] = useState<MfaPolicyState | null>(null);
	const [mfaEnforcement, setMfaEnforcement] = useState<MfaPolicyState["enforcement"]>("off");
	const [mfaGraceDays, setMfaGraceDays] = useState("14");
	const [savingMfaPolicy, setSavingMfaPolicy] = useState(false);
	const [users, setUsers] = useState<UserQuota[]>([]);
	const [sharedDrives, setSharedDrives] = useState<SharedDriveQuota[]>([]);
	const [sessions, setSessions] = useState<SessionItem[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [quotaDrafts, setQuotaDrafts] = useState<Record<string, string>>({});
	const [savingKey, setSavingKey] = useState<string | null>(null);

	const reload = useCallback(async () => {
		setLoading(true);
		try {
			const [qRes, sRes, mfaRes] = await Promise.all([
				authFetch("/api/admin/quotas"),
				authFetch("/api/admin/security/sessions"),
				authFetch("/api/admin/security/mfa-policy"),
			]);
			if (mfaRes.ok) {
				const policy = (await mfaRes.json()) as MfaPolicyState;
				setMfaPolicy(policy);
				setMfaEnforcement(policy.enforcement);
				setMfaGraceDays(String(policy.graceDays));
			}
			if (qRes.ok) {
				const q = (await qRes.json()) as { users?: UserQuota[]; sharedDrives?: SharedDriveQuota[] };
				const nextUsers = q.users ?? [];
				const nextDrives = q.sharedDrives ?? [];
				setUsers(nextUsers);
				setSharedDrives(nextDrives);
				const drafts: Record<string, string> = {};
				for (const u of nextUsers) drafts[`user:${u.id}`] = bytesToGbInput(u.quotaBytes);
				for (const d of nextDrives) drafts[`shared_drive:${d.id}`] = bytesToGbInput(d.quotaBytes);
				setQuotaDrafts(drafts);
			}
			if (sRes.ok) {
				const s = (await sRes.json()) as { sessions?: SessionItem[] };
				setSessions(s.sessions ?? []);
			}
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void reload();
	}, [reload]);

	async function saveQuota(target: "user" | "shared_drive", id: string) {
		const key = `${target}:${id}`;
		const raw = (quotaDrafts[key] ?? "").trim();
		let quotaBytes: number | null = null;
		if (raw !== "") {
			const num = Number(raw);
			if (!Number.isFinite(num) || num < 0) {
				setError("Quota must be a non-negative number in GB (or empty for unlimited).");
				return;
			}
			quotaBytes = Math.round(num * GB);
		}
		setSavingKey(key);
		setError(null);
		setNotice(null);
		try {
			const res = await authFetch("/api/admin/quotas", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ target, id, quotaBytes }),
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				setError(data.error || `Failed to save quota (HTTP ${res.status})`);
				return;
			}
			setNotice("Quota updated.");
			await reload();
		} finally {
			setSavingKey(null);
		}
	}

	async function saveMfaPolicy() {
		const graceDays = Number(mfaGraceDays);
		if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 90) {
			setError(t("admin.mfaPolicy.saveFailed"));
			return;
		}
		setSavingMfaPolicy(true);
		setError(null);
		setNotice(null);
		try {
			const res = await authFetch("/api/admin/security/mfa-policy", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enforcement: mfaEnforcement, graceDays }),
			});
			const data = (await res.json().catch(() => ({}))) as MfaPolicyState & { error?: string };
			if (!res.ok) {
				setError(data.error || t("admin.mfaPolicy.saveFailed"));
				return;
			}
			setMfaPolicy(data);
			setNotice(t("admin.mfaPolicy.saved"));
		} finally {
			setSavingMfaPolicy(false);
		}
	}

	async function revokeSession(session: SessionItem) {
		if (!(await confirmDestructive(`Revoke active session for ${session.name} (${session.email})?`))) return;
		setError(null);
		setNotice(null);
		const res = await authFetch(`/api/admin/security/sessions?sessionId=${encodeURIComponent(session.id)}`, { method: "DELETE" });
		if (!res.ok) {
			const data = (await res.json().catch(() => ({}))) as { error?: string };
			setError(data.error || `Failed to revoke session (HTTP ${res.status})`);
			return;
		}
		setNotice("Session revoked.");
		await reload();
	}

	return (
		<div className="space-y-8">
			<div>
				<h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-fg">
					<ShieldCheck className="h-6 w-6 text-blue-600" />
					Workspace Quotas &amp; Security Center
				</h1>
				<p className="mt-1 text-sm text-fg-muted">
					Storage usage and editable quotas (GB, leave empty for unlimited) per user and shared drive, plus live session revocation.{" "}
					<HelpLink slug="storage-quotas" />
				</p>
			</div>

			{error && (
				<div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
					{error}
				</div>
			)}
			{notice && (
				<div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
					{notice}
				</div>
			)}

			{loading ? (
				<p className="text-sm text-fg-muted">Loading security &amp; quota telemetry…</p>
			) : (
				<>
					<section className="space-y-3 rounded-2xl border border-line bg-surface p-5">
						<h2 className="text-sm font-semibold uppercase tracking-wide text-fg-muted">Storage by User ({users.length})</h2>
						<div className="divide-y divide-line text-sm">
							{users.map((u) => {
								const key = `user:${u.id}`;
								return (
									<div key={u.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
										<div className="min-w-0">
											<p className="font-medium text-fg">{u.name}</p>
											<p className="text-xs text-fg-muted">{u.email} · {u.role}</p>
										</div>
										<div className="flex items-center gap-2">
											<span className="font-mono text-xs font-semibold text-fg">
												{fmtBytes(u.usedBytes)} {u.quotaBytes ? `/ ${fmtBytes(u.quotaBytes)}` : "(unlimited)"}
											</span>
											<input
												type="number"
												min="0"
												step="0.5"
												aria-label={`Quota GB for ${u.email}`}
												value={quotaDrafts[key] ?? ""}
												onChange={(e) => setQuotaDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
												placeholder="Unlimited"
												className="w-24 rounded-lg border border-line bg-surface-subtle px-2 py-1 text-xs text-fg outline-none focus:border-blue-500"
											/>
											<span className="text-[11px] text-fg-muted">GB</span>
											<button
												type="button"
												disabled={savingKey === key}
												onClick={() => void saveQuota("user", u.id)}
												className="rounded-full border border-line px-2.5 py-1 text-xs font-medium text-fg hover:bg-surface-muted disabled:opacity-50"
											>
												{savingKey === key ? "Saving…" : "Save"}
											</button>
										</div>
									</div>
								);
							})}
						</div>
					</section>

					<section className="space-y-3 rounded-2xl border border-line bg-surface p-5">
						<h2 className="text-sm font-semibold uppercase tracking-wide text-fg-muted">Shared Drives ({sharedDrives.length})</h2>
						{sharedDrives.length === 0 ? (
							<p className="text-xs text-fg-muted">No shared drives created yet.</p>
						) : (
							<div className="divide-y divide-line text-sm">
								{sharedDrives.map((d) => {
									const key = `shared_drive:${d.id}`;
									return (
										<div key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
											<span className="font-medium text-fg">{d.name}</span>
											<div className="flex items-center gap-2">
												<span className="font-mono text-xs text-fg-muted">
													{fmtBytes(d.usedBytes)} {d.quotaBytes ? `/ ${fmtBytes(d.quotaBytes)}` : "(unlimited)"}
												</span>
												<input
													type="number"
													min="0"
													step="0.5"
													aria-label={`Quota GB for ${d.name}`}
													value={quotaDrafts[key] ?? ""}
													onChange={(e) => setQuotaDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
													placeholder="Unlimited"
													className="w-24 rounded-lg border border-line bg-surface-subtle px-2 py-1 text-xs text-fg outline-none focus:border-blue-500"
												/>
												<span className="text-[11px] text-fg-muted">GB</span>
												<button
													type="button"
													disabled={savingKey === key}
													onClick={() => void saveQuota("shared_drive", d.id)}
													className="rounded-full border border-line px-2.5 py-1 text-xs font-medium text-fg hover:bg-surface-muted disabled:opacity-50"
												>
													{savingKey === key ? "Saving…" : "Save"}
												</button>
											</div>
										</div>
									);
								})}
							</div>
						)}
					</section>

					<section className="space-y-3 rounded-2xl border border-line bg-surface p-5">
						<h2 className="text-sm font-semibold uppercase tracking-wide text-fg-muted">{t("admin.mfaPolicy.title")}</h2>
						<p className="text-sm text-fg-muted">{t("admin.mfaPolicy.description")}</p>
						{mfaPolicy && !mfaPolicy.totpEncryptionReady && (
							<p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300">
								{t("admin.mfaPolicy.keyMissing")}
							</p>
						)}
						<div className="flex flex-wrap items-end gap-3">
							<label className="space-y-1 text-xs font-medium text-fg-muted">
								<span className="block">{t("admin.mfaPolicy.enforcement")}</span>
								<Select
									value={mfaEnforcement}
									onChange={(e) => setMfaEnforcement(e.target.value as MfaPolicyState["enforcement"])}
									containerClassName="w-52"
									className="h-9 text-sm"
								>
									<option value="off">{t("admin.mfaPolicy.off")}</option>
									<option value="admins">{t("admin.mfaPolicy.admins")}</option>
									<option value="all">{t("admin.mfaPolicy.all")}</option>
								</Select>
							</label>
							<label className="space-y-1 text-xs font-medium text-fg-muted">
								<span className="block">{t("admin.mfaPolicy.graceDays")}</span>
								<input
									type="number"
									min="0"
									max="90"
									step="1"
									value={mfaGraceDays}
									onChange={(e) => setMfaGraceDays(e.target.value)}
									className="h-9 w-24 rounded-lg border border-line bg-surface-subtle px-2 text-sm text-fg outline-none focus:border-blue-500"
								/>
							</label>
							<button
								type="button"
								disabled={savingMfaPolicy || !mfaPolicy}
								onClick={() => void saveMfaPolicy()}
								className="h-9 whitespace-nowrap rounded-full bg-blue-600 px-4 text-xs font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-blue-700 active:scale-[0.97] disabled:opacity-50"
							>
								{t("common.save")}
							</button>
						</div>
						<p className="text-xs text-fg-muted">{t("admin.mfaPolicy.graceHint")}</p>
						{mfaPolicy?.enforcedSince && (
							<p className="text-xs text-fg-muted">
								{t("admin.mfaPolicy.enforcedSince", { date: new Date(mfaPolicy.enforcedSince).toLocaleDateString() })}
							</p>
						)}
					</section>

					<section className="space-y-3 rounded-2xl border border-line bg-surface p-5">
						<h2 className="text-sm font-semibold uppercase tracking-wide text-fg-muted">Active Sessions ({sessions.length})</h2>
						<div className="divide-y divide-line text-sm">
							{sessions.map((s) => (
								<div key={s.id} className="flex items-center justify-between gap-4 py-2">
									<div className="min-w-0">
										<p className="truncate font-medium text-fg">{s.name} ({s.email})</p>
										<p className="text-xs text-fg-muted">
											Started {new Date(s.createdAt).toLocaleString()} · Expires {new Date(s.expiresAt).toLocaleDateString()}
										</p>
									</div>
									<button
										type="button"
										onClick={() => void revokeSession(s)}
										className="shrink-0 whitespace-nowrap rounded-full border border-red-200 px-3 py-1 text-xs font-medium text-red-600 hover:bg-red-50"
									>
										Revoke
									</button>
								</div>
							))}
						</div>
					</section>
				</>
			)}
		</div>
	);
}
