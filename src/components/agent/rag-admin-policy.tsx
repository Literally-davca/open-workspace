"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { authFetch } from "@/lib/auth/client";

/*
 * Admin policy for document context chat (RAG), on the Agent admin page:
 * master switch, shared-file and consent rules, embedding mode (local
 * hashing embeddings vs BM25-only), and the per-user / per-query caps that
 * bound index size and prompt tokens. Purging deletes every user's index.
 */

type RagPolicy = {
	enabled: boolean; allowSharedFiles: boolean; requireConsent: boolean; embeddingMode: "local" | "bm25";
	maxFilesPerUser: number; maxTotalBytes: number; maxChunksPerQuery: number; maxPromptTokens: number;
};

export function RagAdminPolicy() {
	const { t } = useLanguage();
	const [policy, setPolicy] = useState<RagPolicy | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		void authFetch("/api/admin/rag")
			.then(async (response) => {
				if (!response.ok) throw new Error(t("ragAdmin.loadFailed"));
				setPolicy(((await response.json()) as { policy: RagPolicy }).policy);
			})
			.catch((error) => setStatus(error instanceof Error ? error.message : t("ragAdmin.loadFailed")));
	}, [t]);

	if (!policy) {
		return <Card className="rounded-3xl border-0 bg-white p-6"><CardContent className="p-0 text-sm text-neutral-500">{status ?? t("rag.loading")}</CardContent></Card>;
	}

	const save = async (purge = false) => {
		setSaving(true);
		setStatus(null);
		try {
			const response = await authFetch("/api/admin/rag", {
				method: "PUT", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...policy, purge }),
			});
			const body = (await response.json().catch(() => ({}))) as { policy?: RagPolicy; error?: string };
			if (!response.ok || !body.policy) throw new Error(body.error || t("ragAdmin.saveFailed"));
			setPolicy(body.policy);
			setStatus(purge ? t("ragAdmin.purged") : t("ragAdmin.saved"));
		} catch (error) {
			setStatus(error instanceof Error ? error.message : t("ragAdmin.saveFailed"));
		} finally {
			setSaving(false);
		}
	};

	const toggle = (label: string, hint: string, checked: boolean, onChange: (value: boolean) => void) => (
		<div className="flex items-center justify-between gap-4">
			<div><p className="font-medium text-neutral-900">{label}</p><p className="mt-1 text-sm text-neutral-500">{hint}</p></div>
			<Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
		</div>
	);
	const number = (label: string, value: number, min: number, max: number, onChange: (value: number) => void) => (
		<div className="space-y-2">
			<Label>{label}</Label>
			<Input type="number" min={min} max={max} value={value}
				onChange={(event) => onChange(Math.min(max, Math.max(min, Number(event.target.value) || min)))} />
		</div>
	);

	return <Card className="rounded-3xl border-0 bg-white p-6">
		<CardHeader className="py-0"><CardTitle>{t("ragAdmin.title")}</CardTitle>
			<CardDescription>{t("ragAdmin.description")}</CardDescription></CardHeader>
		<CardContent className="space-y-5 pt-6">
			{toggle(t("ragAdmin.enable"), t("ragAdmin.enableHint"), policy.enabled, (enabled) => setPolicy({ ...policy, enabled }))}
			{toggle(t("ragAdmin.allowShared"), t("ragAdmin.allowSharedHint"), policy.allowSharedFiles, (allowSharedFiles) => setPolicy({ ...policy, allowSharedFiles }))}
			{toggle(t("ragAdmin.requireConsent"), t("ragAdmin.requireConsentHint"), policy.requireConsent, (requireConsent) => setPolicy({ ...policy, requireConsent }))}
			<div className="space-y-2">
				<Label htmlFor="rag-embedding-mode">{t("ragAdmin.embeddingMode")}</Label>
				<Select id="rag-embedding-mode" containerClassName="h-10 w-full rounded-md px-0 shadow-sm shadow-neutral-200/50" className="px-3 text-sm"
					value={policy.embeddingMode} onChange={(event) => setPolicy({ ...policy, embeddingMode: event.target.value as RagPolicy["embeddingMode"] })}>
					<option value="local">{t("ragAdmin.embeddingLocal")}</option>
					<option value="bm25">{t("ragAdmin.embeddingBm25")}</option>
				</Select>
				<p className="text-xs text-neutral-500">{t("ragAdmin.embeddingHint")}</p>
			</div>
			<div className="grid gap-4 sm:grid-cols-2">
				{number(t("ragAdmin.maxFiles"), policy.maxFilesPerUser, 1, 2000, (maxFilesPerUser) => setPolicy({ ...policy, maxFilesPerUser }))}
				{number(t("ragAdmin.maxTotalMb"), Math.round(policy.maxTotalBytes / (1024 * 1024)), 1, 2048, (mb) => setPolicy({ ...policy, maxTotalBytes: mb * 1024 * 1024 }))}
				{number(t("ragAdmin.maxChunks"), policy.maxChunksPerQuery, 6, 10, (maxChunksPerQuery) => setPolicy({ ...policy, maxChunksPerQuery }))}
				{number(t("ragAdmin.maxPromptTokens"), policy.maxPromptTokens, 800, 8000, (maxPromptTokens) => setPolicy({ ...policy, maxPromptTokens }))}
			</div>
			{status && <p role="status" className="text-sm text-neutral-700">{status}</p>}
			<div className="flex flex-wrap gap-2">
				<Button type="button" disabled={saving} onClick={() => void save()}>{saving ? t("common.saving") : t("ragAdmin.save")}</Button>
				<Button type="button" variant="outline" disabled={saving} onClick={() => void save(true)}>{t("ragAdmin.purge")}</Button>
			</div>
			<p className="text-xs text-neutral-500">{t("ragAdmin.purgeHint")}</p>
		</CardContent>
	</Card>;
}
