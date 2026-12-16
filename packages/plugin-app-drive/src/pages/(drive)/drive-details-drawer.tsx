"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import clsx from "clsx";
import { Link2, Share2, X } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Input } from "@mailflare/plugin-sdk/host/components/ui/input";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { canEditDrive, formatDriveSize } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import type { DriveItemDto, DriveShareDto } from "@mailflare/plugin-sdk/host/lib/drive/types";
import { getAvatarColorStyle } from "@mailflare/plugin-sdk/host/lib/avatar-colors";
import { driveIconFor, formatDriveDate, formatDriveDateTime } from "./drive-utils";

type Version = { id: string; versionNumber: number; size: number; createdAt: number };
type Comment = { id: string; authorName: string; body: string; createdAt: number };
type Activity = { id: string; actorName: string; action: string; detail: string; createdAt: number };

function PersonAvatar({ userId, name, hasAvatar }: { userId: string; name: string; hasAvatar?: boolean }) {
	const [failed, setFailed] = useState(false);
	const className = "h-8 w-8 shrink-0 rounded-full";
	if (hasAvatar && !failed) {
		return <img src={`/api/drive/owners/${encodeURIComponent(userId)}/avatar`} alt="" onError={() => setFailed(true)} className={`${className} object-cover`} />;
	}
	return (
		<span aria-hidden="true" className={`${className} flex items-center justify-center text-sm font-semibold`} style={getAvatarColorStyle(name || userId)}>
			{(name.trim().slice(0, 1) || "?").toUpperCase()}
		</span>
	);
}

/**
 * Details panel for one Drive item: metadata and who has access on the first tab,
 * comments, activity and version history on the second. On lg+ it sits in the
 * page flow, so opening it narrows the listing and closing it lets the listing
 * expand back (width animates both ways); below lg it is a right-hand overlay
 * (full-width on phones). Esc or the close button dismisses it. The last item
 * stays rendered while closed so the closing animation has content; the panel
 * is inert and aria-hidden then and takes no space on lg+.
 */
