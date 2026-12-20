"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { Checkbox, Select } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import { w1 } from "@/lib/workspace/forms-admin-i18n";

type OrgSettings = Record<string, unknown>;
type Unit = { id: string; name: string; parentId: string | null; settings: OrgSettings };
type Group = { id: string; name: string; settings: OrgSettings };
type OrgUser = {
	id: string;
	email: string;
	name: string;
	role: string;
	isPrimaryAdmin: boolean;
	ouId: string | null;
	groupIds: string[];
};
type Grant = {
	id: string;
	userId: string;
	scope: string;
	reason: string;
	expiresAt: number;
	active: boolean;
};

const inputClass =
	"rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-sm text-neutral-900 outline-none focus:border-blue-500";
const buttonClass =
	"rounded-full border border-neutral-200 px-3.5 py-1.5 text-xs font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-40";

export default function OrganizationPage() {
	const { locale } = useLanguage();
	const [units, setUnits] = useState<Unit[]>([]);
	const [groups, setGroups] = useState<Group[]>([]);
	const [users, setUsers] = useState<OrgUser[]>([]);
	const [grants, setGrants] = useState<Grant[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [unitName, setUnitName] = useState("");
	const [unitParent, setUnitParent] = useState("");
	const [unitSettings, setUnitSettings] = useState("{}");
	const [groupName, setGroupName] = useState("");
	const [groupSettings, setGroupSettings] = useState("{}");
	const [selectedUser, setSelectedUser] = useState("");
	const [effective, setEffective] = useState<string | null>(null);
	const [grantUser, setGrantUser] = useState("");
	const [grantScope, setGrantScope] = useState("admin");
	const [grantReason, setGrantReason] = useState("");
	const [grantHours, setGrantHours] = useState(24);

	const load = useCallback(async () => {
		try {
			const [orgRes, grantRes] = await Promise.all([
				authFetch("/api/admin/organization"),
				authFetch("/api/admin/temp-admins"),
			]);
			if (!orgRes.ok) throw new Error(`HTTP ${orgRes.status}`);
			const org = (await orgRes.json()) as { units: Unit[]; groups: Group[]; users: OrgUser[] };
			setUnits(org.units);
			setGroups(org.groups);
			setUsers(org.users);
			if (grantRes.ok) {
				const data = (await grantRes.json()) as { grants: Grant[] };
				setGrants(data.grants);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Load failed");
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	async function post(path: string, body: Record<string, unknown>) {
		setError(null);
		try {
			const res = await authFetch(path, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const data = (await res.json().catch(() => ({}))) as { error?: string; effective?: unknown };
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			if (data.effective) setEffective(JSON.stringify(data.effective, null, 2));
			await load();
			return true;
		} catch (err) {
			setError(err instanceof Error ? err.message : "Save failed");
			return false;
		}
	}

	function parseSettings(raw: string): OrgSettings | null {
		try {
			const parsed = JSON.parse(raw) as unknown;
			return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as OrgSettings) : null;
		} catch {
			setError("Settings must be a JSON object");
			return null;
		}
	}

	const user = users.find((u) => u.id === selectedUser);
	const userLabel = (id: string) => users.find((u) => u.id === id)?.email ?? id;

	return (
		<div className="space-y-6">
			<div>
				<h1 className="text-2xl font-medium text-neutral-900 md:text-3xl">{w1(locale, "admin.org.title")}</h1>
				<p className="mt-2 text-sm text-neutral-500">{w1(locale, "admin.org.description")}</p>
			</div>
			{error && (
				<p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
					{error}
				</p>
			)}

			<section className="rounded-2xl bg-white p-5">
				<h2 className="text-base font-semibold text-neutral-900">{w1(locale, "admin.org.units")}</h2>
				<ul className="mt-3 space-y-1 text-sm text-neutral-700">
					{units.map((unit) => (
						<li key={unit.id} className="flex items-center justify-between gap-2">
							<span>
								{unit.name}
								{unit.parentId ? ` ← ${units.find((u) => u.id === unit.parentId)?.name ?? unit.parentId}` : ""}
								<span className="ml-2 font-mono text-xs text-neutral-400">{JSON.stringify(unit.settings)}</span>
							</span>
							<button
								type="button"
								className="text-xs text-neutral-500 hover:text-red-600"
								onClick={() => void post("/api/admin/organization", { action: "deleteUnit", id: unit.id })}
							>
								{w1(locale, "location.delete")}
							</button>
						</li>
					))}
				</ul>
				<div className="mt-4 flex flex-wrap items-center gap-2">
					<input
						value={unitName}
						onChange={(e) => setUnitName(e.target.value)}
						placeholder={w1(locale, "admin.org.unitName")}
						className={inputClass}
					/>
					<Select value={unitParent} onChange={(e) => setUnitParent(e.target.value)} className="h-9 px-1 text-sm">
						<option value="">{w1(locale, "admin.org.noParent")}</option>
						{units.map((unit) => (
							<option key={unit.id} value={unit.id}>
								{unit.name}
							</option>
						))}
					</Select>
					<input
						value={unitSettings}
						onChange={(e) => setUnitSettings(e.target.value)}
						aria-label={w1(locale, "admin.org.settingsJson")}
						title={w1(locale, "admin.org.settingsJson")}
						className={`${inputClass} min-w-56 flex-1 font-mono text-xs`}
					/>
					<button
						type="button"
						disabled={!unitName.trim()}
						className={buttonClass}
						onClick={() => {
							const settings = parseSettings(unitSettings);
							if (!settings) return;
							void post("/api/admin/organization", {
								action: "createUnit",
								name: unitName.trim(),
								parentId: unitParent || null,
								settings,
							}).then((ok) => ok && setUnitName(""));
						}}
					>
						{w1(locale, "admin.org.create")}
					</button>
				</div>
				<p className="mt-2 text-xs text-neutral-500">{w1(locale, "admin.org.settingsJson")}</p>
			</section>

			<section className="rounded-2xl bg-white p-5">
				<h2 className="text-base font-semibold text-neutral-900">{w1(locale, "admin.org.groups")}</h2>
				<ul className="mt-3 space-y-1 text-sm text-neutral-700">
					{groups.map((group) => (
						<li key={group.id} className="flex items-center justify-between gap-2">
							<span>
								{group.name}
								<span className="ml-2 font-mono text-xs text-neutral-400">{JSON.stringify(group.settings)}</span>
							</span>
							<button
								type="button"
								className="text-xs text-neutral-500 hover:text-red-600"
								onClick={() => void post("/api/admin/organization", { action: "deleteGroup", id: group.id })}
							>
								{w1(locale, "location.delete")}
							</button>
						</li>
					))}
				</ul>
				<div className="mt-4 flex flex-wrap items-center gap-2">
					<input
						value={groupName}
						onChange={(e) => setGroupName(e.target.value)}
						placeholder={w1(locale, "admin.org.groupName")}
						className={inputClass}
					/>
					<input
						value={groupSettings}
						onChange={(e) => setGroupSettings(e.target.value)}
						aria-label={w1(locale, "admin.org.settingsJson")}
						title={w1(locale, "admin.org.settingsJson")}
						className={`${inputClass} min-w-56 flex-1 font-mono text-xs`}
					/>
					<button
						type="button"
						disabled={!groupName.trim()}
						className={buttonClass}
						onClick={() => {
							const settings = parseSettings(groupSettings);
							if (!settings) return;
							void post("/api/admin/organization", {
								action: "createGroup",
								name: groupName.trim(),
								settings,
							}).then((ok) => ok && setGroupName(""));
						}}
					>
						{w1(locale, "admin.org.create")}
					</button>
				</div>
			</section>

			<section className="rounded-2xl bg-white p-5">
				<h2 className="text-base font-semibold text-neutral-900">{w1(locale, "admin.org.assign")}</h2>
				<div className="mt-3 flex flex-wrap items-center gap-2">
					<Select value={selectedUser} onChange={(e) => setSelectedUser(e.target.value)} className="h-9 px-1 text-sm">
						<option value="">{w1(locale, "admin.aiUsage.user")}…</option>
						{users.map((u) => (
							<option key={u.id} value={u.id}>
								{u.email}
							</option>
						))}
					</Select>
					{user && (
						<Select
							value={user.ouId ?? ""}
							onChange={(e) =>
								void post("/api/admin/organization", {
									action: "assignUser",
									userId: user.id,
									ouId: e.target.value || null,
								})
							}
							className="h-9 px-1 text-sm"
							aria-label={w1(locale, "admin.org.userOu")}
						>
							<option value="">{w1(locale, "admin.org.userOu")}: —</option>
							{units.map((unit) => (
								<option key={unit.id} value={unit.id}>
									{unit.name}
								</option>
							))}
						</Select>
					)}
				</div>
				{user && (
					<div className="mt-3 space-y-1">
						<p className="text-xs font-medium text-neutral-500">{w1(locale, "admin.org.userGroups")}</p>
						{groups.map((group) => (
							<label key={group.id} className="flex cursor-pointer items-center gap-2 text-sm text-neutral-700">
								<Checkbox
									checked={user.groupIds.includes(group.id)}
									onChange={(e) => {
										const groupIds = e.target.checked
											? [...user.groupIds, group.id]
											: user.groupIds.filter((id) => id !== group.id);
										void post("/api/admin/organization", {
											action: "assignUser",
											userId: user.id,
											groupIds,
										});
									}}
								/>
								{group.name}
							</label>
						))}
					</div>
				)}
				{effective && (
					<div className="mt-3">
						<p className="text-xs font-medium text-neutral-500">{w1(locale, "admin.org.effective")}</p>
						<pre className="mt-1 overflow-x-auto rounded-xl bg-neutral-50 p-3 text-xs text-neutral-700">{effective}</pre>
					</div>
				)}
			</section>

			<section className="rounded-2xl bg-white p-5">
				<h2 className="text-base font-semibold text-neutral-900">{w1(locale, "admin.tempAdmin.title")}</h2>
				<p className="mt-1 text-xs text-neutral-500">{w1(locale, "admin.tempAdmin.hint")}</p>
				<ul className="mt-3 space-y-1 text-sm text-neutral-700">
					{grants.map((grant) => (
						<li key={grant.id} className="flex flex-wrap items-center justify-between gap-2">
							<span>
								{userLabel(grant.userId)} · {grant.scope} ·{" "}
								{grant.active ? w1(locale, "admin.tempAdmin.active") : w1(locale, "admin.tempAdmin.ended")} ·{" "}
								{w1(locale, "admin.tempAdmin.expires")} {new Date(grant.expiresAt).toLocaleString(locale)}
								{grant.reason ? ` · ${grant.reason}` : ""}
							</span>
							{grant.active && (
								<button
									type="button"
									className="text-xs text-neutral-500 hover:text-red-600"
									onClick={() => void post("/api/admin/temp-admins", { action: "revoke", grantId: grant.id })}
								>
									{w1(locale, "admin.tempAdmin.revoke")}
								</button>
							)}
						</li>
					))}
				</ul>
				<div className="mt-4 flex flex-wrap items-center gap-2">
					<Select value={grantUser} onChange={(e) => setGrantUser(e.target.value)} className="h-9 px-1 text-sm">
						<option value="">{w1(locale, "admin.aiUsage.user")}…</option>
						{users
							.filter((u) => !u.isPrimaryAdmin)
							.map((u) => (
								<option key={u.id} value={u.id}>
									{u.email}
								</option>
							))}
					</Select>
					<Select
						value={grantScope}
						onChange={(e) => setGrantScope(e.target.value)}
						className="h-9 px-1 text-sm"
						aria-label={w1(locale, "admin.tempAdmin.scope")}
					>
						<option value="admin">admin</option>
						<option value="users">users</option>
						<option value="domains">domains</option>
						<option value="mailboxes">mailboxes</option>
					</Select>
					<input
						value={grantReason}
						onChange={(e) => setGrantReason(e.target.value)}
						placeholder={w1(locale, "admin.tempAdmin.reason")}
						className={inputClass}
					/>
					<input
						type="number"
						min={1}
						max={720}
						value={grantHours}
						onChange={(e) => setGrantHours(Math.max(1, Math.min(720, Number(e.target.value) || 24)))}
						aria-label={`${w1(locale, "admin.tempAdmin.expires")} (h)`}
						title={`${w1(locale, "admin.tempAdmin.expires")} (h)`}
						className={`${inputClass} w-24`}
					/>
					<button
						type="button"
						disabled={!grantUser}
						className={buttonClass}
						onClick={() =>
							void post("/api/admin/temp-admins", {
								action: "grant",
								userId: grantUser,
								scope: grantScope,
								reason: grantReason,
								expiresAt: Date.now() + grantHours * 60 * 60 * 1000,
							})
						}
					>
						{w1(locale, "admin.tempAdmin.grant")}
					</button>
				</div>
			</section>
		</div>
	);
}
