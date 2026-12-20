"use client";

import { useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { Select } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import { w1 } from "@/lib/workspace/forms-admin-i18n";
import type { AiUsageAggregate, AiUsageResponse } from "./types";
import { formatEstimatedUsd, formatTokenCount } from "./utils";

/** Wave 1: per-user/module/model breakdown, CSV export and monthly limits. */
export function AiUsageDetailSection({ data, onReload }: { data: AiUsageResponse; onReload: () => void }) {
	const { locale } = useLanguage();
	const [limitUser, setLimitUser] = useState("");
	const [tokenLimit, setTokenLimit] = useState("");
	const [costLimit, setCostLimit] = useState("");
	const [error, setError] = useState<string | null>(null);
	if (!data.detail) return null;

	const table = (title: string, rows: AiUsageAggregate[], keyLabel: string) => (
		<section className="overflow-x-auto rounded-2xl bg-white">
			<h2 className="px-4 pt-4 text-sm font-semibold text-neutral-900">{title}</h2>
			<table className="w-full min-w-[560px] text-left text-sm">
				<thead className="text-xs font-semibold uppercase tracking-wide text-neutral-500">
					<tr>
						<th scope="col" className="px-4 py-2">{keyLabel}</th>
						<th scope="col" className="px-4 py-2 text-right">req</th>
						<th scope="col" className="px-4 py-2 text-right">in</th>
						<th scope="col" className="px-4 py-2 text-right">out</th>
						<th scope="col" className="px-4 py-2 text-right">total</th>
						<th scope="col" className="px-4 py-2 text-right">USD</th>
					</tr>
				</thead>
				<tbody className="divide-y divide-neutral-100">
					{rows.map((row) => (
						<tr key={row.key || "(none)"}>
							<td className="max-w-64 break-all px-4 py-2">
								{row.label || row.key || w1(locale, "admin.aiUsage.unknownUser")}
							</td>
							<td className="px-4 py-2 text-right tabular-nums">{formatTokenCount(row.requests)}</td>
							<td className="px-4 py-2 text-right tabular-nums">{formatTokenCount(row.inputTokens)}</td>
							<td className="px-4 py-2 text-right tabular-nums">{formatTokenCount(row.outputTokens)}</td>
							<td className="px-4 py-2 text-right tabular-nums">{formatTokenCount(row.totalTokens)}</td>
							<td className="px-4 py-2 text-right tabular-nums">
								{row.unpricedRequests >= row.requests ? "—" : formatEstimatedUsd(row.costUsdMicros)}
							</td>
						</tr>
					))}
					{rows.length === 0 && (
						<tr>
							<td colSpan={6} className="px-4 py-6 text-center text-neutral-500">—</td>
						</tr>
					)}
				</tbody>
			</table>
		</section>
	);

	async function saveLimit() {
		if (!limitUser) return;
		setError(null);
		try {
			const res = await authFetch("/api/admin/ai-usage", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					userId: limitUser,
					monthlyTokenLimit: tokenLimit.trim() ? Math.max(0, Math.floor(Number(tokenLimit))) : null,
					monthlyCostLimitUsdMicros: costLimit.trim()
						? Math.max(0, Math.round(Number(costLimit) * 1_000_000))
						: null,
				}),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			onReload();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Save failed");
		}
	}

	const limitFor = (userId: string) => data.limits?.find((limit) => limit.userId === userId);

	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center gap-3">
				<a
					href="/api/admin/ai-usage?format=csv"
					className="rounded-full border border-neutral-200 bg-white px-3.5 py-1.5 text-xs font-medium text-neutral-800 hover:bg-neutral-50"
				>
					{w1(locale, "admin.aiUsage.exportCsv")}
				</a>
				<p className="text-xs text-neutral-500">{w1(locale, "admin.aiUsage.detailNote")}</p>
			</div>
			{table(w1(locale, "admin.aiUsage.byUser"), data.detail.byUser, w1(locale, "admin.aiUsage.user"))}
			{table(w1(locale, "admin.aiUsage.byModule"), data.detail.byModule, w1(locale, "admin.aiUsage.module"))}
			{table(w1(locale, "admin.aiUsage.byModel"), data.detail.byModel, "Model")}
			<section className="rounded-2xl bg-white p-5">
				<h2 className="text-sm font-semibold text-neutral-900">{w1(locale, "admin.aiUsage.limits")}</h2>
				{error && (
					<p role="alert" className="mt-2 text-sm text-red-700">{error}</p>
				)}
				<ul className="mt-2 space-y-1 text-sm text-neutral-700">
					{(data.limits ?? []).map((limit) => (
						<li key={limit.userId}>
							{data.users?.find((u) => u.id === limit.userId)?.label ?? limit.userId}:{" "}
							{limit.monthlyTokenLimit !== null ? `${formatTokenCount(limit.monthlyTokenLimit)} tok` : "∞ tok"} ·{" "}
							{limit.monthlyCostLimitUsdMicros !== null
								? formatEstimatedUsd(limit.monthlyCostLimitUsdMicros)
								: "∞ USD"}
						</li>
					))}
				</ul>
				<div className="mt-3 flex flex-wrap items-center gap-2">
					<Select
						value={limitUser}
						onChange={(e) => {
							setLimitUser(e.target.value);
							const existing = limitFor(e.target.value);
							setTokenLimit(existing?.monthlyTokenLimit != null ? String(existing.monthlyTokenLimit) : "");
							setCostLimit(
								existing?.monthlyCostLimitUsdMicros != null
									? String(existing.monthlyCostLimitUsdMicros / 1_000_000)
									: "",
							);
						}}
						className="h-9 px-1 text-sm"
					>
						<option value="">{w1(locale, "admin.aiUsage.user")}…</option>
						{(data.users ?? []).map((user) => (
							<option key={user.id} value={user.id}>{user.label}</option>
						))}
					</Select>
					<input
						type="number"
						min={0}
						value={tokenLimit}
						onChange={(e) => setTokenLimit(e.target.value)}
						placeholder={w1(locale, "admin.aiUsage.tokenLimit")}
						aria-label={w1(locale, "admin.aiUsage.tokenLimit")}
						className="w-44 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-sm"
					/>
					<input
						type="number"
						min={0}
						step="0.01"
						value={costLimit}
						onChange={(e) => setCostLimit(e.target.value)}
						placeholder={w1(locale, "admin.aiUsage.costLimit")}
						aria-label={w1(locale, "admin.aiUsage.costLimit")}
						className="w-44 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-sm"
					/>
					<button
						type="button"
						disabled={!limitUser}
						onClick={() => void saveLimit()}
						className="rounded-full border border-neutral-200 px-3.5 py-1.5 text-xs font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-40"
					>
						{w1(locale, "admin.org.save")}
					</button>
				</div>
			</section>
		</div>
	);
}
