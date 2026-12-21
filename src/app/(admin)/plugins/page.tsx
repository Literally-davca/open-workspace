"use client";

import { useCallback, useEffect, useState } from "react";
import { HelpLink } from "@/components/help/help-link";
import { AccountingSettingsForm } from "@/components/accounting/settings-form";
import { ModuleAccessMatrixCard } from "@/components/admin/module-access-matrix";
import { useLanguage } from "@/components/language-provider";
import { TextStateSwap } from "@/components/ui/micro-interactions";
import { Alert, Badge, List, ListRow, PageHeader, SkeletonRows, Switch, Checkbox } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import { MODULE_ID_TO_WORKSPACE_ICON, WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { resetVisibleApps } from "@/plugins/use-visible-apps";

type ModuleItem = {
	id: string;
	name: string;
	description: string;
	defaultEnabled: boolean;
	enabled: boolean;
	adminOnly?: boolean;
	unavailable?: boolean;
	unavailableReason?: string;
};

type EncMode = "off" | "all" | "selected";
type UserSummary = { id: string; email: string; name: string; role: string };

export default function PluginsPage() {
	const { t } = useLanguage();
	const [modules, setModules] = useState<ModuleItem[]>([]);
	const [loading, setLoading] = useState(true);
	const [savingId, setSavingId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const [encMode, setEncMode] = useState<EncMode>("off");
	const [encUserIds, setEncUserIds] = useState<string[]>([]);
	const [users, setUsers] = useState<UserSummary[]>([]);
	const [hasCustomKey, setHasCustomKey] = useState(false);
	const [savingEnc, setSavingEnc] = useState(false);
	const [encSaved, setEncSaved] = useState(false);
	const [versionMax, setVersionMax] = useState(100);
	const [versionMaxAge, setVersionMaxAge] = useState(0);
	const [savingVersions, setSavingVersions] = useState(false);
	const [versionsSaved, setVersionsSaved] = useState(false);

	const reload = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const [modRes, encRes, verRes] = await Promise.all([
				authFetch("/api/admin/modules"),
				authFetch("/api/admin/drive-encryption"),
				authFetch("/api/admin/drive-versions"),
			]);
			if (modRes.ok) {
				const data = (await modRes.json()) as { modules?: ModuleItem[] };
				setModules(data.modules ?? []);
			} else {
				setError(t("plugins.loadFailed"));
			}
			if (encRes.ok) {
				const data = (await encRes.json()) as {
					policy?: { mode: EncMode; userIds: string[] };
					hasCustomKey?: boolean;
					users?: UserSummary[];
				};
				if (data.policy) {
					setEncMode(data.policy.mode);
					setEncUserIds(data.policy.userIds);
				}
				setHasCustomKey(Boolean(data.hasCustomKey));
				setUsers(data.users ?? []);
			}
			if (verRes.ok) {
				const data = (await verRes.json()) as { settings?: { adminMaxVersions: number; adminMaxAgeDays: number } };
				if (data.settings) {
					setVersionMax(data.settings.adminMaxVersions);
					setVersionMaxAge(data.settings.adminMaxAgeDays);
				}
			}
		} catch {
			setError(t("plugins.loadFailed"));
		} finally {
			setLoading(false);
		}
	}, [t]);

	useEffect(() => {
		void reload();
	}, [reload]);

	async function toggleModule(moduleId: string, enabled: boolean) {
		setSavingId(moduleId);
		setError(null);
		try {
			const res = await authFetch("/api/admin/modules", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ moduleId, enabled }),
			});
			const data = (await res.json().catch(() => ({}))) as { modules?: ModuleItem[]; error?: string };
			if (!res.ok) throw new Error(data.error || "Failed to update module");
			if (data.modules) setModules(data.modules);
			// Launcher/apps menu cache the visible set; drop it so the toggle
			// shows there at once instead of after the cache window.
			resetVisibleApps();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to update module");
		} finally {
			setSavingId(null);
		}
	}

	function toggleEncUser(userId: string) {
		setEncUserIds((prev) => (prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]));
	}

	async function saveEncryption(nextMode?: EncMode, nextUserIds?: string[]) {
		setSavingEnc(true);
		setEncSaved(false);
		setError(null);
		try {
			const res = await authFetch("/api/admin/drive-encryption", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					mode: nextMode ?? encMode,
					userIds: nextUserIds ?? encUserIds,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { error?: string };
			if (!res.ok) {
				throw new Error(data.error || `Failed to save encryption policy (HTTP ${res.status})`);
			}
			setEncSaved(true);
			setTimeout(() => setEncSaved(false), 2000);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to save encryption policy");
			await reload();
		} finally {
			setSavingEnc(false);
		}
	}

	async function saveVersionLimit() {
		setSavingVersions(true);
		setVersionsSaved(false);
		setError(null);
		try {
			const res = await authFetch("/api/admin/drive-versions", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					maxVersions: Math.max(0, Math.min(1000, Math.trunc(versionMax) || 0)),
					maxAgeDays: Math.max(0, Math.min(3650, Math.trunc(versionMaxAge) || 0)),
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { error?: string };
			if (!res.ok) throw new Error(data.error || `Failed to save version limit (HTTP ${res.status})`);
			setVersionsSaved(true);
			setTimeout(() => setVersionsSaved(false), 2000);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to save version limit");
		} finally {
			setSavingVersions(false);
		}
	}

	return (
		<div className="space-y-8">
			<PageHeader
				title="Workspace Modules & Drive Encryption"
				description="Enable only the services you need (default: Drive only). Control AES-256-GCM encryption for Drive files."
			/>

			{error && <Alert tone="danger" role="alert">{error}</Alert>}
			{loading && <SkeletonRows />}

			{!loading && (
				<>
					<section className="space-y-3">
						<h2 className="text-sm font-semibold uppercase tracking-wide text-fg-muted">Workspace Modules</h2>
						<List>
							{modules.map((mod) => (
								<div key={mod.id} data-ow-highlight={`plugin-${mod.id}`}>
									<ListRow className="items-center justify-between gap-4">
									<img src={MODULE_ID_TO_WORKSPACE_ICON[mod.id] ?? WORKSPACE_APP_ICONS.overview} alt="" className="h-10 w-10 shrink-0" />
									<div className="min-w-0 flex-1">
										<div className="flex items-center gap-2">
											<p className="font-medium text-fg">{mod.name}</p>
											{mod.defaultEnabled && <Badge>Default</Badge>}
											{mod.adminOnly && <Badge>Admin</Badge>}
											{mod.unavailable && <Badge>{t("plugins.unavailable")}</Badge>}
										</div>
										<p className="text-sm text-fg-muted">{mod.description}{mod.unavailable && mod.unavailableReason ? ` ${mod.unavailableReason}` : ""}</p>
									</div>
									<Switch
										checked={mod.enabled}
										disabled={savingId === mod.id || mod.unavailable}
										onCheckedChange={(enabled) => void toggleModule(mod.id, enabled)}
										aria-label={`Toggle ${mod.name}`}
									/>
								</ListRow>
								</div>
							))}
						</List>
					</section>

					<section data-ow-highlight="accounting-settings" className="space-y-4 rounded-2xl border border-line bg-surface p-5">
						<AccountingSettingsForm />
					</section>

					<section data-ow-highlight="drive-encryption" className="space-y-4 rounded-2xl border border-line bg-surface p-5">
						<div className="flex flex-wrap items-start justify-between gap-3">
							<div>
								<div className="flex items-center gap-2">
									<h2 className="text-base font-semibold text-fg">Drive Encryption at Rest (AES-256-GCM)</h2>
									<HelpLink slug="drive-encryption-key" variant="icon" />
								</div>
								<p className="mt-0.5 text-xs text-fg-muted">
									Encrypt newly saved Drive &amp; Docs/Sheets/WebDAV files at rest. Existing unencrypted files remain readable.
									{!hasCustomKey && " Encryption cannot be enabled yet: set a dedicated DRIVE_ENCRYPTION_KEY (at least 32 characters, e.g. openssl rand -hex 32) in your deployment environment and restart the server."}
								</p>
							</div>
							{encSaved && <Badge className="ep-success-pulse">Saved</Badge>}
						</div>

						<div className="flex flex-wrap gap-2">
							{(["off", "all", "selected"] as EncMode[]).map((mode) => (
								<button
									key={mode}
									type="button"
									onClick={() => {
										setEncMode(mode);
										if (mode !== "selected") void saveEncryption(mode, encUserIds);
									}}
									className={`whitespace-nowrap rounded-full border px-4 py-1.5 text-xs font-semibold transition-[transform,background-color,border-color,color] duration-150 ease-[var(--ep-ease-out)] active:scale-[0.97] ${
										encMode === mode
											? "border-blue-600 bg-blue-600 text-white"
											: "border-line bg-surface text-fg hover:bg-surface-muted"
									}`}
								>
									{mode === "off" ? "Disabled" : mode === "all" ? "Enabled for all users" : "Selected users only"}
								</button>
							))}
						</div>

						{encMode === "selected" && (
							<div className="space-y-3 border-t border-line pt-3">
								<p className="text-xs font-medium text-fg-muted">Select users whose Drive files will be encrypted:</p>
								<div className="max-h-56 divide-y divide-line overflow-y-auto rounded-xl border border-line">
									{users.map((u) => (
										<label key={u.id} className="flex cursor-pointer items-center justify-between px-3 py-2 text-xs hover:bg-surface-muted">
											<span>
												<strong className="text-fg">{u.name}</strong> <span className="text-fg-muted">({u.email})</span>
											</span>
											<Checkbox
												checked={encUserIds.includes(u.id)}
												onChange={() => toggleEncUser(u.id)}
											/>
										</label>
									))}
								</div>
								<button
									type="button"
									disabled={savingEnc}
									onClick={() => void saveEncryption("selected", encUserIds)}
									className="whitespace-nowrap rounded-full bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-blue-700 active:scale-[0.97] disabled:opacity-50"
								>
									<TextStateSwap
										activeKey={savingEnc ? "saving" : encSaved ? "saved" : "idle"}
										states={{ idle: "Save encryption policy", saving: "Saving…", saved: "Saved" }}
									/>
								</button>
							</div>
						)}
					</section>

					<section data-ow-highlight="drive-encryption" className="space-y-4 rounded-2xl border border-line bg-surface p-5">
						<div className="flex flex-wrap items-start justify-between gap-3">
							<div>
								<h2 className="text-base font-semibold text-fg">{t("admin.driveVersionLimit")}</h2>
								<p className="mt-0.5 max-w-xl text-xs text-fg-muted">{t("admin.driveVersionLimitHint")}</p>
							</div>
							{versionsSaved && <Badge className="ep-success-pulse">{t("common.saved")}</Badge>}
						</div>
						<div className="flex flex-wrap items-end gap-4">
							<label className="space-y-1 text-xs font-medium text-fg-muted">
								<span className="block">{t("drive.versionLimit")}</span>
								<input
									type="number" min={0} max={1000} value={versionMax}
									onChange={(event) => setVersionMax(Number(event.target.value))}
									className="h-9 w-28 rounded-lg border border-line bg-surface px-2.5 text-sm text-fg focus:border-blue-600 focus:outline-none"
								/>
							</label>
							<label className="space-y-1 text-xs font-medium text-fg-muted">
								<span className="block">{t("admin.driveVersionMaxAge")}</span>
								<input
									type="number" min={0} max={3650} value={versionMaxAge}
									onChange={(event) => setVersionMaxAge(Number(event.target.value))}
									className="h-9 w-28 rounded-lg border border-line bg-surface px-2.5 text-sm text-fg focus:border-blue-600 focus:outline-none"
								/>
							</label>
							<button
								type="button"
								disabled={savingVersions}
								onClick={() => void saveVersionLimit()}
								className="whitespace-nowrap rounded-full bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-blue-700 active:scale-[0.97] disabled:opacity-50"
							>
								<TextStateSwap
									activeKey={savingVersions ? "saving" : versionsSaved ? "saved" : "idle"}
									states={{ idle: t("common.save"), saving: "…", saved: t("common.saved") }}
								/>
							</button>
						</div>
					</section>

					<ModuleAccessMatrixCard modules={modules} users={users} />
				</>
			)}
		</div>
	);
}
