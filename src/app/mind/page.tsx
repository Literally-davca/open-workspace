"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { mindText, type MindStringKey } from "@/lib/mind/i18n";
import { MIND_TEMPLATE_IDS, type MindTemplateId } from "@/lib/mind/model";

type MindMapSummary = {
	id: string;
	name: string;
	title: string;
	shared: boolean;
	url: string;
	updatedAt: string;
};

export default function MindPage() {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: MindStringKey, vars?: Record<string, string | number>) => mindText(locale, key, vars),
		[locale],
	);
	const router = useRouter();
	const [maps, setMaps] = useState<MindMapSummary[] | null>(null);
	const [title, setTitle] = useState("");
	const [creating, setCreating] = useState<MindTemplateId | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let active = true;
		authFetch("/api/mind/maps", { cache: "no-store" })
			.then(async (response) => {
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const data = (await response.json()) as { maps: MindMapSummary[] };
				if (active) setMaps(data.maps);
			})
			.catch(() => {
				if (active) setError(t("mind.loadFailed"));
			});
		return () => {
			active = false;
		};
	}, [t]);

	async function create(template: MindTemplateId) {
		if (creating) return;
		setCreating(template);
		setError(null);
		try {
			const response = await authFetch("/api/mind/maps", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ template, title: title.trim() || undefined }),
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const data = (await response.json()) as { map: { url: string } };
			router.push(data.map.url);
		} catch {
			setError(t("mind.createFailed"));
			toast.error(t("mind.createFailed"));
			setCreating(null);
		}
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader sticky icon={WORKSPACE_APP_ICONS.mind} title={t("mind.title")} href="/mind" search={<HeaderPaletteSearch />} />
			<main className="mx-auto w-full max-w-5xl px-4 py-8 max-md:pb-24 sm:px-6">
				<p className="max-w-2xl text-sm text-fg-muted">{t("mind.subtitle")}</p>

				<section className="mt-6 rounded-2xl border border-line bg-surface p-5 shadow-sm">
					<h2 className="text-sm font-semibold">{t("mind.new")}</h2>
					<div className="mt-3 flex flex-wrap items-center gap-2">
						<input
							value={title}
							onChange={(event) => setTitle(event.target.value)}
							placeholder={t("mind.newTitle")}
							maxLength={200}
							className="min-w-56 flex-1 rounded-full border border-line bg-canvas px-4 py-2 text-sm outline-none focus:border-purple-400"
						/>
						<button
							type="button"
							disabled={creating !== null}
							onClick={() => void create("blank")}
							className="rounded-full bg-purple-600 px-5 py-2 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-60"
						>
							{t("mind.create")}
						</button>
					</div>
					<p className="mt-4 text-xs font-medium text-fg-muted">{t("mind.templates")}</p>
					<div className="mt-2 flex flex-wrap gap-2">
						{MIND_TEMPLATE_IDS.filter((id) => id !== "blank").map((id) => (
							<button
								key={id}
								type="button"
								disabled={creating !== null}
								onClick={() => void create(id)}
								className="rounded-full border border-line px-4 py-1.5 text-sm hover:bg-surface-muted disabled:opacity-60"
							>
								{t(`mind.template.${id}` as MindStringKey)}
							</button>
						))}
					</div>
					{error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
				</section>

				<section className="mt-8">
					{maps === null && !error ? (
						<p className="text-sm text-fg-muted">…</p>
					) : maps && maps.length === 0 ? (
						<p className="text-sm text-fg-muted">{t("mind.empty")}</p>
					) : (
						<ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
							{(maps ?? []).map((map) => (
								<li key={map.id}>
									<Link
										href={map.url}
										className="flex items-start gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm transition hover:bg-surface-muted"
									>
										{/* eslint-disable-next-line @next/next/no-img-element */}
										<img src="/icons/formats/openmind.svg" alt="" aria-hidden className="h-10 w-10 shrink-0" />
										<span className="min-w-0">
											<span className="block truncate text-sm font-medium">{map.title}</span>
											<span className="mt-0.5 block text-xs text-fg-muted">
												{new Date(map.updatedAt).toLocaleString(locale, {
													day: "numeric",
													month: "short",
													hour: "2-digit",
													minute: "2-digit",
												})}
												{map.shared ? ` · ${t("mind.shared")}` : ""}
											</span>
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
