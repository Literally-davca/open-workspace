"use client";

import { useCallback, useEffect, useState } from "react";
import { ShieldCheck } from "@/components/icons";
import { authFetch } from "@/lib/auth/client";

type UserQuota = { id: string; email: string; name: string; role: string; usedBytes: number };
type SharedDriveQuota = { id: string; name: string; usedBytes: number; quotaBytes: number | null };
type SessionItem = { id: string; userId: string; email: string; name: string; createdAt: string; expiresAt: string };

function fmtBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function AdminWorkspaceSecurityPage() {
	const [users, setUsers] = useState<UserQuota[]>([]);
	const [sharedDrives, setSharedDrives] = useState<SharedDriveQuota[]>([]);
	const [sessions, setSessions] = useState<SessionItem[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const reload = useCallback(async () => {
		setLoading(true);
		try {
			const [qRes, sRes] = await Promise.all([
				authFetch("/api/admin/quotas"),
				authFetch("/api/admin/security/sessions"),
			]);
			if (qRes.ok) {
				const q = (await qRes.json()) as { users?: UserQuota[]; sharedDrives?: SharedDriveQuota[] };
				setUsers(q.users ?? []);
				setSharedDrives(q.sharedDrives ?? []);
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

	async function revokeSession(session: SessionItem) {
		if (!window.confirm(`Revoke active session for ${session.name} (${session.email})?`)) return;
		setError(null);
		const res = await authFetch(`/api/admin/security/sessions?sessionId=${encodeURIComponent(session.id)}`, { method: "DELETE" });
		if (!res.ok) {
			const data = (await res.json().catch(() => ({}))) as { error?: string };
			setError(data.error || `Failed to revoke session (HTTP ${res.status})`);
			return;
		}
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
					Storage usage per user and shared drive, plus live session revocation.
				</p>
			</div>

			{error && (
				<div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
					{error}
				</div>
			)}

			{loading ? (
				<p className="text-sm text-fg-muted">Loading security &amp; quota telemetry…</p>
			) : (
				<>
					<section className="space-y-3 rounded-2xl border border-line bg-surface p-5">
						<h2 className="text-sm font-semibold uppercase tracking-wide text-fg-muted">Storage by User ({users.length})</h2>
						<div className="divide-y divide-line text-sm">
							{users.map((u) => (
								<div key={u.id} className="flex items-center justify-between py-2">
									<div>
										<p className="font-medium text-fg">{u.name}</p>
										<p className="text-xs text-fg-muted">{u.email} · {u.role}</p>
									</div>
									<span className="font-mono text-xs font-semibold text-fg">{fmtBytes(u.usedBytes)}</span>
								</div>
							))}
						</div>
					</section>

					<section className="space-y-3 rounded-2xl border border-line bg-surface p-5">
						<h2 className="text-sm font-semibold uppercase tracking-wide text-fg-muted">Shared Drives ({sharedDrives.length})</h2>
						{sharedDrives.length === 0 ? (
							<p className="text-xs text-fg-muted">No shared drives created yet.</p>
						) : (
							<div className="divide-y divide-line text-sm">
								{sharedDrives.map((d) => (
									<div key={d.id} className="flex items-center justify-between py-2">
										<span className="font-medium text-fg">{d.name}</span>
										<span className="font-mono text-xs text-fg-muted">
											{fmtBytes(d.usedBytes)} {d.quotaBytes ? `/ ${fmtBytes(d.quotaBytes)}` : "(unlimited)"}
										</span>
									</div>
								))}
							</div>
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
