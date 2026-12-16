"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Clock, Copy, Share2, Star, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Select } from "@/design-system";
import { IconSwap, TextStateSwap } from "@/components/ui/micro-interactions";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { authFetch } from "@/lib/auth/client";

export type EditorMenuItem = {
	label: string;
	shortcut?: string;
	onClick: () => void;
	disabled?: boolean;
	dividerBefore?: boolean;
};

export type EditorMenuGroup = {
	label: string;
	items: EditorMenuItem[];
};

type VersionItem = { id: string; versionNumber: number; size: number; createdAt: number };
type CommentItem = { id: string; authorName: string; body: string; createdAt: number };

export function WorkspaceEditorHeader({
	fileId,
	backHref,
	backTitle,
	icon,
	title,
	onTitleChange,
	onTitleBlur,
	canWrite,
	statusNode,
	focusRingClass = "focus:ring-blue-500",
	menus,
	actions,
	onVersionRestored,
}: {
	fileId: string;
	backHref: string;
	backTitle: string;
	icon: string;
	title: string;
	onTitleChange: (next: string) => void;
	onTitleBlur: () => void;
	canWrite: boolean;
	statusNode?: ReactNode;
	focusRingClass?: string;
	menus?: EditorMenuGroup[];
	actions?: ReactNode;
	onVersionRestored?: () => void;
}) {
	const { t, locale } = useLanguage();
	const [starred, setStarred] = useState(false);
	const [openMenu, setOpenMenu] = useState<string | null>(null);
	const menuBarRef = useRef<HTMLDivElement | null>(null);

	// Versions & Comments modal
	const [historyOpen, setHistoryOpen] = useState(false);
	const [versions, setVersions] = useState<VersionItem[]>([]);
	const [comments, setComments] = useState<CommentItem[]>([]);
	const [commentDraft, setCommentDraft] = useState("");
	const [loadingHistory, setLoadingHistory] = useState(false);

	// Share modal
	const [shareOpen, setShareOpen] = useState(false);
	const [shareLink, setShareLink] = useState<string | null>(null);
	const [shareEmail, setShareEmail] = useState("");
	const [shareRole, setShareRole] = useState<"view" | "edit">("edit");
	const [shareMessage, setShareMessage] = useState<string | null>(null);
	const [copiedLink, setCopiedLink] = useState(false);

	useEffect(() => {
		let active = true;
		void authFetch("/api/drive/starred", { redirectOnUnauthorized: false })
			.then(async (res) => {
				if (!res.ok) return;
				const data = (await res.json()) as { itemIds?: string[] };
				if (active) setStarred((data.itemIds ?? []).includes(fileId));
			})
			.catch(() => undefined);
		return () => { active = false; };
	}, [fileId]);

	useEffect(() => {
		if (!openMenu) return;
		const onDocClick = (e: MouseEvent) => {
			if (menuBarRef.current && !menuBarRef.current.contains(e.target as Node)) {
				setOpenMenu(null);
			}
		};
		document.addEventListener("mousedown", onDocClick);
		return () => document.removeEventListener("mousedown", onDocClick);
	}, [openMenu]);

	async function toggleStar() {
		const next = !starred;
		setStarred(next);
		const res = next
			? await authFetch("/api/drive/starred", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ itemId: fileId }),
				})
			: await authFetch(`/api/drive/starred?itemId=${encodeURIComponent(fileId)}`, { method: "DELETE" });
		if (!res.ok) setStarred(!next);
	}

	const loadHistory = useCallback(async () => {
		setLoadingHistory(true);
		try {
			const [verRes, actRes] = await Promise.all([
				authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/versions`, { redirectOnUnauthorized: false }),
				authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/activity`, { redirectOnUnauthorized: false }),
			]);
			if (verRes.ok) {
				const v = (await verRes.json()) as { versions?: VersionItem[] };
				setVersions(v.versions ?? []);
			}
			if (actRes.ok) {
				const a = (await actRes.json()) as { comments?: CommentItem[] };
				setComments(a.comments ?? []);
			}
		} finally {
			setLoadingHistory(false);
		}
	}, [fileId]);

	async function postComment(e: React.FormEvent) {
		e.preventDefault();
		if (!commentDraft.trim()) return;
		const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/activity`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ body: commentDraft.trim() }),
		});
		if (res.ok) {
			setCommentDraft("");
			await loadHistory();
		}
	}

	async function restoreVersion(versionId: string) {
		const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/versions`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ versionId }),
		});
		if (res.ok) {
			setHistoryOpen(false);
			onVersionRestored?.();
		}
	}

	async function createPublicLink() {
		setShareMessage(null);
		const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/link`, { method: "POST" });
		const data = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
		if (res.ok && data.token) {
			const url = `${window.location.origin}/d/${data.token}`;
			setShareLink(url);
		} else {
			setShareMessage(data.error || t("workspace.editor.errorCreateLink"));
		}
	}

	async function shareWithUser(e: React.FormEvent) {
		e.preventDefault();
		if (!shareEmail.trim()) return;
		setShareMessage(null);
		const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/shares`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: shareEmail.trim(), role: shareRole }),
		});
		const data = (await res.json().catch(() => ({}))) as { error?: string };
		if (res.ok) {
			setShareEmail("");
			setShareMessage(t("workspace.editor.shared"));
		} else {
			setShareMessage(data.error || t("workspace.editor.errorShare"));
		}
	}

	return (
		<>
			<header className="sticky top-0 z-20 shrink-0 border-b border-line bg-surface px-3 py-2 sm:px-4 lg:pr-[calc(var(--ep-right-rail-width)+0.5rem)] transition-[padding-right] duration-200 motion-reduce:transition-none">
				<div className="flex items-center justify-between gap-3">
					<div className="flex min-w-0 items-center gap-2.5">
						<Link href={backHref} title={backTitle} className="shrink-0">
							<img src={icon} alt="" className="h-8 w-8" />
						</Link>
						<div className="min-w-0">
							<div className="flex items-center gap-1.5">
								<input
									value={title}
									onChange={(e) => onTitleChange(e.target.value)}
									onBlur={onTitleBlur}
									disabled={!canWrite}
									className={`min-w-0 flex-1 basis-40 max-w-[260px] truncate rounded px-1.5 py-0.5 text-base font-medium text-fg outline-none hover:bg-surface-muted focus:bg-surface focus:ring-2 ${focusRingClass}`}
								/>
								<button
									type="button"
									onClick={() => void toggleStar()}
									title={starred ? t("workspace.editor.unstar") : t("workspace.editor.star")}
									aria-label={starred ? t("workspace.editor.unstar") : t("workspace.editor.star")}
									className="rounded-full p-1 text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
								>
									<Star size={15} className={starred ? "fill-amber-400 text-amber-500" : ""} />
								</button>
								{statusNode && <span className="hidden shrink-0 whitespace-nowrap text-xs text-fg-muted lg:inline">{statusNode}</span>}
							</div>

							{menus && menus.length > 0 && (
								<div ref={menuBarRef} className="mt-0.5 flex max-w-full flex-nowrap items-center gap-0.5 overflow-x-auto [&>*]:shrink-0">
									{menus.map((group) => (
										<div key={group.label} className="relative">
											<button
												type="button"
												onClick={() => setOpenMenu((cur) => (cur === group.label ? null : group.label))}
												className={`rounded px-2 py-0.5 text-xs text-fg-body transition-colors hover:bg-surface-muted ${openMenu === group.label ? "bg-surface-muted text-fg" : ""}`}
											>
												{group.label}
											</button>
											{openMenu === group.label && (
												<div className="ep-popover-in absolute left-0 top-full z-50 mt-1 min-w-48 rounded-xl border border-line bg-surface p-1 shadow-xl">
													{group.items.map((item) => (
														<div key={item.label}>
															{item.dividerBefore && <div className="my-1 h-px bg-line" />}
															<button
																type="button"
																disabled={item.disabled}
																onClick={() => {
																	setOpenMenu(null);
																	item.onClick();
																}}
																className="flex w-full items-center justify-between gap-4 rounded-lg px-3 py-1.5 text-left text-xs text-fg hover:bg-surface-muted disabled:opacity-40"
															>
																<span>{item.label}</span>
																{item.shortcut && <kbd className="font-mono text-[10px] text-fg-muted">{item.shortcut}</kbd>}
															</button>
														</div>
													))}
												</div>
											)}
										</div>
									))}
								</div>
							)}
						</div>
					</div>

					<div className="flex shrink-0 items-center gap-1.5">
						{actions}
						<button
							type="button"
							onClick={() => {
								setHistoryOpen(true);
								void loadHistory();
							}}
							title={t("workspace.editor.historyComments")}
							aria-label={t("workspace.editor.historyComments")}
							className="flex h-9 w-9 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
						>
							<Clock size={17} />
						</button>
						<button
							type="button"
							onClick={() => {
								setShareOpen(true);
								setShareMessage(null);
							}}
							className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-blue-700 active:scale-[0.97]"
						>
							<Share2 size={13} />
							{t("drive.share")}
						</button>
						<WorkspaceAppControls />
					</div>
				</div>
			</header>

			{/* Versions & Comments Modal */}
			{historyOpen && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setHistoryOpen(false); }}
				>
					<div className="ep-palette-in max-h-[80dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-line bg-surface p-5 shadow-2xl">
						<div className="mb-4 flex items-center justify-between">
							<h3 className="text-base font-semibold text-fg">{t("workspace.editor.historyComments")}</h3>
							<button type="button" onClick={() => setHistoryOpen(false)} aria-label={t("navigation.close")} className="rounded-full p-1 text-fg-muted hover:bg-surface-muted">
								<X size={16} />
							</button>
						</div>
						{loadingHistory ? (
							<p className="text-xs text-fg-muted">{t("workspace.status.loading")}</p>
						) : (
							<div className="space-y-5">
								<div>
									<p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("workspace.editor.versions")}</p>
									{versions.length === 0 ? (
										<p className="text-xs text-fg-muted">{t("workspace.editor.noVersions")}</p>
									) : (
										<ul className="space-y-1.5">
											{versions.map((v) => (
												<li key={v.id} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 text-xs">
													<span>
														<strong>v{v.versionNumber}</strong> · {new Intl.NumberFormat(locale).format(v.size)} B · {new Date(v.createdAt).toLocaleString(locale)}
													</span>
													{canWrite && (
														<button
															type="button"
															onClick={() => void restoreVersion(v.id)}
															className="whitespace-nowrap rounded-full border border-line px-2.5 py-0.5 text-[11px] font-medium hover:bg-surface-muted"
														>
															{t("common.restore")}
														</button>
													)}
												</li>
											))}
										</ul>
									)}
								</div>
								<div>
									<p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("workspace.editor.comments")}</p>
									<form onSubmit={(e) => void postComment(e)} className="mb-3 flex gap-2">
										<input
											value={commentDraft}
											onChange={(e) => setCommentDraft(e.target.value)}
											placeholder={t("workspace.editor.addCommentPlaceholder")}
											className="min-w-0 flex-1 rounded-lg border border-line bg-surface-subtle px-3 py-1.5 text-xs text-fg outline-none focus:border-blue-500"
										/>
										<button type="submit" disabled={!commentDraft.trim()} className="whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
											{t("workspace.editor.post")}
										</button>
									</form>
									{comments.length === 0 ? (
										<p className="text-xs text-fg-muted">{t("workspace.editor.noComments")}</p>
									) : (
										<ul className="space-y-2">
											{comments.map((c) => (
												<li key={c.id} className="rounded-lg bg-surface-subtle px-3 py-2 text-xs">
													<p className="font-semibold text-fg">{c.authorName}</p>
													<p className="mt-0.5 text-fg-body">{c.body}</p>
												</li>
											))}
										</ul>
									)}
								</div>
							</div>
						)}
					</div>
				</div>
			)}

			{/* Share Modal */}
			{shareOpen && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setShareOpen(false); }}
				>
					<div className="ep-palette-in w-full max-w-md space-y-4 rounded-2xl border border-line bg-surface p-5 shadow-2xl">
						<div className="flex items-center justify-between">
							<h3 className="text-base font-semibold text-fg">{t("workspace.editor.shareTitle", { title })}</h3>
							<button type="button" onClick={() => setShareOpen(false)} aria-label={t("navigation.close")} className="rounded-full p-1 text-fg-muted hover:bg-surface-muted">
								<X size={16} />
							</button>
						</div>
						<form onSubmit={(e) => void shareWithUser(e)} className="flex gap-2">
							<input
								type="email"
								required
								value={shareEmail}
								onChange={(e) => setShareEmail(e.target.value)}
								placeholder={t("workspace.editor.addPersonPlaceholder")}
								className="min-w-0 flex-1 rounded-lg border border-line bg-surface-subtle px-3 py-2 text-xs text-fg outline-none focus:border-blue-500"
							/>
							<Select
								value={shareRole}
								onChange={(e) => setShareRole(e.target.value as "view" | "edit")}
								className="h-8 text-xs"
							>
								<option value="edit">{t("workspace.editor.roleEditor")}</option>
								<option value="view">{t("workspace.editor.roleViewer")}</option>
							</Select>
							<button type="submit" className="whitespace-nowrap rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700">
								{t("tasks.add")}
							</button>
						</form>
						{shareMessage && <p className="text-xs text-fg-muted">{shareMessage}</p>}
						<div className="border-t border-line pt-3">
							<div className="flex items-center justify-between gap-2">
								<span className="text-xs text-fg-muted">{t("workspace.editor.anyoneWithLink")}</span>
								{shareLink ? (
									<button
										type="button"
										onClick={() => {
											void navigator.clipboard.writeText(shareLink);
											setCopiedLink(true);
											setTimeout(() => setCopiedLink(false), 1800);
										}}
										className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-line px-3 py-1 text-xs font-medium text-fg hover:bg-surface-muted"
									>
										<IconSwap swapped={copiedLink} icon={<Copy size={13} />} swappedIcon={<Check size={13} className="text-emerald-500" />} />
										<TextStateSwap activeKey={copiedLink ? "copied" : "idle"} states={{ idle: t("drive.copyLink"), copied: t("common.copied") }} />
									</button>
								) : (
									<button
										type="button"
										onClick={() => void createPublicLink()}
										className="whitespace-nowrap rounded-full border border-line px-3 py-1 text-xs font-medium text-fg hover:bg-surface-muted"
									>
										{t("workspace.editor.createLink")}
									</button>
								)}
							</div>
							{shareLink && <p className="mt-2 truncate rounded bg-surface-subtle px-2.5 py-1.5 font-mono text-[11px] text-fg-muted">{shareLink}</p>}
						</div>
					</div>
				</div>
			)}
		</>
	);
}
