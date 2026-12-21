"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type KeyboardEvent as ReactKeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	type WheelEvent as ReactWheelEvent,
} from "react";
import toast from "react-hot-toast";
import { AppHeader } from "@/components/app-header";
import { showUndoToast } from "@/components/undo-toast";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { mindText, type MindStringKey } from "@/lib/mind/i18n";
import {
	applyMindOp,
	createMindNode,
	findMindNode,
	findMindParent,
	layoutMind,
	visibleMindNodes,
	MIND_COLORS,
	MIND_NODE_HEIGHT,
	MIND_NODE_WIDTH,
	type MindColor,
	type MindDoc,
	type MindNode,
	type MindOp,
} from "@/lib/mind/model";

type Presence = {
	userId: string;
	clientId: string;
	name: string;
	selectedNodeId: string | null;
	updatedAt: number;
};

type OpRecord = { seq: number; opId: string; userId: string; op: MindOp };

const COLOR_STYLES: Record<MindColor, string> = {
	default: "bg-surface border-line",
	blue: "bg-blue-50 border-blue-300 dark:bg-blue-950/40 dark:border-blue-700",
	green: "bg-emerald-50 border-emerald-300 dark:bg-emerald-950/40 dark:border-emerald-700",
	amber: "bg-amber-50 border-amber-300 dark:bg-amber-950/40 dark:border-amber-700",
	red: "bg-red-50 border-red-300 dark:bg-red-950/40 dark:border-red-700",
	purple: "bg-purple-50 border-purple-300 dark:bg-purple-950/40 dark:border-purple-700",
	pink: "bg-rose-50 border-rose-300 dark:bg-rose-950/40 dark:border-rose-700",
	teal: "bg-teal-50 border-teal-300 dark:bg-teal-950/40 dark:border-teal-700",
};
const COLOR_DOTS: Record<MindColor, string> = {
	default: "bg-white border-neutral-300",
	blue: "bg-blue-400 border-blue-500",
	green: "bg-emerald-400 border-emerald-500",
	amber: "bg-amber-400 border-amber-500",
	red: "bg-red-400 border-red-500",
	purple: "bg-purple-400 border-purple-500",
	pink: "bg-rose-400 border-rose-500",
	teal: "bg-teal-400 border-teal-500",
};
const PEER_COLORS = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#ea580c"];
function peerColor(userId: string): string {
	let hash = 0;
	for (let i = 0; i < userId.length; i += 1) hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
	return PEER_COLORS[hash % PEER_COLORS.length]!;
}

