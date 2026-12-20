"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Clock, Copy, Download, Image as ImageIcon, MessageCircle, Play, Plus, Presentation, Printer, RotateCw, Trash2, X } from "@/components/icons";
import { openContextMenu } from "@/components/context-menu";
import { useLanguage } from "@/components/language-provider";
import { useBranding } from "@/components/branding-provider";
import { EditorToolbar, EditorToolbarSeparator, WorkspaceEditorHeader, type EditorMenuGroup } from "@/components/workspace/editor-header";
import { trashEditorFile } from "@/components/workspace/editor-trash";
import { EditorPrintDialog, usePrintShortcut } from "@/components/workspace/editor-print";
import { EditorColorPicker } from "@/components/workspace/editor-color-picker";
import {
	EditorRibbon,
	EditorToolbarModeToggle,
	RibbonButton,
	useEditorToolbarMode,
	type EditorRibbonTab,
} from "@/components/workspace/editor-ribbon";
import { buildSlidePrintPages } from "@/lib/workspace/print-content";
import type { PrintPage } from "@/lib/workspace/print";
import { InsertLinkedChartDialog, LinkedChartView } from "@/components/workspace/linked-chart";
import { SlidesWave1Dialog, type SlidesWave1DialogKind } from "@/components/workspace/slides-wave1-panel";
import { wave1Text } from "@/lib/workspace/wave1-i18n";
import type { LinkedChartRef } from "@/lib/workspace/linked-chart";
import { WorkspaceImagePicker, imageFileFromClipboard, imageFileFromDrop, uploadImageFileToWorkspaceMedia } from "@/components/workspace/workspace-image-picker";
import { FontPicker } from "@/components/workspace/font-picker";
import { WorkspaceLinkDialog } from "@/components/workspace/workspace-link-dialog";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { EditorSaveSession, makeVersionToken, parseRevisionToken, putWorkspaceFile, workspaceFilePutBody, type EditorSaveStatus } from "@/lib/editor/save-session";
import { useRemoteVersionPoll } from "@/components/workspace/use-collab-presence";
import { useEditorCollab } from "@/components/workspace/use-editor-collab";
import { RemotePeerChip, collectRemoteCursors } from "@/components/workspace/remote-peer-cursors";
import { clearOfflineBackup, readOfflineBackup } from "@/lib/editor/offline-backup";
import { Checkbox, Select } from "@/design-system";
import type { TranslationKey } from "@/lib/i18n/types";
import { sanitizeSlides } from "@/lib/workspace/files";
import type { CommentAnchor } from "@/lib/workspace/doc-review";
import type {
	SlideAnimation,
	SlideBg,
	SlideItem,
	SlideShape,
	SlideShapeKind,
	SlideTransition,
} from "@/lib/workspace/files";

type SlideMeta = {
	id: string;
	name: string;
	canWrite: boolean;
	role?: string;
	/** Opened through a public share link: no account-only surfaces. */
	publicShare?: boolean;
	updatedAt: string;
	revision: number;
	collaboraEnabled: boolean;
	collaboraUrl: string | null;
};

type SaveStatus = EditorSaveStatus;

const SLIDE_THEMES: Record<SlideBg, { labelKey: TranslationKey; canvas: string; title: string; body: string; swatch: string; titleColor: string; bodyColor: string; backgroundCss: string }> = {
	dark: {
		labelKey: "slides.theme.slateDark",
		canvas: "bg-[#1a1c20] text-[#f1f3f4]",
		title: "text-white placeholder:text-neutral-500",
		body: "text-neutral-200 placeholder:text-neutral-500",
		swatch: "#1a1c20",
		backgroundCss: "#1a1c20",
		titleColor: "#ffffff",
		bodyColor: "#e5e5e5",
	},
	light: {
		labelKey: "slides.theme.paperLight",
		canvas: "bg-white text-neutral-900",
		title: "text-neutral-900 placeholder:text-neutral-400",
		body: "text-neutral-700 placeholder:text-neutral-400",
		swatch: "#ffffff",
		backgroundCss: "#ffffff",
		titleColor: "#171717",
		bodyColor: "#404040",
	},
	blue: {
		labelKey: "slides.theme.cobalt",
		canvas: "bg-gradient-to-br from-[#0f2547] to-[#1d4ed8] text-white",
		title: "text-white placeholder:text-blue-200/70",
		body: "text-blue-50 placeholder:text-blue-200/70",
		swatch: "#1d4ed8",
		backgroundCss: "linear-gradient(135deg,#0f2547,#1d4ed8)",
		titleColor: "#ffffff",
		bodyColor: "#eff6ff",
	},
	emerald: {
		labelKey: "slides.theme.forest",
		canvas: "bg-gradient-to-br from-[#063829] to-[#047857] text-white",
		title: "text-white placeholder:text-emerald-200/70",
		body: "text-emerald-50 placeholder:text-emerald-200/70",
		swatch: "#047857",
		backgroundCss: "linear-gradient(135deg,#063829,#047857)",
		titleColor: "#ffffff",
		bodyColor: "#ecfdf5",
	},
	amber: {
		labelKey: "slides.theme.warmAmber",
		canvas: "bg-gradient-to-br from-[#451a03] to-[#b45309] text-white",
		title: "text-white placeholder:text-amber-200/70",
		body: "text-amber-50 placeholder:text-amber-200/70",
		swatch: "#b45309",
		backgroundCss: "linear-gradient(135deg,#451a03,#b45309)",
		titleColor: "#ffffff",
		bodyColor: "#fffbeb",
	},
	violet: {
		labelKey: "slides.theme.royalViolet",
		canvas: "bg-gradient-to-br from-[#2e1065] to-[#6d28d9] text-white",
		title: "text-white placeholder:text-violet-200/70",
		body: "text-violet-50 placeholder:text-violet-200/70",
		swatch: "#6d28d9",
		backgroundCss: "linear-gradient(135deg,#2e1065,#6d28d9)",
		titleColor: "#ffffff",
		bodyColor: "#f5f3ff",
	},
};

const SHAPE_COLORS = ["#f9ab00", "#1a73e8", "#d93025", "#188038", "#a142f4", "#ffffff", "#202124"];

const SHAPE_LABEL_KEYS: Record<SlideShapeKind, TranslationKey> = {
	rect: "slides.shapeRect",
	ellipse: "slides.shapeEllipse",
	arrow: "slides.shapeArrow",
	line: "slides.shapeLine",
};

/** One shape, positioned in percent of the slide canvas. */
function ShapeView({
	shape,
	selected = false,
	remoteColor,
	onPointerDown,
	onResizePointerDown,
	onContextMenu,
}: {
	shape: SlideShape;
	selected?: boolean;
	onContextMenu?: (e: React.MouseEvent) => void;
	/** A co-editing peer has this shape selected: outline in their colour. */
	remoteColor?: string;
	onPointerDown?: (e: React.PointerEvent) => void;
	onResizePointerDown?: (e: React.PointerEvent) => void;
}) {
	const { t } = useLanguage();
	return (
		<div
			role={onPointerDown ? "button" : undefined}
			tabIndex={onPointerDown ? 0 : undefined}
			aria-label={t(SHAPE_LABEL_KEYS[shape.kind])}
			onPointerDown={onPointerDown}
			onContextMenu={onContextMenu}
			className={`absolute ${onPointerDown ? "pointer-events-auto cursor-move touch-none" : "pointer-events-none"} ${selected ? "outline-2 outline-offset-2 outline-amber-500" : ""}`}
			style={{
				left: `${shape.x}%`,
				top: `${shape.y}%`,
				width: `${shape.w}%`,
				height: `${shape.h}%`,
				...(shape.rotation ? { transform: `rotate(${shape.rotation}deg)` } : {}),
				...(remoteColor && !selected
					? { outline: `2px solid ${remoteColor}`, outlineOffset: "2px" }
					: {}),
			}}
		>
			{shape.kind === "rect" && <div className="h-full w-full rounded-[4%]" style={{ backgroundColor: shape.color }} />}
			{shape.kind === "ellipse" && <div className="h-full w-full rounded-full" style={{ backgroundColor: shape.color }} />}
			{shape.kind === "arrow" && (
				<svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full" aria-hidden="true">
					<polygon points="0,32 62,32 62,6 100,50 62,94 62,68 0,68" fill={shape.color} />
				</svg>
			)}
			{shape.kind === "line" && (
				<div className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full" style={{ backgroundColor: shape.color }} />
			)}
			{selected && onResizePointerDown && (
				<div
					onPointerDown={onResizePointerDown}
					className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize touch-none rounded-full border-2 border-amber-500 bg-white shadow"
				/>
			)}

		</div>
	);
}

function ShapeIcon({ kind }: { kind: SlideShapeKind }) {
	if (kind === "rect") return <span className="block h-3 w-4 rounded-[2px] bg-current" />;
	if (kind === "ellipse") return <span className="block h-3.5 w-3.5 rounded-full bg-current" />;
	if (kind === "arrow")
		return (
			<svg viewBox="0 0 100 100" className="h-3.5 w-4" aria-hidden="true">
				<polygon points="0,32 62,32 62,6 100,50 62,94 62,68 0,68" fill="currentColor" />
			</svg>
		);
	return <span className="block h-[3px] w-4 rounded-full bg-current" />;
}

