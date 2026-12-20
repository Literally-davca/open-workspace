"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { tablesText, type TablesStringKey } from "@/lib/tables/i18n";

type BaseSummary = {
	id: string;
	name: string;
	description: string;
	role: "owner" | "editor" | "viewer";
	updatedAt: number;
};

export default function TablesPage() {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: TablesStringKey, vars?: Record<string, string | number>) => tablesText(locale, key, vars),
		[locale],
	);
	const router = useRouter();
	const [bases, setBases] = useState<BaseSummary[] | null>(null);
	const [name, setName] = useState("");
	const [creating, setCreating] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let active = true;
		authFetch("/api/tables/bases", { cache: "no-store" })
			.then(async (response) => {
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const data = (await response.json()) as { bases: BaseSummary[] };
				if (active) setBases(data.bases);
			})
			.catch(() => {
				if (active) setError(t("tables.loadFailed"));
			});
		return () => {
			active = false;
		};
	}, [t]);

	async function create() {
		if (creating || !name.trim()) return;
		setCreating(true);
		setError(null);
		try {
			const response = await authFetch("/api/tables/bases", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: name.trim(),
					firstTableName: t("tables.firstTable"),
					firstFieldName: t("tables.firstField"),
				}),
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const data = (await response.json()) as { base: { id: string } };
			router.push(`/tables/${data.base.id}`);
		} catch {
			setError(t("tables.createFailed"));
			toast.error(t("tables.createFailed"));
			setCreating(false);
		}
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader sticky icon={WORKSPACE_APP_ICONS.tables} title={t("tables.title")} href="/tables" search={<HeaderPaletteSearch />} />
			<main className="mx-auto w-full max-w-5xl px-4 py-8 max-md:pb-24 sm:px-6">
				<p className="max-w-2xl text-sm text-fg-muted">{t("tables.subtitle")}</p>

				<section className="mt-6 rounded-2xl border border-line bg-surface p-5 shadow-sm">
					<h2 className="text-sm font-semibold">{t("tables.newBase")}</h2>
					<div className="mt-3 flex flex-wrap items-center gap-2">
						<input
							value={name}
							onChange={(event) => setName(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") void create();
							}}
							placeholder={t("tables.baseName")}
							maxLength={200}
							className="min-w-56 flex-1 rounded-full border border-line bg-canvas px-4 py-2 text-sm outline-none focus:border-teal-500"
						/>
						<button
							type="button"
							disabled={creating || !name.trim()}
							onClick={() => void create()}
							className="rounded-full bg-teal-600 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60"
						>
							{t("tables.create")}
						</button>
					</div>
					{error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
				</section>

				<section className="mt-8">
					{bases === null && !error ? (
						<p className="text-sm text-fg-muted">…</p>
					) : bases && bases.length === 0 ? (
						<p className="text-sm text-fg-muted">{t("tables.empty")}</p>
					) : (
						<ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
							{(bases ?? []).map((base) => (
								<li key={base.id}>
									<Link
										href={`/tables/${base.id}`}
										className="flex items-start gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm transition hover:bg-surface-muted"
									>
										{/* eslint-disable-next-line @next/next/no-img-element */}
										<img src={WORKSPACE_APP_ICONS.tables} alt="" aria-hidden className="h-10 w-10 shrink-0" />
										<span className="min-w-0">
											<span className="block truncate text-sm font-medium">{base.name}</span>
											<span className="mt-0.5 block text-xs text-fg-muted">
												{t(`tables.role.${base.role}` as TablesStringKey)}
												{base.role !== "owner" ? ` · ${t("tables.shared")}` : ""}
												{" · "}
												{new Date(base.updatedAt).toLocaleDateString(locale, {
													day: "numeric",
													month: "short",
													year: "numeric",
												})}
											</span>
											{base.description ? (
												<span className="mt-1 block truncate text-xs text-fg-muted">{base.description}</span>
											) : null}
										</span>
									</Link>
								</li>
							))}
						</ul>
					)}
				</section>
			</main>
		</div>
	);
}
