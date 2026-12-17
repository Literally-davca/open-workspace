"use client";

import { useCallback, useEffect, useState } from "react";
import { FileText, Folder } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { authFetch } from "@/lib/auth/client";

/*
 * Settings → AI documents: the opt-in face of document context chat.
 * Nothing is indexed by default; the user picks files/folders here, sees the
 * size/cost estimate first, and confirms with consent. The status card shows
 * what is indexed, what is stale, and lets them remove sources or revoke
 * consent (which deletes the whole index).
 */

type RagPolicy = {
	enabled: boolean; allowSharedFiles: boolean; requireConsent: boolean; embeddingMode: "local" | "bm25";
	maxFilesPerUser: number; maxTotalBytes: number; maxChunksPerQuery: number; maxPromptTokens: number;
};
type RagSource = { id: string; itemId: string; kind: string; name: string; status: string; fileCount: number; chunkCount: number; error: string | null; lastIndexedAt: number | null };
type RagStatus = {
	policy: RagPolicy; consented: boolean; consentAt: number | null; sources: RagSource[];
	totals: { documents: number; chunks: number; bytes: number; lastIndexedAt: number | null };
	staleFiles: number;
	documents: { itemId: string; name: string; status: string; chunkCount: number; size: number; error: string | null }[];
};
type RagEstimate = {
	fileCount: number; totalBytes: number; estimatedChunks: number; estimatedIndexBytes: number;
	embeddingCostUsd: number; maxPromptTokensPerQuery: number; exceedsFileLimit: boolean; exceedsSizeLimit: boolean; skippedShared: number;
};
type DriveItem = { id: string; kind: "file" | "folder"; name: string; size: number; ownerId: string };
type SearchChunk = { citation: string; score: number; text: string };

const formatBytes = (bytes: number) => bytes < 1024 ? `${bytes} B`
	: bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB`
	: `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

async function request<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await authFetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
	const body = (await response.json().catch(() => ({}))) as { error?: string };
	if (!response.ok) throw new Error(body.error || "Request failed");
	return body as T;
}

