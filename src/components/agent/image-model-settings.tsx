"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { authFetch } from "@/lib/auth/client";

type ImageMode = "auto" | "custom" | "disabled";

/**
 * Admin card for the dedicated image-generation model
 * (/api/admin/agent/image-model). The endpoint existed without any
 * UI, so the "optional dedicated admin model" could not actually be
 * configured anywhere.
 */
export function ImageModelSettings() {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	const [mode, setMode] = useState<ImageMode>("auto");
	const [modelId, setModelId] = useState("");
	const [capability, setCapability] = useState<string | null>(null);
	const [loaded, setLoaded] = useState(false);
	const [saving, setSaving] = useState(false);
	const [status, setStatus] = useState<string | null>(null);

	useEffect(() => {
		let active = true;
		void authFetch("/api/admin/agent/image-model")
			.then(async (res) => {
				if (!res.ok) throw new Error(String(res.status));
				return (await res.json()) as {
					settings?: { mode?: ImageMode; modelId?: string };
					capability?: { available?: boolean; model?: string; provider?: string };
				};
			})
			.then((data) => {
				if (!active) return;
				setMode(data.settings?.mode ?? "auto");
				setModelId(data.settings?.modelId ?? "");
				setCapability(
					data.capability?.available
						? `${data.capability.provider ?? ""} · ${data.capability.model ?? ""}`.trim()
						: null,
				);
				setLoaded(true);
			})
			.catch(() => {
				if (active) setLoaded(true);
			});
		return () => {
			active = false;
		};
	}, []);

	async function save(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setSaving(true);
		setStatus(null);
		try {
			const res = await authFetch("/api/admin/agent/image-model", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode, modelId: modelId.trim() }),
			});
			const data = (await res.json().catch(() => ({}))) as {
				error?: string;
				capability?: { available?: boolean; model?: string; provider?: string };
			};
			if (!res.ok) throw new Error(data.error || String(res.status));
			setCapability(
				data.capability?.available
					? `${data.capability.provider ?? ""} · ${data.capability.model ?? ""}`.trim()
					: null,
			);
			setStatus(cs ? "Uloženo." : "Saved.");
		} catch (error) {
			setStatus(error instanceof Error ? error.message : "Error");
		} finally {
			setSaving(false);
		}
	}

	return (
		<Card data-ow-highlight="ai-image-model" className="rounded-3xl border-0 bg-white p-6">
			<CardHeader className="py-0">
				<CardTitle>{cs ? "Model pro generování obrázků" : "Image generation model"}</CardTitle>
				<CardDescription>
					{cs
						? "Automatická detekce z nastaveného AI providera, vlastní model, nebo generování obrázků vypnuté."
						: "Auto-detect from the configured AI provider, use a dedicated model, or disable image generation."}
				</CardDescription>
			</CardHeader>
			<CardContent className="pt-6">
				<form onSubmit={save} className="space-y-5">
					<div className="space-y-2">
						<Label htmlFor="agent-image-mode">{cs ? "Režim" : "Mode"}</Label>
						<Select
							id="agent-image-mode"
							containerClassName="h-10 w-full rounded-md px-0 shadow-sm shadow-neutral-200/50"
							className="px-3 text-sm"
							value={mode}
							disabled={!loaded}
							onChange={(event) => setMode(event.target.value as ImageMode)}
						>
							<option value="auto">{cs ? "Automaticky" : "Automatic"}</option>
							<option value="custom">{cs ? "Vlastní model" : "Custom model"}</option>
							<option value="disabled">{cs ? "Vypnuto" : "Disabled"}</option>
						</Select>
					</div>
					{mode === "custom" && (
						<div className="space-y-2">
							<Label htmlFor="agent-image-model-id">{cs ? "ID modelu" : "Model ID"}</Label>
							<Input
								id="agent-image-model-id"
								value={modelId}
								onChange={(event) => setModelId(event.target.value)}
								placeholder="gpt-image-1"
								required
							/>
						</div>
					)}
					<p className="text-xs text-neutral-500">
						{capability
							? cs
								? `Aktuálně dostupné: ${capability}`
								: `Currently available: ${capability}`
							: cs
								? "Generování obrázků teď není dostupné (provider ho nepodporuje, nebo je vypnuté)."
								: "Image generation is currently unavailable (unsupported by the provider, or disabled)."}
					</p>
					{status && (
						<p role="status" className="text-sm text-neutral-700">
							{status}
						</p>
					)}
					<Button type="submit" disabled={!loaded || saving || (mode === "custom" && !modelId.trim())}>
						{cs ? "Uložit" : "Save"}
					</Button>
				</form>
			</CardContent>
		</Card>
	);
}
