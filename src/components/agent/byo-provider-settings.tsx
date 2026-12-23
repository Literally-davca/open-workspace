"use client";

/*
 * Personal AI provider key (BYO) in Assistant settings. The key is sent
 * once over the session API and stored encrypted server-side; it is never
 * shown again. Shown only when the admin policy allows personal keys.
 */

import { useCallback, useEffect, useState } from "react";
import { Button, Input, Select, Switch } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";

type Policy = { allowedPresets: string[]; allowUserByoKeys: boolean; allowFallbackToInstance: boolean };
type Saved = { preset: string; baseUrl: string; model: string; enabled: boolean; hasApiKey: boolean } | null;

export function ByoProviderSettings() {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [policy, setPolicy] = useState<Policy | null>(null);
	const [saved, setSaved] = useState<Saved>(null);
	const [encryptionReady, setEncryptionReady] = useState(true);
	const [preset, setPreset] = useState("openai");
	const [baseUrl, setBaseUrl] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [model, setModel] = useState("");
	const [enabled, setEnabled] = useState(true);
	const [busy, setBusy] = useState(false);
	const [status, setStatus] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const res = await authFetch("/api/profile/ai-provider", { cache: "no-store" });
			if (!res.ok) return;
			const data = (await res.json()) as { policy?: Policy; provider?: Saved; encryptionReady?: boolean };
			setPolicy(data.policy ?? null);
			setSaved(data.provider ?? null);
			setEncryptionReady(data.encryptionReady !== false);
			if (data.provider) {
				setPreset(data.provider.preset);
				setBaseUrl(data.provider.baseUrl);
				setModel(data.provider.model);
				setEnabled(data.provider.enabled);
			}
		} catch {
			// Settings stay hidden on transient errors.
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	if (!policy?.allowUserByoKeys) return null;

	async function save() {
		setBusy(true);
		setStatus(null);
		try {
			const res = await authFetch("/api/profile/ai-provider", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ preset, baseUrl, apiKey, model, enabled }),
			});
			const data = (await res.json().catch(() => ({}))) as { error?: string };
			if (!res.ok) throw new Error(data.error || (isCs ? "Nepodařilo se uložit klíč" : "Could not save the key"));
			setApiKey("");
			setStatus(isCs ? "Osobní klíč uložen. Tvé dotazy teď běží přes něj." : "Personal key saved. Your requests now run on it.");
			await load();
		} catch (err) {
			setStatus(err instanceof Error ? err.message : "Failed");
		} finally {
			setBusy(false);
		}
	}

	async function remove() {
		setBusy(true);
		try {
			await authFetch("/api/profile/ai-provider", { method: "DELETE" });
			setSaved(null);
			setApiKey("");
			setStatus(isCs ? "Osobní klíč smazán." : "Personal key deleted.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="space-y-3 border-t border-line pt-4">
			<div>
				<p className="font-medium">{isCs ? "Osobní AI klíč (BYO)" : "Personal AI key (BYO)"}</p>
				<p className="text-xs text-fg-muted">
					{isCs
						? "Když je zapnutý, asistent volá model přes tvůj klíč a tvůj účet u poskytovatele."
						: "When enabled, the assistant calls the model with your key and your provider account."}
					{policy.allowFallbackToInstance
						? ""
						: isCs
							? " Bez osobního klíče asistent model nezavolá."
							: " Without a personal key the assistant cannot call a model."}
				</p>
			</div>
			{!encryptionReady ? (
				<p className="text-xs text-amber-700">
					{isCs
						? "Server nemá nastavený šifrovací klíč (AI_BYO_ENCRYPTION_KEY / DRIVE_ENCRYPTION_KEY), klíč zatím nejde uložit."
						: "The server has no encryption key configured (AI_BYO_ENCRYPTION_KEY / DRIVE_ENCRYPTION_KEY), so a key cannot be saved yet."}
				</p>
			) : null}
			<label className="block">
				{isCs ? "Poskytovatel" : "Provider"}
				<Select containerClassName="mt-2 flex w-full" value={preset} onChange={(e) => setPreset(e.target.value)}>
					{policy.allowedPresets.filter((p) => p !== "cloudflare").map((p) => (
						<option key={p} value={p}>{p}</option>
					))}
				</Select>
			</label>
			{preset === "custom" ? (
				<label className="block">
					{isCs ? "Base URL (HTTPS)" : "Base URL (HTTPS)"}
					<Input className="mt-2" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://llm.example.com/v1" />
				</label>
			) : null}
			<label className="block">
				{isCs ? "API klíč" : "API key"}
				<Input
					className="mt-2"
					type="password"
					autoComplete="new-password"
					value={apiKey}
					onChange={(e) => setApiKey(e.target.value)}
					placeholder={saved?.hasApiKey ? (isCs ? "Uloženo — nech prázdné pro ponechání" : "Saved — leave empty to keep") : ""}
				/>
			</label>
			<label className="block">
				Model
				<Input className="mt-2" value={model} onChange={(e) => setModel(e.target.value)} placeholder="gpt-4o-mini" />
			</label>
			<div className="flex items-center justify-between gap-3">
				<span>{isCs ? "Používat osobní klíč" : "Use my personal key"}</span>
				<Switch checked={enabled} onCheckedChange={setEnabled} aria-label={isCs ? "Používat osobní klíč" : "Use my personal key"} />
			</div>
			<div className="flex flex-wrap gap-2">
				<Button type="button" size="sm" disabled={busy || !encryptionReady || !model.trim() || (!apiKey.trim() && !saved?.hasApiKey)} onClick={() => void save()}>
					{isCs ? "Uložit klíč" : "Save key"}
				</Button>
				{saved ? (
					<Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void remove()}>
						{isCs ? "Smazat klíč" : "Delete key"}
					</Button>
				) : null}
			</div>
			{status ? <p className="text-xs text-fg-muted">{status}</p> : null}
		</div>
	);
}
