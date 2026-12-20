"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { displayValue, type TableField, type TableRecord } from "@/lib/tables/core";
import { tablesText, type TablesStringKey } from "@/lib/tables/i18n";

type PublicTable = {
	id: string;
	name: string;
	fields: TableField[];
	records: TableRecord[];
	linked: Record<string, string>;
	people: Record<string, string>;
};
type PublicBase = { base: { name: string; description: string }; tables: PublicTable[] };

/** Public read-only share link: no session, no editing, attachment names only. */
export default function TablesPublicPage() {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: TablesStringKey, vars?: Record<string, string | number>) => tablesText(locale, key, vars),
		[locale],
	);
	const params = useParams<{ token: string }>();
	const [data, setData] = useState<PublicBase | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [tableId, setTableId] = useState<string | null>(null);

	useEffect(() => {
		fetch(`/api/tables/public/${encodeURIComponent(params.token)}`, { cache: "no-store" })
			.then(async (response) => {
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const loaded = (await response.json()) as PublicBase;
				setData(loaded);
				setTableId(loaded.tables[0]?.id ?? null);
			})
			.catch(() => setError(t("tables.publicNotFound")));
	}, [params.token, t]);

	const table = data?.tables.find((candidate) => candidate.id === tableId) ?? data?.tables[0] ?? null;

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<header className="border-b border-line bg-surface">
				<div className="mx-auto flex w-full max-w-7xl items-center gap-3 px-4 py-3 sm:px-6">
					{/* eslint-disable-next-line @next/next/no-img-element */}
					<img src={WORKSPACE_APP_ICONS.tables} alt="" aria-hidden className="h-8 w-8" />
					<div>
						<h1 className="text-base font-semibold">{data?.base.name ?? t("tables.title")}</h1>
						<p className="text-xs text-fg-muted">{t("tables.publicTitle")}</p>
					</div>
				</div>
			</header>
			<main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
				{error ? <p className="text-sm text-fg-muted">{error}</p> : null}
				{!data && !error ? <p className="text-sm text-fg-muted">…</p> : null}
				{data?.base.description ? <p className="mb-4 text-sm text-fg-muted">{data.base.description}</p> : null}
				{data && table ? (
					<>
						<div className="mb-4 flex flex-wrap gap-2">
							{data.tables.map((candidate) => (
								<button
									key={candidate.id}
									type="button"
									onClick={() => setTableId(candidate.id)}
									className={`rounded-full px-3 py-1.5 text-sm ${candidate.id === table.id ? "bg-teal-600 font-semibold text-white" : "hover:bg-surface-muted"}`}
								>
									{candidate.name}
								</button>
							))}
						</div>
						<div className="overflow-x-auto rounded-2xl border border-line bg-surface shadow-sm">
							<table className="w-full border-collapse text-sm">
								<thead>
									<tr className="border-b border-line text-left">
										{table.fields.map((field) => (
											<th key={field.id} className="whitespace-nowrap px-3 py-2 font-medium">
												{field.name}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{table.records.map((record) => (
										<tr key={record.id} className="border-b border-line/60 last:border-0">
											{table.fields.map((field) => (
												<td key={field.id} className="px-3 py-2 align-top">
													{displayValue(field, record.values[field.id], {
														linked: table.linked,
														people: table.people,
													})}
												</td>
											))}
										</tr>
									))}
								</tbody>
							</table>
							{table.records.length === 0 ? (
								<p className="px-3 py-4 text-sm text-fg-muted">{t("tables.noRecords")}</p>
							) : null}
						</div>
					</>
				) : null}
			</main>
		</div>
	);
}
