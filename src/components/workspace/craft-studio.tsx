"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Users } from "@/components/icons";
import { WorkspaceEditorHeader, type EditorMenuGroup } from "@/components/workspace/editor-header";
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
};

export function CraftStudio({ appId, fileId }: { appId: CraftAppId; fileId?: string }) {
	const app = CRAFT_APPS[appId];
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const wsRef = useRef<WebSocket | null>(null);

	const [bundleInstalled, setBundleInstalled] = useState<boolean | null>(null);
	const [meta, setMeta] = useState<FileMeta | null>(null);
	const [title, setTitle] = useState(fileId ? `Untitled.${app.defaultExt}` : app.name);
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
					if (msg.from) setLastEvent(`Synced from ${msg.from.name}`);
				} else if (msg.type === "saved" && msg.from) {
					setLastEvent(`Saved by ${msg.from.name}`);
				}
			} catch {
				// ignore malformed frame
			}
		};

		return () => {
			ws.close();
			wsRef.current = null;
		};
	}, [appId, fileId]);

	// 4. Bridge messages from Craft WASM iframe (ready -> stream Drive file bytes into WASM)
	const pushFileToWasm = useCallback(async () => {
		if (!fileId || !iframeRef.current?.contentWindow) return;
		try {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/download`);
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
				setLastEvent("Loaded from Drive");
			} else if (data.type === "save-shortcut") {
				setLastEvent("Use File → Save inside Craft or export to Drive");
			}
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [fileId, pushFileToWasm]);

	async function renameTitle() {
		if (!fileId || !meta?.canWrite || !title.trim()) return;
		await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: title.trim() }),
		});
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
					: WORKSPACE_APP_ICONS.drive;

	const menus = useMemo<EditorMenuGroup[]>(
		() => [
			{
				label: "File",
				items: [
					...(fileId
						? [
								{
									label: "Download from Drive",
									onClick: () => window.open(`/api/drive/items/${encodeURIComponent(fileId)}/download`, "_blank"),
								},
							]
						: []),
					{ label: "Reload WASM engine", onClick: () => setIframeKey((k) => k + 1) },
				],
			},
			{
				label: "View",
				items: [
					...(fileId && app.nativeFallbackPath
						? [
								{
									label: "Switch to lightweight native editor",
									onClick: () => {
										window.location.href = app.nativeFallbackPath!(fileId);
									},
								},
							]
						: []),
					{
						label: "Open Drive",
						onClick: () => {
							window.location.href = "/drive";
						},
					},
				],
			},
		],
		[app, fileId],
	);

	return (
		<div className="flex h-dvh flex-col bg-canvas text-fg">
			{fileId ? (
				<WorkspaceEditorHeader
					fileId={fileId}
					backHref={`/craft/${appId}`}
					backTitle={`Back to ${app.name}`}
					icon={appIcon}
					title={title}
					onTitleChange={setTitle}
					onTitleBlur={() => void renameTitle()}
					canWrite={Boolean(meta?.canWrite)}
					menus={menus}
					statusNode={
						<span className="inline-flex items-center gap-1.5">
							<span className={`h-2 w-2 rounded-full ${collabStatus === "live" ? "bg-emerald-500" : "bg-amber-500"}`} />
							{collabStatus === "live" ? `Live · ${Math.max(1, peers.length)} online` : "Offline"}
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
									Native editor
								</Link>
							)}
						</div>
					}
				/>
			) : (
				<header className="flex h-14 shrink-0 items-center justify-between border-b border-line bg-surface px-4 lg:pr-14">
					<div className="flex items-center gap-2.5">
						<img src={appIcon} alt="" className="h-7 w-7" />
						<span className="text-sm font-semibold text-fg">{app.name}</span>
						<span className="rounded-full bg-surface-muted px-2 py-0.5 text-[10px] font-medium text-fg-muted">WebAssembly</span>
						<span className="hidden items-center gap-1 text-xs text-fg-muted sm:inline-flex">
							<Users size={12} /> {Math.max(1, peers.length)} online
						</span>
					</div>
					<div className="flex items-center gap-2">
						<Link href="/drive" className="rounded-full border border-line px-3 py-1 text-xs font-medium text-fg-body hover:bg-surface-muted">
							Drive
						</Link>
					</div>
				</header>
			)}

			<main className="min-h-0 flex-1 lg:pr-12">
				{bundleInstalled === null ? (
					<div className="flex h-full items-center justify-center text-sm text-fg-muted">
						Checking {app.name} WebAssembly bundle…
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
							<h2 className="text-lg font-semibold text-fg">{app.name} WASM bundle is not installed yet</h2>
							<p className="mt-2 text-sm text-fg-muted">{app.tagline}</p>
							<p className="mt-3 text-xs leading-relaxed text-fg-muted">
								Run the <code className="rounded bg-surface-muted px-1.5 py-0.5 font-mono">Build Craft WASM Bundles</code> GitHub Actions workflow once to compile{" "}
								<code className="font-mono">{app.repo}</code> to WebAssembly and publish the <code className="font-mono">craft-wasm-latest</code> release. The next Docker build automatically includes it with 0 MB server RAM overhead.
							</p>
							<div className="mt-6 flex flex-wrap items-center justify-center gap-3">
								{fileId && app.nativeFallbackPath && (
									<Link
										href={app.nativeFallbackPath(fileId)}
										className="rounded-full bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
									>
										Open in Native Editor
									</Link>
								)}
								<Link
									href="/drive"
									className="rounded-full border border-line px-4 py-2 text-xs font-medium text-fg-body hover:bg-surface-muted"
								>
									Back to Drive
								</Link>
							</div>
						</div>
					</div>
				)}
			</main>
		</div>
	);
}
