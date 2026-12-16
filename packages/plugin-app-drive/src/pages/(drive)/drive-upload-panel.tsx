"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, X } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import type { DriveUploadEntry } from "./drive-upload-types";

/**
 * Every upload of the session stacked in one card: a row per file with its bar
 * and percentage. The card can be minimized to its header while uploads run;
 * once everything finished without failures it closes itself after a few
 * seconds. Failures stay visible until the user dismisses them.
 */
export function DriveUploadPanel({ uploads, onClose }: { uploads: DriveUploadEntry[]; onClose: () => void }) {
	const { t } = useLanguage();
	const [minimized, setMinimized] = useState(false);
	const active = uploads.filter((entry) => entry.status === "queued" || entry.status === "uploading").length;
	const done = uploads.filter((entry) => entry.status === "done").length;
	const failed = uploads.filter((entry) => entry.status === "failed").length;
	const finishedCleanly = uploads.length > 0 && active === 0 && failed === 0;

	useEffect(() => {
		if (!finishedCleanly) return;
		const timer = window.setTimeout(onClose, 7000);
		return () => window.clearTimeout(timer);
	}, [finishedCleanly, uploads, onClose]);

	if (!uploads.length) return null;

	// Positioned clear of the right rail on lg+ and of the companion pill / FAB row on phones.
	return (
		<section aria-label={t("drive.uploads")} className="fixed bottom-20 right-4 z-[90] w-[min(360px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-xl transition-[right] duration-200 motion-reduce:transition-none lg:bottom-4 lg:right-[calc(var(--ep-right-rail-width)+1rem)]">
			<header className="flex items-center justify-between gap-3 bg-neutral-50 px-4 py-2.5 text-sm font-medium text-neutral-800">
				<span aria-live="polite" className="min-w-0 truncate">{active ? t("drive.uploadingCount", { count: active }) : t("drive.uploaded", { count: done })}</span>
				<span className="flex shrink-0 items-center gap-1">
					<button type="button" onClick={() => setMinimized((value) => !value)} aria-expanded={!minimized} aria-label={t(minimized ? "drive.expandUploads" : "drive.minimizeUploads")} title={t(minimized ? "drive.expandUploads" : "drive.minimizeUploads")} className="flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 hover:bg-neutral-200">
						{minimized ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
					</button>
					<button type="button" onClick={onClose} disabled={active > 0} aria-label={t("navigation.close")} className="flex h-8 w-8 items-center justify-center rounded-full text-neutral-600 hover:bg-neutral-200 disabled:invisible"><X size={16} /></button>
				</span>
			</header>
			{!minimized && (
			<ul className="max-h-64 divide-y divide-neutral-100 overflow-y-auto">
				{uploads.map((entry) => (
					<li key={entry.id} className="px-4 py-2.5 text-sm">
						<div className="flex items-center gap-2">
							<span className="min-w-0 flex-1 truncate text-neutral-900" title={entry.name}>{entry.name}</span>
							{entry.status === "done" && <CheckCircle2 size={16} className="shrink-0 text-green-600" aria-label={t("drive.uploadDone")} />}
							{entry.status === "failed" && <AlertCircle size={16} className="shrink-0 text-red-600" aria-hidden="true" />}
						</div>
						{entry.status === "failed" ? <p className="mt-1 text-xs text-red-600">{entry.error ?? t("drive.uploadFailed", { name: entry.name })}</p> : (
							<div className="mt-1.5 flex items-center gap-3">
								<div role="progressbar" aria-label={entry.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={entry.percent} className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-neutral-200">
									<div className={clsx("h-full rounded-full transition-[width] duration-200", entry.status === "done" ? "bg-green-600" : "bg-blue-600")} style={{ width: `${entry.percent}%` }} />
								</div>
								<span className="w-10 shrink-0 text-right text-xs tabular-nums text-neutral-600">{entry.status === "queued" ? "—" : `${entry.percent}%`}</span>
							</div>
						)}
						{entry.resumed && entry.status === "uploading" && <p className="mt-1 text-xs text-neutral-500">{t("drive.resuming", { name: entry.name })}</p>}
					</li>
				))}
			</ul>
			)}
		</section>
	);
}
