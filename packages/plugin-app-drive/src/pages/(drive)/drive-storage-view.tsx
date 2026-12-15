"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { formatDriveSize } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import type { DriveItemDto } from "@mailflare/plugin-sdk/host/lib/drive/types";
import { driveIconFor, formatDriveDate } from "./drive-utils";

type StorageData = {
	used: number;
	limit: number | null;
	byCategory: { category: "photos" | "videos" | "documents" | "others"; size: number; count: number }[];
	trashed: { size: number; count: number };
	largest: DriveItemDto[];
};

const CATEGORY_BAR: Record<StorageData["byCategory"][number]["category"], string> = {
	photos: "bg-rose-500",
	videos: "bg-purple-500",
	documents: "bg-blue-600",
	others: "bg-neutral-400",
};

/** Storage at a glance: quota usage, breakdown by type, trash, and the largest files. */
export function DriveStorageView({ onOpen }: { onOpen: (item: DriveItemDto) => void }) {
	const { t, locale } = useLanguage();
	const [data, setData] = useState<StorageData | null>(null);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		let active = true;
		void authFetch("/api/drive/storage", { redirectOnUnauthorized: false })
			.then(async (response) => {
				if (!response.ok) throw new Error();
				const json = await response.json() as StorageData;
				if (active) setData(json);
			})
			.catch(() => { if (active) setFailed(true); });
		return () => { active = false; };
	}, []);

	if (failed) return <p className="p-8 text-center text-sm text-neutral-500 dark:text-neutral-400">{t("drive.loadFailed")}</p>;
	if (!data) return <p className="p-8 text-center text-sm text-neutral-500 dark:text-neutral-400">{t("drive.loadingDetails")}</p>;

	const percent = data.limit ? Math.min(100, Math.round((data.used / data.limit) * 100)) : 0;
	const categoryLabels = { photos: t("drive.photos"), videos: t("drive.videos"), documents: t("drive.documents"), others: t("drive.others") };
	const maxCategory = Math.max(1, ...data.byCategory.map((entry) => entry.size));

	return (
		<div className="mx-auto w-full max-w-3xl space-y-8 px-5 py-6">
			<section>
				<p className="text-2xl font-normal text-neutral-900 dark:text-neutral-50">
					{data.limit ? t("drive.storageOf", { used: formatDriveSize(data.used), total: formatDriveSize(data.limit) }) : formatDriveSize(data.used)}
				</p>
				{data.limit ? (
					<div role="progressbar" aria-label={t("drive.storageBar")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-3 h-2 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-700">
						<div className={clsx("h-full rounded-full", percent >= 90 ? "bg-red-500" : "bg-blue-600")} style={{ width: `${percent}%` }} />
					</div>
				) : <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">{t("drive.storageUnlimited")}</p>}
				{data.trashed.count > 0 && (
					<p className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">
						{t("drive.storageTrashed")}: {formatDriveSize(data.trashed.size)} · {t("drive.itemCount", { count: data.trashed.count })}
					</p>
				)}
			</section>
			<section>
				<h2 className="mb-3 text-sm font-semibold text-neutral-900 dark:text-neutral-50">{t("drive.storageBreakdown")}</h2>
				<ul className="space-y-3">
					{data.byCategory.map((entry) => (
						<li key={entry.category}>
							<div className="flex items-baseline justify-between gap-4 text-sm">
								<span className="text-neutral-700 dark:text-neutral-200">{categoryLabels[entry.category]}</span>
								<span className="text-neutral-500 dark:text-neutral-400">{formatDriveSize(entry.size)} · {t("drive.storageFilesCount", { count: entry.count })}</span>
							</div>
							<div className="mt-1 h-1.5 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
								<div className={clsx("h-full rounded-full", CATEGORY_BAR[entry.category])} style={{ width: `${Math.round((entry.size / maxCategory) * 100)}%` }} />
							</div>
						</li>
					))}
				</ul>
			</section>
			<section>
				<h2 className="mb-3 text-sm font-semibold text-neutral-900 dark:text-neutral-50">{t("drive.largestFiles")}</h2>
				{data.largest.length === 0 ? <p className="text-sm text-neutral-500 dark:text-neutral-400">{t("drive.storageNoFiles")}</p> : (
					<ul className="divide-y divide-neutral-100 dark:divide-neutral-800">
						{data.largest.map((item) => {
							const { Icon, className } = driveIconFor(item);
							return (
								<li key={item.id}>
									<button type="button" onClick={() => onOpen(item)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left text-sm hover:bg-neutral-50 dark:hover:bg-neutral-800">
										<Icon size={18} className={clsx("shrink-0", className)} fill="currentColor" stroke="transparent" />
										<span className="min-w-0 flex-1 truncate text-neutral-900 dark:text-neutral-50">{item.name}</span>
										<span className="hidden shrink-0 text-neutral-500 dark:text-neutral-400 sm:block">{formatDriveDate(locale, item.updatedAt)}</span>
										<span className="shrink-0 font-medium text-neutral-700 dark:text-neutral-200">{formatDriveSize(item.size)}</span>
									</button>
								</li>
							);
						})}
					</ul>
				)}
			</section>
		</div>
	);
}
