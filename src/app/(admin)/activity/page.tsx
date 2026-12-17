"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { ChevronLeft, ChevronRight, Download } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Badge, Button, Input, PageHeader, Panel, Select, Skeleton } from "@/design-system";
import { downloadAuditExport, fetchAuditLogs, formatAuditDate, saveAuditRetention, summarizeMetadata } from "./utils";
import type { AuditFilters } from "./types";

const CATEGORIES = ["", "auth", "share", "delete", "settings", "admin", "other"] as const;
const CATEGORY_KEYS = {
	auth: "activity.category.auth",
	share: "activity.category.share",
	delete: "activity.category.delete",
	settings: "activity.category.settings",
	admin: "activity.category.admin",
	other: "activity.category.other",
} as const;

export default function ActivityPage() {
	const { t } = useLanguage();
	const queryClient = useQueryClient();
	const [filters, setFilters] = useState<AuditFilters>({ user: "", category: "", action: "", from: "", to: "", page: 1 });
	const [retention, setRetention] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const audit = useQuery({
		queryKey: ["audit-logs", filters],
		queryFn: () => fetchAuditLogs(filters),
	});
	const rows = audit.data?.auditLogs ?? [];
	const total = audit.data?.total ?? 0;
	const pageSize = audit.data?.pageSize ?? 50;
	const pages = Math.max(1, Math.ceil(total / pageSize));
	const retentionValue = retention ?? String(audit.data?.retentionDays ?? 365);

	const update = (patch: Partial<AuditFilters>) => setFilters((current) => ({ ...current, ...patch, page: patch.page ?? 1 }));

	async function run(action: () => Promise<void>, success?: string) {
		setBusy(true);
		try {
			await action();
			if (success) toast.success(success);
		} catch {
			toast.error(t("activity.failed"));
		} finally { setBusy(false); }
	}

	return (
		<div className="space-y-6">
			<PageHeader title={t("activity.title")} description={t("activity.description")} />

			<Panel className="space-y-4">
				<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
					<label className="text-xs text-fg-muted">{t("activity.filter.user")}
						<Input value={filters.user} onChange={(event) => update({ user: event.target.value })} placeholder={t("activity.filter.userPlaceholder")} className="mt-1" aria-label={t("activity.filter.user")} />
					</label>
					<label className="text-xs text-fg-muted">{t("activity.filter.category")}
						<Select value={filters.category} onChange={(event) => update({ category: event.target.value })} className="mt-1 h-10 w-full text-sm" aria-label={t("activity.filter.category")}>
							{CATEGORIES.map((category) => (
								<option key={category || "all"} value={category}>{category ? t(CATEGORY_KEYS[category]) : t("activity.filter.all")}</option>
							))}
						</Select>
					</label>
					<label className="text-xs text-fg-muted">{t("activity.filter.action")}
						<Select value={filters.action} onChange={(event) => update({ action: event.target.value })} className="mt-1 h-10 w-full text-sm" aria-label={t("activity.filter.action")}>
							<option value="">{t("activity.filter.all")}</option>
							{(audit.data?.actions ?? []).map((action) => <option key={action} value={action}>{action}</option>)}
						</Select>
					</label>
					<label className="text-xs text-fg-muted">{t("activity.filter.from")}
						<Input type="date" value={filters.from} onChange={(event) => update({ from: event.target.value })} className="mt-1" aria-label={t("activity.filter.from")} />
					</label>
					<label className="text-xs text-fg-muted">{t("activity.filter.to")}
						<Input type="date" value={filters.to} onChange={(event) => update({ to: event.target.value })} className="mt-1" aria-label={t("activity.filter.to")} />
					</label>
				</div>
				<div className="flex flex-wrap items-end gap-3">
					<label className="text-xs text-fg-muted">{t("activity.retention")}
						<Input type="number" min={0} max={3650} value={retentionValue} onChange={(event) => setRetention(event.target.value)} className="mt-1 w-32" aria-label={t("activity.retention")} />
					</label>
					<Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => {
						await saveAuditRetention(Number(retentionValue));
						await queryClient.invalidateQueries({ queryKey: ["audit-logs"] });
					}, t("activity.retentionSaved"))}>
						{t("activity.retentionSave")}
					</Button>
					<span className="flex-1" />
					<Button type="button" variant="outline" disabled={busy} onClick={() => void run(() => downloadAuditExport(filters, "csv"))}>
						<Download className="h-4 w-4" />CSV
					</Button>
					<Button type="button" variant="outline" disabled={busy} onClick={() => void run(() => downloadAuditExport(filters, "json"))}>
						<Download className="h-4 w-4" />JSON
					</Button>
				</div>
				<p className="text-xs text-fg-muted">{t("activity.retentionHint")}</p>
			</Panel>

			<Panel asChild padding="none" className="overflow-x-auto">
				<section role="region" tabIndex={0} aria-label={t("activity.title")}>
					<table className="w-full min-w-[820px] table-fixed text-left">
						<thead className="border-b border-line-subtle bg-surface-subtle text-xs font-semibold uppercase tracking-wide text-fg-muted">
							<tr>
								<th scope="col" className="w-56 px-5 py-3">{t("activity.col.activity")}</th>
								<th scope="col" className="px-5 py-3">{t("activity.col.user")}</th>
								<th scope="col" className="px-5 py-3">{t("activity.col.detail")}</th>
								<th scope="col" className="w-48 px-5 py-3">{t("activity.col.time")}</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-line-subtle">
							{audit.isLoading && Array.from({ length: 7 }, (_, index) => (
								<tr key={index}><td className="px-5 py-4" colSpan={4}><Skeleton className="h-6 w-full" /></td></tr>
							))}
							{!audit.isLoading && rows.length === 0 && (
								<tr><td colSpan={4} className="px-5 py-4 text-sm text-fg-muted">{t("activity.none")}</td></tr>
							)}
							{rows.map((log) => (
								<tr key={log.id} className="align-top transition-colors duration-150 hover:bg-surface-subtle/70">
									<td className="px-5 py-4">
										<Badge variant="outline">{log.action}</Badge>
										<p className="mt-1 text-xs text-fg-muted">{t(CATEGORY_KEYS[log.category as keyof typeof CATEGORY_KEYS] ?? CATEGORY_KEYS.other)}</p>
									</td>
									<td className="px-5 py-4 text-sm">
										<p className="truncate">{log.actorEmail ?? "—"}</p>
										{log.targetEmail && log.targetEmail !== log.actorEmail && (
											<p className="truncate text-xs text-fg-muted">→ {log.targetEmail}</p>
										)}
									</td>
									<td className="px-5 py-4 text-xs text-fg-muted"><p className="break-words">{summarizeMetadata(log.metadata)}</p></td>
									<td className="px-5 py-4 text-sm text-fg-muted">{formatAuditDate(log.createdAt)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</section>
			</Panel>

			<div className="flex items-center justify-between text-sm text-fg-muted">
				<span>{t("activity.pageInfo", { page: filters.page, pages, total })}</span>
				<span className="flex gap-2">
					<Button type="button" variant="outline" size="sm" disabled={filters.page <= 1} onClick={() => update({ page: filters.page - 1 })} aria-label={t("activity.prev")}>
						<ChevronLeft className="h-4 w-4" />{t("activity.prev")}
					</Button>
					<Button type="button" variant="outline" size="sm" disabled={filters.page >= pages} onClick={() => update({ page: filters.page + 1 })} aria-label={t("activity.next")}>
						{t("activity.next")}<ChevronRight className="h-4 w-4" />
					</Button>
				</span>
			</div>
		</div>
	);
}
