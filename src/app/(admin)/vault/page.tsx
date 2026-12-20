"use client";

/*
 * OpenVault admin screen: overview + indexing, retention policies, legal
 * holds, index search, exports and the retention dry-run/purge. All data
 * comes from /api/vault/*, which is admin-only and module-gated; a 403
 * here just renders the admin-only note.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useLanguage } from "@/components/language-provider";
import { Checkbox } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import { vaultText, type VaultStringKey } from "@/lib/vault/i18n";

const inputClass =
	"w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-fg outline-none transition-colors focus:border-accent";
const labelClass = "mb-1 block text-xs font-medium text-fg-secondary";
const primaryButton =
	"inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-on-fill transition-[transform,background-color] duration-150 hover:bg-primary-hover active:scale-[0.97] disabled:opacity-50";
const ghostButton =
	"inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-surface-muted active:scale-[0.97] disabled:opacity-50";
const cardClass = "rounded-2xl border border-line bg-surface p-4";
const tabClass = (active: boolean) =>
	`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
		active ? "bg-primary text-on-fill" : "border border-line text-fg hover:bg-surface-muted"
	}`;

type Policy = { source: string; enabled: boolean; retentionDays: number | null };
type Hold = {
	id: string; userId: string | null; source: string; itemId: string | null; reason: string;
	createdBy: string; createdAt: number; releasedBy: string | null; releasedAt: number | null;
};
type ExportRow = { id: string; createdBy: string; createdAt: number; itemCount: number; manifestHash: string; downloadCount: number };
type UserRow = { id: string; email: string; name: string };
type ItemRow = {
	id: string; source: string; sourceItemId: string; ownerId: string; title: string;
	participants: string; itemCreatedAt: number; held: boolean; retentionDays?: number;
};
type Overview = {
	policies: Policy[];
	counts: { source: string; state: string; count: number }[];
	lastIndexedAt: number | null;
	holds: Hold[];
	exports: ExportRow[];
	users: UserRow[];
};

type Tab = "overview" | "policies" | "holds" | "search" | "exports" | "retention";
const SOURCES = ["mail", "drive", "chat", "ai"] as const;

export default function VaultPage() {
	const { locale } = useLanguage();
	const v = useCallback(
		(key: VaultStringKey, vars?: Record<string, string | number>) => vaultText(locale, key, vars),
		[locale],
	);
	const [tab, setTab] = useState<Tab>("overview");
	const [data, setData] = useState<Overview | null>(null);
	const [forbidden, setForbidden] = useState(false);
	const [notice, setNotice] = useState("");
	const [busy, setBusy] = useState(false);
	const [policyDrafts, setPolicyDrafts] = useState<Record<string, { enabled: boolean; retentionDays: string }>>({});
	const [holdForm, setHoldForm] = useState({ userId: "", source: "all", itemId: "", reason: "" });
	const [searchForm, setSearchForm] = useState({ q: "", source: "", ownerId: "" });
	const [results, setResults] = useState<ItemRow[] | null>(null);
	const [candidates, setCandidates] = useState<ItemRow[] | null>(null);
	const [loadError, setLoadError] = useState(false);
	const [indexBusy, setIndexBusy] = useState(false);
	const [indexResult, setIndexResult] = useState<{
		captured: Record<string, number>;
		skipped: string[];
		errors: { source: string; error: string }[];
		ranAt: number;
	} | null>(null);
	const [searchMessage, setSearchMessage] = useState("");
	const [searchedForm, setSearchedForm] = useState<{ q: string; source: string; ownerId: string } | null>(null);
	const noticeRef = useRef<HTMLDivElement>(null);

	const load = useCallback(async () => {
		let response: Response;
		try {
			response = await authFetch("/api/vault/overview");
		} catch {
			// A failed load used to leave the page on "Loading…" forever.
			setLoadError(true);
			return;
		}
		if (response.status === 403) {
			setForbidden(true);
			return;
		}
		if (!response.ok) {
			setLoadError(true);
			return;
		}
		setLoadError(false);
		const overview = (await response.json()) as Overview;
		setData(overview);
		setPolicyDrafts(
			Object.fromEntries(
				overview.policies.map((policy) => [
					policy.source,
					{ enabled: policy.enabled, retentionDays: policy.retentionDays === null ? "" : String(policy.retentionDays) },
				]),
			),
		);
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const showNotice = useCallback((message: string, ok: boolean) => {
		setNotice(message);
		if (ok) toast.success(message);
		else toast.error(message);
		requestAnimationFrame(() => noticeRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
	}, []);

	const act = async (run: () => Promise<Response>, done?: (response: Response) => Promise<string>) => {
		setBusy(true);
		setNotice("");
		try {
			const response = await run();
			if (!response.ok) {
				const body = (await response.json().catch(() => ({}))) as { error?: string };
				showNotice(body.error ?? v("vault.error"), false);
				return;
			}
			showNotice(done ? await done(response) : v("vault.saved"), true);
			await load();
		} catch {
			showNotice(v("vault.error"), false);
		} finally {
			setBusy(false);
		}
	};

	const runIndex = async () => {
		if (indexBusy) return;
		setIndexBusy(true);
		setIndexResult(null);
		setNotice("");
		try {
			const response = await authFetch("/api/vault/index", { method: "POST" });
			if (!response.ok) {
				const body = (await response.json().catch(() => ({}))) as { error?: string };
				showNotice(body.error ?? v("vault.error"), false);
				return;
			}
			const result = (await response.json()) as NonNullable<typeof indexResult>;
			setIndexResult(result);
			const summary = Object.entries(result.captured)
				.map(([source, count]) => `${source}: ${count}`)
				.join(", ");
			// Skipped (disabled) and failed sources are part of the result
			// panel below; the toast says whether it was a clean run.
			if (result.errors.length) showNotice(v("vault.indexPartial"), false);
			else showNotice(v("vault.indexDone", { summary: summary || "0" }), true);
			await load();
		} catch {
			showNotice(v("vault.error"), false);
		} finally {
			setIndexBusy(false);
		}
	};

	const savePolicy = (source: string) => {
		const draft = policyDrafts[source];
		if (!draft) return;
		const days = draft.retentionDays.trim();
		if (days !== "" && (!/^\d+$/.test(days) || Number(days) < 1 || Number(days) > 36500)) {
			showNotice(v("vault.policyRetentionInvalid"), false);
			return;
		}
		void act(() =>
			authFetch("/api/vault/policies", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					source,
					enabled: draft.enabled,
					retentionDays: draft.retentionDays.trim() === "" ? null : Number(draft.retentionDays),
				}),
			}),
		);
	};

	const createHold = () =>
		void act(() =>
			authFetch("/api/vault/holds", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					userId: holdForm.userId || null,
					source: holdForm.source,
					itemId: holdForm.itemId.trim() || null,
					reason: holdForm.reason,
				}),
			}),
		);

	const releaseHold = (id: string) => {
		if (!window.confirm(v("vault.holdReleaseConfirm"))) return;
		void act(() => authFetch(`/api/vault/holds/${id}/release`, { method: "POST" }));
	};

	const runSearch = async () => {
		if (!searchForm.q.trim() && !searchForm.source && !searchForm.ownerId.trim()) {
			// Empty search used to return the newest 100 items as "results".
			setResults(null);
			setSearchedForm(null);
			setSearchMessage(v("vault.searchEmptyQuery"));
			toast.error(v("vault.searchEmptyQuery"));
			return;
		}
		setBusy(true);
		setSearchMessage("");
		try {
			const params = new URLSearchParams();
			if (searchForm.q.trim()) params.set("q", searchForm.q.trim());
			if (searchForm.source) params.set("source", searchForm.source);
			if (searchForm.ownerId.trim()) params.set("ownerId", searchForm.ownerId.trim());
			const response = await authFetch(`/api/vault/search?${params.toString()}`);
			if (response.ok) {
				const body = (await response.json()) as { items: ItemRow[] };
				setResults(body.items);
				setSearchedForm({ ...searchForm });
			} else {
				const body = (await response.json().catch(() => ({}))) as { error?: string };
				setSearchMessage(body.error ?? v("vault.error"));
				toast.error(body.error ?? v("vault.error"));
			}
		} catch {
			setSearchMessage(v("vault.error"));
			toast.error(v("vault.error"));
		} finally {
			setBusy(false);
		}
	};
	const resultsStale =
		results !== null &&
		searchedForm !== null &&
		(searchedForm.q !== searchForm.q || searchedForm.source !== searchForm.source || searchedForm.ownerId !== searchForm.ownerId);

	const exportResults = () => {
		if (!results?.length || resultsStale) return;
		void act(
			() =>
				authFetch("/api/vault/exports", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ itemIds: results.map((item) => item.id) }),
				}),
			async (response) => {
				const created = (await response.json()) as { itemCount: number };
				return v("vault.exportCreated", { count: created.itemCount });
			},
		);
	};

	const downloadExport = async (id: string) => {
		const response = await authFetch(`/api/vault/exports/${id}/download`);
		if (!response.ok) {
			showNotice(v("vault.error"), false);
			return;
		}
		const blob = await response.blob();
		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download = `openvault-export-${id}.json`;
		link.click();
		URL.revokeObjectURL(url);
		await load();
	};

	const loadCandidates = useCallback(async () => {
		const response = await authFetch("/api/vault/retention");
		if (response.ok) {
			const body = (await response.json()) as { candidates: ItemRow[] };
			setCandidates(body.candidates);
		}
	}, []);

	useEffect(() => {
		if (tab === "retention") void loadCandidates();
	}, [tab, loadCandidates]);

	const purge = () => {
		if (!window.confirm(v("vault.retentionPurgeConfirm"))) return;
		void act(
			() => authFetch("/api/vault/retention/purge", { method: "POST" }),
			async (response) => {
				const result = (await response.json()) as { purged: number; heldSkipped: number };
				await loadCandidates();
				return v("vault.retentionPurged", { count: result.purged, held: result.heldSkipped });
			},
		);
	};

	const fmtDate = (ms: number) => new Date(ms).toLocaleString(locale);
	const userLabel = (id: string | null) => {
		if (!id) return "—";
		const user = data?.users.find((candidate) => candidate.id === id);
		return user ? `${user.name} (${user.email})` : id;
	};
	const indexedTotal = (data?.counts ?? [])
		.filter((row) => row.state === "indexed")
		.reduce((sum, row) => sum + row.count, 0);
	const activeHolds = (data?.holds ?? []).filter((hold) => hold.releasedAt === null).length;

	const tabs: { id: Tab; label: VaultStringKey }[] = [
		{ id: "overview", label: "vault.overview" },
		{ id: "policies", label: "vault.policies" },
		{ id: "holds", label: "vault.holds" },
		{ id: "search", label: "vault.search" },
		{ id: "exports", label: "vault.exports" },
		{ id: "retention", label: "vault.retention" },
	];

	return (
		<div className="space-y-6">
			<div>
				<h1 className="text-2xl font-medium text-fg md:text-3xl">{v("vault.title")}</h1>
			</div>
				<div>
					<p className="text-sm text-fg-muted">{v("vault.subtitle")}</p>
					<p className="mt-1 text-xs text-fg-muted">{v("vault.notBackup")}</p>
				</div>

				{forbidden ? (
					<div className={cardClass}>{v("vault.forbidden")}</div>
				) : loadError && !data ? (
					<div className={cardClass} role="alert">
						<p>{v("vault.loadFailed")}</p>
						<button type="button" className={`${primaryButton} mt-3`} onClick={() => void load()}>
							{v("vault.retry")}
						</button>
					</div>
				) : !data ? (
					<div className={cardClass}>{v("vault.loading")}</div>
				) : (
					<>
						<div className="flex flex-wrap gap-2" role="tablist" aria-label={v("vault.title")}>
							{[...new Map(tabs.map((entry) => [entry.id, entry])).values()].map((entry) => (
								<button
									key={entry.id}
									type="button"
									role="tab"
									aria-selected={tab === entry.id}
									className={tabClass(tab === entry.id)}
									onClick={() => setTab(entry.id)}
								>
									{v(entry.label)}
								</button>
							))}
						</div>
						{notice && (
							<div ref={noticeRef} className={`${cardClass} scroll-mt-24`} role="status">
								{notice}
							</div>
						)}

						{tab === "overview" && (
							<div className="space-y-4">
								<div className="grid gap-4 sm:grid-cols-2">
									<div className={cardClass}>
										<div className="text-xs text-fg-muted">{v("vault.indexedItems")}</div>
										<div className="mt-1 text-2xl font-semibold">{indexedTotal}</div>
										<div className="mt-2 space-y-1 text-xs text-fg-muted">
											{data.policies.map((policy) => {
												const indexed = data.counts.find((row) => row.source === policy.source && row.state === "indexed")?.count ?? 0;
												const purged = data.counts.find((row) => row.source === policy.source && row.state === "purged")?.count ?? 0;
												return (
													<div key={policy.source}>
														{v(`vault.source.${policy.source}` as VaultStringKey)}: {indexed}
														{purged > 0 ? ` · purged: ${purged}` : ""}
														{!policy.enabled ? ` · ${v("vault.sourceDisabled")}` : ""}
													</div>
												);
											})}
										</div>
										<p className="mt-2 text-xs text-fg-muted">
											{data.lastIndexedAt
												? v("vault.indexLast", { date: fmtDate(data.lastIndexedAt) })
												: v("vault.indexNever")}
										</p>
									</div>
									<div className={cardClass}>
										<div className="text-xs text-fg-muted">{v("vault.activeHolds")}</div>
										<div className="mt-1 text-2xl font-semibold">{activeHolds}</div>
									</div>
								</div>
								<div className={cardClass} aria-live="polite">
									<button type="button" className={primaryButton} disabled={indexBusy} onClick={() => void runIndex()}>
										{indexBusy ? v("vault.indexing") : v("vault.runIndex")}
									</button>
									{indexBusy && <p className="mt-2 text-sm text-fg-muted">{v("vault.indexRunning")}</p>}
									{indexResult && !indexBusy && (
										<ul className="mt-3 space-y-1 text-sm">
											{Object.entries(indexResult.captured).map(([source, count]) => (
												<li key={source}>
													{v("vault.indexSourceDone", {
														source: v(`vault.source.${source}` as VaultStringKey),
														count,
													})}
												</li>
											))}
											{indexResult.skipped.map((source) => (
												<li key={source} className="text-fg-muted">
													{v("vault.indexSkipped", { source: v(`vault.source.${source}` as VaultStringKey) })}
												</li>
											))}
											{indexResult.errors.map((entry) => (
												<li key={entry.source} className="text-red-700 dark:text-red-300">
													{v("vault.indexSourceError", {
														source: v(`vault.source.${entry.source}` as VaultStringKey),
														error: entry.error,
													})}
												</li>
											))}
										</ul>
									)}
								</div>
							</div>
						)}

						{tab === "policies" && (
							<div className="space-y-4">
								{data.policies.map((policy) => {
									const draft = policyDrafts[policy.source] ?? { enabled: policy.enabled, retentionDays: "" };
									return (
										<div key={policy.source} className={cardClass}>
											<div className="font-medium">{v(`vault.source.${policy.source}` as VaultStringKey)}</div>
											{policy.source === "ai" && (
												<p className="mt-1 text-xs text-fg-muted">{v("vault.policyAiNote")}</p>
											)}
											<div className="mt-3 flex flex-wrap items-end gap-4">
												<label className="flex items-center gap-2 text-sm">
													<Checkbox
														checked={draft.enabled}
														onChange={(event) =>
															setPolicyDrafts((prev) => ({
																...prev,
																[policy.source]: { ...draft, enabled: event.target.checked },
															}))
														}
													/>
													{v("vault.policyEnabled")}
												</label>
												<div className="w-64">
													<label className={labelClass}>{v("vault.policyRetentionDays")}</label>
													<input
														className={inputClass}
														inputMode="numeric"
														value={draft.retentionDays}
														onChange={(event) =>
															setPolicyDrafts((prev) => ({
																...prev,
																[policy.source]: { ...draft, retentionDays: event.target.value },
															}))
														}
													/>
												</div>
												<button type="button" className={primaryButton} disabled={busy} onClick={() => savePolicy(policy.source)}>
													{v("vault.save")}
												</button>
											</div>
										</div>
									);
								})}
							</div>
						)}

						{tab === "holds" && (
							<div className="space-y-4">
								<div className={cardClass}>
									<div className="font-medium">{v("vault.holdNew")}</div>
									<div className="mt-3 grid gap-3 sm:grid-cols-2">
										<div>
											<label className={labelClass}>{v("vault.holdUser")}</label>
											<select
												className={inputClass}
												value={holdForm.userId}
												onChange={(event) => setHoldForm({ ...holdForm, userId: event.target.value })}
											>
												<option value="">—</option>
												{data.users.map((user) => (
													<option key={user.id} value={user.id}>
														{user.name} ({user.email})
													</option>
												))}
											</select>
										</div>
										<div>
											<label className={labelClass}>{v("vault.holdSource")}</label>
											<select
												className={inputClass}
												value={holdForm.source}
												onChange={(event) => setHoldForm({ ...holdForm, source: event.target.value })}
											>
												<option value="all">{v("vault.source.all")}</option>
												{SOURCES.map((source) => (
													<option key={source} value={source}>
														{v(`vault.source.${source}` as VaultStringKey)}
													</option>
												))}
											</select>
										</div>
										<div>
											<label className={labelClass}>{v("vault.holdItem")}</label>
											<input
												className={inputClass}
												value={holdForm.itemId}
												onChange={(event) => setHoldForm({ ...holdForm, itemId: event.target.value })}
											/>
										</div>
										<div>
											<label className={labelClass}>{v("vault.holdReason")}</label>
											<input
												className={inputClass}
												value={holdForm.reason}
												onChange={(event) => setHoldForm({ ...holdForm, reason: event.target.value })}
											/>
										</div>
									</div>
									<button
										type="button"
										className={`${primaryButton} mt-4`}
										disabled={busy || holdForm.reason.trim().length < 3}
										onClick={createHold}
									>
										{v("vault.holdCreate")}
									</button>
									{holdForm.reason.trim().length < 3 && (
										<p className="mt-2 text-xs text-fg-muted">{v("vault.holdReasonHint")}</p>
									)}
								</div>
								{data.holds.length === 0 && <div className={cardClass}>{v("vault.holdEmpty")}</div>}
								{data.holds.map((hold) => (
									<div key={hold.id} className={cardClass}>
										<div className="flex flex-wrap items-center gap-2">
											<span className={`rounded-full px-2 py-0.5 text-xs font-medium ${hold.releasedAt === null ? "bg-amber-100 text-amber-900" : "bg-surface-muted text-fg-muted"}`}>
												{hold.releasedAt === null ? v("vault.holdActive") : v("vault.holdReleased")}
											</span>
											<span className="text-sm font-medium">
												{userLabel(hold.userId)} · {v(`vault.source.${hold.source}` as VaultStringKey)}
												{hold.itemId ? ` · ${hold.itemId}` : ""}
											</span>
											{hold.releasedAt === null && (
												<button type="button" className={`${ghostButton} ml-auto`} disabled={busy} onClick={() => releaseHold(hold.id)}>
													{v("vault.holdRelease")}
												</button>
											)}
										</div>
										<p className="mt-2 text-sm">{hold.reason}</p>
										<p className="mt-1 text-xs text-fg-muted">
											{v("vault.holdPlacedBy", { user: userLabel(hold.createdBy), date: fmtDate(hold.createdAt) })}
											{hold.releasedAt !== null &&
												` · ${v("vault.holdReleasedBy", { user: userLabel(hold.releasedBy), date: fmtDate(hold.releasedAt) })}`}
										</p>
									</div>
								))}
							</div>
						)}

						{tab === "search" && (
							<div className="space-y-4">
								<div className={cardClass}>
									<div className="grid gap-3 sm:grid-cols-3">
										<div className="sm:col-span-1">
											<label className={labelClass}>{v("vault.searchQuery")}</label>
											<input
												className={inputClass}
												value={searchForm.q}
												onChange={(event) => setSearchForm({ ...searchForm, q: event.target.value })}
												onKeyDown={(event) => event.key === "Enter" && void runSearch()}
											/>
										</div>
										<div>
											<label className={labelClass}>{v("vault.holdSource")}</label>
											<select
												className={inputClass}
												value={searchForm.source}
												onChange={(event) => setSearchForm({ ...searchForm, source: event.target.value })}
											>
												<option value="">{v("vault.source.all")}</option>
												{SOURCES.map((source) => (
													<option key={source} value={source}>
														{v(`vault.source.${source}` as VaultStringKey)}
													</option>
												))}
											</select>
										</div>
										<div>
											<label className={labelClass}>{v("vault.searchOwner")}</label>
											<select
												className={inputClass}
												value={searchForm.ownerId}
												onChange={(event) => setSearchForm({ ...searchForm, ownerId: event.target.value })}
											>
												<option value="">—</option>
												{data.users.map((user) => (
													<option key={user.id} value={user.id}>
														{user.name} ({user.email})
													</option>
												))}
											</select>
										</div>
									</div>
									<p className="mt-3 text-xs text-fg-muted">{v("vault.searchHint")}</p>
									{searchMessage && (
										<p role="alert" className="mt-2 rounded-xl bg-amber-100 px-3 py-2 text-sm text-amber-900">
											{searchMessage}
										</p>
									)}
									<div className="mt-4 flex gap-2">
										<button type="button" className={primaryButton} disabled={busy} onClick={() => void runSearch()}>
											{v("vault.searchButton")}
										</button>
										{results && results.length > 0 && (
											<button type="button" className={ghostButton} disabled={busy || resultsStale} onClick={exportResults}>
												{v("vault.exportSelection")}
											</button>
										)}
									</div>
								</div>
								{results !== null && (
									<p className="text-sm text-fg-muted" aria-live="polite">
										{v("vault.searchResults", { count: results.length })}
										{resultsStale ? ` · ${v("vault.searchStale")}` : ""}
									</p>
								)}
								{results !== null && results.length === 0 && <div className={cardClass}>{v("vault.searchEmpty")}</div>}
								{(results ?? []).map((item) => (
									<div key={item.id} className={cardClass}>
										<div className="flex flex-wrap items-center gap-2">
											<span className="text-sm font-medium">{item.title || item.sourceItemId}</span>
											{item.held && (
												<span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">
													{v("vault.held")}
												</span>
											)}
										</div>
										<p className="mt-1 text-xs text-fg-muted">
											{v(`vault.source.${item.source}` as VaultStringKey)} · {userLabel(item.ownerId)} ·{" "}
											{fmtDate(item.itemCreatedAt)}
											{item.participants ? ` · ${item.participants}` : ""}
										</p>
									</div>
								))}
							</div>
						)}

						{tab === "exports" && (
							<div className="space-y-4">
								{data.exports.length === 0 && <div className={cardClass}>{v("vault.exportsEmpty")}</div>}
								{data.exports.map((row) => (
									<div key={row.id} className={cardClass}>
										<div className="flex flex-wrap items-center gap-2">
											<span className="text-sm font-medium">{v("vault.exportItems", { count: row.itemCount })}</span>
											<span className="text-xs text-fg-muted">
												{userLabel(row.createdBy)} · {fmtDate(row.createdAt)}
											</span>
											<button type="button" className={`${ghostButton} ml-auto`} onClick={() => void downloadExport(row.id)}>
												{v("vault.exportDownload")}
											</button>
										</div>
										<p className="mt-1 break-all text-xs text-fg-muted">
											{v("vault.exportHash")}: {row.manifestHash}
										</p>
									</div>
								))}
							</div>
						)}

						{tab === "retention" && (
							<div className="space-y-4">
								<div className={cardClass}>
									<p className="text-sm text-fg-muted">{v("vault.retentionIntro")}</p>
									<button
										type="button"
										className={`${primaryButton} mt-3`}
										disabled={busy || !candidates?.length}
										onClick={purge}
									>
										{v("vault.retentionPurge")}
									</button>
								</div>
								{candidates !== null && candidates.length === 0 && (
									<div className={cardClass}>{v("vault.retentionEmpty")}</div>
								)}
								{(candidates ?? []).map((item) => (
									<div key={item.id} className={cardClass}>
										<div className="text-sm font-medium">{item.title || item.sourceItemId}</div>
										<p className="mt-1 text-xs text-fg-muted">
											{v(`vault.source.${item.source}` as VaultStringKey)} · {userLabel(item.ownerId)} ·{" "}
											{fmtDate(item.itemCreatedAt)}
										</p>
									</div>
								))}
							</div>
						)}
					</>
				)}
		</div>
	);
}
