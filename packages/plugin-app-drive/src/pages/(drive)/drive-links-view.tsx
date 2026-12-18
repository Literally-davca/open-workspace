"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Ban, Link2, LockKeyhole, Trash2 } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import type { DriveShareLinkDto } from "@mailflare/plugin-sdk/host/lib/drive/types";

/** Every public share link the user created, with revoke/delete across all items. */
export function DriveLinksView() {
	const { t } = useLanguage();
	const [links, setLinks] = useState<DriveShareLinkDto[] | null>(null);
	const [busy, setBusy] = useState(false);

	const load = useCallback(async () => {
		const response = await authFetch("/api/drive/links");
		if (!response.ok) { toast.error(t("drive.shareFailed")); setLinks([]); return; }
		const data = await response.json() as { links: DriveShareLinkDto[] };
		setLinks(data.links);
	}, [t]);

	useEffect(() => { void load(); }, [load]);
	useEffect(() => {
		const reload = () => { if (document.visibilityState === "visible") void load(); };
		window.addEventListener("focus", reload);
		document.addEventListener("visibilitychange", reload);
		return () => { window.removeEventListener("focus", reload); document.removeEventListener("visibilitychange", reload); };
	}, [load]);

	async function act(link: DriveShareLinkDto, init: RequestInit, suffix = "") {
		setBusy(true);
		try {
			const response = await authFetch(`/api/drive/items/${link.itemId}/link${suffix}`, init);
			if (!response.ok) { toast.error(t("drive.shareFailed")); return; }
			await load();
		} finally { setBusy(false); }
	}

	if (links === null) return <p className="p-8 text-center text-sm text-neutral-500" aria-busy="true">{t("common.loading")}</p>;
	if (!links.length) return <p className="p-12 text-center text-sm text-neutral-500">{t("drive.noLinks")}</p>;

	return (
		<ul className="mx-auto w-full max-w-3xl space-y-2 p-4">
			{links.map((link) => (
				<li key={link.id} className="rounded-2xl border border-neutral-200 bg-white p-4 text-sm transition-[border-color,box-shadow] duration-150 hover:border-neutral-300 hover:shadow-sm">
					<div className="flex items-center gap-2">
						<Link2 size={16} className="shrink-0 text-neutral-500" />
						<span className="min-w-0 flex-1 truncate font-medium text-neutral-900">{link.itemName ?? link.label ?? t("drive.linksTitle")}</span>
						{link.hasPassword && <LockKeyhole size={14} className="shrink-0 text-neutral-500" aria-label={t("drive.linkPasswordSet")} />}
						<span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${link.status === "active" ? "bg-green-50 text-green-700" : "bg-neutral-100 text-neutral-500"}`}>
							{t(`drive.linkStatus.${link.status}`)}
						</span>
					</div>
					<p className="mt-1 text-xs text-neutral-500">
						{link.label ? `${link.label} · ` : ""}
						{t(link.permission === "view" ? "drive.linkPermissionView" : link.permission === "edit" ? "drive.linkPermissionEdit" : "drive.linkPermissionDownload")}
						{" · "}{link.expiresAt ? t("drive.linkExpires", { date: new Date(link.expiresAt).toLocaleDateString() }) : t("drive.linkNoExpiry")}
						{" · "}{t("drive.linkViews", { count: link.viewCount })}{link.maxViews !== null ? ` / ${link.maxViews}` : ""}
						{" · "}{t("drive.linkDownloads", { count: link.downloadCount })}{link.maxDownloads !== null ? ` / ${link.maxDownloads}` : ""}
						{link.lastAccessedAt ? ` · ${t("drive.linkLastAccess", { date: new Date(link.lastAccessedAt).toLocaleString() })}` : ""}
					</p>
					<div className="mt-2 flex gap-2">
						{link.status !== "revoked" ? (
							<Button type="button" variant="outline" size="sm" disabled={busy}
								onClick={() => void act(link, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ linkId: link.id, revoked: true }) })}>
								<Ban size={14} />{t("drive.linkRevoke")}
							</Button>
						) : (
							<Button type="button" variant="outline" size="sm" disabled={busy}
								onClick={() => void act(link, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ linkId: link.id, revoked: false }) })}>
								{t("drive.linkRestore")}
							</Button>
						)}
						<Button type="button" variant="outline" size="sm" disabled={busy} className="text-red-600 hover:text-red-700"
							onClick={() => void act(link, { method: "DELETE" }, `?linkId=${encodeURIComponent(link.id)}`)}>
							<Trash2 size={14} />{t("drive.linkDelete")}
						</Button>
					</div>
				</li>
			))}
		</ul>
	);
}