function newSlide(title: string, bg: SlideBg = "dark"): SlideItem {
	return {
		id: `slide-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
		title,
		body: "",
		notes: "",
		bg,
	};
}

export function SlidesEditor({ fileId }: { fileId: string }) {
	const { t, locale } = useLanguage();
	const { appName } = useBranding();
	const [meta, setMeta] = useState<SlideMeta | null>(null);
	const [title, setTitle] = useState(() => t("slides.untitled"));
	const [slides, setSlides] = useState<SlideItem[]>([
		{ id: "slide-1", title: t("slides.untitled"), body: "", notes: "", bg: "dark" },
	]);
	const [activeIndex, setActiveIndex] = useState(0);
	const [mode, setMode] = useState<"native" | "collabora">("native");
	const [toolbarMode, setToolbarMode] = useEditorToolbarMode();
	const [presenting, setPresenting] = useState(false);
	const [printOpen, setPrintOpen] = useState(false);
	const [status, setStatus] = useState<SaveStatus>("loading");
	const [remoteSavedBy, setRemoteSavedBy] = useState<string | null>(null);
	const statusRef = useRef(status);
	statusRef.current = status;
	const [error, setError] = useState<string | null>(null);
	const [iframeKey, setIframeKey] = useState(0);
	const [reloadNonce, setReloadNonce] = useState(0);
	const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);
	const selectedShapeIdRef = useRef<string | null>(null);
	selectedShapeIdRef.current = selectedShapeId;
	const [shapeColor, setShapeColor] = useState(SHAPE_COLORS[0]!);
	const [chartDialogOpen, setChartDialogOpen] = useState(false);
	// Wave 1: AI deck edit / present in Meet / unlock encrypted PPTX.
	const [wave1Dialog, setWave1Dialog] = useState<SlidesWave1DialogKind | null>(null);
	const [aiUndoDeck, setAiUndoDeck] = useState<SlideItem[] | null>(null);
	const [encryptedPptx, setEncryptedPptx] = useState(false);
	const [templateModalOpen, setTemplateModalOpen] = useState(false);
	const [templateName, setTemplateName] = useState("");
	const [templateShared, setTemplateShared] = useState(false);
	const [templateSaved, setTemplateSaved] = useState(false);
	const [presentDir, setPresentDir] = useState<1 | -1>(1);
	// Review tab: comment pinned to the active slide / open the header's
	// comments or version-history dialog (same entry points as its icons).
	const [pendingAnchor, setPendingAnchor] = useState<{ anchor: CommentAnchor; nonce: number } | null>(null);
	const [historyRequest, setHistoryRequest] = useState<{ tab: "versions" | "comments"; nonce: number } | null>(null);
	const notesRef = useRef<HTMLTextAreaElement | null>(null);
	const canvasRef = useRef<HTMLDivElement | null>(null);
	const deleteSelectedShapeRef = useRef<() => void>(() => undefined);

	const slidesRef = useRef(slides);
	slidesRef.current = slides;
	const titleRef = useRef(title);
	titleRef.current = title;
	const canWriteRef = useRef(false);
	const collabStateRef = useRef<string | null>(null);
	const activeIndexRef = useRef(0);
	activeIndexRef.current = activeIndex;

	async function saveAsTemplate(e: React.FormEvent) {
		e.preventDefault();
		const finalName = templateName.trim() || titleRef.current.replace(/\.(openslides|pptx)$/i, "") || t("slides.templateDefault");
		const res = await authFetch("/api/workspace/templates", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				kind: "slide",
				name: finalName,
				description: t("slides.templateDescription"),
				content: JSON.stringify(slidesRef.current),
				isShared: templateShared,
			}),
		});
		if (res.ok) {
			setTemplateModalOpen(false);
			setTemplateSaved(true);
			setTimeout(() => setTemplateSaved(false), 2500);
		}
	}

	const buildPayload = useCallback(
		(nextSlides?: SlideItem[], nextTitle?: string) => {
			const rawName = (nextTitle ?? titleRef.current).trim() || t("slides.untitled");
			const finalName = /\.(openslides|epslides|pptx)$/i.test(rawName) ? rawName.replace(/\.(epslides|pptx)$/i, ".openslides") : rawName.includes(".") ? rawName : `${rawName}.openslides`;
			return { name: finalName, slides: nextSlides ?? slidesRef.current };
		},
		[t],
	);

	const notifySavedRef = useRef<(revision: number | null) => void>(() => undefined);
	const sessionRef = useRef<EditorSaveSession<{ name: string; slides: SlideItem[] }> | null>(null);
	if (!sessionRef.current) {
		sessionRef.current = new EditorSaveSession({
			debounceMs: 1200,
			backupFileId: fileId,
			isOnline: () => navigator.onLine,
			save: (payload, baseToken, force) =>
				putWorkspaceFile(fileId, payload, baseToken, force, (input, init) => authFetch(input as string, init)),
			onStatus: setStatus,
			onBackupFailed: () => setError(t("workspace.editor.offlineBackupFailed")),
			onSaved: (token) => {
				setRemoteSavedBy(null);
				notifySavedRef.current(parseRevisionToken(token));
			},
		});
	}
	const session = sessionRef.current;

	const collab = useEditorCollab(fileId, {
		// Link visitors have no collab socket identity; the revision
		// poll below covers peer saves for them.
		enabled: Boolean(meta) && !meta?.publicShare,
		canWrite: Boolean(meta?.canWrite),
		session,
		getState: () => collabStateRef.current,
		getBaseRevision: () => parseRevisionToken(session.baseVersion),
		applyRemoteDoc: (doc) => {
			collabStateRef.current = doc;
			try {
				const parsed = sanitizeSlides(JSON.parse(doc));
				if (!parsed) return;
				const activeId = slidesRef.current[activeIndexRef.current]?.id;
				slidesRef.current = parsed;
				setSlides(parsed);
				const nextIndex = parsed.findIndex((slide) => slide.id === activeId);
				setActiveIndex(nextIndex >= 0 ? nextIndex : Math.min(activeIndexRef.current, parsed.length - 1));
			} catch {
				// ignore malformed remote state
			}
		},
		onExternalSave: (peer) => {
			if (statusRef.current === "saved") setReloadNonce((n) => n + 1);
			else if (statusRef.current !== "loading") setRemoteSavedBy(peer.name);
		},
		onDiverged: () => {
			if (statusRef.current !== "conflict") {
				session.restoreBackup(buildPayload(slidesRef.current), "conflict");
			}
		},
	});
	const presence = collab.presence;
	notifySavedRef.current = collab.notifySaved;
	const collabRef = useRef(collab);
	collabRef.current = collab;

	// Cursor presence: which slide (and shape) this editor is looking at.
	// Re-sent when a peer joins so they see us without waiting for a move.
	const peerCount = presence.peers.filter((peer) => peer.clientId !== presence.selfId).length;
	useEffect(() => {
		if (!meta) return;
		collabRef.current.sendCursor({
			kind: "slide",
			index: activeIndex,
			shapeId: selectedShapeId,
			label: t("workspace.editor.slideAt", { number: activeIndex + 1 }),
		});
	}, [activeIndex, selectedShapeId, peerCount, meta, t]);

	// Peers' slide/shape positions, rendered on thumbnails and the canvas.
	const remoteSlideCursors = collectRemoteCursors(presence.peers, presence.cursors, presence.selfId, "slide");

	// Without the collab socket, poll for peer saves (clean editor only).
	useRemoteVersionPoll(fileId, {
		enabled: Boolean(meta) && !presence.online && status === "saved",
		getBaseToken: () => session.baseVersion,
		onRemoteChange: () => setReloadNonce((n) => n + 1),
	});

	const persistSlides = useCallback(
		async (nextSlides?: SlideItem[], nextTitle?: string) => {
			if (!canWriteRef.current) return;
			await session.saveNow(buildPayload(nextSlides, nextTitle));
		},
		[buildPayload, session],
	);

	const flushOnExit = useCallback(() => {
		if (!canWriteRef.current) return;
		const payload = session.pendingPayload;
		if (!payload) return;
		const body = JSON.stringify(workspaceFilePutBody(payload, session.baseVersion));
		try {
			void fetch(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body,
				credentials: "include",
				keepalive: body.length < 60_000,
			});
		} catch {
			// ignore unload errors
		}
	}, [fileId, session]);

	const scheduleSave = useCallback(
		(nextSlides: SlideItem[]) => {
			if (!canWriteRef.current) return;
			slidesRef.current = nextSlides;
			const state = JSON.stringify(nextSlides);
			collabStateRef.current = state;
			collabRef.current.localEdit(state);
			session.markDirty(buildPayload(nextSlides));
		},
		[buildPayload, session],
	);

	useEffect(() => {
		let active = true;
		setStatus("loading");
		setError(null);
		void authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`)
			.then(async (res) => {
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				return (await res.json()) as { file: SlideMeta; slides?: SlideItem[] };
			})
			.then((data) => {
				if (!active) return;
				setMeta(data.file);
				canWriteRef.current = Boolean(data.file.canWrite);
				const cleanTitle = data.file.name.replace(/\.(openslides|pptx)$/i, "");
				const serverSlides =
					Array.isArray(data.slides) && data.slides.length > 0
						? data.slides
						: [{ id: "slide-1", title: cleanTitle, body: "", notes: "", bg: "dark" as const }];
				const token = makeVersionToken(data.file.revision);
				const backup = data.file.canWrite
					? readOfflineBackup<{ name: string; slides: SlideItem[] }>(fileId)
					: null;
				const backupIsCurrent =
					backup !== null &&
					JSON.stringify(backup.payload.slides) === JSON.stringify(serverSlides) &&
					backup.payload.name === data.file.name;
				if (backupIsCurrent) clearOfflineBackup(fileId);
				const initialSlides = backup && !backupIsCurrent ? backup.payload.slides : serverSlides;
				setTitle((backup && !backupIsCurrent ? backup.payload.name : data.file.name).replace(/\.(openslides|epslides|pptx)$/i, ""));
				setSlides(initialSlides);
				slidesRef.current = initialSlides;
				setActiveIndex(0);
				collabStateRef.current = JSON.stringify(initialSlides);
				session.reset(token);
				if (backup && !backupIsCurrent) {
					session.restoreBackup(backup.payload, backup.baseToken === token ? "sync" : "conflict");
				}
				collabRef.current.reseed(collabStateRef.current, data.file.revision);
				setRemoteSavedBy(null);
			})
			.catch((err) => {
				if (active) {
					setError(err instanceof Error ? err.message : t("slides.errorLoad"));
					setStatus("error");
				}
			});
		return () => {
			active = false;
			flushOnExit();
		};
	}, [fileId, reloadNonce, flushOnExit, session, t]);

	useEffect(() => {
		const onBeforeUnload = (e: BeforeUnloadEvent) => {
			if (session.isDirty || session.isSaving) {
				flushOnExit();
				e.preventDefault();
				e.returnValue = "";
			}
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (presenting) {
				if (e.key === "Escape") {
					setPresenting(false);
				} else if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") {
					e.preventDefault();
					setPresentDir(1);
					setActiveIndex((idx) => Math.min(slidesRef.current.length - 1, idx + 1));
				} else if (e.key === "ArrowLeft" || e.key === "PageUp") {
					e.preventDefault();
					setPresentDir(-1);
					setActiveIndex((idx) => Math.max(0, idx - 1));
				}
				return;
			}
			if (
				(e.key === "Delete" || e.key === "Backspace") &&
				selectedShapeIdRef.current &&
				!(e.target instanceof HTMLInputElement) &&
				!(e.target instanceof HTMLTextAreaElement)
			) {
				e.preventDefault();
				deleteSelectedShapeRef.current();
				return;
			}
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && mode === "native") {
				e.preventDefault();
				void persistSlides();
			}
		};
		window.addEventListener("beforeunload", onBeforeUnload);
		window.addEventListener("pagehide", flushOnExit);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("beforeunload", onBeforeUnload);
			window.removeEventListener("pagehide", flushOnExit);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [flushOnExit, mode, persistSlides, presenting, session]);

	useEffect(() => {
		document.title = title ? `${title} – ${t("module.slides")} – ${appName}` : `${t("module.slides")} – ${appName}`;
	}, [title, t, appName]);

	const activeSlide = slides[activeIndex] ?? slides[0]!;
	const theme = SLIDE_THEMES[activeSlide.bg] ?? SLIDE_THEMES.dark;

	const updateActiveSlide = useCallback(
		(patch: Partial<SlideItem>) => {
			const next = slidesRef.current.map((s, idx) => (idx === activeIndex ? { ...s, ...patch } : s));
			setSlides(next);
			scheduleSave(next);
		},
		[activeIndex, scheduleSave],
	);

	const updateShapes = useCallback(
		(shapes: SlideShape[], save = true) => {
			const next = slidesRef.current.map((s, idx) =>
				idx === activeIndex ? { ...s, shapes: shapes.length ? shapes : undefined } : s,
			);
			setSlides(next);
			slidesRef.current = next;
			if (save) scheduleSave(next);
		},
		[activeIndex, scheduleSave],
	);

	const addShape = useCallback(
		(kind: SlideShapeKind) => {
			const existing = slidesRef.current[activeIndex]?.shapes ?? [];
			const offset = (existing.length % 5) * 4;
			const size =
				kind === "ellipse"
					? { w: 14, h: 25 }
					: kind === "line"
						? { w: 26, h: 5 }
						: kind === "arrow"
							? { w: 24, h: 16 }
							: { w: 22, h: 18 };
			const shape: SlideShape = {
				id: `shape-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
				kind,
				color: shapeColor,
				x: Math.min(70, 12 + offset),
				y: Math.min(70, 55 + offset),
				...size,
			};
			updateShapes([...existing, shape]);
			setSelectedShapeId(shape.id);
		},
		[activeIndex, shapeColor, updateShapes],
	);

	const deleteSelectedShape = useCallback(() => {
		const id = selectedShapeIdRef.current;
		if (!id) return;
		updateShapes((slidesRef.current[activeIndex]?.shapes ?? []).filter((s) => s.id !== id));
		setSelectedShapeId(null);
	}, [activeIndex, updateShapes]);
	deleteSelectedShapeRef.current = deleteSelectedShape;

	const recolorShape = useCallback(
		(color: string) => {
			setShapeColor(color);
			const id = selectedShapeIdRef.current;
			if (!id) return;
			updateShapes(
				(slidesRef.current[activeIndex]?.shapes ?? []).map((s) => (s.id === id ? { ...s, color } : s)),
			);
		},
		[activeIndex, updateShapes],
	);

	/** Drag to move / corner-drag to resize, in canvas percent; saves on release. */
	const startShapeDrag = useCallback(
		(shape: SlideShape, mode: "move" | "resize") => (e: React.PointerEvent) => {
			if (!canWriteRef.current) return;
			e.preventDefault();
			e.stopPropagation();
			setSelectedShapeId(shape.id);
			const rect = canvasRef.current?.getBoundingClientRect();
			if (!rect) return;
			const startX = e.clientX;
			const startY = e.clientY;
			const origin = { ...shape };
			const onMove = (ev: PointerEvent) => {
				const dx = ((ev.clientX - startX) / rect.width) * 100;
				const dy = ((ev.clientY - startY) / rect.height) * 100;
				const patch: Partial<SlideShape> =
					mode === "move"
						? {
								x: Math.min(100 - origin.w, Math.max(0, origin.x + dx)),
								y: Math.min(100 - origin.h, Math.max(0, origin.y + dy)),
							}
						: {
								w: Math.min(100 - origin.x, Math.max(2, origin.w + dx)),
								h: Math.min(100 - origin.y, Math.max(2, origin.h + dy)),
							};
				updateShapes(
					(slidesRef.current[activeIndex]?.shapes ?? []).map((s) =>
						s.id === shape.id ? { ...s, ...patch } : s,
					),
					false,
				);
			};
			const onUp = () => {
				window.removeEventListener("pointermove", onMove);
				window.removeEventListener("pointerup", onUp);
				window.removeEventListener("pointercancel", onUp);
				scheduleSave(slidesRef.current);
			};
			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
			window.addEventListener("pointercancel", onUp);
		},
		[activeIndex, scheduleSave, updateShapes],
	);

	const addSlide = useCallback(() => {
		const created = newSlide("", activeSlide.bg);
		const next = [...slidesRef.current.slice(0, activeIndex + 1), created, ...slidesRef.current.slice(activeIndex + 1)];
		setSlides(next);
		setActiveIndex(activeIndex + 1);
		scheduleSave(next);
	}, [activeIndex, activeSlide.bg, scheduleSave, t]);

	useEffect(() => {
		setSelectedShapeId(null);
	}, [activeIndex]);

	const duplicateSlide = useCallback(() => {
		const copy: SlideItem = {
			...activeSlide,
			id: `slide-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			shapes: activeSlide.shapes?.map((s) => ({
				...s,
				id: `shape-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			})),
			charts: activeSlide.charts?.map((c) => ({
				...c,
				id: `linked-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			})),
		};
		const next = [...slidesRef.current.slice(0, activeIndex + 1), copy, ...slidesRef.current.slice(activeIndex + 1)];
		setSlides(next);
		setActiveIndex(activeIndex + 1);
		scheduleSave(next);
	}, [activeIndex, activeSlide, scheduleSave]);

	const deleteSlide = useCallback(() => {
		if (slidesRef.current.length <= 1) return;
		const next = slidesRef.current.filter((_, idx) => idx !== activeIndex);
		setSlides(next);
		setActiveIndex(Math.max(0, activeIndex - 1));
		scheduleSave(next);
	}, [activeIndex, scheduleSave]);

	const moveSlide = useCallback(
		(dir: -1 | 1) => {
			const target = activeIndex + dir;
			if (target < 0 || target >= slidesRef.current.length) return;
			const next = [...slidesRef.current];
			const [moved] = next.splice(activeIndex, 1);
			next.splice(target, 0, moved!);
			setSlides(next);
			setActiveIndex(target);
			scheduleSave(next);
		},
		[activeIndex, scheduleSave],
	);

	// A theme is presentation-wide: picking one restyles every slide,
	// not just the active one.
	const applyTheme = useCallback(
		(bg: SlideBg) => {
			const next = slidesRef.current.map((slide) => ({ ...slide, bg }));
			setSlides(next);
			slidesRef.current = next;
			scheduleSave(next);
		},
		[scheduleSave],
	);

	const applyThemeToAll = useCallback(() => {
		const bg = slidesRef.current[activeIndex]?.bg;
		if (bg) applyTheme(bg);
	}, [activeIndex, applyTheme]);

	// PowerPoint's "Apply To All" on the Transitions/Animations tabs:
	// copy the active slide's transition/animation onto every slide.
	const applyTransitionToAll = useCallback(() => {
		const transition = slidesRef.current[activeIndex]?.transition;
		const next = slidesRef.current.map((slide) => ({ ...slide, transition }));
		setSlides(next);
		slidesRef.current = next;
		scheduleSave(next);
	}, [activeIndex, scheduleSave]);

	const applyAnimationToAll = useCallback(() => {
		const animation = slidesRef.current[activeIndex]?.animation;
		const next = slidesRef.current.map((slide) => ({ ...slide, animation }));
		setSlides(next);
		slidesRef.current = next;
		scheduleSave(next);
	}, [activeIndex, scheduleSave]);

	/** Slide Show tab: present from the first or the current slide. */
	const presentFrom = useCallback((index: number) => {
		setPresentDir(1);
		setActiveIndex(Math.min(Math.max(0, index), slidesRef.current.length - 1));
		setPresenting(true);
	}, []);

	/** Applies a confirmed AI deck proposal; the previous deck stays undoable. */
	const applyAiDeck = useCallback(
		(next: SlideItem[]) => {
			setAiUndoDeck(slidesRef.current);
			setSlides(next);
			slidesRef.current = next;
			setActiveIndex((index) => Math.min(index, next.length - 1));
			scheduleSave(next);
		},
		[scheduleSave],
	);

	const undoAiDeck = useCallback(() => {
		if (!aiUndoDeck) return;
		const previous = aiUndoDeck;
		setAiUndoDeck(null);
		setSlides(previous);
		slidesRef.current = previous;
		setActiveIndex((index) => Math.min(index, previous.length - 1));
		scheduleSave(previous);
	}, [aiUndoDeck, scheduleSave]);

	/** A password-encrypted PPTX opens as a placeholder deck; offer unlock. */
	useEffect(() => {
		if (!meta?.canWrite) return;
		let active = true;
		void authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}/slides-wave1`)
			.then(async (res) => (res.ok ? ((await res.json()) as { encryptedPptx?: boolean }) : null))
			.then((data) => {
				if (active && data?.encryptedPptx) {
					setEncryptedPptx(true);
					setWave1Dialog("unlock");
				}
			})
			.catch(() => undefined);
		return () => {
			active = false;
		};
	}, [fileId, meta?.canWrite]);

	const handleUnlockedPptx = useCallback(
		(next: SlideItem[]) => {
			setEncryptedPptx(false);
			setSlides(next);
			slidesRef.current = next;
			setActiveIndex(0);
			scheduleSave(next);
		},
		[scheduleSave],
	);

	/** Review tab: open the header comments dialog pinned to this slide. */
	const commentOnSlide = useCallback(() => {
		const slide = slidesRef.current[activeIndex];
		if (!slide) return;
		setPendingAnchor({
			anchor: { kind: "slide", slideId: slide.id, slideIndex: activeIndex, quote: slide.title.trim() || undefined },
			nonce: Date.now(),
		});
	}, [activeIndex]);

	const [imagePickerOpen, setImagePickerOpen] = useState(false);
	const [linkDialogOpen, setLinkDialogOpen] = useState(false);
	const [deckFontCss, setDeckFontCss] = useState<string>("var(--font-geist-sans), system-ui, sans-serif");

	// Jump to #slide=<slideId> when opened via an OW document link anchor
	useEffect(() => {
		const hash = window.location.hash;
		const match = hash.match(/slide=([^&]+)/);
		if (!match || slides.length === 0) return;
		const targetId = decodeURIComponent(match[1]);
		const idx = slides.findIndex((s) => s.id === targetId);
		if (idx >= 0) setActiveIndex(idx);
	}, [slides]);
	const promptImage = useCallback(() => {
		setImagePickerOpen(true);
	}, []);

	useEffect(() => {
		if (!meta?.canWrite || mode !== "native") return;
		const handleFile = (file: File) => {
			void uploadImageFileToWorkspaceMedia(file, { contextType: "slide", contextId: fileId, alt: file.name })
				.then((picked) => updateActiveSlide({ imageUrl: picked.url }))
				.catch(() => undefined);
		};
		const onPaste = (e: ClipboardEvent) => {
			const file = imageFileFromClipboard(e.clipboardData);
			if (!file) return;
			e.preventDefault();
			handleFile(file);
		};
		const onDrop = (e: DragEvent) => {
			const file = imageFileFromDrop(e.dataTransfer);
			if (!file) return;
			e.preventDefault();
			handleFile(file);
		};
		window.addEventListener("paste", onPaste);
		window.addEventListener("drop", onDrop);
		return () => {
			window.removeEventListener("paste", onPaste);
			window.removeEventListener("drop", onDrop);
		};
	}, [fileId, meta?.canWrite, mode, updateActiveSlide]);

	const insertLinkedChart = useCallback(
		(ref: LinkedChartRef) => {
			const existing = slidesRef.current[activeIndex]?.charts ?? [];
			updateActiveSlide({ charts: [...existing, ref] });
			setChartDialogOpen(false);
		},
		[activeIndex, updateActiveSlide],
	);

	const removeLinkedChart = useCallback(
		(id: string) => {
			const existing = slidesRef.current[activeIndex]?.charts ?? [];
			const next = existing.filter((c) => c.id !== id);
			updateActiveSlide({ charts: next.length ? next : undefined });
		},
		[activeIndex, updateActiveSlide],
	);

	const duplicateSelectedShape = useCallback(() => {
		const id = selectedShapeIdRef.current;
		const shapes = slidesRef.current[activeIndex]?.shapes ?? [];
		const original = shapes.find((shape) => shape.id === id);
		if (!original) return;
		const copy: SlideShape = {
			...original,
			id: `shape-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			x: Math.min(100 - original.w, original.x + 3),
			y: Math.min(100 - original.h, original.y + 3),
		};
		updateShapes([...shapes, copy]);
		setSelectedShapeId(copy.id);
	}, [activeIndex, updateShapes]);

	const moveSelectedShapeLayer = useCallback((dir: -1 | 1) => {
		const id = selectedShapeIdRef.current;
		const shapes = [...(slidesRef.current[activeIndex]?.shapes ?? [])];
		const idx = shapes.findIndex((shape) => shape.id === id);
		const target = idx + dir;
		if (idx === -1 || target < 0 || target >= shapes.length) return;
		[shapes[idx], shapes[target]] = [shapes[target]!, shapes[idx]!];
		updateShapes(shapes);
	}, [activeIndex, updateShapes]);

	const rotateSelectedShape = useCallback(() => {
		const id = selectedShapeIdRef.current;
		if (!id) return;
		updateShapes((slidesRef.current[activeIndex]?.shapes ?? []).map((shape) =>
			shape.id === id ? { ...shape, rotation: ((shape.rotation ?? 0) + 15) % 360 || undefined } : shape,
		));
	}, [activeIndex, updateShapes]);

	const exportHandout = useCallback(() => {
		const lines: string[] = [`# ${title || t("slides.untitled")}`, ""];
		slidesRef.current.forEach((slide, idx) => {
			lines.push(`## ${t("slides.handoutSlide", { number: idx + 1 })}${slide.title ? `: ${slide.title}` : ""}`, "");
			if (slide.body.trim()) lines.push(slide.body.trim(), "");
			if (slide.notes.trim()) lines.push(`> **${t("slides.handoutNotes")}:** ${slide.notes.trim()}`, "");
		});
		const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" }));
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = `${(title || "presentation").replace(/\.(openslides|pptx|epslides)$/i, "")}-handout.md`;
		anchor.click();
		URL.revokeObjectURL(url);
	}, [t, title]);

	const exportPptx = useCallback(async () => {
		setError(null);
		try {
			if (canWriteRef.current) await persistSlides();
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/content?download=1`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const blob = await res.blob();
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = `${(titleRef.current || t("slides.untitled")).replace(/\.(openslides|pptx)$/i, "")}.pptx`;
			a.click();
			URL.revokeObjectURL(url);
		} catch {
			setError(t("workspace.editor.exportFailed"));
		}
	}, [fileId, persistSlides, t]);

	const moveToTrash = useCallback(async () => {
		setError(null);
		await trashEditorFile({
			fileId,
			backHref: "/slides",
			toastText: t("drive.trashed"),
			// Drop pending autosave so leaving does not prompt or re-save.
			onTrashed: () => session.reset(null),
			onError: () => setError(t("drive.actionFailed")),
		});
	}, [fileId, session, t]);

	usePrintShortcut(() => setPrintOpen(true));

	const buildPrintPages = useCallback((): PrintPage[] => {
		return buildSlidePrintPages(
			slidesRef.current.map((slide) => {
				const slideTheme = SLIDE_THEMES[slide.bg] ?? SLIDE_THEMES.dark;
				return {
					title: slide.title,
					body: slide.body,
					imageUrl: slide.imageUrl,
					align: slide.align,
					layout: slide.layout,
					shapes: slide.shapes,
					charts: slide.charts,
					backgroundCss: slideTheme.backgroundCss,
					titleColor: slideTheme.titleColor,
					bodyColor: slideTheme.bodyColor,
				};
			}),
		);
	}, []);

	const menus = useMemo<EditorMenuGroup[]>(
		() => {
			const native = mode === "native";
			const canEdit = Boolean(meta?.canWrite) && native;
			return [
				{
					label: t("workspace.menu.file"),
					items: [
						{ label: t("workspace.saveNow"), shortcut: "Ctrl+S", onClick: () => void persistSlides(), disabled: !canEdit },
						{
							label: t("slides.downloadPptx"),
							dividerBefore: true,
							onClick: () => void exportPptx(),
						},
						{
							label: t("drive.moveToTrash"),
							dividerBefore: true,
							onClick: () => void moveToTrash(),
							disabled: !meta?.canWrite || meta?.publicShare,
						},
						{ label: t("slides.exportHandout"), onClick: exportHandout },
					...(encryptedPptx
						? [{ label: wave1Text(locale, "slides.wave1.unlockPptx"), onClick: () => setWave1Dialog("unlock"), disabled: !canEdit }]
						: []),
					{
						label: t("workspace.saveAsTemplate"),
						onClick: () => {
							setTemplateName(titleRef.current.replace(/\.(openslides|pptx)$/i, ""));
							setTemplateModalOpen(true);
						},
					},
						{ label: t("workspace.print"), shortcut: "Ctrl+P", onClick: () => setPrintOpen(true) },
					],
				},
				{
					label: t("workspace.menu.edit"),
					items: [
						{ label: t("slides.duplicateSlide"), onClick: duplicateSlide, disabled: !canEdit },
						{ label: t("slides.deleteSlide"), onClick: deleteSlide, disabled: !canEdit || slides.length <= 1 },
						{ label: t("slides.shapeDuplicate"), dividerBefore: true, onClick: duplicateSelectedShape, disabled: !canEdit || !selectedShapeId },
						{ label: t("slides.shapeBringForward"), onClick: () => moveSelectedShapeLayer(1), disabled: !canEdit || !selectedShapeId },
						{ label: t("slides.shapeSendBackward"), onClick: () => moveSelectedShapeLayer(-1), disabled: !canEdit || !selectedShapeId },
						{ label: t("slides.shapeRotate"), onClick: rotateSelectedShape, disabled: !canEdit || !selectedShapeId },
					{ label: wave1Text(locale, "slides.wave1.aiDeck"), dividerBefore: true, onClick: () => setWave1Dialog("ai"), disabled: !canEdit },
					{ label: wave1Text(locale, "slides.wave1.aiUndo"), onClick: undoAiDeck, disabled: !canEdit || !aiUndoDeck },
					],
				},
				{
					label: t("workspace.menu.view"),
					items: [
						{ label: t("slides.presentSlideshow"), onClick: () => setPresenting(true) },
					{ label: wave1Text(locale, "slides.wave1.presentMeet"), onClick: () => setWave1Dialog("meet"), disabled: meta?.publicShare },
					{
						label: `${toolbarMode === "compact" ? "✓ " : ""}${t("workspace.toolbar.compact")}`,
						dividerBefore: true,
						onClick: () => setToolbarMode("compact"),
					},
					{
						label: `${toolbarMode === "ribbon" ? "✓ " : ""}${t("workspace.toolbar.ribbon")}`,
						onClick: () => setToolbarMode("ribbon"),
					},
						{ label: t("slides.nativeEditor"), dividerBefore: true, onClick: () => setMode("native") },
						{ label: "Collabora Online", onClick: () => setMode("collabora"), disabled: !meta?.collaboraUrl },
					],
				},
				{
					label: t("workspace.menu.insert"),
					items: [
						{ label: t("slides.newSlide"), onClick: addSlide, disabled: !canEdit },
						{ label: t("slides.imageUrl"), onClick: promptImage, disabled: !canEdit },
						{ label: t("workspace.linkedChart.insert"), onClick: () => setChartDialogOpen(true), disabled: !canEdit },
						...(Object.keys(SHAPE_LABEL_KEYS) as SlideShapeKind[]).map((kind, idx) => ({
							label: t(SHAPE_LABEL_KEYS[kind]),
							dividerBefore: idx === 0,
							onClick: () => addShape(kind),
							disabled: !canEdit,
						})),
					],
				},
				{
					label: t("workspace.menu.format"),
					items: [
						...(Object.keys(SLIDE_THEMES) as SlideBg[]).map((bgKey) => ({
							label: t(SLIDE_THEMES[bgKey].labelKey),
							onClick: () => applyTheme(bgKey),
							disabled: !canEdit,
						})),
						{ label: t("slides.applyThemeToAll"), dividerBefore: true, onClick: applyThemeToAll, disabled: !canEdit || slides.length <= 1 },
					],
				},
				{
					label: t("workspace.menu.slide"),
					items: [
						{ label: t("slides.newSlide"), onClick: addSlide, disabled: !canEdit },
						{ label: t("slides.duplicateSlide"), onClick: duplicateSlide, disabled: !canEdit },
						{ label: t("slides.moveSlideUp"), onClick: () => moveSlide(-1), disabled: !canEdit || activeIndex === 0 },
						{ label: t("slides.moveSlideDown"), onClick: () => moveSlide(1), disabled: !canEdit || activeIndex >= slides.length - 1 },
						{ label: t("slides.deleteSlide"), dividerBefore: true, onClick: deleteSlide, disabled: !canEdit || slides.length <= 1 },
					],
				},
				{
					label: t("workspace.menu.help"),
					items: [{ label: t("workspace.editor.helpCenter"), onClick: () => window.open("/help", "_blank", "noopener") }],
				},
			];
		},
		[activeIndex, addShape, addSlide, aiUndoDeck, applyTheme, applyThemeToAll, deleteSlide, duplicateSelectedShape, duplicateSlide, encryptedPptx, exportHandout, exportPptx, fileId, locale, meta?.canWrite, meta?.collaboraUrl, meta?.publicShare, mode, moveSelectedShapeLayer, moveSlide, moveToTrash, persistSlides, promptImage, rotateSelectedShape, selectedShapeId, setToolbarMode, slides.length, t, toolbarMode, undoAiDeck, updateActiveSlide],
	);

	// Controls shared by the compact toolbar and the ribbon.
	const slideLayoutButtons = (["standard", "centered", "title-only"] as const).map((layout) => (
		<button
			key={layout}
			type="button"
			onClick={() => updateActiveSlide({ layout, align: layout === "centered" ? "center" : activeSlide.align })}
			className={`whitespace-nowrap rounded-full px-2 py-1 text-xs hover:bg-surface-muted ${(activeSlide.layout ?? "standard") === layout ? "bg-amber-500/20 font-semibold text-fg" : "text-fg-body"}`}
		>
			{t(layout === "standard" ? "slides.layoutStandard" : layout === "centered" ? "slides.layoutCentered" : "slides.layoutTitleOnly")}
		</button>
	));
	const slideAlignButtons = (
		<>
			<button type="button" onClick={() => updateActiveSlide({ align: "left" })} title={t("slides.alignLeft")} className={`rounded-full px-2 py-1 text-xs hover:bg-surface-muted ${(activeSlide.align ?? "left") === "left" ? "bg-amber-500/20 font-semibold text-fg" : "text-fg-body"}`}>⇤</button>
			<button type="button" onClick={() => updateActiveSlide({ align: "center" })} title={t("slides.alignCenter")} className={`rounded-full px-2 py-1 text-xs hover:bg-surface-muted ${activeSlide.align === "center" ? "bg-amber-500/20 font-semibold text-fg" : "text-fg-body"}`}>⇔</button>
		</>
	);
	const slideBodySizeButtons = (["s", "m", "l"] as const).map((size) => (
		<button
			key={size}
			type="button"
			onClick={() => updateActiveSlide({ bodySize: size })}
			className={`rounded-full px-1.5 py-1 text-xs uppercase hover:bg-surface-muted ${(activeSlide.bodySize ?? "m") === size ? "bg-amber-500/20 font-semibold text-fg" : "text-fg-body"}`}
		>
			{size}
		</button>
	));
	const slideThemeSwatches = (Object.keys(SLIDE_THEMES) as SlideBg[]).map((bgKey) => (
		<button
			key={bgKey}
			type="button"
			title={t(SLIDE_THEMES[bgKey].labelKey)}
			aria-label={t(SLIDE_THEMES[bgKey].labelKey)}
			onClick={() => applyTheme(bgKey)}
			className={`h-5 w-5 rounded-full border border-line transition-transform hover:scale-110 ${activeSlide.bg === bgKey ? "ring-2 ring-amber-500 ring-offset-1" : ""}`}
			style={{ backgroundColor: SLIDE_THEMES[bgKey].swatch }}
		/>
	));
	const slideShapeButtons = (Object.keys(SHAPE_LABEL_KEYS) as SlideShapeKind[]).map((kind) => (
		<button
			key={kind}
			type="button"
			title={t(SHAPE_LABEL_KEYS[kind])}
			aria-label={t(SHAPE_LABEL_KEYS[kind])}
			onClick={() => addShape(kind)}
			className="inline-flex h-6 w-7 items-center justify-center rounded-full text-fg-body transition-transform hover:bg-surface-muted hover:text-fg active:scale-95"
		>
			<ShapeIcon kind={kind} />
		</button>
	));
	const slideShapeColorPicker = (
		<EditorColorPicker
			label={t("slides.shapeColor")}
			variant="shape"
			value={shapeColor}
			activeColor={shapeColor}
			onPick={recolorShape}
		/>
	);
	const selectedShapeButtons = selectedShapeId ? (
		<>
			<button type="button" onClick={deleteSelectedShape} className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs text-red-600 hover:bg-red-500/10">
				<Trash2 size={13} /> {t("slides.shapeDelete")}
			</button>
			<button type="button" onClick={duplicateSelectedShape} className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs text-fg-body hover:bg-surface-muted"><Copy size={13} /> {t("slides.shapeDuplicate")}</button>
			<button type="button" onClick={() => moveSelectedShapeLayer(1)} title={t("slides.shapeBringForward")} aria-label={t("slides.shapeBringForward")} className="rounded-full p-1 text-fg-body hover:bg-surface-muted"><ArrowUp size={14} /></button>
			<button type="button" onClick={() => moveSelectedShapeLayer(-1)} title={t("slides.shapeSendBackward")} aria-label={t("slides.shapeSendBackward")} className="rounded-full p-1 text-fg-body hover:bg-surface-muted"><ArrowDown size={14} /></button>
			<button type="button" onClick={rotateSelectedShape} className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs text-fg-body hover:bg-surface-muted">{t("slides.shapeRotate")}</button>
		</>
	) : null;
	const slideTransitionSelect = (
		<Select
			aria-label={t("slides.transition")}
			value={activeSlide.transition ?? "none"}
			onChange={(e) =>
				updateActiveSlide({
					transition: e.target.value === "none" ? undefined : (e.target.value as SlideTransition),
				})
			}
			containerClassName="border-0 px-0"
			className="rounded-md px-1.5 py-1 text-xs font-medium text-fg-body hover:bg-surface-muted"
		>
			<option value="none">{t("slides.transitionNone")}</option>
			<option value="fade">{t("slides.transitionFade")}</option>
			<option value="slide">{t("slides.transitionSlide")}</option>
			<option value="zoom">{t("slides.transitionZoom")}</option>
		</Select>
	);
	const slideAnimationSelect = (
		<Select
			aria-label={t("slides.animation")}
			value={activeSlide.animation ?? "none"}
			onChange={(e) =>
				updateActiveSlide({
					animation: e.target.value === "none" ? undefined : (e.target.value as SlideAnimation),
				})
			}
			containerClassName="border-0 px-0"
			className="rounded-md px-1.5 py-1 text-xs font-medium text-fg-body hover:bg-surface-muted"
		>
			<option value="none">{t("slides.animationNone")}</option>
			<option value="fade">{t("slides.animationFade")}</option>
			<option value="rise">{t("slides.animationRise")}</option>
			<option value="zoom">{t("slides.animationZoom")}</option>
		</Select>
	);

	const slidesCompactToolbar = mode === "native" && meta?.canWrite ? (
		<EditorToolbar label={t("workspace.editor.toolbar")}>
			<button type="button" onClick={addSlide} className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs text-fg-body hover:bg-surface-muted">
				<Plus size={14} /> {t("slides.addSlide")}
			</button>
			<button type="button" onClick={duplicateSlide} className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs text-fg-body hover:bg-surface-muted">
				<Copy size={13} /> {t("slides.duplicate")}
			</button>
			<button type="button" onClick={() => moveSlide(-1)} disabled={activeIndex === 0} className="rounded-full p-1 text-fg-body hover:bg-surface-muted disabled:opacity-35" title={t("forms.moveUp")}>
				<ArrowUp size={14} />
			</button>
			<button type="button" onClick={() => moveSlide(1)} disabled={activeIndex >= slides.length - 1} className="rounded-full p-1 text-fg-body hover:bg-surface-muted disabled:opacity-35" title={t("forms.moveDown")}>
				<ArrowDown size={14} />
			</button>
			<button type="button" onClick={deleteSlide} disabled={slides.length <= 1} className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs text-red-600 hover:bg-red-500/10 disabled:opacity-35">
				<Trash2 size={13} /> {t("common.delete")}
			</button>
			<EditorToolbarSeparator />
			<button type="button" onClick={promptImage} className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs text-fg-body hover:bg-surface-muted">
				<ImageIcon size={14} /> {activeSlide.imageUrl ? t("slides.changeImage") : t("slides.addImage")}
			</button>
			<EditorToolbarSeparator />
			<span className="whitespace-nowrap text-[11px] text-fg-muted">{t("slides.layout")}</span>
			{slideLayoutButtons}
			<EditorToolbarSeparator />
			{slideAlignButtons}
			<span className="whitespace-nowrap text-[11px] text-fg-muted">{t("slides.bodySize")}</span>
			{slideBodySizeButtons}
			<FontPicker value={deckFontCss} onChange={setDeckFontCss} docId={fileId} />
			<EditorToolbarSeparator />
			<span className="whitespace-nowrap text-[11px] text-fg-muted">{t("forms.theme")}</span>
			{slideThemeSwatches}
			<button
				type="button"
				onClick={applyThemeToAll}
				disabled={slides.length <= 1}
				className="ml-1 whitespace-nowrap rounded-full px-2 py-1 text-xs text-fg-body hover:bg-surface-muted disabled:opacity-35"
			>
				{t("slides.applyThemeToAll")}
			</button>
			<EditorToolbarSeparator />
			<span className="whitespace-nowrap text-[11px] text-fg-muted">{t("slides.insertShape")}</span>
			{slideShapeButtons}
			{slideShapeColorPicker}
			{selectedShapeButtons}
			<EditorToolbarSeparator />
			<span className="whitespace-nowrap text-[11px] text-fg-muted">{t("slides.transition")}</span>
			{slideTransitionSelect}
			<span className="whitespace-nowrap text-[11px] text-fg-muted">{t("slides.animation")}</span>
			{slideAnimationSelect}
			<EditorToolbarSeparator />
			<EditorToolbarModeToggle mode={toolbarMode} onChange={setToolbarMode} />
		</EditorToolbar>
	) : undefined;

	// PowerPoint-style ribbon over the same slide actions, in PowerPoint
	// tab order: Home / Insert / Design / Transitions / Animations /
	// Slide Show / Review / View. Every button calls an action the
	// editor already has (menus, compact toolbar, header dialogs);
	// commands it cannot do (presenter view, spellcheck, …) are not shown.
	const slidesRibbonTabs: EditorRibbonTab[] = [
		{
			id: "home",
			label: t("workspace.ribbon.home"),
			groups: [
				{
					id: "slides",
					label: t("workspace.ribbon.group.slides"),
					content: (
						<>
							<RibbonButton large accent="amber" label={t("slides.addSlide")} glyph={<Plus size={18} />} onClick={addSlide} />
							<div className="flex flex-col items-start">
								<RibbonButton accent="amber" label={t("slides.duplicateSlide")} glyph={<Copy size={13} />} onClick={duplicateSlide} />
								<span className="flex">
									<RibbonButton accent="amber" label={t("slides.moveSlideUp")} glyph={<ArrowUp size={13} />} disabled={activeIndex === 0} onClick={() => moveSlide(-1)} />
									<RibbonButton accent="amber" label={t("slides.moveSlideDown")} glyph={<ArrowDown size={13} />} disabled={activeIndex >= slides.length - 1} onClick={() => moveSlide(1)} />
								</span>
								<RibbonButton accent="amber" label={t("slides.deleteSlide")} glyph={<Trash2 size={13} />} disabled={slides.length <= 1} onClick={deleteSlide} />
							</div>
						</>
					),
				},
				{
					id: "layout",
					label: t("slides.layout"),
					content: (
						<div className="flex flex-col gap-1">
							<span className="flex flex-wrap items-center">{slideLayoutButtons}</span>
							<span className="flex flex-wrap items-center">
								{slideAlignButtons}
								<span className="whitespace-nowrap px-1 text-[11px] text-fg-muted">{t("slides.bodySize")}</span>
								{slideBodySizeButtons}
							</span>
						</div>
					),
				},
				{
					id: "theme",
					label: t("forms.theme"),
					content: (
						<div className="flex flex-col gap-1">
							<span className="flex flex-wrap items-center gap-1.5 px-1">{slideThemeSwatches}</span>
							<RibbonButton accent="amber" label={t("slides.applyThemeToAll")} disabled={slides.length <= 1} onClick={applyThemeToAll} />
						</div>
					),
				},
			],
		},
		{
			id: "insert",
			label: t("workspace.ribbon.insert"),
			groups: [
				{
					id: "slides",
					label: t("workspace.ribbon.group.slides"),
					content: (
						<RibbonButton large accent="amber" label={t("slides.newSlide")} glyph={<Plus size={18} />} onClick={addSlide} />
					),
				},
				{
					id: "media",
					label: t("workspace.ribbon.group.media"),
					content: (
						<>
							<RibbonButton
								large
								accent="amber"
								label={activeSlide.imageUrl ? t("slides.changeImage") : t("slides.addImage")}
								glyph={<ImageIcon size={18} />}
								onClick={promptImage}
							/>
							<RibbonButton large accent="amber" label={t("workspace.linkedChart.insert")} glyph="▥" onClick={() => setChartDialogOpen(true)} />
						</>
					),
				},
				{
					id: "shapes",
					label: t("slides.insertShape"),
					content: (
						<div className="flex flex-col gap-1">
							<span className="flex flex-wrap items-center">
								{slideShapeButtons}
								{slideShapeColorPicker}
							</span>
							{selectedShapeButtons && <span className="flex flex-wrap items-center">{selectedShapeButtons}</span>}
						</div>
					),
				},
			],
		},
		{
			id: "design",
			label: t("workspace.ribbon.design"),
			groups: [
				{
					id: "theme",
					label: t("forms.theme"),
					content: (
						<div className="flex flex-col gap-1">
							<span className="flex flex-wrap items-center gap-1.5 px-1">{slideThemeSwatches}</span>
							<RibbonButton accent="amber" label={t("slides.applyThemeToAll")} disabled={slides.length <= 1} onClick={applyThemeToAll} />
						</div>
					),
				},
				{
					id: "layout",
					label: t("slides.layout"),
					content: (
						<div className="flex flex-col gap-1">
							<span className="flex flex-wrap items-center">{slideLayoutButtons}</span>
							<span className="flex flex-wrap items-center">
								{slideAlignButtons}
								<span className="whitespace-nowrap px-1 text-[11px] text-fg-muted">{t("slides.bodySize")}</span>
								{slideBodySizeButtons}
							</span>
						</div>
					),
				},
			],
		},
		{
			id: "transitions",
			label: t("workspace.ribbon.transitions"),
			groups: [
				{
					id: "preview",
					label: t("workspace.ribbon.group.preview"),
					content: (
						<RibbonButton large accent="amber" label={t("slides.preview")} glyph={<Play size={18} />} onClick={() => presentFrom(activeIndex)} />
					),
				},
				{
					id: "transition",
					label: t("slides.transition"),
					content: (
						<>
							{(
								[
									{ value: undefined, label: t("slides.transitionNone"), glyph: "—" },
									{ value: "fade", label: t("slides.transitionFade"), glyph: "◐" },
									{ value: "slide", label: t("slides.transitionSlide"), glyph: "⇥" },
									{ value: "zoom", label: t("slides.transitionZoom"), glyph: "⤢" },
								] as { value: SlideTransition | undefined; label: string; glyph: string }[]
							).map((option) => (
								<RibbonButton
									key={option.label}
									large
									accent="amber"
									label={option.label}
									glyph={option.glyph}
									active={(activeSlide.transition ?? undefined) === option.value}
									onClick={() => updateActiveSlide({ transition: option.value })}
								/>
							))}
						</>
					),
				},
				{
					id: "timing",
					label: t("workspace.ribbon.group.timing"),
					content: (
						<RibbonButton
							large
							accent="amber"
							label={t("slides.applyToAll")}
							glyph="⧉"
							disabled={slides.length <= 1}
							onClick={applyTransitionToAll}
						/>
					),
				},
			],
		},
		{
			id: "animations",
			label: t("workspace.ribbon.animations"),
			groups: [
				{
					id: "preview",
					label: t("workspace.ribbon.group.preview"),
					content: (
						<RibbonButton large accent="amber" label={t("slides.preview")} glyph={<Play size={18} />} onClick={() => presentFrom(activeIndex)} />
					),
				},
				{
					id: "animation",
					label: t("slides.animation"),
					content: (
						<>
							{(
								[
									{ value: undefined, label: t("slides.animationNone"), glyph: "—" },
									{ value: "fade", label: t("slides.animationFade"), glyph: "◐" },
									{ value: "rise", label: t("slides.animationRise"), glyph: "⇪" },
									{ value: "zoom", label: t("slides.animationZoom"), glyph: "⤢" },
								] as { value: SlideAnimation | undefined; label: string; glyph: string }[]
							).map((option) => (
								<RibbonButton
									key={option.label}
									large
									accent="amber"
									label={option.label}
									glyph={option.glyph}
									active={(activeSlide.animation ?? undefined) === option.value}
									onClick={() => updateActiveSlide({ animation: option.value })}
								/>
							))}
						</>
					),
				},
				{
					id: "timing",
					label: t("workspace.ribbon.group.timing"),
					content: (
						<RibbonButton
							large
							accent="amber"
							label={t("slides.applyToAll")}
							glyph="⧉"
							disabled={slides.length <= 1}
							onClick={applyAnimationToAll}
						/>
					),
				},
			],
		},
		{
			id: "slideshow",
			label: t("workspace.ribbon.slideshow"),
			groups: [
				{
					id: "start",
					label: t("workspace.ribbon.group.startSlideshow"),
					content: (
						<>
							<RibbonButton
								large
								accent="amber"
								label={t("slides.presentFromBeginning")}
								glyph={<Presentation size={18} />}
								onClick={() => presentFrom(0)}
							/>
							<RibbonButton
								large
								accent="amber"
								label={t("slides.presentFromCurrent")}
								glyph={<Play size={18} />}
								onClick={() => presentFrom(activeIndex)}
							/>
						</>
					),
				},
				{
					id: "setup",
					label: t("workspace.ribbon.group.setup"),
					content: (
						<>
							<RibbonButton
								large
								accent="amber"
								label={t("slides.speakerNotes")}
								glyph="✎"
								onClick={() => notesRef.current?.focus()}
							/>
							<RibbonButton
								large
								accent="amber"
								label={t("workspace.print")}
								glyph={<Printer size={18} />}
								title={`${t("workspace.print")} (Ctrl+P)`}
								onClick={() => setPrintOpen(true)}
							/>
						</>
					),
				},
				{
					id: "export",
					label: t("workspace.ribbon.group.export"),
					content: (
						<div className="flex flex-col items-start">
							<RibbonButton accent="amber" label={t("slides.downloadPptx")} glyph={<Download size={13} />} onClick={() => void exportPptx()} />
							<RibbonButton accent="amber" label={t("slides.exportHandout")} onClick={exportHandout} />
						</div>
					),
				},
			],
		},
		{
			id: "review",
			label: t("workspace.ribbon.review"),
			groups: [
				{
					id: "comments",
					label: t("workspace.ribbon.group.comments"),
					content: (
						<>
							<RibbonButton
								large
								accent="amber"
								label={t("slides.commentOnSlide")}
								glyph={<MessageCircle size={18} />}
								disabled={meta?.role === "view"}
								onClick={commentOnSlide}
							/>
							<RibbonButton
								large
								accent="amber"
								label={t("workspace.editor.comments")}
								glyph="☰"
								onClick={() => setHistoryRequest({ tab: "comments", nonce: Date.now() })}
							/>
						</>
					),
				},
				{
					id: "history",
					label: t("workspace.editor.history"),
					content: (
						<RibbonButton
							large
							accent="amber"
							label={t("workspace.editor.versions")}
							glyph={<Clock size={18} />}
							onClick={() => setHistoryRequest({ tab: "versions", nonce: Date.now() })}
						/>
					),
				},
			],
		},
		{
			id: "view",
			label: t("workspace.ribbon.view"),
			groups: [
				{
					id: "views",
					label: t("workspace.ribbon.group.views"),
					content: (
						<>
							<RibbonButton large accent="amber" label={t("slides.presentSlideshow")} glyph={<Play size={18} />} onClick={() => setPresenting(true)} />
							<RibbonButton large accent="amber" label={t("workspace.print")} glyph={<Printer size={18} />} title={`${t("workspace.print")} (Ctrl+P)`} onClick={() => setPrintOpen(true)} />
						</>
					),
				},
				{
					id: "export",
					label: t("workspace.ribbon.group.export"),
					content: (
						<div className="flex flex-col items-start">
							<RibbonButton accent="amber" label={t("slides.downloadPptx")} glyph={<Download size={13} />} onClick={() => void exportPptx()} />
							<RibbonButton accent="amber" label={t("slides.exportHandout")} onClick={exportHandout} />
						</div>
					),
				},
				{
					id: "mode",
					label: t("workspace.ribbon.group.mode"),
					content: (
						<div className="flex flex-col items-start">
							<RibbonButton accent="amber" label={t("slides.nativeEditor")} active={mode === "native"} onClick={() => setMode("native")} />
							<RibbonButton
								accent="amber"
								label="Collabora Online"
								active={mode === "collabora"}
								disabled={!meta?.collaboraUrl}
								onClick={() => setMode("collabora")}
							/>
						</div>
					),
				},
			],
		},
	];

	const slidesToolbar = mode === "native" && meta?.canWrite
		? toolbarMode !== "compact"
			? (
				<EditorRibbon
					label={t("workspace.editor.toolbar")}
					tabs={slidesRibbonTabs}
					accent="amber"
					mode={toolbarMode}
					onModeChange={setToolbarMode}
				/>
			)
			: slidesCompactToolbar
		: undefined;


	return (
		<div className="flex h-dvh flex-col bg-canvas text-fg">
			<WorkspaceEditorHeader
				fileId={fileId}
				backHref="/slides"
				backTitle={t("slides.backToSlides")}
				icon={WORKSPACE_APP_ICONS.slides}
				title={title}
				onTitleChange={(next) => {
					// Renaming the file must never rewrite the first slide's
					// heading: the presentation title and the slide title are
					// separate texts even when they happen to match.
					setTitle(next);
					if (canWriteRef.current) session.markDirty(buildPayload(undefined, next));
				}}
				onTitleBlur={() => void persistSlides(undefined, title)}
				canWrite={Boolean(meta?.canWrite)}
				focusRingClass="focus:ring-amber-500"
				menus={menus}
				onVersionRestored={() => setReloadNonce((n) => n + 1)}
				saveStatus={status}
				presencePeers={presence.peers}
				presenceSelfId={presence.selfId}
				presenceCursors={presence.cursors}
				onSaveRetry={() => void session.retryNow()}
				onConflictReload={() => {
					void session.resolveConflict("discard");
					setRemoteSavedBy(null);
					setReloadNonce((n) => n + 1);
				}}
				onConflictOverwrite={() => void session.resolveConflict("overwrite")}
				remoteSavedBy={remoteSavedBy}
				onRemoteSavedReload={() => {
					void session.resolveConflict("discard");
					setRemoteSavedBy(null);
					setReloadNonce((n) => n + 1);
				}}
				onRemoteSavedDismiss={() => setRemoteSavedBy(null)}
				canComment={meta?.role !== "view" && !meta?.publicShare}
				pendingCommentAnchor={pendingAnchor}
				onPendingAnchorConsumed={() => setPendingAnchor(null)}
				onAnchorClick={(anchor) => {
					if (anchor.kind !== "slide") return;
					const byId = anchor.slideId ? slidesRef.current.findIndex((slide) => slide.id === anchor.slideId) : -1;
					setActiveIndex(byId >= 0 ? byId : Math.min(anchor.slideIndex, slidesRef.current.length - 1));
				}}
				openHistoryRequest={historyRequest}
				accent="amber"
				toolbar={slidesToolbar}
				actions={
					<>
						<div className="hidden items-center rounded-full border border-line bg-surface-subtle p-0.5 xl:inline-flex">
							<button
								type="button"
								onClick={() => setMode("native")}
								className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${mode === "native" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted hover:text-fg"}`}
							>
								{t("slides.native")}
							</button>
							<button
								type="button"
								disabled={!meta?.collaboraUrl}
								onClick={() => setMode("collabora")}
								title={meta?.collaboraUrl ? t("slides.switchCollabora") : t("slides.collaboraDisabled")}
								className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-40 ${mode === "collabora" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted hover:text-fg"}`}
							>
								Collabora
							</button>
						</div>
						<Link
							href={`/craft/deckcraft/${fileId}`}
							className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted xl:inline-flex"
						>
							DeckCraft (WASM)
						</Link>
						<button
							type="button"
							onClick={() => setPresenting(true)}
							className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-fg transition-colors hover:bg-surface-muted sm:inline-flex"
						>
							{t("slides.present")}
						</button>
						<Link
							href="/drive"
							className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted xl:inline-flex"
						>
							{t("drive.title")}
						</Link>
					</>
				}
			/>

			{error ? (
				<div className="m-6 rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
					{error}
				</div>
			) : mode === "collabora" && meta?.collaboraUrl ? (
				<main className="relative min-h-0 flex-1 lg:pr-[calc(var(--ep-right-rail-width)+var(--ep-assistant-offset,0px))] transition-[padding-right] duration-200 motion-reduce:transition-none">
					<div className="flex items-center justify-between border-b border-line bg-surface-subtle px-4 py-1.5 text-xs text-fg-muted">
						<span>{t("slides.collaboraProxy")}</span>
						<div className="flex items-center gap-2">
							<button
								type="button"
								onClick={() => setIframeKey((k) => k + 1)}
								className="rounded-full border border-line px-2.5 py-0.5 text-[11px] font-medium text-fg hover:bg-surface-muted"
							>
								{t("slides.reloadCollabora")}
							</button>
							<a
								href={meta.collaboraUrl}
								target="_blank"
								rel="noopener noreferrer"
								className="rounded-full border border-line px-2.5 py-0.5 text-[11px] font-medium text-fg hover:bg-surface-muted"
							>
								{t("slides.openInNewTab")}
							</a>
						</div>
					</div>
					<iframe
						key={iframeKey}
						src={meta.collaboraUrl}
						title={title}
						className="h-[calc(100%-33px)] w-full border-0"
						allow="clipboard-read; clipboard-write; fullscreen"
					/>
				</main>
			) : (
				<div className="flex min-h-0 flex-1 overflow-hidden lg:pr-[calc(var(--ep-right-rail-width)+var(--ep-assistant-offset,0px))] transition-[padding-right] duration-200 motion-reduce:transition-none">
					{/* Left slide filmstrip */}
					<aside className="flex w-[5.5rem] shrink-0 flex-col border-r border-line bg-surface-subtle sm:w-52">
						<div className="flex items-center justify-between gap-1 border-b border-line px-2 py-2 sm:px-3">
							<span className="text-xs font-semibold text-fg-muted">{t("slides.slidesCount", { count: slides.length })}</span>
							{meta?.canWrite && (
								<button
									type="button"
									onClick={addSlide}
									title={t("slides.newSlide")}
									className="inline-flex items-center gap-1 rounded-full bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-600"
								>
									<Plus size={12} />
									{t("slides.new")}
								</button>
							)}
						</div>
						<div className="flex-1 space-y-2.5 overflow-y-auto p-2 sm:p-3">
							{slides.map((s, idx) => {
								const slideTheme = SLIDE_THEMES[s.bg] ?? SLIDE_THEMES.dark;
								const selected = idx === activeIndex;
								return (
									<button
										key={s.id}
										type="button"
										onClick={() => setActiveIndex(idx)}
										onContextMenu={(event) => {
											event.preventDefault(); event.stopPropagation();
											const canEdit = Boolean(meta?.canWrite);
											openContextMenu({ x: event.clientX, y: event.clientY, label: s.title || t("slides.untitledSlide"), items: [
												{ label: t("contextMenu.open"), icon: <Presentation size={15} />, onSelect: () => setActiveIndex(idx) },
												{ label: t("slides.presentFromCurrent"), icon: <Play size={15} />, onSelect: () => presentFrom(idx) },
												{ label: t("slides.commentOnSlide"), icon: <MessageCircle size={15} />, onSelect: () => setPendingAnchor({ anchor: { kind: "slide", slideId: s.id, slideIndex: idx, quote: s.title.trim() || undefined }, nonce: Date.now() }) },
												{ label: t("contextMenu.copyName"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(s.title).catch(() => undefined) },
												...(canEdit ? [
													{ separator: true } as const,
													{ label: t("slides.duplicateSlide"), icon: <Copy size={15} />, onSelect: () => { const copy: SlideItem = { ...s, id: `slide-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, shapes: s.shapes?.map((shape) => ({ ...shape, id: `shape-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` })), charts: s.charts?.map((c) => ({ ...c, id: `linked-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` })) }; const next = [...slidesRef.current.slice(0, idx + 1), copy, ...slidesRef.current.slice(idx + 1)]; setSlides(next); slidesRef.current = next; setActiveIndex(idx + 1); scheduleSave(next); } },
													{ label: t("slides.moveSlideUp"), icon: <ArrowUp size={15} />, disabled: idx === 0, onSelect: () => { const next = [...slidesRef.current]; [next[idx - 1], next[idx]] = [next[idx]!, next[idx - 1]!]; setSlides(next); slidesRef.current = next; setActiveIndex(idx - 1); scheduleSave(next); } },
													{ label: t("slides.moveSlideDown"), icon: <ArrowDown size={15} />, disabled: idx >= slidesRef.current.length - 1, onSelect: () => { const next = [...slidesRef.current]; [next[idx + 1], next[idx]] = [next[idx]!, next[idx + 1]!]; setSlides(next); slidesRef.current = next; setActiveIndex(idx + 1); scheduleSave(next); } },
													{ label: t("slides.newSlide"), icon: <Plus size={15} />, onSelect: () => { const created = newSlide("", s.bg); const next = [...slidesRef.current.slice(0, idx + 1), created, ...slidesRef.current.slice(idx + 1)]; setSlides(next); slidesRef.current = next; setActiveIndex(idx + 1); scheduleSave(next); } },
													{ separator: true } as const,
													{ label: t("slides.deleteSlide"), icon: <Trash2 size={15} />, danger: true, disabled: slidesRef.current.length <= 1, onSelect: () => { const next = slidesRef.current.filter((_, i) => i !== idx); setSlides(next); slidesRef.current = next; setActiveIndex(Math.max(0, Math.min(idx, next.length - 1))); scheduleSave(next); } },
												] : []),
											] });
										}}
										className={`group flex w-full items-start gap-2 rounded-xl p-1.5 text-left transition-colors ${selected ? "bg-amber-500/15 ring-2 ring-amber-500" : "hover:bg-surface-muted"}`}
									>
										<span className="hidden w-4 shrink-0 pt-0.5 text-right text-[11px] font-medium text-fg-muted sm:block">{idx + 1}</span>
										<div className={`relative aspect-video flex-1 overflow-hidden rounded-lg border border-line p-2 shadow-2xs ${slideTheme.canvas}`} style={{ color: slideTheme.bodyColor }}>
											<p className="truncate text-[10px] font-semibold" style={{ color: slideTheme.titleColor }}>{s.title || t("slides.untitledSlide")}</p>
											{s.layout !== "title-only" && <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap text-[8px] opacity-80">{s.body}</p>}
											{(s.shapes ?? []).map((shape) => (
												<ShapeView key={shape.id} shape={shape} />
											))}
											{remoteSlideCursors
												.filter((peer) => peer.cursor.index === idx)
												.map((peer) => (
													<span
														key={peer.clientId}
														title={peer.name}
														className="absolute bottom-1 left-1 max-w-[calc(100%-0.5rem)] truncate rounded-full px-1.5 py-px text-[9px] font-semibold text-white shadow"
														style={{ backgroundColor: peer.color }}
													>
														{peer.name}
													</span>
												))}
											{(s.charts ?? []).length > 0 && (
												<p className="mt-0.5 text-[8px] opacity-80">▦ {(s.charts ?? []).length}</p>
											)}
										</div>
									</button>
								);
							})}
						</div>
					</aside>

					{/* Center stage + toolbar + speaker notes */}
					<div className="flex min-w-0 flex-1 flex-col overflow-hidden">
						{/* 16:9 Slide Canvas */}
						<div className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-auto p-2 sm:p-10">
							<div
								ref={canvasRef}
								onPointerDown={(e) => {
									if (e.target === e.currentTarget) setSelectedShapeId(null);
								}}
								onContextMenu={(event) => {
									// Title/body/notes text fields keep the native menu.
									if ((event.target as Element).closest("input, textarea, [contenteditable]")) return;
									event.preventDefault(); event.stopPropagation();
									const canEdit = Boolean(meta?.canWrite);
									const img = (event.target as Element).closest<HTMLImageElement>("img[src]");
									openContextMenu({ x: event.clientX, y: event.clientY, label: activeSlide.title || t("slides.untitledSlide"), items: [
										...(img?.src ? [
											{ label: t("contextMenu.openImage"), icon: <ImageIcon size={15} />, onSelect: () => window.open(img.src, "_blank", "noopener") },
											{ label: t("contextMenu.copyImageUrl"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(img.src).catch(() => undefined) },
											...(canEdit ? [{ label: t("contextMenu.deleteImage"), icon: <Trash2 size={15} />, danger: true, onSelect: () => updateActiveSlide({ imageUrl: undefined }) }] : []),
											{ separator: true } as const,
										] : []),
										{ label: t("slides.presentFromCurrent"), icon: <Play size={15} />, onSelect: () => presentFrom(activeIndex) },
										{ label: t("slides.commentOnSlide"), icon: <MessageCircle size={15} />, onSelect: commentOnSlide },
										...(canEdit ? [
											{ separator: true } as const,
											{ label: t("slides.newSlide"), icon: <Plus size={15} />, onSelect: addSlide },
											{ label: t("slides.duplicateSlide"), icon: <Copy size={15} />, onSelect: duplicateSlide },
											{ label: t("docs.insertImage"), icon: <ImageIcon size={15} />, onSelect: promptImage },
											{ separator: true } as const,
											{ label: t("slides.deleteSlide"), icon: <Trash2 size={15} />, danger: true, disabled: slides.length <= 1, onSelect: deleteSlide },
										] : []),
									] });
								}}
								className={`relative flex aspect-video w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-line p-3 shadow-xl sm:p-12 ${theme.canvas} ${activeSlide.layout === "centered" || activeSlide.layout === "title-only" ? "justify-center" : "justify-between"}`}
								style={{ color: theme.bodyColor }}
							>
								<div className="pointer-events-none absolute inset-0 z-10">
									{(activeSlide.shapes ?? []).map((shape) => (
										<ShapeView
											key={shape.id}
											shape={shape}
											selected={shape.id === selectedShapeId}
											remoteColor={
												remoteSlideCursors.find(
													(peer) => peer.cursor.index === activeIndex && peer.cursor.shapeId === shape.id,
												)?.color
											}
											onPointerDown={meta?.canWrite ? startShapeDrag(shape, "move") : undefined}
											onResizePointerDown={meta?.canWrite ? startShapeDrag(shape, "resize") : undefined}
											onContextMenu={(event) => {
												event.preventDefault(); event.stopPropagation();
												setSelectedShapeId(shape.id);
												selectedShapeIdRef.current = shape.id;
												const canEdit = Boolean(meta?.canWrite);
												openContextMenu({ x: event.clientX, y: event.clientY, label: t(SHAPE_LABEL_KEYS[shape.kind]), items: canEdit ? [
													{ label: t("slides.shapeDuplicate"), icon: <Copy size={15} />, onSelect: duplicateSelectedShape },
													{ label: t("slides.shapeBringForward"), icon: <ArrowUp size={15} />, onSelect: () => moveSelectedShapeLayer(1) },
													{ label: t("slides.shapeSendBackward"), icon: <ArrowDown size={15} />, onSelect: () => moveSelectedShapeLayer(-1) },
													{ label: t("slides.shapeRotate"), icon: <RotateCw size={15} />, onSelect: rotateSelectedShape },
													{ separator: true },
													{ label: t("slides.shapeDelete"), icon: <Trash2 size={15} />, danger: true, onSelect: deleteSelectedShape },
												] : [{ label: t("contextMenu.copyName"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(t(SHAPE_LABEL_KEYS[shape.kind])).catch(() => undefined) }] });
											}}
										/>
									))}
								</div>
								{remoteSlideCursors.some((peer) => peer.cursor.index === activeIndex) && (
									<div className="pointer-events-none absolute left-2 top-2 z-20 flex max-w-[70%] flex-wrap gap-1">
										{remoteSlideCursors
											.filter((peer) => peer.cursor.index === activeIndex)
											.map((peer) => (
												<RemotePeerChip key={peer.clientId} name={peer.name} color={peer.color} />
											))}
									</div>
								)}
								<input
									value={activeSlide.title}
									onChange={(e) => updateActiveSlide({ title: e.target.value })}
									disabled={!meta?.canWrite}
									placeholder={t("slides.titlePlaceholder")}
									className={`w-full bg-transparent text-lg font-bold tracking-tight outline-none sm:text-4xl ${theme.title} ${activeSlide.align === "center" || activeSlide.layout === "centered" || activeSlide.layout === "title-only" ? "text-center" : ""}`}
									style={{ color: theme.titleColor }}
								/>
								<div className="mt-3 flex min-h-0 flex-1 gap-3 sm:mt-6 sm:gap-6">
									<textarea
										value={activeSlide.body}
										onChange={(e) => updateActiveSlide({ body: e.target.value })}
										disabled={!meta?.canWrite}
										placeholder={t("slides.bodyPlaceholder")}
										className={`h-full min-h-0 min-w-0 flex-1 resize-none bg-transparent text-sm leading-relaxed outline-none sm:text-xl ${theme.body}`}
									/>
									{activeSlide.imageUrl && (
										<div className="flex w-1/3 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-black/15 p-2 sm:w-2/5">
											<img src={activeSlide.imageUrl} alt="" className="max-h-full max-w-full rounded object-contain" />
										</div>
									)}
								</div>
								{(activeSlide.charts ?? []).length > 0 && (
									<div className="mt-3 grid min-h-0 shrink grid-cols-1 gap-3 overflow-y-auto sm:grid-cols-2">
										{(activeSlide.charts ?? []).map((ref) => (
											<LinkedChartView
												key={ref.id}
												chartRef={ref}
												compact
												onRemove={meta?.canWrite ? () => removeLinkedChart(ref.id) : undefined}
											/>
										))}
									</div>
								)}
								<div className="mt-3 flex items-center justify-between text-[11px] opacity-60">
									<span>{title}</span>
									<span>{activeIndex + 1} / {slides.length}</span>
								</div>
							</div>
						</div>

						{/* Speaker Notes */}
						<div className="shrink-0 border-t border-line bg-surface px-4 py-2.5">
							<textarea
								ref={notesRef}
								rows={2}
								value={activeSlide.notes}
								onChange={(e) => updateActiveSlide({ notes: e.target.value })}
								disabled={!meta?.canWrite}
								placeholder={t("slides.notesPlaceholder")}
								className="w-full resize-none bg-transparent text-xs text-fg placeholder:text-fg-muted outline-none"
							/>
						</div>
					</div>
				</div>
			)}

			{chartDialogOpen && (
				<InsertLinkedChartDialog onClose={() => setChartDialogOpen(false)} onInsert={insertLinkedChart} />
			)}

			<EditorPrintDialog
				open={printOpen}
				onClose={() => setPrintOpen(false)}
				kind="slides"
				title={title}
				buildPages={buildPrintPages}
				currentIndex={activeIndex}
				currentLabel={`${activeIndex + 1} / ${slides.length}`}
			/>

			{/* Fullscreen Presentation Mode */}
			{presenting && (
				<div className="fixed inset-0 z-[400] flex flex-col bg-black text-white">
					<div className="flex flex-1 items-center justify-center overflow-hidden p-4 sm:p-8">
						<div
							key={activeSlide.id}
							className={`relative flex aspect-video w-full max-w-6xl flex-col overflow-hidden rounded-xl p-5 shadow-2xl sm:p-16 ${theme.canvas} ${activeSlide.layout === "centered" || activeSlide.layout === "title-only" ? "justify-center" : "justify-between"} ${
								activeSlide.transition === "fade"
									? "ep-slide-transition-fade"
									: activeSlide.transition === "slide"
										? presentDir === 1
											? "ep-slide-transition-slide"
											: "ep-slide-transition-slide-back"
										: activeSlide.transition === "zoom"
											? "ep-slide-transition-zoom"
											: ""
							}`}
							style={{ color: theme.bodyColor }}
						>
							<h1
								className={`text-xl font-bold tracking-tight sm:text-5xl ${activeSlide.align === "center" || activeSlide.layout === "centered" || activeSlide.layout === "title-only" ? "text-center" : ""} ${activeSlide.animation ? `ep-slide-anim-${activeSlide.animation}` : ""}`}
								style={{ color: theme.titleColor }}
							>
								{activeSlide.title}
							</h1>
							{activeSlide.layout !== "title-only" && (
							<div className="mt-4 flex min-h-0 flex-1 gap-4 sm:mt-8 sm:gap-8">
								<div
									className={`flex-1 whitespace-pre-wrap leading-relaxed ${activeSlide.align === "center" ? "text-center" : ""} ${activeSlide.bodySize === "s" ? "text-base sm:text-lg" : activeSlide.bodySize === "l" ? "text-2xl sm:text-4xl" : "text-lg sm:text-2xl"} ${activeSlide.animation ? `ep-slide-anim-${activeSlide.animation}` : ""}`}
									style={{ animationDelay: "90ms" }}
								>
									{activeSlide.body}
								</div>
								{activeSlide.imageUrl && (
									<div
										className={`flex w-2/5 shrink-0 items-center justify-center ${activeSlide.animation ? `ep-slide-anim-${activeSlide.animation}` : ""}`}
										style={{ animationDelay: "160ms" }}
									>
										<img src={activeSlide.imageUrl} alt="" className="max-h-full max-w-full rounded-lg object-contain" />
									</div>
								)}
							</div>
							)}
							<div className="pointer-events-none absolute inset-0">
								{(activeSlide.shapes ?? []).map((shape, idx) => (
									<div
										key={shape.id}
										className={activeSlide.animation ? `ep-slide-anim-${activeSlide.animation}` : undefined}
										style={{ animationDelay: `${220 + idx * 60}ms` }}
									>
										<ShapeView shape={shape} />
									</div>
								))}
							</div>
							{(activeSlide.charts ?? []).length > 0 && (
								<div className="mt-4 grid min-h-0 shrink grid-cols-1 gap-4 overflow-y-auto sm:grid-cols-2">
									{(activeSlide.charts ?? []).map((ref) => (
										<LinkedChartView key={ref.id} chartRef={ref} compact />
									))}
								</div>
							)}
							<div className="mt-4 flex items-center justify-between text-xs opacity-65">
								<span>{title}</span>
								<span>{activeIndex + 1} / {slides.length}</span>
							</div>
						</div>
					</div>
					<div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-neutral-950 px-3 py-3 text-xs sm:px-6">
						<span className="text-neutral-400">{t("slides.presentHint")}</span>
						<div className="flex items-center gap-2">
							<button
								type="button"
								onClick={() => { setPresentDir(-1); setActiveIndex((i) => Math.max(0, i - 1)); }}
								disabled={activeIndex === 0}
								className="inline-flex items-center gap-1 rounded-full border border-white/20 px-3 py-1 hover:bg-white/10 disabled:opacity-40"
							>
								<ChevronLeft size={14} /> {t("slides.prev")}
							</button>
							<span className="px-2 font-mono">{activeIndex + 1} / {slides.length}</span>
							<button
								type="button"
								onClick={() => { setPresentDir(1); setActiveIndex((i) => Math.min(slides.length - 1, i + 1)); }}
								disabled={activeIndex >= slides.length - 1}
								className="inline-flex items-center gap-1 rounded-full border border-white/20 px-3 py-1 hover:bg-white/10 disabled:opacity-40"
							>
								{t("slides.next")} <ChevronRight size={14} />
							</button>
							<button
								type="button"
								onClick={() => setPresenting(false)}
								className="ml-2 inline-flex items-center gap-1 rounded-full bg-white/15 px-3 py-1 font-medium hover:bg-white/25"
							>
								<X size={14} /> {t("slides.exit")}
							</button>
						</div>
					</div>
				</div>
			)}

			<WorkspaceLinkDialog
				open={linkDialogOpen}
				onClose={() => setLinkDialogOpen(false)}
				onInsert={(link) => {
					const label = link.kind === "web" ? link.label : link.targetLabel ? `${link.name} · ${link.targetLabel}` : link.name;
					const url = link.kind === "web" ? link.url : link.href;
					const nextBody = activeSlide.body ? `${activeSlide.body}\n${label} (${url})` : `${label} (${url})`;
					updateActiveSlide({ body: nextBody });
				}}
			/>

			<WorkspaceImagePicker
				open={imagePickerOpen}
				onClose={() => setImagePickerOpen(false)}
				contextType="slide"
				contextId={fileId}
				onPick={(img) => updateActiveSlide({ imageUrl: img.url })}
			/>

			{templateSaved && (
				<div role="status" className="fixed bottom-6 left-1/2 z-[300] -translate-x-1/2 rounded-full bg-neutral-900 px-4 py-2.5 text-sm text-white shadow-xl dark:bg-neutral-100 dark:text-neutral-900">
					{t("workspace.templateSaved")}
				</div>
			)}

			{wave1Dialog && (
				<SlidesWave1Dialog
					kind={wave1Dialog}
					fileId={fileId}
					title={title}
					slides={slides}
					onApplyDeck={applyAiDeck}
					onStartPresenting={() => presentFrom(activeIndex)}
					onUnlocked={handleUnlockedPptx}
					onClose={() => setWave1Dialog(null)}
				/>
			)}

			{templateModalOpen && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setTemplateModalOpen(false); }}
				>
					<form onSubmit={(e) => void saveAsTemplate(e)} className="ep-palette-in w-full max-w-sm space-y-4 rounded-2xl border border-line bg-surface p-5 shadow-2xl">
						<h3 className="text-base font-semibold text-fg">{t("workspace.saveAsTemplate")}</h3>
						<input
							required
							value={templateName}
							onChange={(e) => setTemplateName(e.target.value)}
							placeholder={t("workspace.templateNamePlaceholder")}
							className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-blue-500"
						/>
						<div className="rounded-lg bg-surface-subtle p-3" aria-hidden="true">
							{slides.slice(0, 4).map((slide) => (
								<p key={slide.id} className="truncate text-xs text-fg-muted">{slide.title}</p>
							))}
						</div>
						<label className="flex items-center gap-2 text-xs text-fg-muted">
							<Checkbox checked={templateShared} onChange={(e) => setTemplateShared(e.target.checked)} />
							{t("workspace.shareWithAll")}
						</label>
						<div className="flex justify-end gap-2">
							<button type="button" onClick={() => setTemplateModalOpen(false)} className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted">
								{t("common.cancel")}
							</button>
							<button type="submit" className="whitespace-nowrap rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700">
								{t("workspace.hub.saveTemplate")}
							</button>
						</div>
					</form>
				</div>
			)}
		</div>
	);
}