export function DriveDetailsDrawer({ item, location, onClose, onShare, onChanged }: {
	item: DriveItemDto | null;
	location: string;
	onClose: () => void;
	onShare: (item: DriveItemDto) => void;
	onChanged: () => void;
}) {
	const { t, locale } = useLanguage();
	const [tab, setTab] = useState<"details" | "activity">("details");
	const [shares, setShares] = useState<DriveShareDto[]>([]);
	const [linkOn, setLinkOn] = useState(false);
	const [versions, setVersions] = useState<Version[]>([]);
	const [comments, setComments] = useState<Comment[]>([]);
	const [activities, setActivities] = useState<Activity[]>([]);
	const [commentDraft, setCommentDraft] = useState("");
	const [loading, setLoading] = useState(false);
	const [failed, setFailed] = useState(false);
	const id = item?.id;
	const open = !!item;
	const [lastItem, setLastItem] = useState<DriveItemDto | null>(null);
	if (item && lastItem !== item) setLastItem(item);
	const shown = item ?? lastItem;

	useEffect(() => {
		if (!id) return;
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [id, onClose]);

	const load = useCallback(async () => {
		if (!item) return;
		setLoading(true);
		setFailed(false);
		try {
			const [shareRes, verRes, actRes] = await Promise.all([
				authFetch(`/api/drive/items/${encodeURIComponent(item.id)}/shares`, { redirectOnUnauthorized: false }),
				item.kind === "file"
					? authFetch(`/api/drive/items/${encodeURIComponent(item.id)}/versions`, { redirectOnUnauthorized: false })
					: Promise.resolve(null),
				authFetch(`/api/drive/items/${encodeURIComponent(item.id)}/activity`, { redirectOnUnauthorized: false }),
			]);
			if (shareRes.ok) {
				const data = await shareRes.json() as { shares?: DriveShareDto[]; linkToken?: string | null };
				setShares(data.shares ?? []);
				setLinkOn(!!data.linkToken || !!item.linkToken);
			}
			if (verRes?.ok) setVersions(((await verRes.json()) as { versions?: Version[] }).versions ?? []);
			if (actRes.ok) {
				const data = await actRes.json() as { comments?: Comment[]; activity?: Activity[] };
				setComments(data.comments ?? []);
				setActivities(data.activity ?? []);
			}
			if (!shareRes.ok && !actRes.ok) setFailed(true);
		} catch {
			setFailed(true);
		} finally {
			setLoading(false);
		}
	}, [item]);

	// A different item starts on the details tab with none of the previous item's data.
	const [loadedFor, setLoadedFor] = useState<string | undefined>(undefined);
	if (loadedFor !== id) {
		setLoadedFor(id);
		setTab("details");
		setShares([]); setVersions([]); setComments([]); setActivities([]); setCommentDraft("");
	}
	useEffect(() => { void load(); }, [load]);

	if (!shown) return null;
	const { Icon, className: iconClass } = driveIconFor(shown);
	const roleLabel = shown.role === "owner" ? t("drive.roleOwner") : shown.role === "edit" ? t("drive.roleEdit") : shown.role === "comment" ? t("drive.canComment") : t("drive.roleView");
	const meta: { label: string; value: string; title?: string }[] = [
		{ label: t("drive.type"), value: shown.kind === "folder" ? t("drive.folder") : shown.contentType || t("drive.file") },
		...(shown.kind === "file" ? [{ label: t("drive.fileSize"), value: formatDriveSize(shown.size) }] : []),
		{ label: t("drive.owner"), value: shown.role === "owner" ? t("drive.me") : shown.ownerName },
		{ label: t("drive.modified"), value: formatDriveDate(locale, shown.updatedAt), title: formatDriveDateTime(locale, shown.updatedAt) },
		{ label: t("drive.created"), value: formatDriveDate(locale, shown.createdAt), title: formatDriveDateTime(locale, shown.createdAt) },
		{ label: t("drive.location"), value: location },
		{ label: t("drive.yourRole"), value: roleLabel },
	];

	async function submitComment(event: React.FormEvent) {
		event.preventDefault();
		if (!commentDraft.trim()) return;
		const res = await authFetch(`/api/drive/items/${encodeURIComponent(shown!.id)}/activity`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ body: commentDraft.trim() }),
		});
		if (res.ok) { setCommentDraft(""); await load(); }
		else toast.error(t("drive.actionFailed"));
	}

	async function restoreVersion(versionId: string) {
		const res = await authFetch(`/api/drive/items/${encodeURIComponent(shown!.id)}/versions`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ versionId }),
		});
		if (res.ok) { toast.success(t("drive.versionRestored")); onChanged(); await load(); }
		else toast.error(t("drive.actionFailed"));
	}

	const tabClass = (active: boolean) => clsx(
		"flex-1 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors",
		active ? "border-blue-600 text-blue-700" : "border-transparent text-neutral-500 hover:text-neutral-800",
	);

	return (
		<>
			{open && <button type="button" aria-label={t("drive.closeDetails")} onClick={onClose} className="fixed inset-0 z-40 bg-black/40 lg:hidden" />}
			<aside
				aria-label={`${t("drive.details")}: ${shown.name}`}
				aria-hidden={!open}
				inert={!open}
				className={clsx(
					"fixed inset-y-0 right-0 z-50 w-[min(22.5rem,100vw)] overflow-hidden bg-white shadow-2xl transition-[transform,width,margin] duration-300 ease-in-out motion-reduce:transition-none",
					open ? "translate-x-0" : "translate-x-full",
					// In flow on lg+: width (and the gap) animate to zero when closed,
					// so the listing expands by the panel's full width.
					"lg:static lg:z-auto lg:shrink-0 lg:translate-x-0 lg:rounded-t-3xl lg:shadow-none",
					open ? "lg:ml-2 lg:w-[22.5rem] lg:border-l lg:border-neutral-200" : "lg:ml-0 lg:w-0",
				)}
			>
				<div className="flex h-full w-[min(22.5rem,100vw)] flex-col lg:w-[22.5rem]">
				<div className="flex shrink-0 items-center gap-2.5 border-b border-neutral-200 px-4 py-3">
					<Icon size={20} className={clsx("shrink-0", iconClass)} fill="currentColor" stroke="transparent" />
					<h2 className="min-w-0 flex-1 truncate text-base font-medium text-neutral-900" title={shown.name}>{shown.name}</h2>
					{shown.role === "owner" && !shown.trashedAt && (
						<button type="button" onClick={() => onShare(shown)} aria-label={t("drive.share")} title={t("drive.share")} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-neutral-600 hover:bg-neutral-100">
							<Share2 size={17} />
						</button>
					)}
					<button type="button" onClick={onClose} aria-label={t("drive.closeDetails")} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-neutral-600 hover:bg-neutral-100">
						<X size={18} />
					</button>
				</div>
				<div role="tablist" className="flex shrink-0 border-b border-neutral-200">
					<button type="button" role="tab" aria-selected={tab === "details"} onClick={() => setTab("details")} className={tabClass(tab === "details")}>{t("drive.details")}</button>
					<button type="button" role="tab" aria-selected={tab === "activity"} onClick={() => setTab("activity")} className={tabClass(tab === "activity")}>
						{t("drive.activity")}{(comments.length + activities.length) > 0 ? ` (${comments.length + activities.length})` : ""}
					</button>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
					{loading ? <p className="text-sm text-neutral-500">{t("drive.loadingDetails")}</p>
					: failed ? <p className="text-sm text-red-600">{t("drive.detailsFailed")}</p>
					: tab === "details" ? (
						<div className="space-y-6">
							<section>
								<h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">{t("drive.whoHasAccess")}</h3>
								<ul className="space-y-1">
									<li className="flex items-center gap-3 rounded-lg px-1 py-1.5">
										<PersonAvatar userId={shown.ownerId} name={shown.ownerName} hasAvatar={shown.ownerHasAvatar} />
										<span className="min-w-0 flex-1 truncate text-sm text-neutral-900">{shown.role === "owner" ? t("drive.me") : shown.ownerName}</span>
										<span className="shrink-0 text-xs text-neutral-500">{t("drive.roleOwner")}</span>
									</li>
									{shares.map((share) => (
										<li key={share.id} className="flex items-center gap-3 rounded-lg px-1 py-1.5">
											<PersonAvatar userId={share.userId} name={share.name || share.email} hasAvatar={share.hasAvatar} />
											<span className="min-w-0 flex-1">
												<span className="block truncate text-sm text-neutral-900">{share.name || share.email}</span>
												{share.name && <span className="block truncate text-xs text-neutral-500">{share.email}</span>}
											</span>
											<span className="shrink-0 text-xs text-neutral-500">{share.role === "edit" ? t("drive.roleEdit") : share.role === "comment" ? t("drive.canComment") : t("drive.roleView")}</span>
										</li>
									))}
								</ul>
								{linkOn && (
									<p className="mt-2 flex items-center gap-2 rounded-lg bg-neutral-50 px-3 py-2 text-xs text-neutral-600">
										<Link2 size={14} className="shrink-0" />{t("drive.linkAccess")}
									</p>
								)}
							</section>
							<section>
								<dl className="space-y-2.5">
									{meta.map((row) => (
										<div key={row.label} className="flex items-baseline justify-between gap-4 text-sm">
											<dt className="shrink-0 text-neutral-500">{row.label}</dt>
											<dd className="min-w-0 truncate text-right text-neutral-800" title={row.title ?? row.value}>{row.value}</dd>
										</div>
									))}
								</dl>
							</section>
						</div>
					) : (
						<div className="space-y-6">
							{shown.kind === "file" && (
								<section>
									<h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">{t("drive.versionHistory")}</h3>
									{versions.length === 0 ? <p className="text-xs text-neutral-500">{t("drive.noVersions")}</p> : (
										<ul className="space-y-1.5">
											{versions.map((version) => (
												<li key={version.id} className="flex items-center justify-between gap-2 rounded-lg border border-neutral-200 px-3 py-2 text-xs">
													<span className="text-neutral-700">
														<strong>v{version.versionNumber}</strong> · {formatDriveSize(version.size)} · {formatDriveDate(locale, new Date(version.createdAt).toISOString())}
													</span>
													{canEditDrive(shown.role) && (
														<button type="button" onClick={() => void restoreVersion(version.id)} className="whitespace-nowrap rounded-full border border-neutral-200 px-2.5 py-0.5 text-[11px] font-medium text-neutral-700 hover:bg-neutral-100">
															{t("drive.restoreVersion")}
														</button>
													)}
												</li>
											))}
										</ul>
									)}
								</section>
							)}
							<section>
								<h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">{t("drive.comments")}</h3>
								<form onSubmit={(event) => void submitComment(event)} className="mb-3 flex gap-2">
									<Input value={commentDraft} onChange={(event) => setCommentDraft(event.target.value)} placeholder={t("drive.addComment")} aria-label={t("drive.addComment")} />
									<Button type="submit" size="sm" disabled={!commentDraft.trim()}>{t("drive.postComment")}</Button>
								</form>
								{comments.length === 0 ? <p className="text-xs text-neutral-500">{t("drive.noComments")}</p> : (
									<ul className="space-y-2">
										{comments.map((comment) => (
											<li key={comment.id} className="rounded-lg bg-neutral-50 px-3 py-2 text-xs">
												<p className="font-semibold text-neutral-800">{comment.authorName}
													<span className="ml-2 font-normal text-neutral-500">{formatDriveDate(locale, new Date(comment.createdAt).toISOString())}</span>
												</p>
												<p className="mt-0.5 whitespace-pre-wrap text-neutral-700">{comment.body}</p>
											</li>
										))}
									</ul>
								)}
							</section>
							<section>
								<h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">{t("drive.recentActivity")}</h3>
								{activities.length === 0 ? <p className="text-xs text-neutral-500">{t("drive.noActivity")}</p> : (
									<ul className="space-y-1.5 text-xs text-neutral-600">
										{activities.map((activity) => (
											<li key={activity.id}>
												<strong className="text-neutral-800">{activity.actorName}</strong> {activity.action} {activity.detail}
												<span className="ml-2 text-neutral-400">{formatDriveDate(locale, new Date(activity.createdAt).toISOString())}</span>
											</li>
										))}
									</ul>
								)}
							</section>
						</div>
					)}
				</div>
				</div>
			</aside>
		</>
	);
}
