"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Download, ExternalLink, Link2, RefreshCw, Users } from "@/components/icons";
import { openContextMenu, type ContextMenuItem } from "@/components/context-menu";
import { useLanguage } from "@/components/language-provider";
import type { TranslationKey } from "@/lib/i18n/types";
import { WorkspaceEditorHeader, type EditorMenuGroup } from "@/components/workspace/editor-header";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { CRAFT_APPS, craftBundleUrl, type CraftAppId } from "@/lib/workspace/craft-apps";

type CollabPeer = {
	clientId: string;
	userId: string;
	name: string;
	email: string;
	color: string;
};

type FileMeta = {
	id: string;
	name: string;
	canWrite: boolean;
	contentType: string;
	updatedAt?: string;
	revision?: number;
};

export function CraftStudio({ appId, fileId }: { appId: CraftAppId; fileId?: string }) {
	const { t } = useLanguage();
	const app = CRAFT_APPS[appId];
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const wsRef = useRef<WebSocket | null>(null);

	const [bundleInstalled, setBundleInstalled] = useState<boolean | null>(null);
	const [meta, setMeta] = useState<FileMeta | null>(null);
	const [title, setTitle] = useState(fileId ? `${t("keep.untitled")}.${app.defaultExt}` : app.name);
	const [peers, setPeers] = useState<CollabPeer[]>([]);
	const [collabStatus, setCollabStatus] = useState<"connecting" | "live" | "offline">("offline");
	const [lastEvent, setLastEvent] = useState<string | null>(null);
	const [iframeKey, setIframeKey] = useState(0);

	// 1. Check whether the compiled WASM bundle exists on this server
	useEffect(() => {
		let active = true;
		void authFetch("/api/workspace/craft/status", { redirectOnUnauthorized: false })
			.then(async (res) => (res.ok ? ((await res.json()) as { installed?: Record<string, boolean> }) : null))
			.then((data) => {
				if (active) setBundleInstalled(Boolean(data?.installed?.[appId]));
			})
			.catch(() => {
				if (active) setBundleInstalled(false);
			});
		return () => { active = false; };
	}, [appId]);

	// 2. Load file metadata if editing a Drive file
	useEffect(() => {
		if (!fileId) return;
		let active = true;
		void authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`)
			.then(async (res) => (res.ok ? ((await res.json()) as { file: FileMeta }) : null))
			.then((data) => {
				if (active && data?.file) {
					setMeta(data.file);
					setTitle(data.file.name);
				}
			})
			.catch(() => undefined);
		return () => { active = false; };
	}, [fileId]);

	// 3. Connect to Live WebSocket Collab Hub (/api/collab/file:<id> or craft:<app>)
	useEffect(() => {
		if (typeof window === "undefined") return;
		const roomId = fileId ? `file:${fileId}` : `craft:${appId}`;
		const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
		const wsUrl = `${wsProto}//${window.location.host}/api/collab/${encodeURIComponent(roomId)}`;
		setCollabStatus("connecting");
		const ws = new WebSocket(wsUrl);
		wsRef.current = ws;

		ws.onopen = () => setCollabStatus("live");
		ws.onclose = () => setCollabStatus("offline");
		ws.onerror = () => setCollabStatus("offline");
		ws.onmessage = (event) => {
			try {
				const msg = JSON.parse(String(event.data)) as {
					type?: string;
					peers?: CollabPeer[];
					from?: CollabPeer;
					payload?: unknown;
				};
				if ((msg.type === "welcome" || msg.type === "presence") && Array.isArray(msg.peers)) {
					setPeers(msg.peers);
				} else if (msg.type === "sync") {
					iframeRef.current?.contentWindow?.postMessage(
						{ source: "ep-workspace-host", type: "collab-sync", payload: msg.payload },
						window.location.origin,
					);
					if (msg.from) setLastEvent(t("workspace.craft.syncedFrom", { name: msg.from.name }));
				} else if (msg.type === "saved" && msg.from) {
					setLastEvent(t("workspace.craft.savedBy", { name: msg.from.name }));
				}
			} catch {
				// ignore malformed frame
			}
		};

		return () => {
			ws.close();
			wsRef.current = null;
		};
	}, [appId, fileId, t]);

	// 4. Bridge messages from Craft WASM iframe (ready -> stream Drive file bytes into WASM)
	const pushFileToWasm = useCallback(async () => {
		if (!fileId || !iframeRef.current?.contentWindow) return;
		try {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/content?download=1`);
			if (!res.ok) return;
			const buf = await res.arrayBuffer();
			iframeRef.current.contentWindow.postMessage(
				{
					source: "ep-workspace-host",
					type: "load-file",
					payload: {
						name: meta?.name ?? title,
						mime: meta?.contentType ?? app.defaultMime,
						bytes: Array.from(new Uint8Array(buf)),
					},
				},
				window.location.origin,
			);
		} catch {
			// ignore
		}
	}, [app.defaultMime, fileId, meta?.contentType, meta?.name, title]);

	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			if (event.origin !== window.location.origin) return;
			const data = event.data as { source?: string; type?: string; payload?: unknown } | null;
			if (!data || data.source !== "ep-craft-wasm") return;
			if (data.type === "ready" && fileId) {
				void pushFileToWasm();
			} else if (data.type === "file-loaded") {
				setLastEvent(t("workspace.craft.loadedFromDrive"));
			} else if (data.type === "save-shortcut") {
				setLastEvent(t("workspace.craft.saveHint"));
			}
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [fileId, pushFileToWasm, t]);

	async function renameTitle() {
		if (!fileId || !meta?.canWrite || !title.trim()) return;
		const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				name: title.trim(),
				...(typeof meta.revision === "number" ? { baseRevision: meta.revision } : {}),
			}),
		});
		if (res.status === 409) {
			// A peer saved since we loaded metadata; refresh it instead of
			// silently dropping the rename or overwriting their version.
			setLastEvent(t("workspace.status.conflict"));
			const fresh = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
				redirectOnUnauthorized: false,
			}).catch(() => null);
			if (fresh?.ok) {
				const data = (await fresh.json()) as { file: FileMeta };
				setMeta(data.file);
			}
			return;
		}
		if (res.ok) {
			const data = (await res.json().catch(() => ({}))) as { updatedAt?: string; revision?: number };
			setMeta((cur) => (cur ? { ...cur, name: title.trim(), updatedAt: data.updatedAt ?? cur.updatedAt, revision: data.revision ?? cur.revision } : cur));
		}
		if (wsRef.current?.readyState === WebSocket.OPEN) {
			wsRef.current.send(JSON.stringify({ type: "saved", updatedAt: new Date().toISOString() }));
		}
	}

	const appIcon =
		appId === "wordcraft"
			? WORKSPACE_APP_ICONS.docs
			: appId === "gridcraft"
				? WORKSPACE_APP_ICONS.sheets
				: appId === "deckcraft"
					? WORKSPACE_APP_ICONS.slides
					: WORKSPACE_APP_ICONS[appId];

	const menus = useMemo<EditorMenuGroup[]>(
		() => [
			{
				label: t("workspace.menu.file"),
				items: [
					...(fileId
						? [
								{
									label: t("workspace.craft.downloadFromDrive"),
									onClick: () => window.open(`/api/drive/items/${encodeURIComponent(fileId)}/content?download=1`, "_blank"),
								},
							]
						: []),
					{ label: t("workspace.craft.reloadEngine"), onClick: () => setIframeKey((k) => k + 1) },
				],
			},
			{
				label: t("workspace.menu.view"),
				items: [
					...(fileId && app.nativeFallbackPath
						? [
								{
									label: t("workspace.craft.switchNative"),
									onClick: () => {
										window.location.href = app.nativeFallbackPath!(fileId);
									},
								},
							]
						: []),
					{
						label: t("workspace.palette.openDriveAction"),
						onClick: () => {
							window.location.href = "/drive";
						},
					},
				],
			},
		],
		[app, fileId, t],
	);

	return (
		<div
			className="flex h-dvh flex-col bg-canvas text-fg"
			onContextMenu={(event) => {
				// The WASM canvas lives in an iframe and keeps its own menu;
				// this covers the studio chrome around it. Text fields native.
				if ((event.target as Element).closest("input, textarea, select, [contenteditable]")) return;
				event.preventDefault();
				event.stopPropagation();
				const items: ContextMenuItem[] = [
					...(fileId
						? [
								{ label: t("workspace.craft.downloadFromDrive"), icon: <Download size={15} />, onSelect: () => window.open(`/api/drive/items/${encodeURIComponent(fileId)}/content?download=1`, "_blank", "noopener") },
								...(app.nativeFallbackPath
									? [{ label: t("workspace.craft.switchNative"), icon: <ExternalLink size={15} />, onSelect: () => { window.location.href = app.nativeFallbackPath!(fileId); } }]
									: []),
								{ label: t("contextMenu.copyLink"), icon: <Link2 size={15} />, onSelect: () => void navigator.clipboard?.writeText(window.location.href).catch(() => undefined) },
								{ label: t("contextMenu.copyName"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(title).catch(() => undefined) },
								{ separator: true } as const,
							]
						: []),
					{ label: t("workspace.craft.reloadEngine"), icon: <RefreshCw size={15} />, onSelect: () => setIframeKey((k) => k + 1) },
					{ label: t("workspace.palette.openDriveAction"), icon: <ExternalLink size={15} />, onSelect: () => { window.location.href = "/drive"; } },
				];
				openContextMenu({ x: event.clientX, y: event.clientY, label: title, items });
			}}
		>
			{fileId ? (
				<WorkspaceEditorHeader
					fileId={fileId}
					backHref={`/craft/${appId}`}
					backTitle={t("workspace.craft.backTo", { app: app.name })}
					icon={appIcon}
					title={title}
					onTitleChange={setTitle}
					onTitleBlur={() => void renameTitle()}
					canWrite={Boolean(meta?.canWrite)}
					menus={menus}
					statusNode={
						<span className="inline-flex items-center gap-1.5">
							<span className={`h-2 w-2 rounded-full ${collabStatus === "live" ? "bg-emerald-500" : "bg-amber-500"}`} />
							{collabStatus === "live" ? t("workspace.craft.liveOnline", { count: Math.max(1, peers.length) }) : t("workspace.craft.offline")}
							{lastEvent ? ` · ${lastEvent}` : ""}
						</span>
					}
					actions={
						<div className="flex items-center gap-2">
							{peers.length > 0 && (
								<div className="hidden items-center -space-x-1.5 sm:flex" title={peers.map((p) => p.name).join(", ")}>
									{peers.slice(0, 4).map((p) => (
										<span
											key={p.clientId}
											className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-surface text-[10px] font-semibold text-white"
											style={{ backgroundColor: p.color }}
										>
											{(p.name[0] ?? "U").toUpperCase()}
										</span>
									))}
								</div>
							)}
							{app.nativeFallbackPath && (
								<Link
									href={app.nativeFallbackPath(fileId)}
									className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted md:inline-flex"
								>
									{t("slides.nativeEditor")}
								</Link>
							)}
						</div>
					}
				/>
			) : (
				<header className="flex h-14 shrink-0 items-center justify-between border-b border-line bg-surface px-4 shadow-[0_1px_6px_rgba(60,64,67,0.08)] lg:pr-[calc(var(--ep-right-rail-width)+0.5rem)] transition-[padding-right] duration-200 motion-reduce:transition-none">
					<div className="flex items-center gap-2.5">
						<img src={appIcon} alt="" className="h-7 w-7" />
						<span className="text-sm font-semibold text-fg">{app.name}</span>
						<span className="rounded-full bg-surface-muted px-2 py-0.5 text-[10px] font-medium text-fg-muted">WebAssembly</span>
						<span className="hidden items-center gap-1 text-xs text-fg-muted sm:inline-flex">
							<Users size={12} /> {t("workspace.craft.online", { count: Math.max(1, peers.length) })}
						</span>
					</div>
					<div className="flex items-center gap-2">
						<Link href="/drive" className="hidden rounded-full border border-line px-3 py-1 text-xs font-medium text-fg-body hover:bg-surface-muted sm:inline-flex">
							{t("drive.title")}
						</Link>
						<WorkspaceAppControls />
					</div>
				</header>
			)}

			<main className="min-h-0 flex-1 lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
				{bundleInstalled === null ? (
					<div className="flex h-full items-center justify-center text-sm text-fg-muted">
						{t("workspace.craft.checkingBundle", { app: app.name })}
					</div>
				) : bundleInstalled && appId === "pdfcraft" && !fileId ? (
					// A PDF reader with no PDF is a blank canvas; offer the ways in
					// instead of an empty editor.
					<div className="mx-auto mt-14 max-w-xl px-4">
						<div className="rounded-2xl border border-line bg-surface p-8 text-center shadow-sm">
							<img src={appIcon} alt="" className="mx-auto h-14 w-14" />
							<h2 className="mt-4 text-lg font-semibold text-fg">{t("workspace.craft.pdfStartTitle")}</h2>
							<p className="mt-2 text-sm text-fg-muted">{t("workspace.craft.pdfStartHint")}</p>
							<div className="mt-6 flex flex-wrap items-center justify-center gap-3">
								<Link href="/drive" className="rounded-full bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700">
									{t("workspace.craft.pdfOpenFromDrive")}
								</Link>
								<Link href="/drive/pdf-tools" className="rounded-full border border-line px-4 py-2 text-xs font-medium text-fg-body hover:bg-surface-muted">
									{t("pdfTools.title")}
								</Link>
							</div>
						</div>
					</div>
				) : bundleInstalled ? (
					<iframe
						key={iframeKey}
						ref={iframeRef}
						src={craftBundleUrl(appId)}
						title={app.name}
						className="h-full w-full border-0"
						allow="clipboard-read; clipboard-write; fullscreen"
					/>
				) : (
					<div className="mx-auto mt-14 max-w-xl px-4">
						<div className="rounded-2xl border border-line bg-surface p-8 text-center shadow-sm">
							<div
								className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl text-lg font-bold text-white"
								style={{ backgroundColor: app.accentColor }}
							>
								{app.name[0]}
							</div>
							<h2 className="text-lg font-semibold text-fg">{t("workspace.craft.bundleMissing", { app: app.name })}</h2>
							<p className="mt-2 text-sm text-fg-muted">{t(`workspace.craft.tagline.${appId}` as TranslationKey)}</p>
							<p className="mt-3 text-xs leading-relaxed text-fg-muted">
								{t("workspace.craft.bundleHintBefore")} <code className="rounded bg-surface-muted px-1.5 py-0.5 font-mono">Build Craft WASM Bundles</code> {t("workspace.craft.bundleHintMiddle")}{" "}
								<code className="font-mono">{app.repo}</code> {t("workspace.craft.bundleHintAfter")} <code className="font-mono">craft-wasm-latest</code>. {t("workspace.craft.bundleHintEnd")}
							</p>
							<div className="mt-6 flex flex-wrap items-center justify-center gap-3">
								{fileId && app.nativeFallbackPath && (
									<Link
										href={app.nativeFallbackPath(fileId)}
										className="rounded-full bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
									>
										{t("workspace.craft.openNative")}
									</Link>
								)}
								<Link
									href="/drive"
									className="rounded-full border border-line px-4 py-2 text-xs font-medium text-fg-body hover:bg-surface-muted"
								>
									{t("workspace.moduleDisabled.backToDrive")}
								</Link>
							</div>
						</div>
					</div>
				)}
			</main>
		</div>
	);
}
