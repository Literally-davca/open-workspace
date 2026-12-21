"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
	Check,
	ChevronDown,
	Clock,
	Cloud,
	Copy,
	Folder,
	FolderInput,
	Globe2,
	LockKeyhole,
	Menu,
	MessageCircle,
	Star,
	Trash2,
	UploadCloud,
	X,
} from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import type { TranslationKey } from "@/lib/i18n/types";
import { confirmDestructive, Select } from "@/design-system";
import { IconSwap, TextStateSwap } from "@/components/ui/micro-interactions";
import { WorkspaceAccountMenu, WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { getAvatarColorStyle } from "@/lib/avatar-colors";
import { authFetch } from "@/lib/auth/client";
import type { EditorSaveStatus } from "@/lib/editor/save-session";
import type { CollabCursor, CollabPeer } from "@/components/workspace/use-collab-presence";
import { anchorLabel, mentionSlug, type CommentAnchor, type DiffSegment } from "@/lib/workspace/doc-review";
import { FileMentionText, MentionInput } from "@/components/workspace/file-mentions";
import { openContextMenu } from "@/components/context-menu";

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

export type { EditorSaveStatus };

export type EditorAccent = "blue" | "emerald" | "amber";

const ACCENT_CLASSES: Record<EditorAccent, string> = {
	blue: "bg-blue-600 text-white hover:bg-blue-700",
	emerald: "bg-emerald-600 text-white hover:bg-emerald-700",
	amber: "bg-amber-400 text-amber-950 hover:bg-amber-300",
};

/**
 * The rounded light toolbar strip under the editor header (Google
 * Docs/Sheets/Slides style). On phones it is a single horizontally
 * scrollable row (wrapping ate half the sticky header at 375px);
 * from `sm` up tools wrap onto extra rows instead of overflowing.
 * Dropdowns inside must not rely on overflow visibility: Radix Select
 * portals out and the colour picker is fixed-positioned. Separate tool
 * groups with <EditorToolbarSeparator />.
 */
export function EditorToolbar({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div
			role="toolbar"
			aria-label={label}
			className="ep-scroll-x flex max-w-full flex-nowrap items-center gap-x-0.5 gap-y-1 overflow-x-auto rounded-[1.25rem] bg-[#edf2fa] px-2 py-1 [&>*]:shrink-0 sm:flex-wrap sm:overflow-x-visible"
		>
			{children}
		</div>
	);
}

export function EditorToolbarSeparator() {
	return <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-line" />;
}

/** Localized date+time; bare "en" would render the US format, so pin regions. */
export function formatEditorDateTime(locale: string, timestamp: number): string {
	const tag = locale === "en" ? "en-GB" : locale === "cs" ? "cs-CZ" : locale;
	return new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short" }).format(new Date(timestamp));
}

type VersionItem = { id: string; shortHash?: string; message?: string; name?: string | null; keepForever?: boolean; size: number; createdAt: number; createdByName?: string | null };
type CommentItem = {
	id: string;
	authorName: string;
	body: string;
	createdAt: number;
	canDelete?: boolean;
	parentId?: string | null;
	anchor?: CommentAnchor | null;
	resolvedAt?: number | null;
};
type PersonItem = { userId: string; name: string; email: string };
type VersionPreview = {
	version: VersionItem;
	readable: boolean;
	text: string;
	truncated: boolean;
	comparedTo: { id: string; createdAt: number } | "current" | null;
	diff: { segments: DiffSegment[]; addedWords: number; removedWords: number; changed: boolean; approximate: boolean };
};

/** Renders a comment body: file mentions as link chips, @person mentions highlighted. */
function renderCommentBody(body: string) {
	return (
		<FileMentionText
			text={body}
			renderText={(text, key) => (
				<span key={key}>
					{text.split(/(@[\p{L}\p{N}][\p{L}\p{N}._+-]*(?:@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)?)/gu).map((part, index) =>
						part.startsWith("@") ? (
							<span key={index} className="font-semibold text-blue-700 dark:text-blue-300">{part}</span>
						) : (
							<span key={index}>{part}</span>
						),
					)}
				</span>
			)}
		/>
	);
}
type DriveFolder = { id: string; name: string; parentId: string | null };
type ShareRole = "view" | "comment" | "edit";
type SharePerson = { id: string; userId: string; name: string; email: string; role: ShareRole; inherited?: boolean };
type ShareState = {
	linkToken: string | null;
	shares: SharePerson[];
	owner: { name: string; email: string } | null;
	role: string | null;
};
/** Modern share link (expiry/password/limits), as listed by GET /link. */
type EditorShareLink = {
	id: string;
	label: string;
	permission: "view" | "suggest" | "download" | "edit";
	hasPassword: boolean;
	expiresAt: string | null;
	maxViews: number | null;
	maxDownloads: number | null;
	viewCount: number;
	downloadCount: number;
	status: "active" | "expired" | "revoked" | "exhausted";
};

/** Flatten the folder list into a depth-annotated tree for the move menu. */
function flattenFolders(folders: DriveFolder[]): { folder: DriveFolder; depth: number }[] {
	const byParent = new Map<string | null, DriveFolder[]>();
	const ids = new Set(folders.map((f) => f.id));
	for (const folder of folders) {
		const parent = folder.parentId && ids.has(folder.parentId) ? folder.parentId : null;
		const siblings = byParent.get(parent) ?? [];
		siblings.push(folder);
		byParent.set(parent, siblings);
	}
	const out: { folder: DriveFolder; depth: number }[] = [];
	const walk = (parent: string | null, depth: number) => {
		const siblings = [...(byParent.get(parent) ?? [])].sort((a, b) => a.name.localeCompare(b.name));
		for (const folder of siblings) {
			out.push({ folder, depth });
			walk(folder.id, depth + 1);
		}
	};
	walk(null, 0);
	return out;
}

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
	saveStatus,
	focusRingClass = "focus:ring-blue-500",
	accent = "blue",
	menus,
	actions,
	toolbar,
	onVersionRestored,
	presencePeers,
	presenceSelfId,
	presenceCursors,
	onSaveRetry,
	onConflictReload,
	onConflictOverwrite,
	remoteSavedBy,
	canComment = true,
	onRemoteSavedReload,
	onRemoteSavedDismiss,
	pendingCommentAnchor,
	onPendingAnchorConsumed,
	onAnchorClick,
	panelRequest,
	openHistoryRequest,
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
	/** Cloud save indicator next to the title; takes precedence over statusNode. */
	saveStatus?: EditorSaveStatus;
	focusRingClass?: string;
	/** Share-button colour per editor (Docs blue, Sheets green, Slides yellow). */
	accent?: EditorAccent;
	menus?: EditorMenuGroup[];
	actions?: ReactNode;
	/** Pill toolbar rendered under the header row, inside the sticky header. */
	toolbar?: ReactNode;
	onVersionRestored?: () => void;
	/** Live peers from the collab hub (native editors); avatars + soft-lock notice. */
	presencePeers?: CollabPeer[];
	presenceSelfId?: string | null;
	/** Live cursor/selection per peer clientId, shown in presence tooltips. */
	presenceCursors?: Record<string, { peer: CollabPeer; cursor: CollabCursor }>;
	/** Manual retry shown next to the error save status. */
	onSaveRetry?: () => void;
	/** 409 conflict resolution; banner shows when saveStatus is "conflict". */
	onConflictReload?: () => void;
	onConflictOverwrite?: () => void;
	/** Name of a peer who just saved while this editor has unsaved changes. */
	remoteSavedBy?: string | null;
	/** False for view-only shares: comments are readable but not postable. */
	canComment?: boolean;
	onRemoteSavedReload?: () => void;
	onRemoteSavedDismiss?: () => void;
	/** Editor captured a selection/cell/slide to comment on: opens the comments tab pinned to it. */
	pendingCommentAnchor?: { anchor: CommentAnchor; nonce: number } | null;
	onPendingAnchorConsumed?: () => void;
	/** Clicking an anchored thread asks the editor to reveal that passage. */
	onAnchorClick?: (anchor: CommentAnchor) => void;
	/** Editor (e.g. Sheets ribbon Revize tab) asks to open history/comments. */
	panelRequest?: { tab: "versions" | "comments"; nonce: number } | null;
	/** Editor UI (e.g. a ribbon Review tab) asks to open history/comments. */
	openHistoryRequest?: { tab: "versions" | "comments"; nonce: number } | null;
}) {
	const { t, locale } = useLanguage();
	const [starred, setStarred] = useState(false);
	const [openMenu, setOpenMenu] = useState<string | null>(null);
	const [hamburgerOpen, setHamburgerOpen] = useState(false);
	const headerRef = useRef<HTMLElement | null>(null);

	// Move-to-folder menu
	const [moveOpen, setMoveOpen] = useState(false);
	const [folders, setFolders] = useState<DriveFolder[] | null>(null);
	const [moveMessage, setMoveMessage] = useState<string | null>(null);
	const [moving, setMoving] = useState(false);

	// Versions & comments modal (separate history / comments entry points)
	const [historyOpen, setHistoryOpen] = useState(false);
	const [historyTab, setHistoryTab] = useState<"versions" | "comments">("versions");
	const [versions, setVersions] = useState<VersionItem[]>([]);
	const [comments, setComments] = useState<CommentItem[]>([]);
	const [commentDraft, setCommentDraft] = useState("");
	const [loadingHistory, setLoadingHistory] = useState(false);
	const [historyError, setHistoryError] = useState<string | null>(null);
	const [postingComment, setPostingComment] = useState(false);
	const [people, setPeople] = useState<PersonItem[]>([]);
	const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
	const [replyOpenFor, setReplyOpenFor] = useState<string | null>(null);
	const [showResolved, setShowResolved] = useState(false);
	const [showAllVersions, setShowAllVersions] = useState(false);
	const [versionPreview, setVersionPreview] = useState<VersionPreview | null>(null);
	const [previewLoading, setPreviewLoading] = useState<string | null>(null);
	const [previewCompare, setPreviewCompare] = useState<"previous" | "current">("previous");
	const [softLockDismissedFor, setSoftLockDismissedFor] = useState<string | null>(null);

	// Share modal + split-button dropdown
	const [shareOpen, setShareOpen] = useState(false);
	const [shareMenuOpen, setShareMenuOpen] = useState(false);
	const [shareState, setShareState] = useState<ShareState | null>(null);
	const [shareLink, setShareLink] = useState<string | null>(null);
	const [shareEmail, setShareEmail] = useState("");
	const [shareRole, setShareRole] = useState<ShareRole>("edit");
	const [shareBusy, setShareBusy] = useState(false);
	const [shareMessage, setShareMessage] = useState<string | null>(null);
	const [copiedLink, setCopiedLink] = useState(false);
	// Share links with expiry/password/limits (same API as the Drive
	// share dialog). Null until loaded; stays null for non-owners, whose
	// GET /link is refused — the section then simply does not render.
	const [shareLinks, setShareLinks] = useState<EditorShareLink[] | null>(null);
	const [freshLinkUrl, setFreshLinkUrl] = useState<string | null>(null);
	const [linkPermission, setLinkPermission] = useState<EditorShareLink["permission"]>("view");
	const [linkExpiry, setLinkExpiry] = useState("30");
	const [linkPassword, setLinkPassword] = useState("");
	const [linkMaxViews, setLinkMaxViews] = useState("");
	const [linkMaxDownloads, setLinkMaxDownloads] = useState("");

	const closePopovers = useCallback(() => {
		setOpenMenu(null);
		setHamburgerOpen(false);
		setMoveOpen(false);
		setShareMenuOpen(false);
	}, []);

	// Star/share state is header decoration, not needed to show the document:
	// defer it past first paint so editor mount does not compete with the
	// file-content request (the share dialog reloads on open anyway).
	useEffect(() => {
		let active = true;
		const idle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback.bind(window) : null;
		const handle = idle
			? idle(() => void loadStarred(), { timeout: 1500 })
			: window.setTimeout(() => void loadStarred(), 300);
		async function loadStarred() {
			await authFetch("/api/drive/starred", { redirectOnUnauthorized: false })
				.then(async (res) => {
					if (!res.ok) return;
					const data = (await res.json()) as { itemIds?: string[] };
					if (active) setStarred((data.itemIds ?? []).includes(fileId));
				})
				.catch(() => undefined);
		}
		return () => {
			active = false;
			if (idle) window.cancelIdleCallback?.(handle as number);
			else window.clearTimeout(handle as number);
		};
	}, [fileId]);

	const loadShareState = useCallback(async () => {
		try {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/shares`, { redirectOnUnauthorized: false });
			if (!res.ok) {
				setShareMessage(t("workspace.editor.shareLoadFailed"));
				return;
			}
			const data = (await res.json()) as {
				shares?: SharePerson[];
				owner?: { name: string; email: string } | null;
				linkToken?: string | null;
				role?: string;
			};
			const linkToken = data.linkToken ?? null;
			setShareState({ linkToken, shares: data.shares ?? [], owner: data.owner ?? null, role: data.role ?? null });
			setShareLink(linkToken ? `${window.location.origin}/d/${linkToken}` : null);
		} catch {
			setShareMessage(t("workspace.editor.shareLoadFailed"));
		}
	}, [fileId, t]);

	useEffect(() => {
		const idle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback.bind(window) : null;
		const handle = idle
			? idle(() => void loadShareState(), { timeout: 1500 })
			: window.setTimeout(() => void loadShareState(), 300);
		return () => {
			if (idle) window.cancelIdleCallback?.(handle as number);
			else window.clearTimeout(handle as number);
		};
	}, [loadShareState]);

	const loadShareLinks = useCallback(async () => {
		try {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/link`, { redirectOnUnauthorized: false });
			if (!res.ok) return;
			const data = (await res.json()) as { links?: EditorShareLink[] };
			setShareLinks(data.links ?? []);
		} catch {
			// Non-owner or offline: keep the section hidden.
		}
	}, [fileId]);

	// Refresh whenever the dialog opens, so it never shows a stale
	// "Restricted" state after sharing from Drive or another tab.
	useEffect(() => {
		if (shareOpen) {
			void loadShareState();
			void loadShareLinks();
		}
	}, [shareOpen, loadShareState, loadShareLinks]);

	// A share link opened in another tab increments its view count on the
	// server; without this the open dialog kept showing the stale count
	// (typically "0 views"). Refetch on focus/visibility like the Drive
	// share dialog, and poll slowly for links opened in a background tab
	// while this dialog never loses focus.
	useEffect(() => {
		if (!shareOpen) return;
		const reload = () => {
			if (document.visibilityState === "visible") {
				void loadShareLinks();
				void loadShareState();
			}
		};
		window.addEventListener("focus", reload);
		document.addEventListener("visibilitychange", reload);
		const timer = window.setInterval(reload, 10_000);
		return () => {
			window.removeEventListener("focus", reload);
			document.removeEventListener("visibilitychange", reload);
			window.clearInterval(timer);
		};
	}, [shareOpen, loadShareLinks, loadShareState]);

	useEffect(() => {
		if (!openMenu && !hamburgerOpen && !moveOpen && !shareMenuOpen) return;
		const onDocClick = (e: MouseEvent) => {
			if (headerRef.current && !headerRef.current.contains(e.target as Node)) closePopovers();
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") closePopovers();
		};
		document.addEventListener("mousedown", onDocClick);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDocClick);
			document.removeEventListener("keydown", onKey);
		};
	}, [openMenu, hamburgerOpen, moveOpen, shareMenuOpen, closePopovers]);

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

	async function openMoveMenu() {
		setMoveOpen((cur) => !cur);
		setMoveMessage(null);
		if (folders !== null) return;
		try {
			const res = await authFetch("/api/drive/folders", { redirectOnUnauthorized: false });
			if (!res.ok) throw new Error(String(res.status));
			const data = (await res.json()) as { folders?: DriveFolder[] };
			setFolders(data.folders ?? []);
		} catch {
			setFolders([]);
			setMoveMessage(t("workspace.editor.moveFailed"));
		}
	}

	async function moveToFolder(parentId: string | null, folderName: string) {
		if (moving) return;
		setMoving(true);
		setMoveMessage(null);
		try {
			const res = await authFetch("/api/drive/items/bulk", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "move", ids: [fileId], parentId }),
			});
			if (!res.ok) throw new Error(String(res.status));
			setMoveMessage(t("workspace.editor.moved", { folder: folderName }));
			setTimeout(() => setMoveOpen(false), 900);
		} catch {
			setMoveMessage(t("workspace.editor.moveFailed"));
		} finally {
			setMoving(false);
		}
	}

	const folderTree = useMemo(() => flattenFolders(folders ?? []), [folders]);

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
				const a = (await actRes.json()) as { comments?: CommentItem[]; people?: PersonItem[] };
				setComments(a.comments ?? []);
				setPeople(a.people ?? []);
			}
		} finally {
			setLoadingHistory(false);
		}
	}, [fileId]);

	const pendingAnchorNonce = pendingCommentAnchor?.nonce;
	useEffect(() => {
		if (pendingAnchorNonce === undefined) return;
		setHistoryTab("comments");
		setHistoryOpen(true);
		void loadHistory();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [pendingAnchorNonce]);

	const panelRequestNonce = panelRequest?.nonce;
	const panelRequestTab = panelRequest?.tab;
	useEffect(() => {
		if (panelRequestNonce === undefined || !panelRequestTab) return;
		setHistoryTab(panelRequestTab);
		setHistoryOpen(true);
		void loadHistory();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [panelRequestNonce]);
	const openHistoryNonce = openHistoryRequest?.nonce;
	const openHistoryTab = openHistoryRequest?.tab;
	useEffect(() => {
		if (openHistoryNonce === undefined || !openHistoryTab) return;
		setHistoryTab(openHistoryTab);
		setHistoryOpen(true);
		void loadHistory();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [openHistoryNonce]);

	function openHistory(tab: "versions" | "comments") {
		closePopovers();
		setHistoryTab(tab);
		setHistoryOpen(true);
		void loadHistory();
	}

	async function submitComment(body: string, parentId?: string): Promise<boolean> {
		if (!body.trim() || postingComment) return false;
		setPostingComment(true);
		setHistoryError(null);
		try {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/activity`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					body: body.trim(),
					...(parentId ? { parentId } : {}),
					...(!parentId && pendingCommentAnchor ? { anchor: pendingCommentAnchor.anchor } : {}),
				}),
			});
			if (!res.ok) {
				setHistoryError(t("workspace.editor.commentFailed"));
				return false;
			}
			if (!parentId) onPendingAnchorConsumed?.();
			await loadHistory();
			return true;
		} catch {
			setHistoryError(t("workspace.editor.commentFailed"));
			return false;
		} finally {
			setPostingComment(false);
		}
	}

	async function postComment(e: React.FormEvent) {
		e.preventDefault();
		if (await submitComment(commentDraft)) setCommentDraft("");
	}

	async function toggleResolved(comment: CommentItem) {
		setHistoryError(null);
		const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/activity`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ commentId: comment.id, resolved: !comment.resolvedAt }),
		}).catch(() => null);
		if (res?.ok) await loadHistory();
		else setHistoryError(t("workspace.editor.commentFailed"));
	}

	async function loadVersionPreview(version: VersionItem, compare: "previous" | "current") {
		setPreviewCompare(compare);
		setPreviewLoading(version.id);
		setHistoryError(null);
		try {
			const res = await authFetch(
				`/api/drive/items/${encodeURIComponent(fileId)}/versions?versionId=${encodeURIComponent(version.id)}${compare === "current" ? "&compare=current" : ""}`,
				{ redirectOnUnauthorized: false },
			);
			if (!res.ok) throw new Error(String(res.status));
			const data = (await res.json()) as { preview?: VersionPreview };
			setVersionPreview(data.preview ?? null);
		} catch {
			setHistoryError(t("workspace.editor.restoreFailed"));
		} finally {
			setPreviewLoading(null);
		}
	}

	async function deleteComment(commentId: string) {
		setHistoryError(null);
		const res = await authFetch(
			`/api/drive/items/${encodeURIComponent(fileId)}/activity?commentId=${encodeURIComponent(commentId)}`,
			{ method: "DELETE" },
		).catch(() => null);
		if (res?.ok) await loadHistory();
		else setHistoryError(t("workspace.editor.commentFailed"));
	}

	async function restoreVersion(versionId: string) {
		if (!(await confirmDestructive(t("workspace.editor.restoreConfirm")))) return;
		setHistoryError(null);
		const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/versions`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ versionId }),
		}).catch(() => null);
		if (res?.ok) {
			setHistoryOpen(false);
			onVersionRestored?.();
		} else {
			setHistoryError(t("workspace.editor.restoreFailed"));
		}
	}

	async function setPublicLink(enabled: boolean) {
		setShareMessage(null);
		const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/link`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ enabled }),
		});
		const data = (await res.json().catch(() => ({}))) as { linkToken?: string | null; error?: string };
		if (res.ok) {
			const url = data.linkToken ? `${window.location.origin}/d/${data.linkToken}` : null;
			setShareLink(url);
			setShareState((cur) => (cur ? { ...cur, linkToken: data.linkToken ?? null } : cur));
			return url;
		}
		setShareMessage(data.error || t("workspace.editor.errorCreateLink"));
		return null;
	}

	async function copyShareLink() {
		const url = shareLink ?? (await setPublicLink(true));
		if (!url) return;
		await navigator.clipboard.writeText(url).catch(() => undefined);
		setCopiedLink(true);
		setTimeout(() => setCopiedLink(false), 1800);
	}

	async function createShareLink() {
		if (shareBusy) return;
		setShareBusy(true);
		setShareMessage(null);
		try {
			const body: Record<string, unknown> = { permission: linkPermission };
			if (linkExpiry) body.expiresInDays = Number(linkExpiry);
			if (linkPassword) body.password = linkPassword;
			if (linkMaxViews.trim()) body.maxViews = Number(linkMaxViews);
			if (linkMaxDownloads.trim()) body.maxDownloads = Number(linkMaxDownloads);
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/link`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const data = (await res.json().catch(() => ({}))) as { linkToken?: string | null; links?: EditorShareLink[]; error?: string };
			if (res.ok) {
				if (data.links) setShareLinks(data.links);
				// The token is returned once (only its hash is stored).
				setFreshLinkUrl(data.linkToken ? `${window.location.origin}/d/${data.linkToken}` : null);
				setLinkPassword("");
				setLinkMaxViews("");
				setLinkMaxDownloads("");
				setShareMessage(t("drive.linkCreated"));
			} else {
				setShareMessage(data.error || t("workspace.editor.errorCreateLink"));
			}
		} finally {
			setShareBusy(false);
		}
	}

	async function patchShareLink(linkId: string, patch: Record<string, unknown>) {
		if (shareBusy) return;
		setShareBusy(true);
		setShareMessage(null);
		try {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/link`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ linkId, ...patch }),
			});
			const data = (await res.json().catch(() => ({}))) as { links?: EditorShareLink[]; error?: string };
			if (res.ok && data.links) setShareLinks(data.links);
			else setShareMessage(data.error || t("workspace.editor.errorShare"));
		} finally {
			setShareBusy(false);
		}
	}

	async function deleteShareLink(linkId: string) {
		if (shareBusy) return;
		setShareBusy(true);
		setShareMessage(null);
		try {
			const res = await authFetch(
				`/api/drive/items/${encodeURIComponent(fileId)}/link?linkId=${encodeURIComponent(linkId)}`,
				{ method: "DELETE" },
			);
			const data = (await res.json().catch(() => ({}))) as { links?: EditorShareLink[]; error?: string };
			if (res.ok && data.links) setShareLinks(data.links);
			else setShareMessage(data.error || t("workspace.editor.errorShare"));
		} finally {
			setShareBusy(false);
		}
	}

	async function shareWithUser(e: React.FormEvent) {
		e.preventDefault();
		if (!shareEmail.trim() || shareBusy) return;
		setShareMessage(null);
		setShareBusy(true);
		try {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/shares`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: shareEmail.trim(), role: shareRole }),
			});
			const data = (await res.json().catch(() => ({}))) as { shares?: SharePerson[]; error?: string };
			if (res.ok) {
				setShareEmail("");
				setShareMessage(t("workspace.editor.shared"));
				// Reflect the recipient immediately from the POST response;
				// the follow-up reload fills owner/inherited details.
				if (data.shares) {
					setShareState((cur) => (cur ? { ...cur, shares: data.shares! } : cur));
				}
				void loadShareState();
			} else {
				setShareMessage(data.error || t("workspace.editor.errorShare"));
			}
		} finally {
			setShareBusy(false);
		}
	}

	/** Role change is the same upsert-by-email POST as adding a person. */
	async function changeShareRole(person: SharePerson, nextRole: ShareRole) {
		if (person.role === nextRole || shareBusy) return;
		setShareBusy(true);
		setShareMessage(null);
		try {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/shares`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: person.email, role: nextRole }),
			});
			const data = (await res.json().catch(() => ({}))) as { shares?: SharePerson[]; error?: string };
			if (res.ok && data.shares) {
				setShareState((cur) => (cur ? { ...cur, shares: data.shares! } : cur));
				void loadShareState();
			} else {
				setShareMessage(data.error || t("workspace.editor.errorShare"));
			}
		} finally {
			setShareBusy(false);
		}
	}

	async function removeShare(person: SharePerson) {
		if (shareBusy) return;
		setShareBusy(true);
		setShareMessage(null);
		try {
			const res = await authFetch(
				`/api/drive/items/${encodeURIComponent(fileId)}/shares?shareId=${encodeURIComponent(person.id)}`,
				{ method: "DELETE" },
			);
			const data = (await res.json().catch(() => ({}))) as { shares?: SharePerson[]; error?: string };
			if (res.ok && data.shares) {
				setShareState((cur) => (cur ? { ...cur, shares: data.shares! } : cur));
				void loadShareState();
			} else {
				setShareMessage(data.error || t("workspace.editor.errorShare"));
			}
		} finally {
			setShareBusy(false);
		}
	}

	const linkOn = Boolean(shareState?.linkToken);
	const shareStatusLabel = linkOn
		? t("workspace.editor.shareAnyone")
		: shareState && shareState.shares.length > 0
			? t("workspace.editor.sharePeople", { count: shareState.shares.length })
			: t("workspace.editor.shareRestricted");

	const saveStatusNode = saveStatus ? (
		<span
			aria-live="polite"
			title={t(
				saveStatus === "loading"
					? "workspace.status.loading"
					: saveStatus === "unsaved"
						? "workspace.status.unsaved"
						: saveStatus === "saving"
							? "workspace.status.saving"
							: saveStatus === "saved"
								? "common.saved"
								: saveStatus === "error"
									? "workspace.status.error"
									: saveStatus === "conflict"
										? "workspace.status.conflict"
										: "workspace.status.offline",
			)}
			className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs ${
				saveStatus === "error" || saveStatus === "conflict"
					? "text-red-600 dark:text-red-400"
					: saveStatus === "unsaved" || saveStatus === "offline"
						? "text-amber-600 dark:text-amber-400"
						: "text-fg-muted"
			}`}
		>
			{saveStatus === "saving" || saveStatus === "loading" ? (
				<UploadCloud size={16} className="animate-pulse" />
			) : (
				<span className="relative inline-flex">
					<Cloud size={16} />
					{saveStatus === "saved" && <Check size={9} strokeWidth={3.5} className="absolute inset-0 m-auto mt-[5px] text-emerald-600 dark:text-emerald-400" />}
				</span>
			)}
			{/* Text only on wide screens: at md–lg the Saved/Unsaved label
			    (sized by its widest state) ran into the Editing/Suggesting
			    pill in the actions block; the cloud icon + title carry it
			    below xl. */}
			<span className="hidden xl:inline">
				<TextStateSwap
					activeKey={saveStatus}
					states={{
						loading: t("workspace.status.loading"),
						unsaved: t("workspace.status.unsaved"),
						saving: t("workspace.status.saving"),
						saved: t("common.saved"),
						error: t("workspace.status.error"),
						conflict: t("workspace.status.conflict"),
						offline: t("workspace.status.offline"),
					}}
				/>
			</span>
			{saveStatus === "error" && onSaveRetry && (
				<button
					type="button"
					onClick={onSaveRetry}
					className="rounded-full border border-red-300 px-2 py-0.5 text-[11px] font-semibold text-red-700 transition-colors hover:bg-red-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950"
				>
					{t("workspace.status.retry")}
				</button>
			)}
		</span>
	) : statusNode ? (
		<span className="hidden shrink-0 whitespace-nowrap text-xs text-fg-muted lg:inline">{statusNode}</span>
	) : null;

	// Presence: other clients in this file's collab room, one avatar per user.
	const otherPeers = useMemo(() => {
		const byUser = new Map<string, CollabPeer>();
		for (const peer of presencePeers ?? []) {
			if (peer.clientId === presenceSelfId) continue;
			if (!byUser.has(peer.userId)) byUser.set(peer.userId, peer);
		}
		return Array.from(byUser.values());
	}, [presencePeers, presenceSelfId]);
	const otherEditors = otherPeers.filter((peer) => peer.canWrite);
	const softLockKey = otherEditors.map((peer) => peer.userId).sort().join(",");
	const showSoftLock = otherEditors.length > 0 && softLockDismissedFor !== softLockKey && saveStatus !== "conflict";

	// Comment threads: roots newest-first, replies oldest-first inside.
	const commentThreads = useMemo(() => {
		const roots = comments.filter((comment) => !comment.parentId);
		const repliesByRoot = new Map<string, CommentItem[]>();
		for (const comment of comments) {
			if (!comment.parentId) continue;
			const list = repliesByRoot.get(comment.parentId) ?? [];
			list.push(comment);
			repliesByRoot.set(comment.parentId, list);
		}
		return roots
			.map((root) => ({ root, replies: (repliesByRoot.get(root.id) ?? []).sort((a, b) => a.createdAt - b.createdAt) }))
			.sort((a, b) => b.root.createdAt - a.root.createdAt);
	}, [comments]);
	const resolvedCount = commentThreads.filter((thread) => thread.root.resolvedAt).length;

	const peerLabel = (peer: CollabPeer) => {
		const cursor = presenceCursors?.[peer.clientId]?.cursor ?? peer.cursor;
		return cursor?.label ? `${peer.name} · ${cursor.label}` : peer.name;
	};
	const presenceNode = otherPeers.length > 0 ? (
		<div
			className="hidden shrink-0 items-center -space-x-1.5 sm:flex"
			title={t("workspace.editor.presenceOnline", { names: otherPeers.map(peerLabel).join(", ") })}
			aria-label={t("workspace.editor.presenceOnline", { names: otherPeers.map(peerLabel).join(", ") })}
		>
			{otherPeers.slice(0, 4).map((peer) => (
				<span
					key={peer.clientId}
					title={peerLabel(peer)}
					className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-surface text-[10px] font-semibold text-white"
					style={{ backgroundColor: peer.color }}
				>
					{(peer.name.trim()[0] ?? "U").toUpperCase()}
				</span>
			))}
			{otherPeers.length > 4 && (
				<span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-surface bg-surface-muted text-[10px] font-semibold text-fg-muted">
					+{otherPeers.length - 4}
				</span>
			)}
		</div>
	) : null;

	const menuItemButton = (item: EditorMenuItem, keyPrefix: string) => (
		<div key={`${keyPrefix}-${item.label}`}>
			{item.dividerBefore && <div className="my-1 h-px bg-line" />}
			<button
				type="button"
				disabled={item.disabled}
				onClick={() => {
					closePopovers();
					item.onClick();
				}}
				className="flex w-full items-center justify-between gap-4 rounded-lg px-3 py-1.5 text-left text-[13px] text-fg hover:bg-surface-muted disabled:opacity-40"
			>
				<span className="truncate">{item.label}</span>
				{item.shortcut && <kbd className="shrink-0 font-mono text-[10px] text-fg-muted">{item.shortcut}</kbd>}
			</button>
		</div>
	);

	return (
		<>
			<header
				ref={headerRef}
				className="ep-no-print sticky top-0 z-30 shrink-0 border-b border-line bg-surface px-3 pb-2 pt-2 shadow-[0_1px_6px_rgba(60,64,67,0.08)] sm:px-4 lg:pr-[calc(var(--ep-right-rail-width)+var(--ep-assistant-offset,0px)+0.5rem)] transition-[padding-right] duration-200 motion-reduce:transition-none"
			>
				<div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1 sm:gap-x-3 xl:flex-nowrap">
					<div className="flex min-w-0 flex-1 basis-52 items-start gap-2 sm:gap-2.5">
						<Link href={backHref} title={backTitle} aria-label={backTitle} className="shrink-0 pt-0.5">
							<img src={icon} alt="" className="h-8 w-8 sm:h-10 sm:w-10" />
						</Link>
						<div className="min-w-0 flex-1">
							<div className="flex min-w-0 items-center gap-0.5 sm:gap-1">
								{menus && menus.length > 0 && (
									<div className="relative shrink-0 xl:hidden">
										<button
											type="button"
											onClick={() => {
												setHamburgerOpen((cur) => !cur);
												setOpenMenu(null);
												setMoveOpen(false);
												setShareMenuOpen(false);
											}}
											aria-haspopup="menu"
											aria-expanded={hamburgerOpen}
											aria-label={t("workspace.editor.openMenu")}
											title={t("workspace.editor.openMenu")}
											className="flex h-8 w-8 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
										>
											<Menu size={17} />
										</button>
										{hamburgerOpen && (
											<div role="menu" className="ep-popover-in absolute left-0 top-full z-50 mt-1 max-h-[70dvh] w-64 max-w-[calc(100vw-5rem)] overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-xl">
												{menus.map((group) => (
													<div key={group.label}>
														<p className="px-3 pb-0.5 pt-2 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">{group.label}</p>
														{group.items.map((item) => menuItemButton(item, `hamburger-${group.label}`))}
													</div>
												))}
												<div className="my-1 h-px bg-line" />
												<button
													type="button"
													onClick={() => openHistory("versions")}
													className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-[13px] text-fg hover:bg-surface-muted"
												>
													<Clock size={14} /> {t("workspace.editor.history")}
												</button>
												<button
													type="button"
													onClick={() => openHistory("comments")}
													className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-[13px] text-fg hover:bg-surface-muted"
												>
													<MessageCircle size={14} /> {t("workspace.editor.comments")}
												</button>
											</div>
										)}
									</div>
								)}
								<input
									value={title}
									onChange={(e) => onTitleChange(e.target.value)}
									onBlur={onTitleBlur}
									disabled={!canWrite}
									aria-label={t("workspace.editor.documentTitle")}
									className={`w-32 min-w-16 flex-1 truncate rounded px-1.5 py-0.5 text-[15px] font-medium text-fg outline-none hover:bg-surface-muted focus:bg-surface focus:ring-2 sm:w-60 sm:min-w-24 sm:max-w-[320px] sm:text-base ${focusRingClass}`}
								/>
								<button
									type="button"
									onClick={() => void toggleStar()}
									title={starred ? t("workspace.editor.unstar") : t("workspace.editor.star")}
									aria-label={starred ? t("workspace.editor.unstar") : t("workspace.editor.star")}
									aria-pressed={starred}
									className="shrink-0 rounded-full p-1 text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
								>
									<Star size={15} className={starred ? "fill-amber-400 text-amber-500" : ""} />
								</button>
								<div className="relative shrink-0">
									<button
										type="button"
										onClick={() => {
											setOpenMenu(null);
											setHamburgerOpen(false);
											setShareMenuOpen(false);
											void openMoveMenu();
										}}
										aria-haspopup="menu"
										aria-expanded={moveOpen}
										title={t("drive.moveToFolder")}
										aria-label={t("drive.moveToFolder")}
										className="rounded-full p-1 text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
									>
										<FolderInput size={15} />
									</button>
									{moveOpen && (
										<div role="menu" className="ep-popover-in absolute right-0 top-full z-50 mt-1 max-h-80 w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-xl">
											<p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">{t("drive.moveToFolder")}</p>
											<button
												type="button"
												disabled={moving}
												onClick={() => void moveToFolder(null, t("drive.myDrive"))}
												className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-[13px] text-fg hover:bg-surface-muted disabled:opacity-40"
											>
												<Folder size={14} className="shrink-0 text-fg-muted" />
												<span className="truncate">{t("drive.myDrive")}</span>
											</button>
											{folders === null ? (
												<p className="px-3 py-2 text-xs text-fg-muted">{t("workspace.status.loading")}</p>
											) : folderTree.length === 0 ? (
												<p className="px-3 py-2 text-xs text-fg-muted">{t("workspace.editor.noFolders")}</p>
											) : (
												folderTree.map(({ folder, depth }) => (
													<button
														key={folder.id}
														type="button"
														disabled={moving}
														onClick={() => void moveToFolder(folder.id, folder.name)}
														style={{ paddingLeft: `${12 + depth * 14}px` }}
														className="flex w-full items-center gap-2 rounded-lg py-1.5 pr-3 text-left text-[13px] text-fg hover:bg-surface-muted disabled:opacity-40"
													>
														<Folder size={14} className="shrink-0 text-fg-muted" />
														<span className="truncate">{folder.name}</span>
													</button>
												))
											)}
											{moveMessage && <p className="px-3 py-2 text-xs text-fg-muted" aria-live="polite">{moveMessage}</p>}
										</div>
									)}
								</div>
								{saveStatusNode}
							</div>

							{menus && menus.length > 0 && (
								<nav aria-label={t("workspace.editor.openMenu")} className="mt-0.5 hidden flex-nowrap items-center gap-0.5 xl:flex">
									{menus.map((group) => (
										<div key={group.label} className="relative shrink-0">
											<button
												type="button"
												aria-haspopup="menu"
												aria-expanded={openMenu === group.label}
												onClick={() => {
													setOpenMenu((cur) => (cur === group.label ? null : group.label));
													setMoveOpen(false);
													setShareMenuOpen(false);
												}}
												onMouseEnter={() => {
													if (openMenu && openMenu !== group.label) setOpenMenu(group.label);
												}}
												className={`whitespace-nowrap rounded px-2 py-0.5 text-[13px] text-fg-body transition-colors hover:bg-surface-muted ${openMenu === group.label ? "bg-surface-muted text-fg" : ""}`}
											>
												{group.label}
											</button>
											{openMenu === group.label && (
												<div role="menu" className="ep-popover-in absolute left-0 top-full z-50 mt-1 min-w-52 rounded-xl border border-line bg-surface p-1 shadow-xl">
													{group.items.map((item) => menuItemButton(item, group.label))}
												</div>
											)}
										</div>
									))}
								</nav>
							)}
						</div>
					</div>

					<div className="ml-auto flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-1 pt-0.5 sm:gap-1.5">
						{presenceNode}
						{actions}
						<button
							type="button"
							onClick={() => openHistory("versions")}
							title={t("workspace.editor.history")}
							aria-label={t("workspace.editor.history")}
							className="hidden h-9 w-9 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg sm:flex"
						>
							<Clock size={17} />
						</button>
						<button
							type="button"
							onClick={() => openHistory("comments")}
							title={t("workspace.editor.comments")}
							aria-label={t("workspace.editor.comments")}
							className="hidden h-9 w-9 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg sm:flex"
						>
							<MessageCircle size={17} />
						</button>
						<div className="relative shrink-0">
							<div className={`inline-flex items-stretch overflow-hidden rounded-full text-[13px] font-semibold transition-[transform] duration-150 ease-[var(--ep-ease-out)] active:scale-[0.97] ${ACCENT_CLASSES[accent]}`}>
								<button
									type="button"
									onClick={() => {
										closePopovers();
										setShareOpen(true);
										setShareMessage(null);
									}}
									title={shareStatusLabel}
									className="inline-flex items-center gap-1.5 whitespace-nowrap py-1.5 pl-3.5 pr-2"
								>
									{linkOn ? <Globe2 size={13} /> : <LockKeyhole size={13} />}
									{t("drive.share")}
								</button>
								<button
									type="button"
									aria-haspopup="menu"
									aria-expanded={shareMenuOpen}
									aria-label={t("workspace.editor.openSharing")}
									onClick={() => {
										setShareMenuOpen((cur) => !cur);
										setOpenMenu(null);
										setHamburgerOpen(false);
										setMoveOpen(false);
									}}
									className="inline-flex items-center border-l border-current/25 py-1.5 pl-1.5 pr-2.5"
								>
									<ChevronDown size={13} />
								</button>
							</div>
							{shareMenuOpen && (
								<div role="menu" className="ep-popover-in absolute right-0 top-full z-50 mt-1 w-64 max-w-[calc(100vw-1rem)] rounded-xl border border-line bg-surface p-1 shadow-xl">
									<p className="flex items-center gap-2 px-3 pb-1 pt-2 text-xs text-fg-muted">
										{linkOn ? <Globe2 size={13} /> : <LockKeyhole size={13} />}
										{shareStatusLabel}
									</p>
									<button
										type="button"
										onClick={() => {
											closePopovers();
											setShareOpen(true);
											setShareMessage(null);
										}}
										className="flex w-full items-center rounded-lg px-3 py-1.5 text-left text-[13px] text-fg hover:bg-surface-muted"
									>
										{t("workspace.editor.openSharing")}
									</button>
									<button
										type="button"
										onClick={() => void copyShareLink()}
										className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-[13px] text-fg hover:bg-surface-muted"
									>
										<IconSwap swapped={copiedLink} icon={<Copy size={13} />} swappedIcon={<Check size={13} className="text-emerald-500" />} />
										<TextStateSwap activeKey={copiedLink ? "copied" : "idle"} states={{ idle: t("drive.copyLink"), copied: t("common.copied") }} />
									</button>
									{linkOn && (
										<button
											type="button"
											onClick={() => void setPublicLink(false)}
											className="flex w-full items-center rounded-lg px-3 py-1.5 text-left text-[13px] text-fg hover:bg-surface-muted"
										>
											{t("workspace.editor.turnOffLink")}
										</button>
									)}
									{shareMessage && <p className="px-3 py-2 text-xs text-fg-muted" aria-live="polite">{shareMessage}</p>}
								</div>
							)}
						</div>
						{/* Full app controls (help/settings/apps/avatar) on wide screens;
						    below lg only the avatar stays, to keep the header overlap-free. */}
						<div className="hidden lg:block">
							<WorkspaceAppControls />
						</div>
						{/* Same account menu as the wide-screen avatar, not a settings link. */}
						<div className="shrink-0 lg:hidden">
							<WorkspaceAccountMenu />
						</div>
					</div>
				</div>
				{toolbar && <div className="mt-2 min-w-0 max-w-full">{toolbar}</div>}
				{saveStatus === "conflict" && (
					<div role="alert" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900 dark:border-red-800 dark:bg-red-950/60 dark:text-red-100">
						<span className="min-w-0 flex-1">
							<strong>{t("workspace.editor.conflictTitle")}.</strong> {t("workspace.editor.conflictBody")}
						</span>
						{onConflictReload && (
							<button type="button" onClick={onConflictReload} className="shrink-0 rounded-full border border-red-300 bg-surface px-3 py-1 font-semibold text-fg transition-colors hover:bg-surface-muted dark:border-red-700">
								{t("workspace.editor.conflictReload")}
							</button>
						)}
						{onConflictOverwrite && (
							<button type="button" onClick={onConflictOverwrite} className="shrink-0 rounded-full bg-red-600 px-3 py-1 font-semibold text-white transition-colors hover:bg-red-700">
								{t("workspace.editor.conflictOverwrite")}
							</button>
						)}
					</div>
				)}
				{saveStatus !== "conflict" && remoteSavedBy && (
					<div role="status" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100">
						<span className="min-w-0 flex-1">{t("workspace.editor.remoteSaved", { name: remoteSavedBy })}</span>
						{onRemoteSavedReload && (
							<button type="button" onClick={onRemoteSavedReload} className="shrink-0 rounded-full border border-amber-300 bg-surface px-3 py-1 font-semibold text-fg transition-colors hover:bg-surface-muted dark:border-amber-700">
								{t("workspace.editor.remoteSavedReload")}
							</button>
						)}
						{onRemoteSavedDismiss && (
							<button type="button" onClick={onRemoteSavedDismiss} aria-label={t("navigation.close")} className="shrink-0 rounded-full p-1 transition-colors hover:bg-amber-100 dark:hover:bg-amber-900">
								<X size={13} />
							</button>
						)}
					</div>
				)}
				{!remoteSavedBy && showSoftLock && (
					<div role="status" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line bg-surface-subtle px-3 py-1.5 text-xs text-fg-muted">
						<span className="min-w-0 flex-1">
							{t("workspace.editor.othersEditing", { names: otherEditors.map((peer) => peer.name).join(", ") })}
						</span>
						<button type="button" onClick={() => setSoftLockDismissedFor(softLockKey)} aria-label={t("navigation.close")} className="shrink-0 rounded-full p-1 transition-colors hover:bg-surface-muted">
							<X size={13} />
						</button>
					</div>
				)}
			</header>

			{/* Version history / comments modal */}
			{historyOpen && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setHistoryOpen(false); }}
				>
					<div className="ep-palette-in max-h-[85dvh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-line bg-surface p-5 shadow-2xl">
						<div className="mb-4 flex items-center justify-between gap-2">
							<div className="inline-flex items-center rounded-full border border-line bg-surface-subtle p-0.5" role="tablist">
								<button
									type="button"
									role="tab"
									aria-selected={historyTab === "versions"}
									onClick={() => setHistoryTab("versions")}
									className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium transition-colors ${historyTab === "versions" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted hover:text-fg"}`}
								>
									{t("workspace.editor.history")}
								</button>
								<button
									type="button"
									role="tab"
									aria-selected={historyTab === "comments"}
									onClick={() => setHistoryTab("comments")}
									className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium transition-colors ${historyTab === "comments" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted hover:text-fg"}`}
								>
									{t("workspace.editor.comments")}
								</button>
							</div>
							<button type="button" onClick={() => setHistoryOpen(false)} aria-label={t("navigation.close")} className="rounded-full p-1 text-fg-muted hover:bg-surface-muted">
								<X size={16} />
							</button>
						</div>
						{historyError && <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/60 dark:text-red-300">{historyError}</p>}
						{loadingHistory ? (
							<p className="text-xs text-fg-muted">{t("workspace.status.loading")}</p>
						) : historyTab === "versions" ? (
							<div>
								<p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("workspace.editor.versions")}</p>
								{versions.length === 0 ? (
									<p className="text-xs text-fg-muted">{t("workspace.editor.noVersions")}</p>
								) : (
									<ul className="ep-stagger space-y-1.5">
										{(showAllVersions ? versions : versions.slice(0, 10)).map((v) => (
											<li key={v.id} className="rounded-lg border border-line px-3 py-2 text-xs">
												<div className="flex items-center justify-between gap-2">
													<span className="min-w-0">
														<strong>{v.name || v.message || t("workspace.editor.versionSaved")}</strong>{v.name && v.message ? <span className="text-fg-muted"> · {v.message}</span> : null}
														{v.createdByName ? <span className="text-fg-muted"> · {v.createdByName}</span> : null}
														<span className="text-fg-muted"> · {formatEditorDateTime(locale, v.createdAt)}</span>
													</span>
													<span className="flex shrink-0 gap-1.5">
														<button
															type="button"
															onClick={() => void loadVersionPreview(v, previewCompare)}
															disabled={previewLoading === v.id}
															className="whitespace-nowrap rounded-full border border-line px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none disabled:opacity-50"
														>
															{previewLoading === v.id ? t("workspace.status.loading") : t("workspace.editor.versionPreview")}
														</button>
														{canWrite && (
															<button
																type="button"
																onClick={() => void restoreVersion(v.id)}
																className="whitespace-nowrap rounded-full border border-line px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none"
															>
																{t("common.restore")}
															</button>
														)}
													</span>
												</div>
												{versionPreview?.version.id === v.id && (
													<div className="ep-popover-in mt-2 space-y-2 rounded-lg bg-surface-subtle p-3">
														<div className="flex flex-wrap items-center justify-between gap-2">
															<span className="font-semibold text-fg">{t("workspace.editor.versionChanges")}</span>
															<span className="inline-flex items-center rounded-full border border-line bg-surface p-0.5">
																{(["previous", "current"] as const).map((mode) => (
																	<button
																		key={mode}
																		type="button"
																		onClick={() => void loadVersionPreview(v, mode)}
																		className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${previewCompare === mode ? "bg-surface-muted text-fg" : "text-fg-muted hover:text-fg"}`}
																	>
																		{mode === "previous" ? t("workspace.editor.comparePrevious") : t("workspace.editor.compareCurrent")}
																	</button>
																))}
															</span>
														</div>
														{!versionPreview.readable ? (
															<p className="text-fg-muted">{t("workspace.editor.versionNotReadable")}</p>
														) : (
															<>
																<p className="text-fg-muted">
																	{versionPreview.comparedTo === null
																		? t("workspace.editor.versionFirst")
																		: versionPreview.comparedTo === "current"
																			? t("workspace.editor.versionComparedCurrent")
																			: t("workspace.editor.versionComparedPrevious")}
																	{" · "}
																	{versionPreview.diff.changed
																		? t("workspace.editor.versionDiffSummary", {
																				added: versionPreview.diff.addedWords,
																				removed: versionPreview.diff.removedWords,
																			})
																		: t("workspace.editor.versionNoChanges")}
																</p>
																{versionPreview.diff.changed && (
																	<p className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg bg-surface p-2.5 leading-relaxed text-fg-body">
																		{versionPreview.diff.segments.map((segment, index) =>
																			segment.type === "add" ? (
																				<ins key={index} className="rounded-sm bg-emerald-100 px-0.5 text-emerald-900 no-underline dark:bg-emerald-900/60 dark:text-emerald-100">{segment.text}</ins>
																			) : segment.type === "remove" ? (
																				<del key={index} className="rounded-sm bg-red-100 px-0.5 text-red-900 line-through decoration-red-400 dark:bg-red-900/60 dark:text-red-100">{segment.text}</del>
																			) : (
																				<span key={index}>{segment.text}</span>
																			),
																		)}
																	</p>
																)}
																<details>
																	<summary className="cursor-pointer font-medium text-fg-muted hover:text-fg">{t("workspace.editor.versionFullText")}</summary>
																	<p className="mt-1.5 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg bg-surface p-2.5 leading-relaxed text-fg-body">
																		{versionPreview.text || "—"}
																	</p>
																	{versionPreview.truncated && <p className="mt-1 text-fg-muted">{t("workspace.editor.versionTruncated")}</p>}
																</details>
															</>
														)}
													</div>
												)}
											</li>
										))}
									</ul>
								)}
								{versions.length > 10 && (
									<button
										type="button"
										onClick={() => setShowAllVersions((cur) => !cur)}
										className="mt-2 whitespace-nowrap rounded-full border border-line px-3 py-1 text-[11px] font-medium transition-colors hover:bg-surface-muted"
									>
										{showAllVersions ? t("workspace.editor.showFewerVersions") : t("workspace.editor.showMoreVersions", { count: versions.length - 10 })}
									</button>
								)}
							</div>
						) : (
							<div>
								<p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("workspace.editor.comments")}</p>
								{pendingCommentAnchor && anchorLabel(pendingCommentAnchor.anchor) && (
									<p className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
										<span className="min-w-0 truncate">„{anchorLabel(pendingCommentAnchor.anchor)}“</span>
										<button
											type="button"
											onClick={() => onPendingAnchorConsumed?.()}
											aria-label={t("navigation.close")}
											className="shrink-0 rounded-full p-0.5 transition-colors hover:bg-amber-100 dark:hover:bg-amber-900/60"
										>
											<X size={13} />
										</button>
									</p>
								)}
								{canComment && (
									<>
										<form onSubmit={(e) => void postComment(e)} className="mb-1.5 flex items-start gap-2">
											<MentionInput
												value={commentDraft}
												onChange={setCommentDraft}
												placeholder={t("workspace.editor.addCommentPlaceholder")}
												className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-1.5 text-xs text-fg outline-none transition-colors focus:border-blue-500"
											/>
											<button type="submit" disabled={!commentDraft.trim() || postingComment} className="whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 active:scale-[0.97] motion-reduce:transition-none disabled:opacity-50">
												{t("workspace.editor.post")}
											</button>
										</form>
										<p className="mb-1.5 text-[11px] text-fg-muted">{t("workspace.editor.mentionHint")}</p>
										{people.length > 0 && (
											<p className="mb-3 flex flex-wrap gap-1">
												{people.slice(0, 8).map((person) => (
													<button
														key={person.userId}
														type="button"
														title={person.email}
														onClick={() => setCommentDraft((draft) => `${draft}${draft && !draft.endsWith(" ") ? " " : ""}@${mentionSlug(person.name)} `)}
														className="whitespace-nowrap rounded-full border border-line px-2 py-0.5 text-[11px] font-medium text-fg-body transition-colors hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none"
													>
														@{mentionSlug(person.name)}
													</button>
												))}
											</p>
										)}
									</>
								)}
								{commentThreads.length === 0 ? (
									<p className="text-xs text-fg-muted">{t("workspace.editor.noComments")}</p>
								) : (
									<>
										<ul className="ep-stagger space-y-2">
											{commentThreads
												.filter((thread) => showResolved || !thread.root.resolvedAt)
												.map(({ root, replies }) => (
													<li
														key={root.id}
														className={`rounded-xl border border-line bg-surface-subtle px-3 py-2 text-xs transition-opacity ${root.resolvedAt ? "opacity-60" : ""}`}
														onContextMenu={(event) => {
															// Text fields inside (reply box) keep the native menu.
															if ((event.target as Element).closest("input, textarea, [contenteditable]")) return;
															event.preventDefault();
															event.stopPropagation();
															openContextMenu({
																x: event.clientX,
																y: event.clientY,
																label: root.authorName,
																items: [
																	{ label: t("contextMenu.copyText"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(root.body).catch(() => undefined) },
																	...(canComment
																		? [
																				{ label: t("workspace.editor.reply"), icon: <MessageCircle size={15} />, onSelect: () => setReplyOpenFor(root.id) },
																				{ label: root.resolvedAt ? t("workspace.editor.reopenThread") : t("workspace.editor.resolveThread"), icon: <Check size={15} />, onSelect: () => void toggleResolved(root) },
																			]
																		: []),
																	...(root.canDelete
																		? [{ separator: true } as const, { label: t("workspace.editor.deleteComment"), icon: <Trash2 size={15} />, danger: true, onSelect: () => void deleteComment(root.id) }]
																		: []),
																],
															});
														}}
													>
														{anchorLabel(root.anchor) && (
															<button
																type="button"
																disabled={!onAnchorClick || !root.anchor}
																onClick={() => {
																	if (root.anchor) {
																		setHistoryOpen(false);
																		onAnchorClick?.(root.anchor);
																	}
																}}
																className="mb-1.5 block max-w-full truncate rounded-md bg-amber-100 px-2 py-1 text-left font-medium text-amber-900 transition-colors enabled:hover:bg-amber-200 dark:bg-amber-950/70 dark:text-amber-200 dark:enabled:hover:bg-amber-900/70"
															>
																„{anchorLabel(root.anchor)}“
															</button>
														)}
														<p className="flex items-baseline justify-between gap-2">
															<span className="font-semibold text-fg">{root.authorName}</span>
															<span className="shrink-0 text-[11px] text-fg-muted">{formatEditorDateTime(locale, root.createdAt)}</span>
														</p>
														<p className="mt-0.5 whitespace-pre-wrap text-fg-body">{renderCommentBody(root.body)}</p>
														{replies.length > 0 && (
															<ul className="mt-2 space-y-2 border-l-2 border-line pl-3">
																{replies.map((reply) => (
																	<li key={reply.id}>
																		<p className="flex items-baseline justify-between gap-2">
																			<span className="font-semibold text-fg">{reply.authorName}</span>
																			<span className="shrink-0 text-[11px] text-fg-muted">{formatEditorDateTime(locale, reply.createdAt)}</span>
																		</p>
																		<p className="mt-0.5 whitespace-pre-wrap text-fg-body">{renderCommentBody(reply.body)}</p>
																		{reply.canDelete && (
																			<button
																				type="button"
																				onClick={() => void deleteComment(reply.id)}
																				className="mt-0.5 text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
																			>
																				{t("workspace.editor.deleteComment")}
																			</button>
																		)}
																	</li>
																))}
															</ul>
														)}
														<div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
															{canComment && (
																<button
																	type="button"
																	onClick={() => setReplyOpenFor(replyOpenFor === root.id ? null : root.id)}
																	className="text-[11px] font-semibold text-blue-700 hover:underline dark:text-blue-300"
																>
																	{t("workspace.editor.reply")}
																</button>
															)}
															{canComment && (
																<button
																	type="button"
																	onClick={() => void toggleResolved(root)}
																	className="inline-flex items-center gap-1 text-[11px] font-medium text-fg-muted hover:text-fg"
																>
																	{root.resolvedAt ? t("workspace.editor.reopenThread") : <><Check size={12} /> {t("workspace.editor.resolveThread")}</>}
																</button>
															)}
															{root.resolvedAt ? (
																<span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">{t("workspace.editor.resolved")}</span>
															) : null}
															{root.canDelete && (
																<button
																	type="button"
																	onClick={() => void deleteComment(root.id)}
																	className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
																>
																	{t("workspace.editor.deleteComment")}
																</button>
															)}
														</div>
														{canComment && replyOpenFor === root.id && (
															<form
																className="ep-popover-in mt-2 flex gap-2"
																onSubmit={(e) => {
																	e.preventDefault();
																	const draft = replyDrafts[root.id] ?? "";
																	void submitComment(draft, root.id).then((ok) => {
																		if (ok) {
																			setReplyDrafts((cur) => ({ ...cur, [root.id]: "" }));
																			setReplyOpenFor(null);
																		}
																	});
																}}
															>
																<MentionInput
																	autoFocus
																	value={replyDrafts[root.id] ?? ""}
																	onChange={(next) => setReplyDrafts((cur) => ({ ...cur, [root.id]: next }))}
																	placeholder={t("workspace.editor.replyPlaceholder")}
																	className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-fg outline-none transition-colors focus:border-blue-500"
																/>
																<button
																	type="submit"
																	disabled={!(replyDrafts[root.id] ?? "").trim() || postingComment}
																	className="whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 active:scale-[0.97] motion-reduce:transition-none disabled:opacity-50"
																>
																	{t("workspace.editor.reply")}
																</button>
															</form>
														)}
													</li>
												))}
										</ul>
										{resolvedCount > 0 && (
											<button
												type="button"
												onClick={() => setShowResolved((value) => !value)}
												className="mt-3 text-[11px] font-medium text-fg-muted transition-colors hover:text-fg"
											>
												{showResolved ? t("workspace.editor.hideResolved") : t("workspace.editor.showResolved", { count: resolvedCount })}
											</button>
										)}
									</>
								)}
							</div>
						)}
					</div>
				</div>
			)}

			{/* Share modal */}
			{shareOpen && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setShareOpen(false); }}
				>
					<div className="ep-palette-in max-h-[85dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl border border-line bg-surface p-5 shadow-2xl">
						<div className="flex items-center justify-between">
							<h3 className="min-w-0 truncate text-base font-semibold text-fg">{t("workspace.editor.shareTitle", { title })}</h3>
							<button type="button" onClick={() => setShareOpen(false)} aria-label={t("navigation.close")} className="shrink-0 rounded-full p-1 text-fg-muted hover:bg-surface-muted">
								<X size={16} />
							</button>
						</div>
						<p className="flex items-center gap-2 text-xs text-fg-muted">
							{linkOn ? <Globe2 size={13} /> : <LockKeyhole size={13} />}
							{shareStatusLabel}
						</p>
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
								onChange={(e) => setShareRole(e.target.value as ShareRole)}
								className="h-8 text-xs"
							>
								<option value="edit">{t("workspace.editor.roleEditor")}</option>
								<option value="comment">{t("workspace.editor.roleCommenter")}</option>
								<option value="view">{t("workspace.editor.roleViewer")}</option>
							</Select>
							<button type="submit" disabled={shareBusy} className="whitespace-nowrap rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
								{t("tasks.add")}
							</button>
						</form>
						{shareMessage && <p className="text-xs text-fg-muted" aria-live="polite">{shareMessage}</p>}
						<div>
							<p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("drive.peopleWithAccess")}</p>
							<ul className="space-y-1">
								{shareState?.owner && (
									<li className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs">
										<span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold" style={getAvatarColorStyle(shareState.owner.email)}>
											{(shareState.owner.name.trim()[0] ?? "U").toUpperCase()}
										</span>
										<span className="min-w-0 flex-1">
											<span className="block truncate font-medium text-fg">{shareState.owner.name}</span>
											<span className="block truncate text-fg-muted">{shareState.owner.email}</span>
										</span>
										<span className="shrink-0 text-fg-muted">{t("drive.roleOwner")}</span>
									</li>
								)}
								{(shareState?.shares ?? []).map((person) => (
									<li key={person.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-surface-muted">
										<span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold" style={getAvatarColorStyle(person.email)}>
											{(person.name.trim()[0] ?? "U").toUpperCase()}
										</span>
										<span className="min-w-0 flex-1">
											<span className="block truncate font-medium text-fg">{person.name}</span>
											<span className="block truncate text-fg-muted">
												{person.email}
												{person.inherited ? ` · ${t("workspace.editor.inheritedAccess")}` : ""}
											</span>
										</span>
										{shareState?.role === "owner" && !person.inherited ? (
											<>
												<Select
													value={person.role}
													onChange={(e) => void changeShareRole(person, e.target.value as ShareRole)}
													disabled={shareBusy}
													className="h-8 shrink-0 text-xs"
													aria-label={person.name}
												>
													<option value="edit">{t("workspace.editor.roleEditor")}</option>
													<option value="comment">{t("workspace.editor.roleCommenter")}</option>
													<option value="view">{t("workspace.editor.roleViewer")}</option>
												</Select>
												<button
													type="button"
													onClick={() => void removeShare(person)}
													disabled={shareBusy}
													title={t("workspace.editor.removeAccess")}
													aria-label={t("workspace.editor.removeAccess")}
													className="shrink-0 rounded-full p-1 text-fg-muted transition-colors hover:bg-surface hover:text-red-600 disabled:opacity-50"
												>
													<X size={14} />
												</button>
											</>
										) : (
											<span className="shrink-0 text-fg-muted">
												{person.role === "edit"
													? t("workspace.editor.roleEditor")
													: person.role === "comment"
														? t("workspace.editor.roleCommenter")
														: t("workspace.editor.roleViewer")}
											</span>
										)}
									</li>
								))}
							</ul>
						</div>
						<div className="border-t border-line pt-3">
							<div className="flex items-center justify-between gap-2">
								<span className="text-xs text-fg-muted">{t("workspace.editor.anyoneWithLink")}</span>
								{shareLink ? (
									<span className="inline-flex items-center gap-1.5">
										<button
											type="button"
											onClick={() => void copyShareLink()}
											className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-line px-3 py-1 text-xs font-medium text-fg hover:bg-surface-muted"
										>
											<IconSwap swapped={copiedLink} icon={<Copy size={13} />} swappedIcon={<Check size={13} className="text-emerald-500" />} />
											<TextStateSwap activeKey={copiedLink ? "copied" : "idle"} states={{ idle: t("drive.copyLink"), copied: t("common.copied") }} />
										</button>
										<button
											type="button"
											onClick={() => void setPublicLink(false)}
											className="whitespace-nowrap rounded-full border border-line px-3 py-1 text-xs font-medium text-fg hover:bg-surface-muted"
										>
											{t("workspace.editor.turnOffLink")}
										</button>
									</span>
								) : (
									<button
										type="button"
										onClick={() => void setPublicLink(true)}
										className="whitespace-nowrap rounded-full border border-line px-3 py-1 text-xs font-medium text-fg hover:bg-surface-muted"
									>
										{t("workspace.editor.createLink")}
									</button>
								)}
							</div>
							{shareLink && <p className="mt-2 truncate rounded bg-surface-subtle px-2.5 py-1.5 font-mono text-[11px] text-fg-muted">{shareLink}</p>}
						</div>
						{shareLinks !== null && (
							<div className="border-t border-line pt-3">
								<p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("drive.linksTitle")}</p>
								<p className="mt-1 text-xs text-fg-muted">{t("drive.linksHint")}</p>
								{shareLinks.length > 0 && (
									<ul className="mt-2 space-y-2">
										{shareLinks.map((link) => (
											<li key={link.id} className="rounded-lg border border-line px-3 py-2 text-xs">
												<p className="flex items-center gap-2">
													<span className="min-w-0 flex-1 truncate font-medium text-fg">
														{link.label || t(link.permission === "edit" ? "drive.linkPermissionEdit" : link.permission === "download" ? "drive.linkPermissionDownload" : "drive.linkPermissionView")}
													</span>
													{link.hasPassword && <LockKeyhole size={13} className="shrink-0 text-fg-muted" aria-label={t("drive.linkPasswordSet")} />}
													<span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${link.status === "active" ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300" : "bg-surface-muted text-fg-muted"}`}>
														{t(`drive.linkStatus.${link.status}` as TranslationKey)}
													</span>
												</p>
												<p className="mt-1 text-fg-muted">
													{link.expiresAt ? t("drive.linkExpires", { date: formatEditorDateTime(locale, Date.parse(link.expiresAt)) }) : t("drive.linkNoExpiry")}
													{" · "}{t("drive.linkViews", { count: link.viewCount })}{link.maxViews !== null ? ` / ${link.maxViews}` : ""}
													{" · "}{t("drive.linkDownloads", { count: link.downloadCount })}{link.maxDownloads !== null ? ` / ${link.maxDownloads}` : ""}
												</p>
												<p className="mt-2 flex flex-wrap gap-1.5">
													{link.status !== "revoked" ? (
														<button type="button" disabled={shareBusy} onClick={() => void patchShareLink(link.id, { revoked: true })} className="whitespace-nowrap rounded-full border border-line px-2.5 py-1 text-[11px] font-medium text-fg transition-colors hover:bg-surface-muted disabled:opacity-50">
															{t("drive.linkRevoke")}
														</button>
													) : (
														<button type="button" disabled={shareBusy} onClick={() => void patchShareLink(link.id, { revoked: false })} className="whitespace-nowrap rounded-full border border-line px-2.5 py-1 text-[11px] font-medium text-fg transition-colors hover:bg-surface-muted disabled:opacity-50">
															{t("drive.linkRestore")}
														</button>
													)}
													<button type="button" disabled={shareBusy} onClick={() => void deleteShareLink(link.id)} className="whitespace-nowrap rounded-full border border-line px-2.5 py-1 text-[11px] font-medium text-red-600 transition-colors hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/50">
														{t("drive.linkDelete")}
													</button>
												</p>
											</li>
										))}
									</ul>
								)}
								<div className="mt-3 grid grid-cols-2 gap-2">
									<label className="text-xs text-fg-muted">{t("drive.linkPermission")}
										<Select value={linkPermission} onChange={(e) => setLinkPermission(e.target.value as EditorShareLink["permission"])} className="mt-1 h-8 w-full text-xs" aria-label={t("drive.linkPermission")}>
											<option value="view">{t("drive.linkPermissionView")}</option>
											<option value="suggest">{locale === "cs" ? "Zobrazit + návrhy (Suggestions)" : "View + Suggestions"}</option>
											<option value="download">{t("drive.linkPermissionDownload")}</option>
											<option value="edit">{t("drive.linkPermissionEdit")}</option>
										</Select>
									</label>
									<label className="text-xs text-fg-muted">{t("drive.linkExpiry")}
										<Select value={linkExpiry} onChange={(e) => setLinkExpiry(e.target.value)} className="mt-1 h-8 w-full text-xs" aria-label={t("drive.linkExpiry")}>
											{["", "1", "7", "30", "90", "365"].map((days) => (
												<option key={days || "never"} value={days}>{days ? t("drive.linkExpiryDays", { days }) : t("drive.linkNoExpiry")}</option>
											))}
										</Select>
									</label>
									<label className="text-xs text-fg-muted">{t("drive.linkPassword")}
										<input type="password" value={linkPassword} onChange={(e) => setLinkPassword(e.target.value)} placeholder={t("drive.linkPasswordOptional")} autoComplete="new-password" aria-label={t("drive.linkPassword")} className="mt-1 w-full rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-fg outline-none focus:border-blue-500" />
									</label>
									<label className="text-xs text-fg-muted">{t("drive.linkMaxViews")}
										<input type="number" min={1} value={linkMaxViews} onChange={(e) => setLinkMaxViews(e.target.value)} placeholder={t("drive.linkUnlimited")} aria-label={t("drive.linkMaxViews")} className="mt-1 w-full rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-fg outline-none focus:border-blue-500" />
									</label>
									<label className="text-xs text-fg-muted">{t("drive.linkMaxDownloads")}
										<input type="number" min={1} value={linkMaxDownloads} onChange={(e) => setLinkMaxDownloads(e.target.value)} placeholder={t("drive.linkUnlimited")} aria-label={t("drive.linkMaxDownloads")} className="mt-1 w-full rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-fg outline-none focus:border-blue-500" />
									</label>
								</div>
								<button type="button" disabled={shareBusy} onClick={() => void createShareLink()} className="mt-3 whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-surface-muted disabled:opacity-50">
									{t("drive.linkCreate")}
								</button>
								{freshLinkUrl && (
									<div className="mt-3">
										<p className="mb-1 text-xs text-fg-muted">{t("drive.linkCopyNow")}</p>
										<div className="flex gap-2">
											<input readOnly value={freshLinkUrl} onFocus={(e) => e.currentTarget.select()} aria-label={t("drive.copyLink")} className="min-w-0 flex-1 rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 font-mono text-[11px] text-fg-muted outline-none" />
											<button type="button" onClick={() => { void navigator.clipboard.writeText(freshLinkUrl).catch(() => undefined); setCopiedLink(true); setTimeout(() => setCopiedLink(false), 1800); }} className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-line px-3 py-1 text-xs font-medium text-fg hover:bg-surface-muted">
												<IconSwap swapped={copiedLink} icon={<Copy size={13} />} swappedIcon={<Check size={13} className="text-emerald-500" />} />
												{t("drive.copyLink")}
											</button>
										</div>
									</div>
								)}
							</div>
						)}
					</div>
				</div>
			)}
		</>
	);
}
