"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Badge, Button, Input, Select } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import { resetVisibleApps } from "@/plugins/use-visible-apps";
import type { ModuleAccessGrant, ModuleAccessLevel, ModuleSubjectType } from "@/lib/workspace/module-access";

type ModuleOption = { id: string; name: string; enabled: boolean; unavailable?: boolean };
type UserOption = { id: string; email: string; name: string; role: string };

const ROLES = [
	{ value: "manager", label: "Manager" },
	{ value: "user", label: "User (Member)" },
	{ value: "guest", label: "Guest" },
];

const LEVELS: { value: ModuleAccessLevel; label: string }[] = [
	{ value: "none", label: "None (hidden)" },
	{ value: "read", label: "Read" },
	{ value: "write", label: "Write" },
	{ value: "manager", label: "Manager" },
];

export function ModuleAccessMatrixCard({
	modules,
	users,
}: {
	modules: ModuleOption[];
	users: UserOption[];
}) {
	const [grants, setGrants] = useState<ModuleAccessGrant[]>([]);
	const [moduleId, setModuleId] = useState("crm");
	const [subjectType, setSubjectType] = useState<ModuleSubjectType>("role");
	const [subjectId, setSubjectId] = useState("user");
	const [level, setLevel] = useState<ModuleAccessLevel>("write");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const res = await authFetch("/api/admin/module-access", { cache: "no-store" });
			if (!res.ok) return;
			const data = (await res.json()) as { grants?: ModuleAccessGrant[] };
			setGrants(data.grants ?? []);
		} catch {
			// Ignore transient load error
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	async function saveGrant() {
		if (!moduleId || !subjectId.trim()) return;
		setBusy(true);
		setError(null);
		try {
			const res = await authFetch("/api/admin/module-access", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ moduleId, subjectType, subjectId: subjectId.trim(), level }),
			});
			const data = (await res.json().catch(() => ({}))) as { grants?: ModuleAccessGrant[]; error?: string };
			if (!res.ok) throw new Error(data.error || "Failed to save access rule");
			setGrants(data.grants ?? []);
			resetVisibleApps();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to save access rule");
		} finally {
			setBusy(false);
		}
	}

	async function removeGrant(id: string) {
		setBusy(true);
		setError(null);
		try {
			const res = await authFetch("/api/admin/module-access", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ id }),
			});
			const data = (await res.json().catch(() => ({}))) as { grants?: ModuleAccessGrant[]; error?: string };
			if (!res.ok) throw new Error(data.error || "Failed to delete access rule");
			setGrants(data.grants ?? []);
			resetVisibleApps();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to delete access rule");
		} finally {
			setBusy(false);
		}
	}

	const availableModules = modules.filter((m) => !m.unavailable);
	const userMap = new Map(users.map((u) => [u.id, u]));
	const moduleMap = new Map(modules.map((m) => [m.id, m]));

	return (
		<section className="mt-8 rounded-2xl border border-line bg-surface p-5 shadow-sm">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div>
					<h2 className="text-base font-semibold text-fg">Module Access Matrix</h2>
					<p className="mt-0.5 text-xs text-fg-muted">
						Newly enabled modules default to Admins only. Grant roles, groups, or specific users Read, Write, or Manager access.
					</p>
				</div>
				<Badge variant="secondary">{grants.length} rules</Badge>
			</div>

			{error ? <Alert tone="danger" className="mt-3">{error}</Alert> : null}

			<div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
				<Select value={moduleId} onChange={(e) => setModuleId(e.target.value)} aria-label="Module">
					{availableModules.map((mod) => (
						<option key={mod.id} value={mod.id}>
							{mod.name}
						</option>
					))}
				</Select>

				<Select
					value={subjectType}
					onChange={(e) => {
						const typed = e.target.value as ModuleSubjectType;
						setSubjectType(typed);
						if (typed === "role") setSubjectId("user");
						else if (typed === "user") setSubjectId(users[0]?.id ?? "");
						else setSubjectId("");
					}}
					aria-label="Target type"
				>
					<option value="role">Role</option>
					<option value="user">User</option>
					<option value="group">Group ID</option>
				</Select>

				{subjectType === "role" ? (
					<Select value={subjectId} onChange={(e) => setSubjectId(e.target.value)} aria-label="Role">
						{ROLES.map((r) => (
							<option key={r.value} value={r.value}>
								{r.label}
							</option>
						))}
					</Select>
				) : subjectType === "user" ? (
					<Select value={subjectId} onChange={(e) => setSubjectId(e.target.value)} aria-label="User">
						{users.map((u) => (
							<option key={u.id} value={u.id}>
								{u.name || u.email} ({u.email})
							</option>
						))}
					</Select>
				) : (
					<Input
						value={subjectId}
						onChange={(e) => setSubjectId(e.target.value)}
						placeholder="Group ID"
					/>
				)}

				<Select value={level} onChange={(e) => setLevel(e.target.value as ModuleAccessLevel)} aria-label="Access level">
					{LEVELS.map((l) => (
						<option key={l.value} value={l.value}>
							{l.label}
						</option>
					))}
				</Select>

				<Button onClick={() => void saveGrant()} disabled={busy || !subjectId.trim()}>
					Save rule
				</Button>
			</div>

			{grants.length > 0 ? (
				<div className="mt-4 divide-y divide-line rounded-xl border border-line bg-canvas">
					{grants.map((grant) => {
						const mod = moduleMap.get(grant.moduleId);
						const user = grant.subjectType === "user" ? userMap.get(grant.subjectId) : null;
						const subjectLabel = user
							? `${user.name || user.email} (${user.email})`
							: `${grant.subjectType}: ${grant.subjectId}`;
						return (
							<div key={grant.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
								<div className="flex flex-wrap items-center gap-2">
									<span className="font-medium text-fg">{mod?.name ?? grant.moduleId}</span>
									<span className="text-fg-muted">→</span>
									<span className="text-fg-secondary">{subjectLabel}</span>
									<Badge variant={grant.level === "none" ? "secondary" : "default"}>{grant.level}</Badge>
								</div>
								<Button variant="ghost" size="sm" onClick={() => void removeGrant(grant.id)} disabled={busy}>
									Remove
								</Button>
							</div>
						);
					})}
				</div>
			) : (
				<p className="mt-4 text-xs text-fg-muted">
					No custom module access rules yet. Admins always have Manager access; Drive defaults to Write for signed-in users.
				</p>
			)}
		</section>
	);
}