export function RagSettings() {
	const { t } = useLanguage();
	const [status, setStatus] = useState<RagStatus | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [view, setView] = useState<"my" | "shared">("my");
	const [folder, setFolder] = useState<{ id: string; name: string } | null>(null);
	const [items, setItems] = useState<DriveItem[]>([]);
	const [selected, setSelected] = useState<Map<string, string>>(new Map());
	const [estimate, setEstimate] = useState<RagEstimate | null>(null);
	const [consent, setConsent] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [hits, setHits] = useState<SearchChunk[] | null>(null);

	const loadStatus = useCallback(async () => {
		setStatus(await request<RagStatus>("/api/rag"));
	}, []);

	useEffect(() => {
		void loadStatus().catch((failure) => setError(failure instanceof Error ? failure.message : t("rag.loadFailed")));
	}, [loadStatus, t]);

	useEffect(() => {
		const url = folder ? `/api/drive/items?parent=${encodeURIComponent(folder.id)}` : `/api/drive/items?view=${view}`;
		void request<{ items: DriveItem[] }>(url)
			.then((data) => setItems(data.items))
			.catch(() => setItems([]));
	}, [view, folder]);

	const act = async (run: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			await run();
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t("rag.requestFailed"));
		} finally {
			setBusy(false);
		}
	};

	const toggle = (item: DriveItem, checked: boolean) => {
		setEstimate(null);
		setSelected((current) => {
			const next = new Map(current);
			if (checked) next.set(item.id, item.name);
			else next.delete(item.id);
			return next;
		});
	};

	if (!status) return <p className="text-sm text-neutral-500">{error ?? t("rag.loading")}</p>;
	const { policy } = status;

	return <div className="space-y-4">
		{error && <p role="alert" className="text-sm text-red-700">{error}</p>}
		{notice && <p role="status" className="text-sm text-neutral-700">{notice}</p>}
		{!policy.enabled && <Card className="rounded-3xl border-0 bg-white p-6"><CardContent className="p-0 text-sm text-neutral-600">{t("rag.disabledByAdmin")}</CardContent></Card>}

		<Card className="rounded-3xl border-0 bg-white p-6">
			<CardHeader className="py-0"><CardTitle>{t("rag.statusTitle")}</CardTitle>
				<CardDescription>{t("rag.statusDescription")}</CardDescription></CardHeader>
			<CardContent className="space-y-3 pt-4 text-sm">
				<p>{t("rag.totals", { documents: status.totals.documents, chunks: status.totals.chunks, size: formatBytes(status.totals.bytes) })}</p>
				<p className="text-neutral-500">
					{status.totals.lastIndexedAt ? t("rag.lastIndexed", { date: new Date(status.totals.lastIndexedAt).toLocaleString() }) : t("rag.neverIndexed")}
					{status.staleFiles > 0 ? ` · ${t("rag.stale", { count: status.staleFiles })}` : ""}
					{` · ${t("rag.perQuery", { chunks: policy.maxChunksPerQuery, tokens: policy.maxPromptTokens })}`}
				</p>
				{status.sources.length > 0 && <ul className="space-y-2">
					{status.sources.map((source) => <li key={source.id} className="flex items-center justify-between gap-3 rounded-xl border border-neutral-200 px-3 py-2">
						<span className="min-w-0 truncate">{source.kind === "folder" ? <Folder className="mr-1 inline h-4 w-4" /> : <FileText className="mr-1 inline h-4 w-4" />}{source.name}
							<span className="text-neutral-500"> · {t("rag.sourceMeta", { files: source.fileCount, status: source.status })}</span></span>
						<Button type="button" variant="outline" disabled={busy} onClick={() => void act(async () => {
							setStatus(await request<RagStatus>(`/api/rag/sources/${encodeURIComponent(source.id)}`, { method: "DELETE" }));
						})}>{t("rag.remove")}</Button>
					</li>)}
				</ul>}
				{status.documents.some((doc) => doc.status !== "indexed") && <ul className="space-y-1 text-neutral-500">
					{status.documents.filter((doc) => doc.status !== "indexed").map((doc) => <li key={doc.itemId}>{doc.name}: {doc.error ?? doc.status}</li>)}
				</ul>}
				<div className="flex flex-wrap gap-2">
					<Button type="button" disabled={busy || !status.sources.length} onClick={() => void act(async () => {
						const data = await request<{ status: RagStatus; indexedFiles: number; chunks: number }>("/api/rag/reindex", { method: "POST", body: "{}" });
						setStatus(data.status);
						setNotice(t("rag.indexed", { files: data.indexedFiles, chunks: data.chunks }));
					})}>{t("rag.reindex")}</Button>
					{status.consented && <Button type="button" variant="outline" disabled={busy} onClick={() => void act(async () => {
						setStatus(await request<RagStatus>("/api/rag/consent", { method: "PUT", body: JSON.stringify({ consent: false }) }));
						setSelected(new Map());
						setEstimate(null);
						setConsent(false);
						setNotice(t("rag.revoked"));
					})}>{t("rag.revoke")}</Button>}
				</div>
			</CardContent>
		</Card>

		{policy.enabled && <Card className="rounded-3xl border-0 bg-white p-6">
			<CardHeader className="py-0"><CardTitle>{t("rag.pickTitle")}</CardTitle>
				<CardDescription>{t("rag.pickDescription", { files: policy.maxFilesPerUser, size: formatBytes(policy.maxTotalBytes) })}</CardDescription></CardHeader>
			<CardContent className="space-y-3 pt-4 text-sm">
				<div className="flex flex-wrap items-center gap-2">
					<Button type="button" variant={view === "my" && !folder ? "default" : "outline"} onClick={() => { setView("my"); setFolder(null); }}>{t("rag.myDrive")}</Button>
					<Button type="button" variant={view === "shared" && !folder ? "default" : "outline"} disabled={!policy.allowSharedFiles} onClick={() => { setView("shared"); setFolder(null); }}>{t("rag.sharedWithMe")}</Button>
					{folder && <Button type="button" variant="outline" onClick={() => setFolder(null)}>← {folder.name}</Button>}
				</div>
				<ul className="max-h-72 space-y-1 overflow-y-auto rounded-xl border border-neutral-200 p-2">
					{items.length === 0 && <li className="px-2 py-1 text-neutral-500">{t("rag.emptyFolder")}</li>}
					{items.map((item) => <li key={item.id} className="flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-neutral-50">
						<Checkbox checked={selected.has(item.id)} onChange={(event) => toggle(item, event.target.checked)} aria-label={item.name} />
						{item.kind === "folder"
							? <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => setFolder({ id: item.id, name: item.name })}><Folder className="mr-1 inline h-4 w-4" />{item.name}</button>
							: <span className="min-w-0 flex-1 truncate"><FileText className="mr-1 inline h-4 w-4" />{item.name}</span>}
						{item.kind === "file" && <span className="text-xs text-neutral-500">{formatBytes(item.size)}</span>}
					</li>)}
				</ul>
				{selected.size > 0 && <p className="text-neutral-600">{t("rag.selected", { count: selected.size })}: {[...selected.values()].join(", ")}</p>}
				{estimate && <div className="rounded-xl bg-neutral-50 p-3">
					<p>{t("rag.estimate", { files: estimate.fileCount, size: formatBytes(estimate.totalBytes), chunks: estimate.estimatedChunks, indexSize: formatBytes(estimate.estimatedIndexBytes), tokens: estimate.maxPromptTokensPerQuery })}</p>
					<p className="text-neutral-500">{t("rag.estimateCost")}</p>
					{estimate.skippedShared > 0 && <p className="text-amber-700">{t("rag.skippedShared", { count: estimate.skippedShared })}</p>}
					{(estimate.exceedsFileLimit || estimate.exceedsSizeLimit) && <p className="text-red-700">{t("rag.exceedsLimit")}</p>}
				</div>}
				{policy.requireConsent && !status.consented && <label className="flex items-start gap-2">
					<Checkbox checked={consent} onChange={(event) => setConsent(event.target.checked)} />
					<span>{t("rag.consentLabel")}</span>
				</label>}
				<div className="flex flex-wrap gap-2">
					<Button type="button" variant="outline" disabled={busy || !selected.size} onClick={() => void act(async () => {
						setEstimate(await request<RagEstimate>("/api/rag/estimate", { method: "POST", body: JSON.stringify({ itemIds: [...selected.keys()] }) }));
					})}>{t("rag.estimateButton")}</Button>
					<Button type="button" disabled={busy || !selected.size || !estimate || estimate.exceedsFileLimit || estimate.exceedsSizeLimit || (policy.requireConsent && !status.consented && !consent)} onClick={() => void act(async () => {
						const data = await request<{ status: RagStatus; indexedFiles: number; chunks: number; skipped: { name: string; reason: string }[] }>("/api/rag/index", {
							method: "POST", body: JSON.stringify({ itemIds: [...selected.keys()], consent }),
						});
						setStatus(data.status);
						setSelected(new Map());
						setEstimate(null);
						setNotice(`${t("rag.indexed", { files: data.indexedFiles, chunks: data.chunks })}${data.skipped.length ? ` ${t("rag.skippedList", { list: data.skipped.map((entry) => `${entry.name} (${entry.reason})`).join(", ") })}` : ""}`);
					})}>{busy ? t("rag.indexing") : t("rag.indexButton")}</Button>
				</div>
				{selected.size > 0 && !estimate && <p className="text-xs text-neutral-500">{t("rag.estimateFirst")}</p>}
			</CardContent>
		</Card>}

		{policy.enabled && status.totals.documents > 0 && <Card className="rounded-3xl border-0 bg-white p-6">
			<CardHeader className="py-0"><CardTitle>{t("rag.testTitle")}</CardTitle>
				<CardDescription>{t("rag.testDescription")}</CardDescription></CardHeader>
			<CardContent className="space-y-3 pt-4 text-sm">
				<div className="flex gap-2">
					<Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("rag.testPlaceholder")} />
					<Button type="button" disabled={busy || query.trim().length < 2} onClick={() => void act(async () => {
						const data = await request<{ found: boolean; chunks?: SearchChunk[] }>("/api/rag/search", { method: "POST", body: JSON.stringify({ query }) });
						setHits(data.found ? data.chunks ?? [] : []);
					})}>{t("rag.testButton")}</Button>
				</div>
				{hits !== null && (hits.length === 0
					? <p className="text-neutral-600">{t("rag.notFound")}</p>
					: <ul className="space-y-2">{hits.map((hit, index) => <li key={index} className="rounded-xl border border-neutral-200 p-3">
						<p className="font-medium">{hit.citation} <span className="text-xs text-neutral-500">{hit.score}</span></p>
						<p className="mt-1 whitespace-pre-wrap text-neutral-600">{hit.text.slice(0, 400)}</p>
					</li>)}</ul>)}
			</CardContent>
		</Card>}
	</div>;
}
