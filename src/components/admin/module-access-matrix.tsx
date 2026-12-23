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
	const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
	const [appsDefaultStatus, setAppsDefaultStatus] = useState<string | null>(null);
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
			const data = (await res.json()) as { grants?: ModuleAccessGrant[]; groups?: { id: string; name: string }[] };
			setGrants(data.grants ?? []);
			setGroups(data.groups ?? []);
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
						Business modules (CRM, Dashboards, Accounting, Warehouse) default to Admins only; ordinary modules default to Write for signed-in users. Grant roles, groups, or specific users Read, Write, Manager — or None to hide a module.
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
						else setSubjectId(groups[0]?.id ?? "");
					}}
					aria-label="Target type"
				>
					<option value="role">Role</option>
					<option value="user">User</option>
					<option value="group">Group</option>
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
				) : groups.length > 0 ? (
					<Select value={subjectId} onChange={(e) => setSubjectId(e.target.value)} aria-label="Group">
						{groups.map((g) => (
							<option key={g.id} value={g.id}>{g.name}</option>
						))}
					</Select>
				) : (
					<Input
						value={subjectId}
						onChange={(e) => setSubjectId(e.target.value)}
						placeholder="Group ID (create groups in Admin → Organization)"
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
					No custom module access rules yet. Admins always have Manager access; ordinary modules default to Write, business modules to Admins only.
				</p>
			)}
			<div className="mt-5 border-t border-line pt-4">
				<h3 className="text-sm font-semibold text-fg">Apps Menu instance default</h3>
				<p className="mt-0.5 text-xs text-fg-muted">
					Users who never customised their Apps Menu see this layout. Arrange your own Apps Menu first, then save it as the default.
				</p>
				<div className="mt-2 flex flex-wrap items-center gap-2">
					<Button
						variant="outline"
						size="sm"
						disabled={busy}
						onClick={async () => {
							setBusy(true);
							setAppsDefaultStatus(null);
							try {
								const mine = await authFetch("/api/profile/apps-menu", { cache: "no-store" });
								const data = (await mine.json().catch(() => ({}))) as { layout?: unknown; source?: string };
								if (!mine.ok || data.source !== "user") {
									setAppsDefaultStatus("Customise your own Apps Menu first (pin/hide/reorder), then save it as the default.");
									return;
								}
								const res = await authFetch("/api/admin/apps-menu-default", {
									method: "PUT",
									headers: { "Content-Type": "application/json" },
									body: JSON.stringify({ layout: data.layout }),
								});
								setAppsDefaultStatus(res.ok ? "Instance default saved." : "Could not save the instance default.");
							} catch {
								setAppsDefaultStatus("Could not save the instance default.");
							} finally {
								setBusy(false);
							}
						}}
					>
						Use my Apps Menu as instance default
					</Button>
					<Button
						variant="ghost"
						size="sm"
						disabled={busy}
						onClick={async () => {
							setBusy(true);
							try {
								const res = await authFetch("/api/admin/apps-menu-default", { method: "DELETE" });
								setAppsDefaultStatus(res.ok ? "Instance default cleared." : "Could not clear the instance default.");
							} finally {
								setBusy(false);
							}
						}}
					>
						Clear default
					</Button>
					{appsDefaultStatus ? <span className="text-xs text-fg-muted">{appsDefaultStatus}</span> : null}
				</div>
			</div>
		</section>
	);
}
