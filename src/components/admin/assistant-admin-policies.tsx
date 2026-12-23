"use client";

/*
 * Admin → AI Assistant: tool policies (module/category/tool × role/group/
 * user, access off/read/write, confirm always/auto) and the BYO provider
 * policy (allow-list, allow personal keys, instance fallback). These were
 * API-only before patch46; the registry and model resolution enforce them.
 */

import { useCallback, useEffect, useState } from "react";
import { Alert, Badge, Button, Checkbox, Input, Select, Switch } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import type { AssistantToolPolicy } from "@/lib/agent/tool-policies";
import { WORKSPACE_MODULES } from "@/lib/workspace/modules";

const CATEGORIES = ["communication", "office", "productivity", "business", "admin"];
const PRESETS = ["openai", "anthropic", "openrouter", "groq", "cloudflare", "custom"];
const ROLES = ["manager", "user", "guest", "*"];

type ProviderPolicy = { allowedPresets: string[]; allowUserByoKeys: boolean; allowFallbackToInstance: boolean };

export function AssistantAdminPolicies() {
	const [policies, setPolicies] = useState<AssistantToolPolicy[]>([]);
	const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
	const [targetType, setTargetType] = useState<"module" | "category" | "tool">("module");
	const [targetId, setTargetId] = useState("crm");
	const [subjectType, setSubjectType] = useState<"role" | "group" | "user">("role");
	const [subjectId, setSubjectId] = useState("user");
	const [access, setAccess] = useState<"off" | "read" | "write">("read");
	const [confirmMode, setConfirmMode] = useState<"always" | "auto">("always");
	const [providerPolicy, setProviderPolicy] = useState<ProviderPolicy | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const [polRes, provRes, groupsRes] = await Promise.all([
				authFetch("/api/admin/assistant/tool-policies", { cache: "no-store" }),
				authFetch("/api/admin/assistant/provider-policy", { cache: "no-store" }),
				authFetch("/api/admin/module-access", { cache: "no-store" }),
			]);
			if (polRes.ok) setPolicies(((await polRes.json()) as { policies?: AssistantToolPolicy[] }).policies ?? []);
			if (provRes.ok) setProviderPolicy(((await provRes.json()) as { policy?: ProviderPolicy }).policy ?? null);
			if (groupsRes.ok) setGroups(((await groupsRes.json()) as { groups?: { id: string; name: string }[] }).groups ?? []);
		} catch {
			// Transient load error; the cards stay empty.
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	async function savePolicy() {
		if (!targetId.trim() || !subjectId.trim()) return;
		setBusy(true);
		setError(null);
		try {
			const res = await authFetch("/api/admin/assistant/tool-policies", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ targetType, targetId: targetId.trim(), subjectType, subjectId: subjectId.trim(), access, confirmMode }),
			});
			const data = (await res.json().catch(() => ({}))) as { policies?: AssistantToolPolicy[]; error?: string };
			if (!res.ok) throw new Error(data.error || "Failed to save tool policy");
			setPolicies(data.policies ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to save tool policy");
		} finally {
			setBusy(false);
		}
	}

	async function removePolicy(id: string) {
		setBusy(true);
		try {
			const res = await authFetch("/api/admin/assistant/tool-policies", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ id }),
			});
			const data = (await res.json().catch(() => ({}))) as { policies?: AssistantToolPolicy[] };
			if (res.ok) setPolicies(data.policies ?? []);
		} finally {
			setBusy(false);
		}
	}

	async function saveProviderPolicy(next: ProviderPolicy) {
		setProviderPolicy(next);
		setStatus(null);
		try {
			const res = await authFetch("/api/admin/assistant/provider-policy", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(next),
			});
			setStatus(res.ok ? "Provider policy saved." : "Could not save provider policy.");
		} catch {
			setStatus("Could not save provider policy.");
		}
	}

	return (
		<>
			<section className="rounded-3xl border border-line bg-surface p-6 shadow-sm">
				<div className="flex flex-wrap items-start justify-between gap-2">
					<div>
						<h2 className="text-base font-semibold text-fg">Assistant tool policies</h2>
						<p className="mt-0.5 text-xs text-fg-muted">
							Limit what the assistant (and MCP) may do per module, category or single tool, for a role, group or user.
							Tool beats category beats module; user beats group beats role. Confirm “auto” waives the in-chat approval for write tools.
						</p>
					</div>
					<Badge variant="secondary">{policies.length} rules</Badge>
				</div>
				{error ? <Alert tone="danger" className="mt-3">{error}</Alert> : null}
				<div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<Select
						value={targetType}
						aria-label="Target type"
						onChange={(e) => {
							const next = e.target.value as typeof targetType;
							setTargetType(next);
							setTargetId(next === "module" ? "crm" : next === "category" ? "business" : "");
						}}
					>
						<option value="module">Module</option>
						<option value="category">Category</option>
						<option value="tool">Single tool</option>
					</Select>
					{targetType === "module" ? (
						<Select value={targetId} onChange={(e) => setTargetId(e.target.value)} aria-label="Module">
							{WORKSPACE_MODULES.filter((m) => !m.unavailable).map((m) => (
								<option key={m.id} value={m.id}>{m.name}</option>
							))}
						</Select>
					) : targetType === "category" ? (
						<Select value={targetId} onChange={(e) => setTargetId(e.target.value)} aria-label="Category">
							{CATEGORIES.map((c) => (
								<option key={c} value={c}>{c}</option>
							))}
						</Select>
					) : (
						<Input value={targetId} onChange={(e) => setTargetId(e.target.value)} placeholder="Tool name, e.g. crm_delete_record" />
					)}
					<Select
						value={subjectType}
						aria-label="Subject type"
						onChange={(e) => {
							const next = e.target.value as typeof subjectType;
							setSubjectType(next);
							setSubjectId(next === "role" ? "user" : next === "group" ? (groups[0]?.id ?? "") : "");
						}}
					>
						<option value="role">Role</option>
						<option value="group">Group</option>
						<option value="user">User ID</option>
					</Select>
					{subjectType === "role" ? (
						<Select value={subjectId} onChange={(e) => setSubjectId(e.target.value)} aria-label="Role">
							{ROLES.map((r) => (
								<option key={r} value={r}>{r === "*" ? "Everyone" : r}</option>
							))}
						</Select>
					) : subjectType === "group" && groups.length > 0 ? (
						<Select value={subjectId} onChange={(e) => setSubjectId(e.target.value)} aria-label="Group">
							{groups.map((g) => (
								<option key={g.id} value={g.id}>{g.name}</option>
							))}
						</Select>
					) : (
						<Input value={subjectId} onChange={(e) => setSubjectId(e.target.value)} placeholder={subjectType === "group" ? "Group ID" : "User ID"} />
					)}
					<Select value={access} onChange={(e) => setAccess(e.target.value as typeof access)} aria-label="Access">
						<option value="off">Off</option>
						<option value="read">Read only</option>
						<option value="write">Read + write</option>
					</Select>
					<Select value={confirmMode} onChange={(e) => setConfirmMode(e.target.value as typeof confirmMode)} aria-label="Confirmation">
						<option value="always">Confirm writes in chat</option>
						<option value="auto">Auto (no confirmation)</option>
					</Select>
					<Button onClick={() => void savePolicy()} disabled={busy || !targetId.trim() || !subjectId.trim()}>
						Save policy
					</Button>
				</div>
				{policies.length > 0 ? (
					<div className="mt-4 divide-y divide-line rounded-xl border border-line bg-canvas">
						{policies.map((policy) => (
							<div key={policy.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
								<div className="flex flex-wrap items-center gap-2">
									<span className="font-medium text-fg">{policy.targetType}: {policy.targetId}</span>
									<span className="text-fg-muted">→</span>
									<span className="text-fg-secondary">{policy.subjectType}: {policy.subjectId}</span>
									<Badge variant={policy.access === "off" ? "secondary" : "default"}>{policy.access}</Badge>
									<Badge variant="secondary">confirm: {policy.confirmMode}</Badge>
								</div>
								<Button variant="ghost" size="sm" onClick={() => void removePolicy(policy.id)} disabled={busy}>
									Remove
								</Button>
							</div>
						))}
					</div>
				) : (
					<p className="mt-4 text-xs text-fg-muted">
						No tool policies yet. Writes still ask for approval in chat, and module access follows the Module Access Matrix.
					</p>
				)}
			</section>

			<section className="rounded-3xl border border-line bg-surface p-6 shadow-sm">
				<h2 className="text-base font-semibold text-fg">Personal AI keys (BYO)</h2>
				<p className="mt-0.5 text-xs text-fg-muted">
					Let users connect their own provider key in Assistant settings. Their calls then run on their key and are
					tracked separately (byo-*) in AI usage. Keys are encrypted at rest and need AI_BYO_ENCRYPTION_KEY or
					DRIVE_ENCRYPTION_KEY (32+ chars) on the server.
				</p>
				{providerPolicy ? (
					<div className="mt-4 space-y-4">
						<div className="flex items-center justify-between gap-3">
							<span className="text-sm text-fg">Allow personal keys</span>
							<Switch
								checked={providerPolicy.allowUserByoKeys}
								aria-label="Allow personal keys"
								onCheckedChange={(checked) => void saveProviderPolicy({ ...providerPolicy, allowUserByoKeys: checked })}
							/>
						</div>
						<div className="flex items-center justify-between gap-3">
							<div>
								<span className="text-sm text-fg">Fall back to the instance provider</span>
								<p className="text-xs text-fg-muted">Off = users without a usable personal key cannot call a model.</p>
							</div>
							<Switch
								checked={providerPolicy.allowFallbackToInstance}
								aria-label="Fall back to the instance provider"
								onCheckedChange={(checked) => void saveProviderPolicy({ ...providerPolicy, allowFallbackToInstance: checked })}
							/>
						</div>
						<div>
							<p className="text-sm text-fg">Allowed providers</p>
							<div className="mt-2 flex flex-wrap gap-3">
								{PRESETS.map((preset) => (
									<label key={preset} className="flex items-center gap-2 text-sm text-fg-secondary">
										<Checkbox
											checked={providerPolicy.allowedPresets.includes(preset)}
											onChange={(e) =>
												void saveProviderPolicy({
													...providerPolicy,
													allowedPresets: e.target.checked
														? [...providerPolicy.allowedPresets, preset]
														: providerPolicy.allowedPresets.filter((p) => p !== preset),
												})
											}
										/>
										{preset}
									</label>
								))}
							</div>
						</div>
						{status ? <p className="text-xs text-fg-muted">{status}</p> : null}
					</div>
				) : (
					<p className="mt-4 text-xs text-fg-muted">Loading provider policy…</p>
				)}
			</section>
		</>
	);
}
