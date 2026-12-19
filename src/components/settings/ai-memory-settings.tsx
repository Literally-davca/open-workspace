"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { Alert, Badge, Button, confirmDestructive, DateField, EmptyState, Input, Select, SettingRow, Skeleton, Switch, Textarea } from "@/design-system";
import {
	ASSISTANT_LENGTHS,
	ASSISTANT_TONES,
	CONSENT_FEATURES,
	CONSENT_SOURCES,
	MEMORY_APPS,
	MEMORY_KINDS,
	type AiMemory,
	type AssistantPreferences,
	type MemoryConsents,
	type MemoryPolicy,
} from "@/lib/agent/memory/memory-utils";

type ExtractionState = {
	source: string;
	cursorAt: number;
	lastRunAt: number | null;
	lastStatus: string | null;
	processedTotal: number;
	storedTotal: number;
	proposedTotal: number;
};

type MemoryState = {
	available: boolean;
	reason: string | null;
	isAdmin: boolean;
	policy: MemoryPolicy;
	preferences: AssistantPreferences;
	consents: MemoryConsents;
	memories: AiMemory[];
	extraction?: ExtractionState[];
};

type MemoryForm = { text: string; kind: string; scope: string; app: string; expires: string };
const emptyForm: MemoryForm = { text: "", kind: "fact", scope: "global", app: "mail", expires: "" };