export default function MindEditorPage() {
	const params = useParams<{ id: string }>();
	const router = useRouter();
	const mapId = params.id;
	const { locale } = useLanguage();
	const t = useCallback(
		(key: MindStringKey, vars?: Record<string, string | number>) => mindText(locale, key, vars),
		[locale],
	);

	const [doc, setDoc] = useState<MindDoc | null>(null);
	const [canWrite, setCanWrite] = useState(false);
	const [isOwner, setIsOwner] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [parentId, setParentId] = useState<string | null>(null);
	const [loadError, setLoadError] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const [noteDraft, setNoteDraft] = useState("");
	const [presence, setPresence] = useState<Presence[]>([]);
	const [selfUserId, setSelfUserId] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [connected, setConnected] = useState(true);
	const [view, setView] = useState({ x: 60, y: 60, k: 1 });

	const docRef = useRef<MindDoc | null>(null);
	const seqRef = useRef(0);
	const ownOpIds = useRef(new Set<string>());
	const clientIdRef = useRef(`c_${Math.random().toString(36).slice(2, 12)}`);
	const selectedRef = useRef<string | null>(null);
	selectedRef.current = selectedId;
	const canvasRef = useRef<HTMLDivElement | null>(null);
	const panRef = useRef<{ startX: number; startY: number; viewX: number; viewY: number } | null>(null);

	const adoptDoc = useCallback((next: MindDoc, seq: number) => {
		docRef.current = next;
		seqRef.current = seq;
		setDoc(next);
		setSelectedId((current) =>
			current && findMindNode(next.root, current) ? current : next.root.id,
		);
	}, []);

	const refetch = useCallback(async () => {
		const response = await authFetch(`/api/mind/maps/${encodeURIComponent(mapId)}`, {
			cache: "no-store",
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const data = (await response.json()) as {
			map: { canWrite: boolean; parentId: string | null; ownerId: string };
			doc: MindDoc;
			seq: number;
			presence: Presence[];
			self: { userId: string };
		};
		setCanWrite(data.map.canWrite);
		setIsOwner(data.map.ownerId === data.self.userId);
		setParentId(data.map.parentId);
		setPresence(data.presence);
		setSelfUserId(data.self.userId);
		adoptDoc(data.doc, data.seq);
		return data;
	}, [mapId, adoptDoc]);

	useEffect(() => {
		refetch().catch(() => setLoadError(true));
	}, [refetch]);

	const applyRemoteOps = useCallback(
		(records: OpRecord[]) => {
			let current = docRef.current;
			if (!current) return;
			for (const record of records) {
				if (record.seq <= seqRef.current) continue;
				if (record.seq > seqRef.current + 1) {
					// Gap: resync from the server doc instead of guessing.
					void refetch().catch(() => undefined);
					return;
				}
				seqRef.current = record.seq;
				if (ownOpIds.current.has(record.opId)) {
					ownOpIds.current.delete(record.opId);
					continue; // already applied optimistically
				}
				current = applyMindOp(current, record.op).doc;
			}
			if (current !== docRef.current) {
				docRef.current = current;
				setDoc(current);
				setSelectedId((selected) =>
					selected && findMindNode(current!.root, selected) ? selected : current!.root.id,
				);
			}
		},
		[refetch],
	);

	// Realtime: SSE over the server op log, polling fallback.
	useEffect(() => {
		if (!docRef.current) return;
		let stopped = false;
		let source: EventSource | null = null;
		let pollTimer: ReturnType<typeof setInterval> | null = null;
		let retryTimer: ReturnType<typeof setTimeout> | null = null;

		const poll = async () => {
			try {
				const response = await authFetch(
					`/api/mind/maps/${encodeURIComponent(mapId)}/ops?since=${seqRef.current}`,
					{ cache: "no-store" },
				);
				if (!response.ok) return;
				const data = (await response.json()) as {
					ops?: OpRecord[];
					resync?: boolean;
					doc?: MindDoc;
					seq: number;
				};
				if (data.resync && data.doc) adoptDoc(data.doc, data.seq);
				else if (data.ops) applyRemoteOps(data.ops);
			} catch {
				// next poll retries
			}
		};

		const connect = () => {
			if (stopped) return;
			source = new EventSource(
				`/api/mind/maps/${encodeURIComponent(mapId)}/events?since=${seqRef.current}`,
			);
			source.addEventListener("hello", () => setConnected(true));
			source.addEventListener("ops", (event) => {
				const data = JSON.parse((event as MessageEvent).data) as { ops: OpRecord[] };
				applyRemoteOps(data.ops);
			});
			source.addEventListener("resync", (event) => {
				const data = JSON.parse((event as MessageEvent).data) as { doc: MindDoc; seq: number };
				adoptDoc(data.doc, data.seq);
			});
			source.addEventListener("presence", (event) => {
				const data = JSON.parse((event as MessageEvent).data) as { presence: Presence[] };
				setPresence(data.presence);
			});
			source.onerror = () => {
				setConnected(false);
				source?.close();
				source = null;
				if (stopped) return;
				if (!pollTimer) pollTimer = setInterval(() => void poll(), 4_000);
				retryTimer = setTimeout(() => {
					if (pollTimer) clearInterval(pollTimer);
					pollTimer = null;
					connect();
				}, 15_000);
			};
		};
		connect();
		return () => {
			stopped = true;
			source?.close();
			if (pollTimer) clearInterval(pollTimer);
			if (retryTimer) clearTimeout(retryTimer);
		};
		// Connect once the doc is loaded; seq is read from the ref.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [mapId, doc === null]);

	// Presence heartbeat (also returns the peer list as a fallback channel).
	useEffect(() => {
		if (!doc) return;
		let stopped = false;
		const beat = async () => {
			try {
				const response = await authFetch(`/api/mind/maps/${encodeURIComponent(mapId)}/presence`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						clientId: clientIdRef.current,
						selectedNodeId: selectedRef.current,
					}),
				});
				if (response.ok && !stopped) {
					const data = (await response.json()) as { presence: Presence[] };
					setPresence(data.presence);
				}
			} catch {
				// presence is best-effort
			}
		};
		void beat();
		const timer = setInterval(() => void beat(), 5_000);
		return () => {
			stopped = true;
			clearInterval(timer);
		};
	}, [mapId, doc === null, selectedId]);

	const sendOp = useCallback(
		async (op: MindOp) => {
			const current = docRef.current;
			if (!current || !canWrite) return false;
			const result = applyMindOp(current, op);
			if (!result.applied) return false;
			docRef.current = result.doc;
			setDoc(result.doc);
			const opId = `op_${Math.random().toString(36).slice(2, 14)}`;
			ownOpIds.current.add(opId);
			try {
				const response = await authFetch(`/api/mind/maps/${encodeURIComponent(mapId)}/ops`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ ops: [{ opId, baseSeq: seqRef.current, op }] }),
				});
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const data = (await response.json()) as { seq: number; conflicts: string[] };
				// Our op is sequenced; peers' ops between baseSeq and seq arrive
				// over SSE/poll and apply on top (per-node last-write-wins).
				if (data.conflicts.length > 0) { setNotice(t("mind.conflict")); toast(t("mind.conflict")); }
			} catch {
				ownOpIds.current.delete(opId);
				await refetch().catch(() => undefined);
			}
			return true;
		},
		[canWrite, mapId, refetch, t],
	);

	const selected: MindNode | null =
		doc && selectedId ? findMindNode(doc.root, selectedId) : null;

	useEffect(() => {
		setNoteDraft(selected?.note ?? "");
		// Only reseed the note box when the selection changes, not on peer edits.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selectedId]);

	const addChild = useCallback(
		(parentNodeId: string) => {
			const node = createMindNode(t("mind.newNode"));
			void sendOp({ type: "add", parentId: parentNodeId, node }).then((ok) => {
				if (ok) {
					setSelectedId(node.id);
					setEditingId(node.id);
					setDraft(node.text);
				}
			});
		},
		[sendOp, t],
	);

	const addSibling = useCallback(
		(nodeId: string) => {
			if (!docRef.current) return;
			const parent = findMindParent(docRef.current.root, nodeId);
			if (!parent) {
				addChild(nodeId);
				return;
			}
			const index = parent.children.findIndex((child) => child.id === nodeId) + 1;
			const node = createMindNode(t("mind.newNode"));
			void sendOp({ type: "add", parentId: parent.id, node, index }).then((ok) => {
				if (ok) {
					setSelectedId(node.id);
					setEditingId(node.id);
					setDraft(node.text);
				}
			});
		},
		[addChild, sendOp, t],
	);

	const commitEdit = useCallback(() => {
		if (!editingId) return;
		const text = draft.trim();
		setEditingId(null);
		if (text) void sendOp({ type: "update", nodeId: editingId, patch: { text } });
	}, [draft, editingId, sendOp]);

	function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
		if (!doc || editingId) return;
		const target = event.target as HTMLElement;
		if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;
		const current = selectedId ?? doc.root.id;
		const node = findMindNode(doc.root, current);
		if (!node) return;
		if (event.key === "Tab" && canWrite) {
			event.preventDefault();
			addChild(current);
		} else if (event.key === "Enter" && canWrite) {
			event.preventDefault();
			addSibling(current);
		} else if (event.key === "F2" && canWrite) {
			event.preventDefault();
			setEditingId(current);
			setDraft(node.text);
		} else if ((event.key === "Delete" || event.key === "Backspace") && canWrite) {
			if (current === doc.root.id) return;
			event.preventDefault();
			const parent = findMindParent(doc.root, current);
			void sendOp({ type: "remove", nodeId: current });
			if (parent) setSelectedId(parent.id);
		} else if (event.key === "ArrowRight") {
			event.preventDefault();
			if (!node.collapsed && node.children.length > 0) setSelectedId(node.children[0]!.id);
		} else if (event.key === "ArrowLeft") {
			event.preventDefault();
			const parent = findMindParent(doc.root, current);
			if (parent) setSelectedId(parent.id);
		} else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
			event.preventDefault();
			const parent = findMindParent(doc.root, current);
			const siblings = parent ? parent.children : [doc.root];
			const index = siblings.findIndex((child) => child.id === current);
			const next = siblings[index + (event.key === "ArrowDown" ? 1 : -1)];
			if (next) setSelectedId(next.id);
		} else if (event.key === "+" || event.key === "=") {
			setView((v) => ({ ...v, k: Math.min(2.5, v.k * 1.15) }));
		} else if (event.key === "-") {
			setView((v) => ({ ...v, k: Math.max(0.2, v.k / 1.15) }));
		}
	}

	const layout = useMemo(
		() => (doc ? layoutMind(doc.root) : new Map<string, { x: number; y: number; depth: number }>()),
		[doc],
	);
	const visible = useMemo(() => (doc ? visibleMindNodes(doc.root) : []), [doc]);

	const fit = useCallback(() => {
		const canvas = canvasRef.current;
		if (!canvas || layout.size === 0) return;
		let maxX = 0;
		let maxY = 0;
		for (const entry of layout.values()) {
			maxX = Math.max(maxX, entry.x + MIND_NODE_WIDTH);
			maxY = Math.max(maxY, entry.y + MIND_NODE_HEIGHT);
		}
		const rect = canvas.getBoundingClientRect();
		const k = Math.max(0.2, Math.min(1.2, (rect.width - 80) / maxX, (rect.height - 80) / maxY));
		setView({ x: 40, y: 40, k });
	}, [layout]);

	useEffect(() => {
		if (doc) fit();
		// Fit once on first load only.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [doc === null]);

	function onWheel(event: ReactWheelEvent<HTMLDivElement>) {
		const rect = canvasRef.current?.getBoundingClientRect();
		if (!rect) return;
		const px = event.clientX - rect.left;
		const py = event.clientY - rect.top;
		setView((v) => {
			const k = Math.max(0.2, Math.min(2.5, v.k * (event.deltaY < 0 ? 1.1 : 1 / 1.1)));
			return { k, x: px - ((px - v.x) / v.k) * k, y: py - ((py - v.y) / v.k) * k };
		});
	}

	function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
		if ((event.target as HTMLElement).closest("[data-mind-node]")) return;
		panRef.current = { startX: event.clientX, startY: event.clientY, viewX: view.x, viewY: view.y };
		(event.currentTarget as HTMLDivElement).setPointerCapture(event.pointerId);
	}
	function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
		const pan = panRef.current;
		if (!pan) return;
		setView((v) => ({
			...v,
			x: pan.viewX + (event.clientX - pan.startX),
			y: pan.viewY + (event.clientY - pan.startY),
		}));
	}

	async function convert(target: "tasks" | "doc") {
		if (!selectedId) return;
		setNotice(null);
		try {
			const response = await authFetch(`/api/mind/maps/${encodeURIComponent(mapId)}/convert`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ target, nodeId: selectedId }),
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const data = (await response.json()) as {
				list?: string;
				count?: number;
				name?: string;
				url?: string;
			};
			if (target === "tasks") {
				setNotice(t("mind.convertedTasks", { count: data.count ?? 0, list: data.list ?? "" }));
			} else {
				setNotice(`${t("mind.convertedDoc", { name: data.name ?? "" })} ${data.url ?? ""}`);
			}
		} catch {
			setNotice(t("mind.convertFailed"));
			toast.error(t("mind.convertFailed"));
		}
	}

	async function deleteMap() {
		if (deleting || !window.confirm(t("mind.confirmDeleteMap", { name: doc?.title ?? "" }))) return;
		setDeleting(true);
		try {
			const response = await authFetch(`/api/mind/maps/${encodeURIComponent(mapId)}`, { method: "DELETE" });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			showUndoToast(t("mind.trashed"), t("mind.undo"), () => {
				void (async () => {
					const restore = await authFetch(`/api/mind/maps/${encodeURIComponent(mapId)}`, {
						method: "PATCH",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ trashed: false }),
					}).catch(() => null);
					if (restore?.ok) {
						toast.success(t("mind.restored"));
						router.push(`/mind/${encodeURIComponent(mapId)}`);
					} else {
						toast.error(t("mind.deleteFailed"));
					}
				})();
			});
			router.push("/mind");
		} catch {
			toast.error(t("mind.deleteFailed"));
			setDeleting(false);
		}
	}

	const peers = presence.filter((p) => p.clientId !== clientIdRef.current);
	const peerByNode = new Map<string, Presence>();
	for (const peer of peers) {
		if (peer.selectedNodeId) peerByNode.set(peer.selectedNodeId, peer);
	}

	if (loadError) {
		return (
			<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
				<AppHeader sticky icon={WORKSPACE_APP_ICONS.mind} title={t("mind.title")} href="/mind" />
				<main className="mx-auto max-w-2xl px-4 py-10">
					<p className="text-sm text-fg-muted">{t("mind.notFound")}</p>
					<Link href="/mind" className="mt-4 inline-block text-sm font-medium text-purple-700 hover:underline">
						{t("mind.back")}
					</Link>
				</main>
			</div>
		);
	}

	return (
		<div className="flex min-h-dvh flex-col bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader
				sticky
				icon={WORKSPACE_APP_ICONS.mind}
				title={doc?.title ?? t("mind.title")}
				href="/mind"
			/>
			<div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2 text-sm">
				<Link href="/mind" className="font-medium text-purple-700 hover:underline">
					← {t("mind.back")}
				</Link>
				<span className="mx-1 h-5 w-px bg-line" aria-hidden />
				<button type="button" disabled={!canWrite || !selectedId} onClick={() => selectedId && addChild(selectedId)} className="rounded-full border border-line px-3 py-1 hover:bg-surface-muted disabled:opacity-50">
					+ {t("mind.addChild")}
				</button>
				<button type="button" disabled={!canWrite || !selectedId} onClick={() => selectedId && addSibling(selectedId)} className="rounded-full border border-line px-3 py-1 hover:bg-surface-muted disabled:opacity-50">
					+ {t("mind.addSibling")}
				</button>
				<button
					type="button"
					disabled={!canWrite || !selected || selected.children.length === 0}
					onClick={() =>
						selected &&
						void sendOp({
							type: "update",
							nodeId: selected.id,
							patch: { collapsed: !selected.collapsed },
						})
					}
					className="rounded-full border border-line px-3 py-1 hover:bg-surface-muted disabled:opacity-50"
				>
					{selected?.collapsed ? t("mind.expand") : t("mind.collapse")}
				</button>
				<span className="flex items-center gap-1" aria-label={t("mind.color")}>
					{MIND_COLORS.map((color) => (
						<button
							key={color}
							type="button"
							disabled={!canWrite || !selectedId}
							aria-label={`${t("mind.color")}: ${color}`}
							onClick={() =>
								selectedId &&
								void sendOp({ type: "update", nodeId: selectedId, patch: { color } })
							}
							className={`h-5 w-5 rounded-full border ${COLOR_DOTS[color]} disabled:opacity-50`}
						/>
					))}
				</span>
				<span className="mx-1 h-5 w-px bg-line" aria-hidden />
				<button type="button" disabled={!selectedId} onClick={() => void convert("tasks")} className="rounded-full border border-line px-3 py-1 hover:bg-surface-muted disabled:opacity-50">
					{t("mind.toTasks")}
				</button>
				<button type="button" disabled={!selectedId} onClick={() => void convert("doc")} className="rounded-full border border-line px-3 py-1 hover:bg-surface-muted disabled:opacity-50">
					{t("mind.toDoc")}
				</button>
				<span className="mx-1 h-5 w-px bg-line" aria-hidden />
				<button type="button" aria-label={t("mind.zoomOut")} onClick={() => setView((v) => ({ ...v, k: Math.max(0.2, v.k / 1.2) }))} className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-muted">−</button>
				<button type="button" aria-label={t("mind.zoomIn")} onClick={() => setView((v) => ({ ...v, k: Math.min(2.5, v.k * 1.2) }))} className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-muted">+</button>
				<button type="button" onClick={fit} className="rounded-full border border-line px-3 py-1 hover:bg-surface-muted">
					{t("mind.fit")}
				</button>
				{doc ? (
					<Link
						href={parentId ? `/drive?folder=${encodeURIComponent(parentId)}` : "/drive"}
						className="ml-auto shrink-0 whitespace-nowrap text-purple-700 hover:underline"
					>
						{t("mind.openInDrive")}
					</Link>
				) : null}
				{isOwner && doc ? (
					<button type="button" disabled={deleting} onClick={() => void deleteMap()} className="shrink-0 whitespace-nowrap rounded-full border border-red-300 px-3 py-1 text-red-700 hover:bg-red-50 disabled:opacity-60">
						{t("mind.deleteMap")}
					</button>
				) : null}
			</div>

			<div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1.5 text-xs text-fg-muted">
				<span>
					{t("mind.online")}:{" "}
					{presence.length === 0
						? "—"
						: presence
								.map((p) => {
									const nodeText =
										p.selectedNodeId && doc
											? findMindNode(doc.root, p.selectedNodeId)?.text
											: null;
									const label = p.userId === selfUserId ? `${p.name} (${t("mind.you")})` : p.name;
									return nodeText ? `${label} · ${t("mind.editingNode", { text: nodeText })}` : label;
								})
								.join(", ")}
				</span>
				{!canWrite && doc ? <span>{t("mind.readOnly")}</span> : null}
				{!connected ? <span className="text-amber-600">{t("mind.disconnected")}</span> : null}
				{notice ? <span className="text-purple-700">{notice}</span> : null}
				<span className="ml-auto hidden lg:inline">{t("mind.keysHint")}</span>
			</div>

			<div className="relative flex-1">
				<div
					ref={canvasRef}
					tabIndex={0}
					role="tree"
					aria-label={doc?.title ?? t("mind.title")}
					onKeyDown={onKeyDown}
					onWheel={onWheel}
					onPointerDown={onPointerDown}
					onPointerMove={onPointerMove}
					onPointerUp={() => {
						panRef.current = null;
					}}
					className="absolute inset-0 cursor-grab touch-none overflow-hidden outline-none active:cursor-grabbing"
				>
					{doc ? (
						<div
							className="absolute left-0 top-0 origin-top-left"
							style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}
						>
							<svg className="pointer-events-none absolute left-0 top-0 overflow-visible" aria-hidden>
								{visible.flatMap((node) => {
									if (node.collapsed) return [];
									const from = layout.get(node.id);
									if (!from) return [];
									return node.children.map((child) => {
										const to = layout.get(child.id);
										if (!to) return null;
										const x1 = from.x + MIND_NODE_WIDTH;
										const y1 = from.y + MIND_NODE_HEIGHT / 2;
										const x2 = to.x;
										const y2 = to.y + MIND_NODE_HEIGHT / 2;
										const bend = Math.max(32, (x2 - x1) / 2);
										return (
											<path
												key={`${node.id}-${child.id}`}
												d={`M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`}
												fill="none"
												stroke="currentColor"
												strokeWidth={2}
												className="text-neutral-300 dark:text-neutral-600"
											/>
										);
									});
								})}
							</svg>
							{visible.map((node) => {
								const pos = layout.get(node.id);
								if (!pos) return null;
								const isSelected = node.id === selectedId;
								const peer = peerByNode.get(node.id);
								return (
									<div
										key={node.id}
										data-mind-node={node.id}
										role="treeitem"
										aria-selected={isSelected}
										onClick={() => setSelectedId(node.id)}
										onDoubleClick={() => {
											if (!canWrite) return;
											setSelectedId(node.id);
											setEditingId(node.id);
											setDraft(node.text);
										}}
										className={`absolute flex items-center gap-1 rounded-xl border px-3 py-2 text-sm shadow-sm ${COLOR_STYLES[node.color ?? "default"]} ${
											isSelected ? "ring-2 ring-purple-500" : ""
										}`}
										style={{
											left: pos.x,
											top: pos.y,
											width: MIND_NODE_WIDTH,
											minHeight: MIND_NODE_HEIGHT,
											...(peer && !isSelected
												? { boxShadow: `0 0 0 2px ${peerColor(peer.userId)}` }
												: {}),
										}}
										title={peer ? peer.name : undefined}
									>
										{editingId === node.id ? (
											<input
												autoFocus
												value={draft}
												maxLength={500}
												onChange={(event) => setDraft(event.target.value)}
												onBlur={commitEdit}
												onKeyDown={(event) => {
													if (event.key === "Enter") commitEdit();
													if (event.key === "Escape") setEditingId(null);
													event.stopPropagation();
												}}
												className="w-full bg-transparent outline-none"
											/>
										) : (
											<span className="min-w-0 flex-1 break-words">{node.text || "…"}</span>
										)}
										{node.note ? (
											<span aria-label={t("mind.note")} className="shrink-0 text-xs text-fg-muted">✎</span>
										) : null}
										{node.children.length > 0 ? (
											<button
												type="button"
												aria-label={node.collapsed ? t("mind.expand") : t("mind.collapse")}
												onClick={(event) => {
													event.stopPropagation();
													setSelectedId(node.id);
													if (canWrite) {
														void sendOp({
															type: "update",
															nodeId: node.id,
															patch: { collapsed: !node.collapsed },
														});
													}
												}}
												className="shrink-0 rounded-full border border-line bg-surface px-1.5 text-xs leading-5"
											>
												{node.collapsed ? `+${node.children.length}` : "−"}
											</button>
										) : null}
									</div>
								);
							})}
						</div>
					) : (
						<p className="p-8 text-sm text-fg-muted">…</p>
					)}
				</div>

				{selected ? (
					<aside className="absolute bottom-4 right-4 w-72 rounded-2xl border border-line bg-surface p-4 shadow-md">
						<p className="truncate text-sm font-semibold">{selected.text}</p>
						<label className="mt-2 block text-xs font-medium text-fg-muted">
							{t("mind.note")}
							<textarea
								value={noteDraft}
								disabled={!canWrite}
								onChange={(event) => setNoteDraft(event.target.value)}
								placeholder={t("mind.notePlaceholder")}
								maxLength={5000}
								rows={3}
								className="mt-1 w-full rounded-xl border border-line bg-canvas px-3 py-2 text-sm outline-none focus:border-purple-400 disabled:opacity-60"
							/>
						</label>
						<button
							type="button"
							disabled={!canWrite}
							onClick={() =>
								void sendOp({
									type: "update",
									nodeId: selected.id,
									patch: { note: noteDraft },
								})
							}
							className="mt-2 rounded-full bg-purple-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-60"
						>
							{t("mind.saveNote")}
						</button>
						<p className="mt-3 text-xs text-fg-muted">{t("mind.shareHint")}</p>
					</aside>
				) : null}
			</div>
		</div>
	);
}