/** Settings > AI memory: memories, consents, assistant personalisation, admin policy. */
export function AiMemorySettings() {
	const { t } = useLanguage();
	const [state, setState] = useState<MemoryState | null>(null);
	const [form, setForm] = useState<MemoryForm>(emptyForm);
	const [editing, setEditing] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	const refresh = useCallback(() => {
		fetch("/api/agent/memory")
			.then(async (response) => {
				if (!response.ok) throw new Error(t("aiMemory.loadFailed"));
				setState((await response.json()) as MemoryState);
			})
			.catch(() => setError(t("aiMemory.loadFailed")));
	}, [t]);
	useEffect(refresh, [refresh]);

	async function request(path: string, init?: RequestInit) {
		const response = await fetch(path, {
			...init,
			headers: { "content-type": "application/json", ...init?.headers },
		});
		const data = (await response.json().catch(() => null)) as {
			error?: string;
			extraction?: { processed: number; stored: number; proposed: number };
		} | null;
		if (!response.ok) throw new Error(data?.error ?? t("aiMemory.requestFailed"));
		return data;
	}

	async function run(action: () => Promise<void>) {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			await action();
			refresh();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : t("aiMemory.requestFailed"));
		} finally {
			setBusy(false);
		}
	}

	if (!state) return error ? <Alert tone="danger">{error}</Alert> : <Skeleton className="h-40" />;

	const proposed = state.memories.filter((memory) => memory.status === "proposed");
	const active = state.memories.filter((memory) => memory.status === "active");
	const preferences = state.preferences;

	const savePreferences = (next: AssistantPreferences) =>
		run(async () => {
			await request("/api/agent/memory", { method: "PUT", body: JSON.stringify({ type: "preferences", value: next }) });
			setNotice(t("aiMemory.saved"));
		});
	const saveConsents = (next: MemoryConsents) => {
		const anyMemoryOn = next.memory.chat || next.memory.mail || next.memory.document;
		const normalized: MemoryConsents = anyMemoryOn
			? {
					...next,
					memory: { ...next.memory, chat: true },
					promptUse: { ...next.promptUse, chat: true },
				}
			: next;
		return run(async () => {
			await request("/api/agent/memory", { method: "PUT", body: JSON.stringify({ type: "consents", value: normalized }) });
		});
	};
	const runExtraction = (action: "extract-now" | "backfill", source: "mail" | "document") =>
		run(async () => {
			const data = await request("/api/agent/memory", {
				method: "POST",
				body: JSON.stringify({ action, source }),
			});
			const outcome = data?.extraction;
			if (outcome) {
				setNotice(t("aiMemory.extraction.done", {
					processed: outcome.processed, stored: outcome.stored, proposed: outcome.proposed,
				}));
			}
		});
	const savePolicy = (next: MemoryPolicy) =>
		run(async () => {
			await request("/api/agent/memory", { method: "PUT", body: JSON.stringify({ type: "policy", value: next }) });
			setNotice(t("aiMemory.saved"));
		});

	const submitMemory = () =>
		run(async () => {
			const body = {
				text: form.text,
				kind: form.kind,
				scope: form.scope,
				app: form.scope === "app" ? form.app : null,
				expiresAt: form.expires ? new Date(`${form.expires}T23:59:59`).getTime() : null,
			};
			if (editing) {
				await request("/api/agent/memory", { method: "PATCH", body: JSON.stringify({ id: editing, ...body }) });
			} else {
				await request("/api/agent/memory", { method: "POST", body: JSON.stringify(body) });
			}
			setForm(emptyForm);
			setEditing(null);
			setNotice(t("aiMemory.saved"));
		});

	const startEdit = (memory: AiMemory) => {
		setEditing(memory.id);
		setForm({
			text: memory.text,
			kind: memory.kind,
			scope: memory.scope,
			app: memory.app ?? "mail",
			expires: memory.expiresAt ? new Date(memory.expiresAt).toISOString().slice(0, 10) : "",
		});
	};

	const memoryRow = (memory: AiMemory) => (
		<li key={memory.id} className="flex items-start justify-between gap-3 rounded-xl border border-border px-3 py-2.5">
			<div className="min-w-0">
				<p className="text-sm text-fg">{memory.text}</p>
				<p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
					<Badge>{t(`aiMemory.kind.${memory.kind}`)}</Badge>
					<Badge>{memory.scope === "app" ? memory.app : t("aiMemory.memories.scope.global")}</Badge>
					{memory.sensitivity === "sensitive" && <Badge>{t("aiMemory.memories.sensitive")}</Badge>}
					<span>{t("aiMemory.memories.source", { source: t(`aiMemory.source.${memory.source}`) })}</span>
					{memory.expiresAt && <span>· {t("aiMemory.memories.expires")}: {new Date(memory.expiresAt).toLocaleDateString()}</span>}
				</p>
			</div>
			<div className="flex shrink-0 gap-1">
				{memory.status === "proposed" && (
					<Button size="sm" disabled={busy} onClick={() => run(async () => {
						await request("/api/agent/memory", { method: "PATCH", body: JSON.stringify({ id: memory.id, status: "active" }) });
					})}>
						{t("aiMemory.memories.approve")}
					</Button>
				)}
				<Button size="sm" variant="ghost" disabled={busy} onClick={() => startEdit(memory)}>
					{t("aiMemory.memories.edit")}
				</Button>
				<Button size="sm" variant="ghost" disabled={busy} onClick={() => run(async () => {
					await request(`/api/agent/memory?id=${encodeURIComponent(memory.id)}`, { method: "DELETE" });
				})}>
					{t("aiMemory.memories.delete")}
				</Button>
			</div>
		</li>
	);

	return (
		<div className="space-y-6">
			{!state.available && state.reason && (
				<Alert tone="warning">
					<strong>{t("aiMemory.unavailable")}.</strong> {state.reason}
				</Alert>
			)}
			{error && <Alert tone="danger">{error}</Alert>}
			{notice && <p role="status" className="text-sm text-fg-muted">{notice}</p>}

			<section className="space-y-3">
				<h2 className="text-base font-semibold text-fg">{t("aiMemory.preferences.title")}</h2>
				<SettingRow label={t("aiMemory.preferences.name")} description={t("aiMemory.preferences.nameHint")}>
					<Input
						value={preferences.assistantName}
						maxLength={40}
						className="w-56"
						onChange={(event) => setState({ ...state, preferences: { ...preferences, assistantName: event.target.value } })}
						onBlur={() => savePreferences(preferences)}
					/>
				</SettingRow>
				<SettingRow label={t("aiMemory.preferences.tone")}>
					<Select
						aria-label={t("aiMemory.preferences.tone")}
						value={preferences.tone}
						containerClassName="w-56"
						onChange={(event) => savePreferences({ ...preferences, tone: event.target.value as AssistantPreferences["tone"] })}
					>
						{ASSISTANT_TONES.map((tone) => (
							<option key={tone} value={tone}>{t(`aiMemory.preferences.tone.${tone}`)}</option>
						))}
					</Select>
				</SettingRow>
				<SettingRow label={t("aiMemory.preferences.length")}>
					<Select
						aria-label={t("aiMemory.preferences.length")}
						value={preferences.length}
						containerClassName="w-56"
						onChange={(event) => savePreferences({ ...preferences, length: event.target.value as AssistantPreferences["length"] })}
					>
						{ASSISTANT_LENGTHS.map((length) => (
							<option key={length} value={length}>{t(`aiMemory.preferences.length.${length}`)}</option>
						))}
					</Select>
				</SettingRow>
				<SettingRow label={t("aiMemory.preferences.formality")}>
					<div className="flex w-64 items-center gap-2">
						<span className="text-xs text-fg-muted">{t("aiMemory.preferences.formalityCasual")}</span>
						<input
							type="range"
							min={0}
							max={100}
							step={5}
							aria-label={t("aiMemory.preferences.formality")}
							value={preferences.formality}
							className="min-w-0 flex-1 accent-blue-600"
							onChange={(event) => setState({ ...state, preferences: { ...preferences, formality: Number(event.target.value) } })}
							onPointerUp={() => savePreferences(preferences)}
							onKeyUp={() => savePreferences(preferences)}
						/>
						<span className="text-xs text-fg-muted">{t("aiMemory.preferences.formalityFormal")}</span>
					</div>
				</SettingRow>
				<SettingRow label={t("aiMemory.preferences.instructions")} description={t("aiMemory.preferences.instructionsHint")}>
					<Textarea
						value={preferences.customInstructions}
						maxLength={1000}
						rows={3}
						className="w-72"
						onChange={(event) => setState({ ...state, preferences: { ...preferences, customInstructions: event.target.value } })}
						onBlur={() => savePreferences(preferences)}
					/>
				</SettingRow>
			</section>

			<section className="space-y-3">
				<div>
					<h2 className="text-base font-semibold text-fg">{t("aiMemory.consents.title")}</h2>
					<p className="text-sm text-fg-muted">{t("aiMemory.consents.description")}</p>
				</div>
				{CONSENT_FEATURES.map((feature) => (
					<SettingRow key={feature} label={t(`aiMemory.consents.${feature}`)}>
						<div className="flex flex-wrap gap-4">
							{CONSENT_SOURCES.map((source) => (
								<label key={source} className="flex items-center gap-2 text-sm text-fg-body">
									<Switch
										checked={state.consents[feature][source]}
										disabled={busy}
										aria-label={`${t(`aiMemory.consents.${feature}`)} ${t(`aiMemory.consents.${source}`)}`}
										onCheckedChange={(checked) =>
											saveConsents({ ...state.consents, [feature]: { ...state.consents[feature], [source]: checked } })
										}
									/>
									{t(`aiMemory.consents.${source}`)}
								</label>
							))}
						</div>
					</SettingRow>
				))}
			</section>

			<section className="space-y-3">
				<div>
					<h2 className="text-base font-semibold text-fg">{t("aiMemory.extraction.title")}</h2>
					<p className="text-sm text-fg-muted">{t("aiMemory.extraction.description")}</p>
				</div>
				{(["mail", "document"] as const).map((source) => {
					const extraction = state.extraction?.find((entry) => entry.source === source);
					const enabled = state.consents.memory[source] && state.consents.autoExtract[source];
					return (
						<SettingRow
							key={source}
							label={t(`aiMemory.consents.${source}`)}
							description={enabled
								? `${t("aiMemory.extraction.status", {
									processed: extraction?.processedTotal ?? 0,
									stored: extraction?.storedTotal ?? 0,
									proposed: extraction?.proposedTotal ?? 0,
								})} · ${extraction?.lastRunAt
									? t("aiMemory.extraction.lastRun", { date: new Date(extraction.lastRunAt).toLocaleString() })
									: t("aiMemory.extraction.never")}`
								: t("aiMemory.extraction.enableFirst")}
						>
							<div className="flex flex-wrap gap-2">
								<Button size="sm" disabled={busy || !enabled || !state.available} onClick={() => runExtraction("extract-now", source)}>
									{t("aiMemory.extraction.runNow")}
								</Button>
								<Button size="sm" variant="ghost" disabled={busy || !enabled || !state.available} onClick={() => runExtraction("backfill", source)}>
									{t("aiMemory.extraction.backfill")}
								</Button>
							</div>
						</SettingRow>
					);
				})}
				<p className="text-xs text-fg-muted">{t("aiMemory.extraction.backfillHint")}</p>
			</section>

			<section className="space-y-3">
				<h2 className="text-base font-semibold text-fg">{t("aiMemory.memories.title")}</h2>
				{proposed.length > 0 && (
					<>
						<h3 className="text-sm font-medium text-fg-body">{t("aiMemory.memories.proposed")}</h3>
						<ul className="space-y-2">{proposed.map(memoryRow)}</ul>
					</>
				)}
				{active.length === 0 && proposed.length === 0 ? (
					<EmptyState>{t("aiMemory.memories.empty")}</EmptyState>
				) : (
					<ul className="space-y-2">{active.map(memoryRow)}</ul>
				)}

				<div className="space-y-2 rounded-xl border border-border p-3">
					<Input
						value={form.text}
						maxLength={500}
						placeholder={t("aiMemory.memories.placeholder")}
						aria-label={t("aiMemory.memories.add")}
						onChange={(event) => setForm({ ...form, text: event.target.value })}
					/>
					<div className="flex flex-wrap items-end gap-2">
						<label className="text-xs text-fg-muted">
							{t("aiMemory.memories.kind")}
							<Select aria-label={t("aiMemory.memories.kind")} value={form.kind} containerClassName="mt-1 w-36" onChange={(event) => setForm({ ...form, kind: event.target.value })}>
								{MEMORY_KINDS.map((kind) => (
									<option key={kind} value={kind}>{t(`aiMemory.kind.${kind}`)}</option>
								))}
							</Select>
						</label>
						<label className="text-xs text-fg-muted">
							{t("aiMemory.memories.scope")}
							<Select aria-label={t("aiMemory.memories.scope")} value={form.scope} containerClassName="mt-1 w-44" onChange={(event) => setForm({ ...form, scope: event.target.value })}>
								<option value="global">{t("aiMemory.memories.scope.global")}</option>
								<option value="app">{t("aiMemory.memories.scope.app")}</option>
							</Select>
						</label>
						{form.scope === "app" && (
							<label className="text-xs text-fg-muted">
								{t("aiMemory.memories.app")}
								<Select aria-label={t("aiMemory.memories.app")} value={form.app} containerClassName="mt-1 w-36" onChange={(event) => setForm({ ...form, app: event.target.value })}>
									{MEMORY_APPS.map((app) => (
										<option key={app} value={app}>{app}</option>
									))}
								</Select>
							</label>
						)}
						<label className="text-xs text-fg-muted">
							{t("aiMemory.memories.expires")}
							<DateField value={form.expires} containerClassName="mt-1 flex w-40" onChange={(event) => setForm({ ...form, expires: event.target.value })} />
						</label>
						<Button disabled={busy || form.text.trim().length < 3 || !state.available} onClick={submitMemory}>
							{editing ? t("aiMemory.memories.save") : t("aiMemory.memories.add")}
						</Button>
						{editing && (
							<Button variant="ghost" disabled={busy} onClick={() => { setEditing(null); setForm(emptyForm); }}>
								{t("aiMemory.memories.cancel")}
							</Button>
						)}
					</div>
				</div>

				<div className="flex flex-wrap gap-2">
					<Button variant="ghost" onClick={() => { window.location.href = "/api/agent/memory?export=1"; }}>
						{t("aiMemory.memories.export")}
					</Button>
					<Button
						variant="ghost"
						disabled={busy || state.memories.length === 0}
						onClick={async () => {
							if (await confirmDestructive(t("aiMemory.memories.deleteAllConfirm"))) {
								await run(async () => {
									await request("/api/agent/memory?all=1", { method: "DELETE" });
								});
							}
						}}
					>
						{t("aiMemory.memories.deleteAll")}
					</Button>
				</div>
			</section>

			{state.isAdmin && (
				<section className="space-y-3">
					<div>
						<h2 className="text-base font-semibold text-fg">{t("aiMemory.policy.title")}</h2>
						<p className="text-sm text-fg-muted">{t("aiMemory.policy.description")}</p>
					</div>
					<SettingRow label={t("aiMemory.policy.enabled")}>
						<Switch checked={state.policy.enabled} disabled={busy} aria-label={t("aiMemory.policy.enabled")} onCheckedChange={(checked) => savePolicy({ ...state.policy, enabled: checked })} />
					</SettingRow>
					<SettingRow label={t("aiMemory.policy.allowAutoExtract")}>
						<Switch checked={state.policy.allowAutoExtract} disabled={busy} aria-label={t("aiMemory.policy.allowAutoExtract")} onCheckedChange={(checked) => savePolicy({ ...state.policy, allowAutoExtract: checked })} />
					</SettingRow>
					<SettingRow label={t("aiMemory.policy.allowSensitive")}>
						<Switch checked={state.policy.allowSensitive} disabled={busy} aria-label={t("aiMemory.policy.allowSensitive")} onCheckedChange={(checked) => savePolicy({ ...state.policy, allowSensitive: checked })} />
					</SettingRow>
					<SettingRow label={t("aiMemory.policy.maxPerUser")}>
						<Input
							type="number"
							min={1}
							max={5000}
							value={state.policy.maxMemoriesPerUser}
							className="w-28"
							onChange={(event) => setState({ ...state, policy: { ...state.policy, maxMemoriesPerUser: Number(event.target.value) } })}
							onBlur={() => savePolicy(state.policy)}
						/>
					</SettingRow>
					<SettingRow label={t("aiMemory.policy.retentionDays")}>
						<Input
							type="number"
							min={0}
							max={3650}
							value={state.policy.retentionDays}
							className="w-28"
							onChange={(event) => setState({ ...state, policy: { ...state.policy, retentionDays: Number(event.target.value) } })}
							onBlur={() => savePolicy(state.policy)}
						/>
					</SettingRow>
				</section>
			)}
		</div>
	);
}
