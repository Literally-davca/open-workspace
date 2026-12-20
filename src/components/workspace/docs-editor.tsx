"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, Mark, Node as TiptapNode, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from "@tiptap/react";
import { DOMSerializer } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import TiptapLink from "@tiptap/extension-link";
import TextAlign from "@tiptap/extension-text-align";
import Highlight from "@tiptap/extension-highlight";
import { Table } from "@tiptap/extension-table";
import { TableRow } from "@tiptap/extension-table-row";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import Placeholder from "@tiptap/extension-placeholder";
import { Bold, ChevronLeft, Copy, ExternalLink, Image as ImageIcon, Italic, Link2, List, ListChecks, ListOrdered, Menu, MessageCircle, Pencil, Plus, Printer, Quote, RemoveFormatting, Search, Strikethrough, Trash2, Underline as UnderlineIcon, Undo2, Repeat2 } from "@/components/icons";
import { openContextMenu, type ContextMenuItem } from "@/components/context-menu";
import { useLanguage } from "@/components/language-provider";
import { useBranding } from "@/components/branding-provider";
import { Select, Checkbox } from "@/design-system";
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
import {
	chunkDocHtml,
	defaultPrintSettings,
	docCharsPerPage,
	type PrintPage,
	type PrintSettings,
} from "@/lib/workspace/print";
import { InsertLinkedChartDialog, LinkedChartNode } from "@/components/workspace/linked-chart";
import { InlineChartNode, type InlineChartSpec } from "@/components/workspace/inline-chart-node";
import { parseWrapMode, ResizableMediaFrame } from "@/components/workspace/resizable-media-frame";
import type { LinkedChartRef } from "@/lib/workspace/linked-chart";
import { WorkspaceImagePicker, imageFileFromClipboard, imageFileFromDrop, uploadImageFileToWorkspaceMedia } from "@/components/workspace/workspace-image-picker";
import { FontPicker } from "@/components/workspace/font-picker";
import { HeadingsConfiguratorModal } from "@/components/workspace/headings-configurator";
import { OwDocumentLinkNode } from "@/components/workspace/doc-ow-link-extension";
import { WorkspaceLinkDialog, type PickedWorkspaceLink } from "@/components/workspace/workspace-link-dialog";
import { registerActiveEditor, unregisterActiveEditor, type EditorClientAction } from "@/lib/agent/editor-bridge";
import {
	buildDocumentTypographyCss,
	DEFAULT_DOCUMENT_TYPOGRAPHY_STYLES,
	type DocumentTypographyStyles,
} from "@/lib/workspace/fonts-shared";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { EditorSaveSession, makeVersionToken, parseRevisionToken, putWorkspaceFile, workspaceFilePutBody, type EditorSaveStatus } from "@/lib/editor/save-session";
import { useRemoteVersionPoll } from "@/components/workspace/use-collab-presence";
import { useEditorCollab } from "@/components/workspace/use-editor-collab";
import {
	RemoteCursors,
	collectRemoteCursors,
	setRemoteDocCursors,
	type RemotePeerCursor,
} from "@/components/workspace/remote-cursors";
import { clearOfflineBackup, readOfflineBackup } from "@/lib/editor/offline-backup";
import type { TranslationKey } from "@/lib/i18n/types";
import { createDocxFromHtml } from "@/lib/workspace/files";
import {
	FindReplaceBar,
	SearchHighlight,
	SuggestionComposer,
	SuggestionsPanel,
	editorTextMap,
	locateInEditor,
	selectEditorRange,
} from "@/components/workspace/docs-review";
import type { CommentAnchor } from "@/lib/workspace/doc-review";
import { DocTabNode, DocsTabsBar, HelpMeCreateDialog, VoiceTypingButton, tf } from "@/components/workspace/docs-wave1";
import {
	addDocTab,
	exportDocTabsHtml,
	removeDocTab,
	renameDocTab,
	type DocTab,
} from "@/lib/workspace/doc-tabs";

type DocMeta = {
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

type OutlineHeading = {
	level: number;
	text: string;
	pos: number;
};

const FONT_FAMILIES = [
	{ id: "sans", labelKey: "docs.font.sans", value: "var(--font-geist-sans), system-ui, -apple-system, sans-serif" },
	{ id: "serif", labelKey: "docs.font.serif", value: "Georgia, 'Times New Roman', serif" },
	{ id: "mono", labelKey: "docs.font.mono", value: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" },
] as const satisfies readonly { id: string; labelKey: TranslationKey; value: string }[];

const ZOOM_LEVELS = [75, 90, 100, 115, 125, 150] as const;

/** Custom event the companion panel dispatches to insert a Keep note here. */
export const INSERT_KEEP_NOTE_EVENT = "ep:insert-keep-note";

function escapeHtml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function downloadTextFile(filename: string, content: string, mime: string) {
	const url = URL.createObjectURL(new Blob([content], { type: mime }));
	const a = document.createElement("a");
	a.href = url;
	a.download = filename;
	a.click();
	URL.revokeObjectURL(url);
}

/** Small client-side HTML -> Markdown converter for the editor's own markup. */
function htmlToMarkdown(html: string): string {
	const doc = new DOMParser().parseFromString(html, "text/html");
	const inline = (node: Node): string => {
		if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
		if (!(node instanceof Element)) return "";
		const inner = Array.from(node.childNodes).map(inline).join("");
		switch (node.tagName.toLowerCase()) {
			case "strong":
			case "b":
				return inner.trim() ? `**${inner}**` : inner;
			case "em":
			case "i":
				return inner.trim() ? `*${inner}*` : inner;
			case "s":
			case "del":
				return inner.trim() ? `~~${inner}~~` : inner;
			case "code":
				return `\`${inner}\``;
			case "br":
				return "\n";
			case "a": {
				const href = node.getAttribute("href") ?? "";
				return href ? `[${inner}](${href})` : inner;
			}
			default:
				return inner;
		}
	};
	const block = (node: Element): string => {
		const tag = node.tagName.toLowerCase();
		if (/^h[1-6]$/.test(tag)) return `${"#".repeat(Number(tag[1]))} ${inline(node).trim()}`;
		if (tag === "hr") return "---";
		if (tag === "pre") return `\`\`\`\n${node.textContent ?? ""}\n\`\`\``;
		if (tag === "blockquote") {
			return Array.from(node.children)
				.map((child) => block(child))
				.join("\n\n")
				.split("\n")
				.map((line) => `> ${line}`)
				.join("\n");
		}
		if (tag === "ul" || tag === "ol") {
			return Array.from(node.children)
				.filter((child) => child.tagName.toLowerCase() === "li")
				.map((li, idx) => `${tag === "ol" ? `${idx + 1}.` : "-"} ${inline(li).trim()}`)
				.join("\n");
		}
		if (tag === "table") {
			const rows = Array.from(node.querySelectorAll("tr")).map((tr) =>
				Array.from(tr.children).map((cell) => inline(cell).trim().replace(/\|/g, "\\|")),
			);
			if (rows.length === 0) return "";
			const [head, ...rest] = rows;
			const divider = head!.map(() => "---");
			return [head, divider, ...rest].map((row) => `| ${row.join(" | ")} |`).join("\n");
		}
		return inline(node).trim();
	};
	return Array.from(doc.body.children)
		.map((child) => block(child))
		.filter((part) => part.trim().length > 0)
		.join("\n\n")
		.concat("\n");
}

/** Minimal text-color mark (no extra TipTap dependency): <span style="color:…">. */
const TextColor = Mark.create({
	name: "textColor",
	addAttributes() {
		return {
			color: {
				default: null,
				parseHTML: (element: HTMLElement) => element.style.color || null,
				renderHTML: (attributes: { color?: string | null }) =>
					attributes.color ? { style: `color: ${attributes.color}` } : {},
			},
		};
	},
	parseHTML() {
		return [{ tag: "span[style]" }];
	},
	renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
		return ["span", HTMLAttributes, 0];
	},
});

/** Superscript / subscript marks (Collabora/WordCraft basics) without extra deps. */
const Superscript = Mark.create({
	name: "superscript",
	addAttributes() {
		return { footnote: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute("data-footnote"), renderHTML: (attrs: { footnote?: string | null }) => attrs.footnote ? { "data-footnote": attrs.footnote } : {} } };
	},
	parseHTML() { return [{ tag: "sup" }]; },
	renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) { return ["sup", HTMLAttributes, 0]; },
});
const Subscript = Mark.create({
	name: "subscript",
	parseHTML() { return [{ tag: "sub" }]; },
	renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) { return ["sub", HTMLAttributes, 0]; },
});

function DocImageNodeView({ node, editor, selected, updateAttributes, deleteNode }: NodeViewProps) {
	return (
		<NodeViewWrapper>
			<ResizableMediaFrame
				editable={editor.isEditable}
				selected={selected}
				widthPx={node.attrs.widthPx ? Number(node.attrs.widthPx) : null}
				wrapMode={parseWrapMode(node.attrs.wrapMode)}
				offsetX={Number(node.attrs.offsetX ?? 0)}
				offsetY={Number(node.attrs.offsetY ?? 0)}
				onChange={(patch) => updateAttributes(patch)}
				onDelete={editor.isEditable ? deleteNode : undefined}
			>
				{/* eslint-disable-next-line @next/next/no-img-element */}
				<img
					src={String(node.attrs.src ?? "")}
					alt={String(node.attrs.alt ?? "")}
					className="block h-auto w-full rounded-lg"
				/>
			</ResizableMediaFrame>
		</NodeViewWrapper>
	);
}

/** Resizable & Word-wrappable image stored in document HTML. */
const DocImage = TiptapNode.create({
	name: "docImage",
	group: "block",
	atom: true,
	draggable: true,
	addAttributes() {
		return {
			src: { default: null },
			alt: { default: "" },
			widthPx: { default: null },
			wrapMode: { default: "inline" },
			offsetX: { default: 0 },
			offsetY: { default: 0 },
		};
	},
	parseHTML() {
		return [
			{
				tag: "img[src]",
				getAttrs: (el) => {
					const e = el as HTMLElement;
					return {
						src: e.getAttribute("src"),
						alt: e.getAttribute("alt") ?? "",
						widthPx: e.getAttribute("data-ow-width") ? Number(e.getAttribute("data-ow-width")) : null,
						wrapMode: e.getAttribute("data-ow-wrap") ?? "inline",
						offsetX: Number(e.getAttribute("data-ow-x") ?? 0),
						offsetY: Number(e.getAttribute("data-ow-y") ?? 0),
					};
				},
			},
		];
	},
	renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
		const w = HTMLAttributes.widthPx ? `width:${Number(HTMLAttributes.widthPx)}px;` : "";
		return [
			"img",
			{
				src: HTMLAttributes.src,
				alt: HTMLAttributes.alt ?? "",
				"data-ow-width": HTMLAttributes.widthPx ?? "",
				"data-ow-wrap": HTMLAttributes.wrapMode ?? "inline",
				"data-ow-x": HTMLAttributes.offsetX ?? 0,
				"data-ow-y": HTMLAttributes.offsetY ?? 0,
				style: `${w}max-width:100%;height:auto;border-radius:8px`,
			},
		];
	},
	addNodeView() {
		return ReactNodeViewRenderer(DocImageNodeView);
	},
});

/** Explicit page break: honoured by print/PDF export, shown as a divider. */
const PageBreak = TiptapNode.create({
	name: "pageBreak",
	group: "block",
	atom: true,
	parseHTML() { return [{ tag: "div[data-page-break]" }]; },
	renderHTML() {
		return ["div", { "data-page-break": "true", style: "break-after:page;border-top:2px dashed #d1d5db;margin:24px 0" }];
	},
});

const FontFamilyMark = Mark.create({
	name: "fontFamily",
	addAttributes() {
		return {
			family: {
				default: null,
				parseHTML: (el) => (el as HTMLElement).style.fontFamily || null,
				renderHTML: (attrs) => (attrs.family ? { style: `font-family:${attrs.family}` } : {}),
			},
		};
	},
	parseHTML() {
		return [{ tag: "span[style*=font-family]" }];
	},
	renderHTML({ HTMLAttributes }) {
		return ["span", HTMLAttributes, 0];
	},
});

export function DocsEditor({ fileId }: { fileId: string }) {
	const { t } = useLanguage();
	const { appName } = useBranding();
	const [meta, setMeta] = useState<DocMeta | null>(null);
	const [loadedContent, setLoadedContent] = useState<string | null>(null);
	const [title, setTitle] = useState("");
	const [status, setStatus] = useState<EditorSaveStatus>("loading");
	const [remoteSavedBy, setRemoteSavedBy] = useState<string | null>(null);
	const statusRef = useRef(status);
	statusRef.current = status;
	const [error, setError] = useState<string | null>(null);
	const [templateSaved, setTemplateSaved] = useState(false);
	const [templateModalOpen, setTemplateModalOpen] = useState(false);
	const [wordCountOpen, setWordCountOpen] = useState(false);
	const [templateName, setTemplateName] = useState("");
	const [templateShared, setTemplateShared] = useState(false);

	// Google Docs UI controls
	const [outlineOpen, setOutlineOpen] = useState(true);
	const [headings, setHeadings] = useState<OutlineHeading[]>([]);
	const [wordCount, setWordCount] = useState(0);
	const [charCount, setCharCount] = useState(0);
	const [zoom, setZoom] = useState<number>(100);
	const [toolbarMode, setToolbarMode] = useEditorToolbarMode();
	const [fontFamily, setFontFamily] = useState<string>(FONT_FAMILIES[0].value);
	const [fontSize, setFontSize] = useState<number>(15);
	const [docTypographyStyles, setDocTypographyStyles] = useState<DocumentTypographyStyles>(DEFAULT_DOCUMENT_TYPOGRAPHY_STYLES);
	const [headingsModalOpen, setHeadingsModalOpen] = useState(false);
	const [reloadNonce, setReloadNonce] = useState(0);

	// Review: anchored comments, find/replace, suggesting mode.
	const [mode, setMode] = useState<"editing" | "suggesting">("editing");
	const [findOpen, setFindOpen] = useState(false);
	const [findInitial, setFindInitial] = useState("");
	const [suggestionsOpen, setSuggestionsOpen] = useState(false);
	const [suggestionsNonce, setSuggestionsNonce] = useState(0);
	const [composer, setComposer] = useState<{ original: string; anchor: CommentAnchor | null } | null>(null);
	const [pendingAnchor, setPendingAnchor] = useState<{ anchor: CommentAnchor; nonce: number } | null>(null);
	const [hasSelection, setHasSelection] = useState(false);
	const [reviewNotice, setReviewNotice] = useState<string | null>(null);
	const [chartDialogOpen, setChartDialogOpen] = useState(false);
	// Document tabs (karty): derived from the HTML sections in the document.
	const [docTabs, setDocTabs] = useState<DocTab[]>([]);
	const [activeTabId, setActiveTabId] = useState<string | null>(null);
	const [helpMeCreateOpen, setHelpMeCreateOpen] = useState(false);
	const [printOpen, setPrintOpen] = useState(false);
	// Last used colours, re-applied by the split-button main half.
	const [textColor, setTextColor] = useState("#202124");
	const [highlightColor, setHighlightColor] = useState("#fef08a");

	const titleRef = useRef(title);
	titleRef.current = title;
	const canWriteRef = useRef(true);
	const appliedKeyRef = useRef<string | null>(null);
	const appliedHtmlRef = useRef<string | null>(null);
	// Serialized co-editing state (HTML) + editor handle for remote applies.
	const collabStateRef = useRef<string | null>(null);
	const editorRef = useRef<ReturnType<typeof useEditor>>(null);
	// Latest peer cursors, re-applied after a remote setContent (which would
	// otherwise map the caret decorations to a meaningless position).
	const remoteCursorsRef = useRef<RemotePeerCursor[]>([]);
	const syncDocStatsRef = useRef<((instance: NonNullable<ReturnType<typeof useEditor>>) => void) | null>(null);

	const buildPayload = useCallback(
		(html: string, nextTitle?: string) => {
			const rawName = (nextTitle ?? titleRef.current).trim() || t("docs.untitled");
			const finalName = /\.(opendocs|epdoc)$/i.test(rawName) ? rawName.replace(/\.epdoc$/i, ".opendocs") : rawName.includes(".") ? rawName : `${rawName}.opendocs`;
			return { name: finalName, content: html };
		},
		[t],
	);

	const notifySavedRef = useRef<(revision: number | null) => void>(() => undefined);
	const sessionRef = useRef<EditorSaveSession<{ name: string; content: string }> | null>(null);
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
			const instance = editorRef.current;
			if (!instance) {
				appliedKeyRef.current = null;
				setLoadedContent(doc);
				return;
			}
			const { from, to } = instance.state.selection;
			instance.commands.setContent(doc, { emitUpdate: false });
			appliedHtmlRef.current = instance.getHTML();
			const size = instance.state.doc.content.size;
			try {
				instance.commands.setTextSelection({ from: Math.min(from, size), to: Math.min(to, size) });
			} catch {
				// selection no longer valid in the merged document
			}
			setRemoteDocCursors(instance, remoteCursorsRef.current);
			syncDocStatsRef.current?.(instance);
		},
		onExternalSave: (peer) => {
			// Clean editor: just reload the peer's version. Dirty editor: warn
			// and let the save-time revision check arbitrate (409 banner).
			if (statusRef.current === "saved") setReloadNonce((n) => n + 1);
			else if (statusRef.current !== "loading") setRemoteSavedBy(peer.name);
		},
		onDiverged: () => {
			if (statusRef.current !== "conflict" && collabStateRef.current !== null) {
				session.restoreBackup(buildPayload(collabStateRef.current), "conflict");
			}
		},
	});
	const presence = collab.presence;
	notifySavedRef.current = collab.notifySaved;
	const collabRef = useRef(collab);
	collabRef.current = collab;

	// Without the collab socket, poll for peer saves (clean editor only).
	useRemoteVersionPoll(fileId, {
		enabled: Boolean(meta) && !presence.online && status === "saved",
		getBaseToken: () => session.baseVersion,
		onRemoteChange: () => setReloadNonce((n) => n + 1),
	});

	const persist = useCallback(
		async (html: string, nextTitle?: string) => {
			if (!canWriteRef.current) return;
			await session.saveNow(buildPayload(html, nextTitle));
		},
		[buildPayload, session],
	);

	const flushPendingDoc = useCallback(() => {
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
				// keepalive bodies are capped (~64 KB); larger documents use a
				// normal request, which the beforeunload prompt gives time to land.
				keepalive: body.length < 60_000,
			});
		} catch {
			// ignore unload errors
		}
	}, [fileId, session]);

	const syncDocStats = useCallback((instance: NonNullable<ReturnType<typeof useEditor>>) => {
		const nextHeadings: OutlineHeading[] = [];
		const nextTabs: DocTab[] = [];
		instance.state.doc.descendants((node, pos) => {
			if (node.type.name === "docTab") {
				nextTabs.push({
					id: String(node.attrs.tabId ?? ""),
					title: String(node.attrs.title ?? ""),
					html: "",
				});
			}
			if (node.type.name === "heading") {
				const text = node.textContent.trim();
				if (text) {
					nextHeadings.push({
						level: Number(node.attrs.level ?? 1),
						text,
						pos,
					});
				}
			}
		});
		setHeadings(nextHeadings);
		if (nextTabs.length) {
			let hasOutside = false;
			instance.state.doc.forEach((node) => {
				if (node.type.name !== "docTab" && node.textContent.trim()) hasOutside = true;
			});
			if (hasOutside) nextTabs.unshift({ id: "", title: "", html: "" });
		}
		setDocTabs((previous) =>
			previous.length === nextTabs.length
				&& previous.every((tab, index) => tab.id === nextTabs[index].id && tab.title === nextTabs[index].title)
				? previous
				: nextTabs,
		);
		setActiveTabId((previous) =>
			nextTabs.length === 0 ? null
				: previous !== null && nextTabs.some((tab) => tab.id === previous) ? previous
				: nextTabs[0].id,
		);
		const plain = instance.getText().trim();
		setCharCount(plain.length);
		setWordCount(plain ? plain.split(/\s+/).length : 0);
	}, []);

	syncDocStatsRef.current = syncDocStats;

	const editor = useEditor({
		immediatelyRender: false,
		editable: true,
		extensions: [
			StarterKit,
			Underline,
			Highlight.configure({ multicolor: true }),
			TiptapLink.configure({ openOnClick: false, autolink: true }),
			TextAlign.configure({ types: ["heading", "paragraph"] }),
			Table.configure({ resizable: true }),
			TableRow,
			TableHeader,
			TableCell,
			Placeholder.configure({ placeholder: t("docs.placeholder") }),
			TextColor,
			Superscript,
			Subscript,
			DocImage,
			PageBreak,
			FontFamilyMark,
			OwDocumentLinkNode,
			SearchHighlight,
			RemoteCursors,
			LinkedChartNode,
			InlineChartNode,
			DocTabNode,
		],
		content: "<p></p>",
		editorProps: {
			attributes: {
				class: "ep-doc-prose max-w-none min-h-[820px] focus:outline-none",
			},
		},
		onSelectionUpdate: ({ editor: instance }) => {
			const { from, to } = instance.state.selection;
			collabRef.current.sendCursor({
				kind: "doc",
				from,
				to,
				label: t("workspace.editor.selectionAt", { pos: from }),
			});
		},
		onUpdate: ({ editor: instance }) => {
			syncDocStats(instance);
			if (!canWriteRef.current) return;
			// Before the loaded content is applied the editor only holds the
			// empty placeholder; TipTap still emits an update for it on
			// mount. Treating that as an edit would autosave the empty
			// placeholder over the stored document.
			if (appliedHtmlRef.current === null) return;
			const html = instance.getHTML();
			// Ignore normalization updates right after loading/reloading:
			// identical HTML to what was applied is not a user edit.
			if (html === appliedHtmlRef.current && !session.isDirty) return;
			collabStateRef.current = html;
			collabRef.current.localEdit(html);
			session.markDirty(buildPayload(html));
		},
	});

	editorRef.current = editor;

	// Render peers' carets/selections in the text (not just avatar tooltips),
	// and re-broadcast our own caret when someone joins so the newcomer sees
	// it without waiting for our next selection change.
	const peerCountRef = useRef(0);
	useEffect(() => {
		const remote = collectRemoteCursors(presence.peers, presence.cursors, presence.selfId, "doc");
		remoteCursorsRef.current = remote;
		setRemoteDocCursors(editor, remote);
		const others = presence.peers.filter((peer) => peer.clientId !== presence.selfId).length;
		if (editor && others > peerCountRef.current) {
			const { from, to } = editor.state.selection;
			collabRef.current.sendCursor({
				kind: "doc",
				from,
				to,
				label: t("workspace.editor.selectionAt", { pos: from }),
			});
		}
		peerCountRef.current = others;
	}, [editor, presence.peers, presence.cursors, presence.selfId, t]);

	// 1. Fetch document independently of TipTap initialization so there is never a race condition.
	useEffect(() => {
		let active = true;
		setStatus("loading");
		setError(null);
		void authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`)
			.then(async (res) => {
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				return (await res.json()) as { file: DocMeta; content: string };
			})
			.then((data) => {
				if (!active) return;
				setMeta(data.file);
				canWriteRef.current = Boolean(data.file.canWrite);
				const token = makeVersionToken(data.file.revision);
				// Offline backup: unsaved work from a previous session/tab.
				const backup = data.file.canWrite
					? readOfflineBackup<{ name: string; content: string }>(fileId)
					: null;
				const backupIsCurrent =
					backup !== null &&
					backup.payload.content === data.content &&
					backup.payload.name === data.file.name;
				if (backupIsCurrent) clearOfflineBackup(fileId);
				const initialContent =
					backup && !backupIsCurrent ? backup.payload.content : data.content || "<p></p>";
				setTitle((backup && !backupIsCurrent ? backup.payload.name : data.file.name).replace(/\.(opendocs|epdoc)$/i, ""));
				setLoadedContent(initialContent);
				collabStateRef.current = initialContent;
				session.reset(token);
				if (backup && !backupIsCurrent) {
					session.restoreBackup(backup.payload, backup.baseToken === token ? "sync" : "conflict");
				}
				// Reload after an external save: reset the collab room to the
				// freshly loaded state (no-op on first load, welcome seeds it).
				collabRef.current.reseed(initialContent, data.file.revision);
				setRemoteSavedBy(null);
			})
			.catch((err) => {
				if (!active) return;
				setError(err instanceof Error ? err.message : t("docs.errorLoad"));
				setStatus("error");
			});
		return () => {
			active = false;
			flushPendingDoc();
		};
	}, [fileId, reloadNonce, flushPendingDoc, session, t]);

	// 2. Apply loaded content & editability once both editor and fetched data are ready.
	useEffect(() => {
		if (!editor || !meta || loadedContent === null) return;
		const key = `${meta.id}:${reloadNonce}`;
		editor.setEditable(Boolean(meta.canWrite) && mode === "editing");
		if (appliedKeyRef.current !== key) {
			appliedKeyRef.current = key;
			// A co-editing room state adopted before this effect ran wins over the fetched content.
			editor.commands.setContent(collabStateRef.current ?? loadedContent, { emitUpdate: false });
			appliedHtmlRef.current = editor.getHTML();
			syncDocStats(editor);
		}
	}, [editor, meta, loadedContent, mode, reloadNonce, syncDocStats]);

	// Track whether text is selected (enables comment/suggest on selection).
	useEffect(() => {
		if (!editor) return;
		const onSelection = () => {
			const { from, to } = editor.state.selection;
			setHasSelection(to > from);
		};
		editor.on("selectionUpdate", onSelection);
		return () => {
			editor.off("selectionUpdate", onSelection);
		};
	}, [editor]);

	/** Anchor for the current selection: quote + surrounding context. */
	const captureAnchor = useCallback((): { anchor: CommentAnchor; selectedText: string } | null => {
		if (!editor) return null;
		const { from, to } = editor.state.selection;
		const selectedText = editor.state.doc.textBetween(from, to, "\n").trim();
		if (!selectedText) return null;
		const { text, positions } = editorTextMap(editor);
		const start = positions.indexOf(from);
		const prefix = start > 0 ? text.slice(Math.max(0, start - 60), start).trim() : undefined;
		const endChar = start >= 0 ? start + selectedText.length : -1;
		const suffix = endChar >= 0 ? text.slice(endChar, endChar + 60).trim() : undefined;
		return {
			selectedText,
			anchor: { kind: "text", quote: selectedText.slice(0, 500), prefix: prefix || undefined, suffix: suffix || undefined, from, to },
		};
	}, [editor]);

	const commentOnSelection = useCallback(() => {
		const captured = captureAnchor();
		if (!captured) return;
		setPendingAnchor({ anchor: captured.anchor, nonce: Date.now() });
	}, [captureAnchor]);

	const openFind = useCallback(() => {
		if (editor) {
			const { from, to } = editor.state.selection;
			const selected = to > from ? editor.state.doc.textBetween(from, to, " ").trim() : "";
			if (selected && selected.length <= 120) setFindInitial(selected);
		}
		setFindOpen(true);
	}, [editor]);

	// Auto-enter suggesting mode for comment/suggest-only viewers (including public suggest links)
	useEffect(() => {
		if (meta && !meta.canWrite && meta.role === "comment") {
			setMode("suggesting");
		}
	}, [meta]);

	const submitSuggestion = useCallback(
		async (original: string, replacement: string, authorName?: string): Promise<boolean> => {
			const res = await authFetch(`/api/drive/items/${encodeURIComponent(fileId)}/suggestions`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					original,
					replacement,
					...(composer?.anchor ? { anchor: composer.anchor } : {}),
					...(authorName ? { authorName } : {}),
				}),
			}).catch(() => null);
			if (!res?.ok) {
				setError(t("workspace.editor.commentFailed"));
				return false;
			}
			setSuggestionsNonce((n) => n + 1);
			setSuggestionsOpen(true);
			setReviewNotice(t("docs.suggestionSent"));
			setTimeout(() => setReviewNotice(null), 3000);
			return true;
		},
		[composer?.anchor, fileId, t],
	);

	useEffect(() => {
		const onBeforeUnload = (e: BeforeUnloadEvent) => {
			if (session.isDirty || session.isSaving) {
				flushPendingDoc();
				e.preventDefault();
				e.returnValue = "";
			}
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && editor) {
				e.preventDefault();
				void persist(editor.getHTML());
			}
			if ((e.ctrlKey || e.metaKey) && ["f", "h"].includes(e.key.toLowerCase()) && editor) {
				e.preventDefault();
				openFind();
			}
			if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === "m" && editor) {
				e.preventDefault();
				commentOnSelection();
			}
		};
		window.addEventListener("beforeunload", onBeforeUnload);
		window.addEventListener("pagehide", flushPendingDoc);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("beforeunload", onBeforeUnload);
			window.removeEventListener("pagehide", flushPendingDoc);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [commentOnSelection, editor, flushPendingDoc, openFind, persist, session]);

	useEffect(() => {
		document.title = title ? `${title} – ${t("module.docs")} – ${appName}` : `${t("module.docs")} – ${appName}`;
	}, [title, t, appName]);

	const moveToTrash = useCallback(async () => {
		setError(null);
		await trashEditorFile({
			fileId,
			backHref: "/docs",
			toastText: t("drive.trashed"),
			// Drop pending autosave so leaving does not prompt or re-save.
			onTrashed: () => session.reset(null),
			onError: () => setError(t("drive.actionFailed")),
		});
	}, [fileId, session, t]);

	const exportPdf = useCallback(async () => {
		if (!editor) return;
		setError(null);
		const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:system-ui,-apple-system,sans-serif;max-width:740px;margin:24px auto;line-height:1.6}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d1d5db;padding:6px 10px}</style></head><body>${exportDocTabsHtml(editor.getHTML())}</body></html>`;
		const res = await authFetch("/api/drive/convert", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ html, filename: `${title || t("docs.documentFileName")}.pdf` }),
		});
		if (!res.ok) {
			const errData = (await res.json().catch(() => ({}))) as { error?: string };
			setError(errData.error || t("docs.pdfExportFailed", { status: res.status }));
			return;
		}
		const blob = await res.blob();
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `${title || t("docs.documentFileName")}.pdf`;
		a.click();
		URL.revokeObjectURL(url);
	}, [editor, title, t]);

	const exportBaseName = (title || t("docs.documentFileName")).replace(/\.(opendocs|epdoc|html?|md|pdf)$/i, "").trim() || t("docs.documentFileName");

	const exportHtml = useCallback(() => {
		if (!editor) return;
		const html = `<!doctype html>\n<html lang="${escapeHtml(document.documentElement.lang || "en")}">\n<head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,-apple-system,sans-serif;max-width:740px;margin:24px auto;padding:0 16px;line-height:1.6}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d1d5db;padding:6px 10px}</style></head>\n<body>${exportDocTabsHtml(editor.getHTML())}</body>\n</html>\n`;
		downloadTextFile(`${exportBaseName}.html`, html, "text/html;charset=utf-8");
	}, [editor, exportBaseName, title]);

	const exportMarkdown = useCallback(() => {
		if (!editor) return;
		downloadTextFile(`${exportBaseName}.md`, htmlToMarkdown(exportDocTabsHtml(editor.getHTML())), "text/markdown;charset=utf-8");
	}, [editor, exportBaseName]);

	const exportDocx = useCallback(() => {
		if (!editor) return;
		try {
			const bytes = createDocxFromHtml(exportDocTabsHtml(editor.getHTML()));
			const url = URL.createObjectURL(
				new Blob([bytes as BlobPart], {
					type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				}),
			);
			const a = document.createElement("a");
			a.href = url;
			a.download = `${exportBaseName}.docx`;
			a.click();
			URL.revokeObjectURL(url);
		} catch {
			setError(t("workspace.editor.exportFailed"));
		}
	}, [editor, exportBaseName, t]);

	/** Export only the active tab (HTML / Markdown), when the document has tabs. */
	const exportCurrentTab = useCallback((format: "html" | "markdown") => {
		if (!editor || !activeTabId) return;
		const tab = docTabs.find((entry) => entry.id === activeTabId);
		const body = exportDocTabsHtml(editor.getHTML(), activeTabId);
		const suffix = tab?.title ? `-${tab.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "")}` : "";
		if (format === "markdown") {
			downloadTextFile(`${exportBaseName}${suffix}.md`, htmlToMarkdown(body), "text/markdown;charset=utf-8");
		} else {
			const html = `<!doctype html>\n<html lang="${escapeHtml(document.documentElement.lang || "en")}">\n<head><meta charset="utf-8"><title>${escapeHtml(tab?.title || title)}</title><style>body{font-family:system-ui,-apple-system,sans-serif;max-width:740px;margin:24px auto;padding:0 16px;line-height:1.6}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d1d5db;padding:6px 10px}</style></head>\n<body>${body}</body>\n</html>\n`;
			downloadTextFile(`${exportBaseName}${suffix}.html`, html, "text/html;charset=utf-8");
		}
	}, [activeTabId, docTabs, editor, exportBaseName, title]);

	/** Applies a tab operation to the stored HTML and marks the document dirty. */
	const applyTabHtml = useCallback((html: string, nextActiveTabId: string | null) => {
		if (!editor) return;
		editor.commands.setContent(html);
		appliedHtmlRef.current = editor.getHTML();
		collabStateRef.current = editor.getHTML();
		setActiveTabId(nextActiveTabId);
		syncDocStats(editor);
	}, [editor, syncDocStats]);

	const selectDocTab = useCallback((tabId: string) => {
		setActiveTabId(tabId);
		if (!editor || !tabId) return;
		let target: number | null = null;
		editor.state.doc.descendants((node, pos) => {
			if (target === null && node.type.name === "docTab" && node.attrs.tabId === tabId) target = pos + 2;
		});
		if (target !== null) {
			try {
				editor.chain().focus().setTextSelection(Math.min(target, editor.state.doc.content.size)).run();
			} catch {
				// Selection inside an empty tab can be invalid; focus alone is fine.
				editor.commands.focus();
			}
		}
	}, [editor]);

	// Companion panel -> editor: insert a Keep note at the cursor (Keep module
	// gate lives in the panel, which only renders when the module is enabled).
	useEffect(() => {
		if (!editor) return;
		const onInsertNote = (e: Event) => {
			if (!canWriteRef.current) return;
			const detail = (e as CustomEvent<{ title?: string; content?: string }>).detail ?? {};
			const parts: string[] = [];
			if (detail.title?.trim()) parts.push(`<h2>${escapeHtml(detail.title.trim())}</h2>`);
			for (const paragraph of (detail.content ?? "").split(/\n{2,}/)) {
				const lines = paragraph.split("\n").map((line) => line.trim()).filter(Boolean);
				if (lines.length === 0) continue;
				if (lines.every((line) => /^[-*•]\s+/.test(line))) {
					parts.push(`<ul>${lines.map((line) => `<li>${escapeHtml(line.replace(/^[-*•]\s+/, ""))}</li>`).join("")}</ul>`);
				} else {
					parts.push(`<p>${lines.map(escapeHtml).join("<br>")}</p>`);
				}
			}
			if (parts.length === 0) return;
			editor.chain().focus().insertContent(parts.join("")).run();
		};
		window.addEventListener(INSERT_KEEP_NOTE_EVENT, onInsertNote);
		return () => window.removeEventListener(INSERT_KEEP_NOTE_EVENT, onInsertNote);
	}, [editor]);

	const [linkDialogOpen, setLinkDialogOpen] = useState(false);

	const promptLink = useCallback(() => {
		if (!editor) return;
		setLinkDialogOpen(true);
	}, [editor]);

	const handleInsertPickedLink = useCallback(
		(link: PickedWorkspaceLink) => {
			if (!editor) return;
			if (link.kind === "web") {
				if (editor.state.selection.empty) {
					editor.chain().focus().insertContent(`<a href="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a> `).run();
				} else {
					editor.chain().focus().extendMarkRange("link").setLink({ href: link.url }).run();
				}
				return;
			}
			if (link.displayMode === "chip") {
				editor
					.chain()
					.focus()
					.insertContent({
						type: "owDocumentLink",
						attrs: {
							fileId: link.fileId,
							name: link.name,
							href: link.href,
							targetFragment: link.targetFragment ?? null,
							targetLabel: link.targetLabel ?? null,
						},
					})
					.insertContent(" ")
					.run();
			} else {
				const text = link.targetLabel ? `${link.name} · ${link.targetLabel}` : link.name;
				editor.chain().focus().insertContent(`<a href="${escapeHtml(link.href)}">${escapeHtml(text)}</a> `).run();
			}
		},
		[editor],
	);

	// Navigate to #heading=<slug> anchor on load
	useEffect(() => {
		if (!editor || headings.length === 0) return;
		const hash = window.location.hash;
		const match = hash.match(/heading=([^&]+)/);
		if (!match) return;
		const slug = decodeURIComponent(match[1]).toLowerCase();
		const target = headings.find((h) =>
			h.text
				.toLowerCase()
				.normalize("NFD")
				.replace(/[\u0300-\u036f]/g, "")
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-+|-+$/g, "") === slug,
		);
		if (target) {
			editor.chain().focus().setTextSelection(target.pos + 1).scrollIntoView().run();
		}
	}, [editor, headings]);

	// Ctrl+K shortcut for Insert Link dialog
	useEffect(() => {
		if (!meta?.canWrite || mode !== "editing") return;
		const onKey = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !e.shiftKey) {
				e.preventDefault();
				setLinkDialogOpen(true);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [meta?.canWrite, mode]);

	const insertLinkedChart = useCallback(
		(ref: LinkedChartRef) => {
			editor
				?.chain()
				.focus()
				.insertContent({
					type: "linkedChart",
					attrs: {
						refId: ref.id,
						sourceFileId: ref.sourceFileId,
						chartId: ref.chartId,
						title: ref.title ?? null,
						sourceName: ref.sourceName ?? null,
					},
				})
				.run();
			setChartDialogOpen(false);
		},
		[editor],
	);

	async function saveAsTemplate(e: React.FormEvent) {
		e.preventDefault();
		if (!editor) return;
		const finalName = templateName.trim() || title || t("docs.templateDefault");
		const res = await authFetch("/api/workspace/templates", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				kind: "doc",
				name: finalName,
				description: t("docs.templateDescription"),
				content: editor.getHTML(),
				isShared: templateShared,
			}),
		});
		if (res.ok) {
			setTemplateModalOpen(false);
			setTemplateSaved(true);
			setTimeout(() => setTemplateSaved(false), 2500);
		}
	}

	usePrintShortcut(() => setPrintOpen(true));

	// Chunk the flowing document into print pages for the chosen page
	// geometry; the current selection rides along as one extra page that
	// only the "selection" print range includes.
	const buildPrintPages = useCallback(
		(settings: PrintSettings): PrintPage[] => {
			if (!editor) return [{ label: "1", html: "<p></p>" }];
			const pages = chunkDocHtml(exportDocTabsHtml(editor.getHTML()), docCharsPerPage(settings)).map((html, index) => ({
				label: String(index + 1),
				html,
			}));
			const { from, to } = editor.state.selection;
			if (to > from) {
				const fragment = DOMSerializer.fromSchema(editor.schema).serializeFragment(
					editor.state.doc.slice(from, to).content,
				);
				const holder = document.createElement("div");
				holder.appendChild(fragment);
				pages.push({ label: t("workspace.print.rangeSelection"), html: holder.innerHTML });
			}
			return pages;
		},
		[editor, t],
	);

	// Approximate page the caret sits on, for the "current page" range.
	const printCurrentIndex = (() => {
		if (!printOpen || !editor) return 0;
		const pageCount = chunkDocHtml(
			editor.getHTML(),
			docCharsPerPage(defaultPrintSettings("docs")),
		).length;
		const fraction = editor.state.selection.from / Math.max(editor.state.doc.content.size, 1);
		return Math.min(pageCount - 1, Math.floor(fraction * pageCount));
	})();

	const imageInputRef = useRef<HTMLInputElement | null>(null);
	const [imagePickerOpen, setImagePickerOpen] = useState(false);
	const insertImage = useCallback((src: string, alt = "") => {
		if (!/^(https?:\/\/|data:image\/|\/)/i.test(src)) return;
		editor?.chain().focus().insertContent({ type: "docImage", attrs: { src, alt } }).run();
	}, [editor]);
	const promptImage = useCallback(() => {
		setImagePickerOpen(true);
	}, []);
	const uploadImage = useCallback((file: File | undefined) => {
		if (!file || !file.type.startsWith("image/")) return;
		void uploadImageFileToWorkspaceMedia(file, { contextType: "doc", contextId: fileId, alt: file.name })
			.then((picked) => insertImage(picked.url, picked.alt))
			.catch((err) => setError(err instanceof Error ? err.message : "Upload failed"));
	}, [fileId, insertImage]);

	useEffect(() => {
		if (!editor || !meta?.canWrite || mode !== "editing") return;
		const dom = editor.view.dom;
		const onPaste = (e: ClipboardEvent) => {
			const file = imageFileFromClipboard(e.clipboardData);
			if (!file) return;
			e.preventDefault();
			uploadImage(file);
		};
		const onDrop = (e: DragEvent) => {
			const file = imageFileFromDrop(e.dataTransfer);
			if (!file) return;
			e.preventDefault();
			uploadImage(file);
		};
		dom.addEventListener("paste", onPaste);
		dom.addEventListener("drop", onDrop);
		return () => {
			dom.removeEventListener("paste", onPaste);
			dom.removeEventListener("drop", onDrop);
		};
	}, [editor, meta?.canWrite, mode, uploadImage]);

	// Publish live Docs selection + headings to the AI assistant bridge
	useEffect(() => {
		if (!editor) return;
		const publish = () => {
			const { from, to } = editor.state.selection;
			const selectedText = from < to ? editor.state.doc.textBetween(from, to, "\n").slice(0, 3000) : "";
			registerActiveEditor(
				{
					kind: "doc",
					fileId,
					title,
					selectedText,
					headings: headings.slice(0, 40).map((h) => ({ level: h.level, text: h.text })),
				},
				(action: EditorClientAction) => {
					if (!meta?.canWrite) return { ok: false, message: "Read-only document" };
					if (action.type === "insert_link") {
						if (action.fileId) {
							editor
								.chain()
								.focus()
								.insertContent({
									type: "owDocumentLink",
									attrs: {
										fileId: action.fileId,
										name: action.label,
										href: action.url,
										targetFragment: action.targetFragment ?? null,
										targetLabel: action.targetLabel ?? null,
									},
								})
								.insertContent(" ")
								.run();
						} else {
							editor.chain().focus().insertContent(`<a href="${escapeHtml(action.url)}">${escapeHtml(action.label)}</a> `).run();
						}
						return { ok: true, undo: () => { editor.chain().focus().undo().run(); } };
					}
					if (action.type === "insert_image") {
						insertImage(action.url, action.alt);
						return { ok: true, undo: () => { editor.chain().focus().undo().run(); } };
					}
					if (action.type === "format_selection") {
						const chain = editor.chain().focus();
						if (action.bold) chain.toggleBold();
						if (action.italic) chain.toggleItalic();
						if (action.color) chain.setMark("textColor", { color: action.color });
						if (action.headingLevel && action.headingLevel >= 1 && action.headingLevel <= 6) {
							chain.toggleHeading({ level: action.headingLevel as 1 | 2 | 3 | 4 | 5 | 6 });
						}
						chain.run();
						return { ok: true, undo: () => { editor.chain().focus().undo().run(); } };
					}
					if (action.type === "replace_content" && action.text) {
						editor.chain().focus().insertContent(action.text).run();
						return { ok: true, undo: () => { editor.chain().focus().undo().run(); } };
					}
					return { ok: false, message: "Unsupported action for Docs" };
				},
			);
		};
		publish();
		editor.on("selectionUpdate", publish);
		return () => {
			editor.off("selectionUpdate", publish);
			unregisterActiveEditor(fileId);
		};
	}, [editor, fileId, headings, insertImage, meta?.canWrite, title]);
	const insertTableOfContents = useCallback(() => {
		if (!editor) return;
		if (headings.length === 0) { setError(t("docs.tocEmpty")); return; }
		const items = headings.map((h) => `<li style="margin-left:${(h.level - 1) * 16}px">${escapeHtml(h.text)}</li>`).join("");
		editor.chain().focus().insertContent(`<h2>${escapeHtml(t("docs.tableOfContents"))}</h2><ul>${items}</ul><p></p>`).run();
	}, [editor, headings, t]);
	const insertFootnote = useCallback(() => {
		if (!editor) return;
		const text = window.prompt(t("docs.footnotePrompt"), "");
		if (!text?.trim()) return;
		const existing = (editor.getHTML().match(/data-footnote=/g) ?? []).length;
		const number = existing + 1;
		editor.chain().focus().insertContent(`<sup data-footnote="${number}">[${number}]</sup>`).run();
		const end = editor.state.doc.content.size;
		editor.chain().insertContentAt(end, `<p><small>[${number}] ${escapeHtml(text.trim())}</small></p>`).run();
	}, [editor, t]);
	const insertChecklist = useCallback(() => {
		editor?.chain().focus().insertContent("<ul><li>☐ </li><li>☐ </li><li>☐ </li></ul>").run();
	}, [editor]);

	const cutSelection = useCallback(() => {
		if (!editor) return;
		const { from, to } = editor.state.selection;
		void navigator.clipboard?.writeText(editor.state.doc.textBetween(from, to, "\n")).catch(() => undefined);
		editor.chain().focus().deleteSelection().run();
	}, [editor]);
	const copySelection = useCallback(() => {
		if (!editor) return;
		const { from, to } = editor.state.selection;
		void navigator.clipboard?.writeText(editor.state.doc.textBetween(from, to, "\n")).catch(() => undefined);
		editor.commands.focus();
	}, [editor]);
	const pasteClipboard = useCallback(() => {
		void navigator.clipboard
			?.readText()
			.then((text) => {
				if (text) editor?.chain().focus().insertContent(escapeHtml(text).replace(/\n/g, "<br>")).run();
			})
			.catch(() => undefined);
	}, [editor]);
	const openTemplateModal = useCallback(() => {
		setTemplateName(title || t("docs.templateDefault"));
		setTemplateShared(false);
		setTemplateModalOpen(true);
	}, [title, t]);

	const menus = useMemo<EditorMenuGroup[]>(
		() => [
			{
				label: t("workspace.menu.file"),
				items: [
					{ label: t("workspace.saveNow"), shortcut: "Ctrl+S", onClick: () => editor && void persist(editor.getHTML()), disabled: !meta?.canWrite },
					{ label: t("workspace.saveAsTemplate"), onClick: openTemplateModal },
					{ label: t("docs.exportPdf"), dividerBefore: true, onClick: () => void exportPdf() },
					{ label: t("docs.exportHtml"), onClick: exportHtml },
					{ label: t("docs.exportMarkdown"), onClick: exportMarkdown },
					{ label: t("docs.exportDocx"), onClick: exportDocx },
					{ label: tf(t, "docs.tabs.exportCurrentHtml", "Export current tab (HTML)"), onClick: () => exportCurrentTab("html"), disabled: !activeTabId },
					{ label: tf(t, "docs.tabs.exportCurrentMarkdown", "Export current tab (Markdown)"), onClick: () => exportCurrentTab("markdown"), disabled: !activeTabId },
					{ label: t("drive.moveToTrash"), dividerBefore: true, onClick: () => void moveToTrash(), disabled: !meta?.canWrite || meta?.publicShare },
					{ label: t("workspace.print"), shortcut: "Ctrl+P", onClick: () => setPrintOpen(true) },
				],
			},
			{
				label: t("workspace.menu.edit"),
				items: [
					{ label: t("workspace.undo"), shortcut: "Ctrl+Z", onClick: () => editor?.chain().focus().undo().run(), disabled: !meta?.canWrite },
					{ label: t("workspace.redo"), shortcut: "Ctrl+Y", onClick: () => editor?.chain().focus().redo().run(), disabled: !meta?.canWrite },
					{ label: t("workspace.editor.cut"), shortcut: "Ctrl+X", dividerBefore: true, disabled: !meta?.canWrite, onClick: cutSelection },
					{ label: t("common.copy"), shortcut: "Ctrl+C", onClick: copySelection },
					{ label: t("workspace.editor.paste"), shortcut: "Ctrl+V", disabled: !meta?.canWrite, onClick: pasteClipboard },
					{ label: t("docs.findReplace"), shortcut: "Ctrl+H", dividerBefore: true, onClick: openFind },
					{ label: t("docs.commentOnSelection"), shortcut: "Ctrl+Alt+M", onClick: commentOnSelection, disabled: !hasSelection || meta?.role === "view" },
					{
						label: t("workspace.editor.selectAll"),
						shortcut: "Ctrl+A",
						dividerBefore: true,
						onClick: () => editor?.chain().focus().selectAll().run(),
					},
				],
			},
			{
				label: t("workspace.menu.view"),
				items: [
					{ label: t("docs.toggleOutline"), onClick: () => setOutlineOpen((v) => !v) },
					{
						label: `${toolbarMode === "compact" ? "✓ " : ""}${t("workspace.toolbar.compact")}`,
						dividerBefore: true,
						onClick: () => setToolbarMode("compact"),
					},
					{
						label: `${toolbarMode === "ribbon" ? "✓ " : ""}${t("workspace.toolbar.ribbon")}`,
						onClick: () => setToolbarMode("ribbon"),
					},
					...ZOOM_LEVELS.map((z, idx) => ({
						label: `${t("docs.zoom")} ${z} %`,
						dividerBefore: idx === 0,
						onClick: () => setZoom(z),
					})),
				],
			},
			{
				label: t("workspace.menu.insert"),
				items: [
					{ label: t("docs.link"), onClick: promptLink, disabled: !meta?.canWrite },
					{ label: t("docs.table"), onClick: () => editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), disabled: !meta?.canWrite },
					{ label: t("workspace.linkedChart.insert"), onClick: () => setChartDialogOpen(true), disabled: !meta?.canWrite },
					{ label: t("docs.divider"), onClick: () => editor?.chain().focus().setHorizontalRule().run(), disabled: !meta?.canWrite },
					{ label: t("docs.codeBlock"), onClick: () => editor?.chain().focus().toggleCodeBlock().run(), disabled: !meta?.canWrite },
					{ label: t("docs.insertImage"), dividerBefore: true, onClick: promptImage, disabled: !meta?.canWrite },
					{ label: t("docs.insertImageUpload"), onClick: () => imageInputRef.current?.click(), disabled: !meta?.canWrite },
					{ label: t("docs.tableOfContents"), onClick: insertTableOfContents, disabled: !meta?.canWrite },
					{ label: t("docs.footnote"), onClick: insertFootnote, disabled: !meta?.canWrite },
					{ label: t("docs.checklist"), onClick: insertChecklist, disabled: !meta?.canWrite },
					{ label: t("docs.pageBreak"), onClick: () => editor?.chain().focus().insertContent({ type: "pageBreak" }).run(), disabled: !meta?.canWrite },
					{ label: t("docs.tableAddRow"), dividerBefore: true, onClick: () => editor?.chain().focus().addRowAfter().run(), disabled: !meta?.canWrite },
					{ label: t("docs.tableAddColumn"), onClick: () => editor?.chain().focus().addColumnAfter().run(), disabled: !meta?.canWrite },
					{ label: t("docs.tableDeleteRow"), onClick: () => editor?.chain().focus().deleteRow().run(), disabled: !meta?.canWrite },
					{ label: t("docs.tableDeleteColumn"), onClick: () => editor?.chain().focus().deleteColumn().run(), disabled: !meta?.canWrite },
					{ label: t("docs.tableDelete"), onClick: () => editor?.chain().focus().deleteTable().run(), disabled: !meta?.canWrite },
				],
			},
			{
				label: t("workspace.menu.format"),
				items: [
					{ label: t("docs.bold"), shortcut: "Ctrl+B", onClick: () => editor?.chain().focus().toggleBold().run(), disabled: !meta?.canWrite },
					{ label: t("docs.italic"), shortcut: "Ctrl+I", onClick: () => editor?.chain().focus().toggleItalic().run(), disabled: !meta?.canWrite },
					{ label: t("docs.underline"), shortcut: "Ctrl+U", onClick: () => editor?.chain().focus().toggleUnderline().run(), disabled: !meta?.canWrite },
					{ label: t("docs.strikethrough"), onClick: () => editor?.chain().focus().toggleStrike().run(), disabled: !meta?.canWrite },
					{ label: t("docs.superscript"), onClick: () => editor?.chain().focus().toggleMark("superscript").run(), disabled: !meta?.canWrite },
					{ label: t("docs.subscript"), onClick: () => editor?.chain().focus().toggleMark("subscript").run(), disabled: !meta?.canWrite },
					{ label: t("docs.heading1"), dividerBefore: true, onClick: () => editor?.chain().focus().toggleHeading({ level: 1 }).run(), disabled: !meta?.canWrite },
					{ label: t("docs.heading2"), onClick: () => editor?.chain().focus().toggleHeading({ level: 2 }).run(), disabled: !meta?.canWrite },
					{ label: t("docs.heading3"), onClick: () => editor?.chain().focus().toggleHeading({ level: 3 }).run(), disabled: !meta?.canWrite },
					{ label: "H4", onClick: () => editor?.chain().focus().toggleHeading({ level: 4 }).run(), disabled: !meta?.canWrite },
					{ label: "H5", onClick: () => editor?.chain().focus().toggleHeading({ level: 5 }).run(), disabled: !meta?.canWrite },
					{ label: "H6", onClick: () => editor?.chain().focus().toggleHeading({ level: 6 }).run(), disabled: !meta?.canWrite },
					{ label: t("docs.alignJustify"), dividerBefore: true, onClick: () => editor?.chain().focus().setTextAlign("justify").run(), disabled: !meta?.canWrite },
					{ label: t("docs.clearFormatting"), onClick: () => editor?.chain().focus().unsetAllMarks().clearNodes().run(), disabled: !meta?.canWrite },
				],
			},
			{
				label: t("workspace.menu.tools"),
				items: [
					{ label: t("docs.findReplace"), shortcut: "Ctrl+H", onClick: openFind },
					{ label: t("docs.suggestions"), onClick: () => setSuggestionsOpen((v) => !v) },
					{ label: t("workspace.editor.wordCount"), onClick: () => setWordCountOpen(true) },
					{ label: tf(t, "docs.helpMeCreate.title", "Help me create"), onClick: () => setHelpMeCreateOpen(true), disabled: !meta?.canWrite },
					{ label: t("workspace.saveAsTemplate"), onClick: openTemplateModal },
				],
			},
			{
				label: t("workspace.menu.help"),
				items: [{ label: t("workspace.editor.helpCenter"), onClick: () => window.open("/help", "_blank", "noopener") }],
			},
		],
		[activeTabId, commentOnSelection, copySelection, cutSelection, editor, exportCurrentTab, exportPdf, exportHtml, exportMarkdown, exportDocx, hasSelection, insertChecklist, insertFootnote, insertTableOfContents, meta?.canWrite, meta?.role, moveToTrash, openFind, openTemplateModal, pasteClipboard, persist, promptImage, promptLink, setToolbarMode, title, toolbarMode, t],
	);

	const activeFontCss = FONT_FAMILIES.find((f) => f.id === fontFamily)?.value ?? fontFamily;

	const updateHeadingStyleFromSelection = useCallback(
		(key: "normal" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6") => {
			if (!editor) return;
			const colorAttr = editor.getAttributes("textColor").color as string | undefined;
			const famAttr = editor.getAttributes("fontFamily").family as string | undefined;
			const isBold = editor.isActive("bold");
			const isItalic = editor.isActive("italic");
			const isUnderline = editor.isActive("underline");
			setDocTypographyStyles((prev) => ({
				...prev,
				[key]: {
					...prev[key],
					fontFamily: famAttr || activeFontCss,
					fontWeight: isBold ? 700 : prev[key].fontWeight,
					italic: isItalic,
					underline: isUnderline,
					color: colorAttr || prev[key].color,
				},
			}));
		},
		[activeFontCss, editor],
	);
	const btnClass = (active?: boolean) =>
		`rounded-md px-2 py-1 text-xs font-medium transition-colors ${active ? "bg-blue-600/15 text-blue-700 dark:bg-blue-400/20 dark:text-blue-200" : "text-fg-body hover:bg-surface-muted hover:text-fg"}`;

	// Controls shared by the compact toolbar and the ribbon, so both
	// layouts drive exactly the same editor actions.
	const zoomSelect = (
		<Select
			aria-label={t("docs.zoom")}
			value={zoom}
			onChange={(e) => setZoom(Number(e.target.value))}
			containerClassName="border-0 px-0" className="rounded-md px-1.5 py-1 text-xs font-medium text-fg-body hover:bg-surface-muted"
		>
			{ZOOM_LEVELS.map((z) => (
				<option key={z} value={z}>{z}%</option>
			))}
		</Select>
	);
	const fontFamilySelect = (
		<FontPicker
			value={activeFontCss}
			docId={fileId}
			onChange={(css) => {
				if (editor && !editor.state.selection.empty) {
					editor.chain().focus().setMark("fontFamily", { family: css }).run();
				} else {
					setFontFamily(css);
				}
			}}
		/>
	);
	const fontSizeStepper = (
		<div className="inline-flex items-center rounded-md border border-line px-1">
			<button type="button" onClick={() => setFontSize((s) => Math.max(11, s - 1))} className="px-1 text-xs text-fg-muted hover:text-fg" title={t("docs.decreaseFontSize")}>−</button>
			<span className="min-w-6 text-center text-[11px] font-medium text-fg">{fontSize}</span>
			<button type="button" onClick={() => setFontSize((s) => Math.min(26, s + 1))} className="px-1 text-xs text-fg-muted hover:text-fg" title={t("docs.increaseFontSize")}>+</button>
		</div>
	);
	const imageUploadInput = (
		<input ref={imageInputRef} type="file" accept="image/*" className="hidden" aria-hidden="true" tabIndex={-1} onChange={(e) => { uploadImage(e.target.files?.[0]); e.target.value = ""; }} />
	);

	const docsCompactToolbar = editor && meta?.canWrite && mode === "editing" ? (
		<EditorToolbar label={t("workspace.editor.toolbar")}>
				{imageUploadInput}
				<button type="button" onClick={() => setOutlineOpen((v) => !v)} title={t("docs.toggleOutline")} className={btnClass(outlineOpen)}>
					<Menu size={14} />
				</button>
				<button type="button" onClick={() => editor.chain().focus().undo().run()} title={t("workspace.undoShortcut")} className={btnClass()}>{t("workspace.undo")}</button>
				<button type="button" onClick={() => editor.chain().focus().redo().run()} title={t("workspace.redoShortcut")} className={btnClass()}>{t("workspace.redo")}</button>
				<button type="button" onClick={() => setPrintOpen(true)} title={t("workspace.print")} className={btnClass()}>{t("workspace.print")}</button>
				<EditorToolbarSeparator />
				{zoomSelect}
				{fontFamilySelect}
				{fontSizeStepper}
				<EditorToolbarSeparator />
				<button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} className={btnClass(editor.isActive("heading", { level: 1 }))}>H1</button>
				<button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} className={btnClass(editor.isActive("heading", { level: 2 }))}>H2</button>
				<button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} className={btnClass(editor.isActive("heading", { level: 3 }))}>H3</button>
				<EditorToolbarSeparator />
				<button type="button" onClick={() => editor.chain().focus().toggleBold().run()} title={t("docs.bold")} className={btnClass(editor.isActive("bold"))}><strong>B</strong></button>
				<button type="button" onClick={() => editor.chain().focus().toggleItalic().run()} title={t("docs.italic")} className={btnClass(editor.isActive("italic"))}><em>I</em></button>
				<button type="button" onClick={() => editor.chain().focus().toggleUnderline().run()} title={t("docs.underline")} className={btnClass(editor.isActive("underline"))}><u>U</u></button>
				<button type="button" onClick={() => editor.chain().focus().toggleStrike().run()} title={t("docs.strikethrough")} className={btnClass(editor.isActive("strike"))}><s>S</s></button>

				<EditorColorPicker
					label={t("docs.textColor")}
					variant="text"
					value={textColor}
					activeColor={(editor.getAttributes("textColor").color as string | undefined) ?? null}
					onPick={(color) => {
						setTextColor(color);
						editor.chain().focus().setMark("textColor", { color }).run();
					}}
					onClear={() => editor.chain().focus().unsetMark("textColor").run()}
					clearLabel={t("docs.color.clearText")}
				/>
				<EditorColorPicker
					label={t("docs.highlight")}
					variant="highlight"
					value={highlightColor}
					activeColor={(editor.getAttributes("highlight").color as string | undefined) ?? null}
					onPick={(color) => {
						setHighlightColor(color);
						editor.chain().focus().setHighlight({ color }).run();
					}}
					onClear={() => editor.chain().focus().unsetHighlight().run()}
					clearLabel={t("docs.color.clearHighlight")}
				/>
				<button
					type="button"
					onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}
					title={t("docs.clearFormattingShort")}
					className={btnClass()}
				>
					{t("docs.clearFormattingShort")}
				</button>

				<EditorToolbarSeparator />
				<button type="button" onClick={promptLink} title={t("docs.insertLink")} className={btnClass(editor.isActive("link"))}>{t("docs.link")}</button>
				<button type="button" onClick={() => editor.chain().focus().setTextAlign("left").run()} className={btnClass(editor.isActive({ textAlign: "left" }))}>{t("docs.alignLeft")}</button>
				<button type="button" onClick={() => editor.chain().focus().setTextAlign("center").run()} className={btnClass(editor.isActive({ textAlign: "center" }))}>{t("docs.alignCenter")}</button>
				<button type="button" onClick={() => editor.chain().focus().setTextAlign("right").run()} className={btnClass(editor.isActive({ textAlign: "right" }))}>{t("docs.alignRight")}</button>
				<button type="button" onClick={() => editor.chain().focus().setTextAlign("justify").run()} className={btnClass(editor.isActive({ textAlign: "justify" }))}>{t("docs.alignJustify")}</button>
				<EditorToolbarSeparator />
				<button type="button" onClick={() => editor.chain().focus().toggleBulletList().run()} className={btnClass(editor.isActive("bulletList"))}>{t("docs.bullets")}</button>
				<button type="button" onClick={() => editor.chain().focus().toggleOrderedList().run()} className={btnClass(editor.isActive("orderedList"))}>{t("docs.numbered")}</button>
				<button type="button" onClick={() => editor.chain().focus().toggleBlockquote().run()} className={btnClass(editor.isActive("blockquote"))}>{t("docs.quote")}</button>
				<button type="button" onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} className={btnClass(editor.isActive("table"))}>{t("docs.addTable")}</button>
				<button type="button" onClick={() => setChartDialogOpen(true)} className={btnClass(editor.isActive("linkedChart"))}>{t("workspace.linkedChart.insert")}</button>
				<EditorToolbarSeparator />
				<EditorToolbarModeToggle mode={toolbarMode} onChange={setToolbarMode} />
		</EditorToolbar>
	) : undefined;

	// Word-style ribbon: same actions as the menus/compact toolbar,
	// grouped under Home / Insert / Design / Layout / References /
	// Review / View. Only commands the editor really has are shown.
	const docsRibbonTabs: EditorRibbonTab[] = editor ? [
		{
			id: "home",
			label: t("workspace.ribbon.home"),
			groups: [
				{
					id: "clipboard",
					label: t("workspace.ribbon.group.clipboard"),
					content: (
						<>
							<RibbonButton large label={t("workspace.editor.paste")} glyph="⎘" title={`${t("workspace.editor.paste")} (Ctrl+V)`} onClick={pasteClipboard} />
							<div className="flex flex-col items-start">
								<RibbonButton label={t("workspace.editor.cut")} title={`${t("workspace.editor.cut")} (Ctrl+X)`} onClick={cutSelection} />
								<RibbonButton label={t("common.copy")} glyph={<Copy size={13} />} title={`${t("common.copy")} (Ctrl+C)`} onClick={copySelection} />
								<span className="flex">
									<RibbonButton label={t("workspace.undo")} glyph={<Undo2 size={13} />} title={t("workspace.undoShortcut")} onClick={() => editor.chain().focus().undo().run()} />
									<RibbonButton label={t("workspace.redo")} glyph={<Repeat2 size={13} />} title={t("workspace.redoShortcut")} onClick={() => editor.chain().focus().redo().run()} />
								</span>
							</div>
						</>
					),
				},
				{
					id: "font",
					label: t("workspace.ribbon.group.font"),
					content: (
						<div className="flex flex-col gap-1">
							<span className="flex items-center gap-1">{fontFamilySelect}{fontSizeStepper}</span>
							<span className="flex flex-wrap items-center">
								<RibbonButton label={t("docs.bold")} glyph={<Bold size={14} />} active={editor.isActive("bold")} onClick={() => editor.chain().focus().toggleBold().run()} />
								<RibbonButton label={t("docs.italic")} glyph={<Italic size={14} />} active={editor.isActive("italic")} onClick={() => editor.chain().focus().toggleItalic().run()} />
								<RibbonButton label={t("docs.underline")} glyph={<UnderlineIcon size={14} />} active={editor.isActive("underline")} onClick={() => editor.chain().focus().toggleUnderline().run()} />
								<RibbonButton label={t("docs.strikethrough")} glyph={<Strikethrough size={14} />} active={editor.isActive("strike")} onClick={() => editor.chain().focus().toggleStrike().run()} />
								<RibbonButton label={t("docs.superscript")} glyph="x²" active={editor.isActive("superscript")} onClick={() => editor.chain().focus().toggleMark("superscript").run()} />
								<RibbonButton label={t("docs.subscript")} glyph="x₂" active={editor.isActive("subscript")} onClick={() => editor.chain().focus().toggleMark("subscript").run()} />
								<EditorColorPicker
									label={t("docs.textColor")}
									variant="text"
									value={textColor}
									activeColor={(editor.getAttributes("textColor").color as string | undefined) ?? null}
									onPick={(color) => {
										setTextColor(color);
										editor.chain().focus().setMark("textColor", { color }).run();
									}}
									onClear={() => editor.chain().focus().unsetMark("textColor").run()}
									clearLabel={t("docs.color.clearText")}
								/>
								<EditorColorPicker
									label={t("docs.highlight")}
									variant="highlight"
									value={highlightColor}
									activeColor={(editor.getAttributes("highlight").color as string | undefined) ?? null}
									onPick={(color) => {
										setHighlightColor(color);
										editor.chain().focus().setHighlight({ color }).run();
									}}
									onClear={() => editor.chain().focus().unsetHighlight().run()}
									clearLabel={t("docs.color.clearHighlight")}
								/>
								<RibbonButton label={t("docs.clearFormattingShort")} glyph={<RemoveFormatting size={14} />} onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()} />
							</span>
						</div>
					),
				},
				{
					id: "paragraph",
					label: t("workspace.ribbon.group.paragraph"),
					content: (
						<div className="flex flex-col gap-1">
							<span className="flex flex-wrap items-center">
								<RibbonButton label={t("docs.bullets")} glyph={<List size={14} />} active={editor.isActive("bulletList")} onClick={() => editor.chain().focus().toggleBulletList().run()} />
								<RibbonButton label={t("docs.numbered")} glyph={<ListOrdered size={14} />} active={editor.isActive("orderedList")} onClick={() => editor.chain().focus().toggleOrderedList().run()} />
								<RibbonButton label={t("docs.checklist")} glyph={<ListChecks size={14} />} onClick={insertChecklist} />
								<RibbonButton label={t("docs.quote")} glyph={<Quote size={14} />} active={editor.isActive("blockquote")} onClick={() => editor.chain().focus().toggleBlockquote().run()} />
							</span>
							<span className="flex flex-wrap items-center">
								<RibbonButton label={t("docs.alignLeft")} active={editor.isActive({ textAlign: "left" })} onClick={() => editor.chain().focus().setTextAlign("left").run()} />
								<RibbonButton label={t("docs.alignCenter")} active={editor.isActive({ textAlign: "center" })} onClick={() => editor.chain().focus().setTextAlign("center").run()} />
								<RibbonButton label={t("docs.alignRight")} active={editor.isActive({ textAlign: "right" })} onClick={() => editor.chain().focus().setTextAlign("right").run()} />
								<RibbonButton label={t("docs.alignJustify")} active={editor.isActive({ textAlign: "justify" })} onClick={() => editor.chain().focus().setTextAlign("justify").run()} />
							</span>
						</div>
					),
				},
				{
					id: "styles",
					label: t("workspace.ribbon.group.styles"),
					content: (
						<>
							<RibbonButton large label={t("docs.normalText")} glyph="¶" active={editor.isActive("paragraph")} onClick={() => editor.chain().focus().setParagraph().run()} />
							<RibbonButton large label={t("docs.heading1")} glyph="H1" active={editor.isActive("heading", { level: 1 })} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} />
							<RibbonButton large label={t("docs.heading2")} glyph="H2" active={editor.isActive("heading", { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} />
							<RibbonButton large label={t("docs.heading3")} glyph="H3" active={editor.isActive("heading", { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} />
							<RibbonButton large label={`${t("workspace.ribbon.group.styles")}…`} glyph="Aa" onClick={() => setHeadingsModalOpen(true)} />
						</>
					),
				},
				{
					id: "editing",
					label: t("workspace.ribbon.group.editing"),
					content: (
						<div className="flex flex-col items-start">
							<RibbonButton label={t("docs.findReplace")} glyph={<Search size={13} />} title={`${t("docs.findReplace")} (Ctrl+H)`} onClick={openFind} />
							<RibbonButton label={t("workspace.editor.selectAll")} title={`${t("workspace.editor.selectAll")} (Ctrl+A)`} onClick={() => editor.chain().focus().selectAll().run()} />
							<RibbonButton label={t("workspace.print")} glyph={<Printer size={13} />} title={`${t("workspace.print")} (Ctrl+P)`} onClick={() => setPrintOpen(true)} />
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
					id: "pages",
					label: t("workspace.ribbon.group.pages"),
					content: (
						<>
							<RibbonButton large label={t("docs.pageBreak")} glyph="⤓" onClick={() => editor.chain().focus().insertContent({ type: "pageBreak" }).run()} />
							<RibbonButton large label={t("docs.tableOfContents")} glyph="☰" onClick={insertTableOfContents} />
							<RibbonButton large label={t("docs.divider")} glyph="―" onClick={() => editor.chain().focus().setHorizontalRule().run()} />
						</>
					),
				},
				{
					id: "table",
					label: t("workspace.ribbon.group.table"),
					content: (
						<>
							<RibbonButton large label={t("docs.table")} glyph="▦" active={editor.isActive("table")} onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
							<div className="flex flex-col items-start">
								<RibbonButton label={t("docs.tableAddRow")} disabled={!editor.can().addRowAfter()} onClick={() => editor.chain().focus().addRowAfter().run()} />
								<RibbonButton label={t("docs.tableAddColumn")} disabled={!editor.can().addColumnAfter()} onClick={() => editor.chain().focus().addColumnAfter().run()} />
								<RibbonButton label={t("docs.tableDeleteRow")} disabled={!editor.can().deleteRow()} onClick={() => editor.chain().focus().deleteRow().run()} />
								<RibbonButton label={t("docs.tableDeleteColumn")} disabled={!editor.can().deleteColumn()} onClick={() => editor.chain().focus().deleteColumn().run()} />
								<RibbonButton label={t("docs.tableDelete")} disabled={!editor.can().deleteTable()} onClick={() => editor.chain().focus().deleteTable().run()} />
							</div>
						</>
					),
				},
				{
					id: "media",
					label: t("workspace.ribbon.group.media"),
					content: (
						<>
							{imageUploadInput}
							<RibbonButton large label={t("docs.insertImage")} glyph="▧" onClick={promptImage} />
							<RibbonButton large label={t("docs.insertImageUpload")} glyph="⬆" onClick={() => imageInputRef.current?.click()} />
							<RibbonButton large label={t("workspace.linkedChart.insert")} glyph="▥" active={editor.isActive("linkedChart")} onClick={() => setChartDialogOpen(true)} />
						</>
					),
				},
				{
					id: "links",
					label: t("workspace.ribbon.group.links"),
					content: (
						<RibbonButton large label={t("docs.link")} glyph={<Link2 size={18} />} active={editor.isActive("link")} onClick={promptLink} />
					),
				},
				{
					id: "text",
					label: t("workspace.ribbon.group.text"),
					content: (
						<>
							<RibbonButton large label={t("docs.codeBlock")} glyph="</>" active={editor.isActive("codeBlock")} onClick={() => editor.chain().focus().toggleCodeBlock().run()} />
							<RibbonButton large label={t("docs.checklist")} glyph={<ListChecks size={18} />} onClick={insertChecklist} />
							<RibbonButton large label={t("docs.footnote")} glyph="¹" onClick={insertFootnote} />
						</>
					),
				},
			],
		},
		{
			id: "design",
			label: t("workspace.ribbon.design"),
			groups: [
				{
					id: "font",
					label: t("workspace.ribbon.group.font"),
					content: (
						<div className="flex flex-col gap-1">
							<span className="flex items-center gap-1">{fontFamilySelect}{fontSizeStepper}</span>
							<span className="flex flex-wrap items-center">
								<RibbonButton label={t("docs.heading1")} active={editor.isActive("heading", { level: 1 })} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} />
								<RibbonButton label={t("docs.heading2")} active={editor.isActive("heading", { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} />
								<RibbonButton label={t("docs.heading3")} active={editor.isActive("heading", { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} />
								<RibbonButton label={t("docs.quote")} active={editor.isActive("blockquote")} onClick={() => editor.chain().focus().toggleBlockquote().run()} />
							</span>
						</div>
					),
				},
				{
					id: "template",
					label: t("workspace.ribbon.group.template"),
					content: (
						<RibbonButton large label={t("workspace.saveAsTemplate")} glyph="▤" onClick={openTemplateModal} />
					),
				},
			],
		},
		{
			id: "layout",
			label: t("workspace.ribbon.layout"),
			groups: [
				{
					id: "pages",
					label: t("workspace.ribbon.group.pages"),
					content: (
						<>
							<RibbonButton large label={t("docs.pageBreak")} glyph="⤓" onClick={() => editor.chain().focus().insertContent({ type: "pageBreak" }).run()} />
							<RibbonButton large label={t("workspace.print")} glyph={<Printer size={18} />} title={`${t("workspace.print")} (Ctrl+P)`} onClick={() => setPrintOpen(true)} />
						</>
					),
				},
				{
					id: "paragraph",
					label: t("workspace.ribbon.group.paragraph"),
					content: (
						<div className="flex flex-col gap-1">
							<span className="flex flex-wrap items-center">
								<RibbonButton label={t("docs.alignLeft")} active={editor.isActive({ textAlign: "left" })} onClick={() => editor.chain().focus().setTextAlign("left").run()} />
								<RibbonButton label={t("docs.alignCenter")} active={editor.isActive({ textAlign: "center" })} onClick={() => editor.chain().focus().setTextAlign("center").run()} />
								<RibbonButton label={t("docs.alignRight")} active={editor.isActive({ textAlign: "right" })} onClick={() => editor.chain().focus().setTextAlign("right").run()} />
								<RibbonButton label={t("docs.alignJustify")} active={editor.isActive({ textAlign: "justify" })} onClick={() => editor.chain().focus().setTextAlign("justify").run()} />
							</span>
							<span className="flex flex-wrap items-center">
								<RibbonButton label={t("docs.bullets")} glyph={<List size={14} />} active={editor.isActive("bulletList")} onClick={() => editor.chain().focus().toggleBulletList().run()} />
								<RibbonButton label={t("docs.numbered")} glyph={<ListOrdered size={14} />} active={editor.isActive("orderedList")} onClick={() => editor.chain().focus().toggleOrderedList().run()} />
							</span>
						</div>
					),
				},
				{
					id: "views",
					label: t("workspace.ribbon.group.views"),
					content: (
						<RibbonButton large label={t("docs.outline")} glyph={<Menu size={18} />} active={outlineOpen} onClick={() => setOutlineOpen((v) => !v)} />
					),
				},
			],
		},
		{
			id: "references",
			label: t("workspace.ribbon.references"),
			groups: [
				{
					id: "toc",
					label: t("docs.tableOfContents"),
					content: (
						<RibbonButton large label={t("docs.tableOfContents")} glyph="☰" onClick={insertTableOfContents} />
					),
				},
				{
					id: "footnotes",
					label: t("docs.footnote"),
					content: (
						<RibbonButton large label={t("docs.footnote")} glyph="¹" onClick={insertFootnote} />
					),
				},
				{
					id: "headings",
					label: t("workspace.ribbon.group.headings"),
					content: (
						<>
							<RibbonButton large label={t("docs.heading1")} glyph="H1" active={editor.isActive("heading", { level: 1 })} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} />
							<RibbonButton large label={t("docs.heading2")} glyph="H2" active={editor.isActive("heading", { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} />
							<RibbonButton large label={t("docs.heading3")} glyph="H3" active={editor.isActive("heading", { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} />
							<RibbonButton large label={`${t("workspace.ribbon.group.styles")}…`} glyph="Aa" onClick={() => setHeadingsModalOpen(true)} />
						</>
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
								label={t("docs.commentOnSelection")}
								glyph={<MessageCircle size={18} />}
								disabled={!hasSelection || meta?.role === "view"}
								onClick={commentOnSelection}
							/>
							<RibbonButton large label={t("docs.suggestions")} glyph="☰" active={suggestionsOpen} onClick={() => setSuggestionsOpen((v) => !v)} />
						</>
					),
				},
				{
					id: "mode",
					label: t("workspace.ribbon.group.mode"),
					content: (
						<>
							<RibbonButton large label={t("docs.editingMode")} glyph="Aa" active={mode === "editing"} onClick={() => setMode("editing")} />
							<RibbonButton large label={t("docs.suggestingMode")} glyph="✎" active={mode === "suggesting"} onClick={() => setMode("suggesting")} />
						</>
					),
				},
				{
					id: "proofing",
					label: t("workspace.ribbon.group.proofing"),
					content: (
						<>
							<RibbonButton large label={t("docs.findReplace")} glyph={<Search size={18} />} onClick={openFind} />
							<RibbonButton large label={t("workspace.editor.wordCount")} glyph="123" onClick={() => setWordCountOpen(true)} />
						</>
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
						<RibbonButton large label={t("docs.outline")} glyph={<Menu size={18} />} active={outlineOpen} onClick={() => setOutlineOpen((v) => !v)} />
					),
				},
				{
					id: "zoom",
					label: t("workspace.ribbon.group.zoom"),
					content: (
						<div className="flex flex-col gap-1">
							{zoomSelect}
							<span className="flex flex-wrap items-center">
								{ZOOM_LEVELS.map((z) => (
									<RibbonButton key={z} label={`${z}%`} active={zoom === z} onClick={() => setZoom(z)} />
								))}
							</span>
						</div>
					),
				},
			],
		},
	] : [];

	const docsToolbar = editor && meta?.canWrite && mode === "editing"
		? toolbarMode !== "compact"
			? (
				<EditorRibbon
					label={t("workspace.editor.toolbar")}
					tabs={docsRibbonTabs}
					accent="blue"
					mode={toolbarMode}
					onModeChange={setToolbarMode}
				/>
			)
			: docsCompactToolbar
		: undefined;


	return (
		<div className="flex h-dvh flex-col bg-canvas text-fg">
			<WorkspaceEditorHeader
				fileId={fileId}
				backHref="/docs"
				backTitle={t("docs.backToDocs")}
				icon={WORKSPACE_APP_ICONS.docs}
				title={title}
				onTitleChange={(next) => {
					setTitle(next);
					if (editor && canWriteRef.current) session.markDirty(buildPayload(editor.getHTML(), next));
				}}
				onTitleBlur={() => editor && void persist(editor.getHTML(), title)}
				canWrite={Boolean(meta?.canWrite)}
				focusRingClass="focus:ring-blue-500"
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
					if (!editor || anchor.kind !== "text") return;
					const range = locateInEditor(editor, anchor.quote, anchor);
					if (range) selectEditorRange(editor, range);
				}}
				accent="blue"
				toolbar={docsToolbar}
				actions={
					<>
						{reviewNotice && <span className="hidden text-xs font-medium text-emerald-600 sm:inline" role="status">{reviewNotice}</span>}
						{templateSaved && <span className="hidden text-xs font-medium text-emerald-600 sm:inline">{t("workspace.templateSaved")}</span>}
						{meta && meta.role !== "view" && (
							<span className="inline-flex shrink-0 items-center rounded-full border border-line bg-surface-subtle p-0.5" role="group" aria-label={t("docs.suggestingMode")}>
								<button
									type="button"
									disabled={!meta.canWrite}
									onClick={() => setMode("editing")}
									aria-pressed={mode === "editing"}
									className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-40 ${mode === "editing" ? "bg-surface text-fg shadow-2xs" : "text-fg-muted hover:text-fg"}`}
								>
									{t("docs.editingMode")}
								</button>
								<button
									type="button"
									onClick={() => setMode("suggesting")}
									aria-pressed={mode === "suggesting"}
									className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${mode === "suggesting" ? "bg-amber-100 text-amber-900 shadow-2xs dark:bg-amber-900/60 dark:text-amber-100" : "text-fg-muted hover:text-fg"}`}
								>
									{t("docs.suggestingMode")}
								</button>
							</span>
						)}
						<button
							type="button"
							onClick={openFind}
							title={`${t("docs.findReplace")} (Ctrl+H)`}
							aria-label={t("docs.findReplace")}
							className="inline-flex whitespace-nowrap rounded-full border border-line p-1.5 text-fg-body transition-colors hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none"
						>
							<Search size={14} />
						</button>
						{meta && meta.role !== "view" && (
							<button
								type="button"
								onClick={commentOnSelection}
								disabled={!hasSelection}
								title={`${t("docs.commentOnSelection")} (Ctrl+Alt+M)`}
								aria-label={t("docs.commentOnSelection")}
								className="inline-flex whitespace-nowrap rounded-full border border-line p-1.5 text-fg-body transition-colors hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none disabled:opacity-40"
							>
								<MessageCircle size={14} />
							</button>
						)}
						{mode === "suggesting" && (
							<button
								type="button"
								disabled={!hasSelection}
								onClick={() => {
									const captured = captureAnchor();
									if (captured) setComposer({ original: captured.selectedText, anchor: captured.anchor });
								}}
								className="whitespace-nowrap rounded-full bg-amber-400 px-3 py-1.5 text-xs font-semibold text-amber-950 transition-colors hover:bg-amber-300 active:scale-[0.97] motion-reduce:transition-none disabled:opacity-40"
							>
								{t("docs.suggestChange")}
							</button>
						)}
						{meta?.canWrite && mode === "editing" && (
							<>
								<VoiceTypingButton
									disabled={!editor}
									onTranscript={(text) => {
										editor?.chain().focus().insertContent(`${escapeHtml(text)} `).run();
									}}
								/>
								<button
									type="button"
									onClick={() => setHelpMeCreateOpen(true)}
									className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none lg:inline-flex"
								>
									{tf(t, "docs.helpMeCreate.title", "Help me create")}
								</button>
							</>
						)}
						<button
							type="button"
							onClick={() => setSuggestionsOpen((v) => !v)}
							aria-pressed={suggestionsOpen}
							className={`hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium transition-colors hover:bg-surface-muted active:scale-[0.97] motion-reduce:transition-none lg:inline-flex ${suggestionsOpen ? "bg-surface-muted text-fg" : "text-fg-body"}`}
						>
							{t("docs.suggestions")}
						</button>
						<Link
							href={`/craft/wordcraft/${fileId}`}
							className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted xl:inline-flex"
						>
							WordCraft (WASM)
						</Link>
						{meta?.collaboraUrl && (
							<a
								href={meta.collaboraUrl}
								target="_blank"
								rel="noopener noreferrer"
								className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted xl:inline-flex"
							>
								Collabora
							</a>
						)}
						<Link
							href="/drive"
							className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted xl:inline-flex"
						>
							{t("drive.title")}
						</Link>
					</>
				}
			/>

			{mode === "suggesting" && (
				<p role="status" className="ep-no-print border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-center text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
					{t("docs.suggestingHint")}
				</p>
			)}

			<DocsTabsBar
				tabs={docTabs}
				activeTabId={activeTabId}
				canWrite={Boolean(meta?.canWrite) && mode === "editing"}
				onSelect={selectDocTab}
				onAdd={() => {
					if (!editor) return;
					const next = addDocTab(
						editor.getHTML(),
						tf(t, "docs.tabs.document", "Document"),
						tf(t, "docs.tabs.newTab", "Tab {count}", { count: docTabs.filter((tab) => tab.id).length + 2 }),
					);
					applyTabHtml(next.html, next.activeTabId);
				}}
				onRename={(tabId, title) => {
					if (editor) applyTabHtml(renameDocTab(editor.getHTML(), tabId, title), tabId);
				}}
				onRemove={(tabId) => {
					if (!editor) return;
					const tab = docTabs.find((entry) => entry.id === tabId);
					if (!window.confirm(tf(t, "docs.tabs.deleteConfirm", "Delete tab “{title}” and its content?", { title: tab?.title ?? "" }))) return;
					const next = removeDocTab(editor.getHTML(), tabId);
					applyTabHtml(next.html, next.activeTabId);
				}}
			/>
			{docTabs.length > 0 && activeTabId !== null && (
				<style>{activeTabId && /^[A-Za-z0-9_-]+$/.test(activeTabId)
					? `.ep-doc-paper section[data-ow-tab]:not([data-ow-tab="${activeTabId}"]){display:none}`
					: ".ep-doc-paper section[data-ow-tab]{display:none}"}</style>
			)}

			{/* Main workspace: Collapsible Document Outline + Paper + Ruler */}
			<div className="relative flex min-h-0 flex-1 lg:pr-[calc(var(--ep-right-rail-width)+var(--ep-assistant-offset,0px))] transition-[padding-right] duration-200 motion-reduce:transition-none">
				{findOpen && editor && (
					<FindReplaceBar
						editor={editor}
						canWrite={Boolean(meta?.canWrite) && mode === "editing"}
						initialQuery={findInitial}
						onClose={() => setFindOpen(false)}
					/>
				)}
				{outlineOpen && (
					<aside className="ep-no-print hidden w-60 shrink-0 overflow-y-auto border-r border-line bg-canvas p-4 xl:block">
						<div className="mb-3 flex items-center justify-between">
							<span className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("docs.outline")}</span>
							<button
								type="button"
								onClick={() => setOutlineOpen(false)}
								title={t("docs.hideOutline")}
								className="rounded-full p-1 text-fg-muted hover:bg-surface-muted hover:text-fg"
							>
								<ChevronLeft size={14} />
							</button>
						</div>
						{headings.length === 0 ? (
							<p className="text-xs leading-relaxed text-fg-muted">
								{t("docs.outlineEmpty")}
							</p>
						) : (
							<ul className="space-y-1">
								{headings.map((h, idx) => (
									<li key={`${h.pos}-${idx}`}>
										<button
											type="button"
											onClick={() => {
												editor?.chain().focus().setTextSelection(h.pos + 1).run();
											}}
											style={{ paddingLeft: `${(h.level - 1) * 12 + 8}px` }}
											className="block w-full truncate rounded-lg py-1 pr-2 text-left text-xs text-fg-body transition-colors hover:bg-surface-muted hover:text-fg"
										>
											{h.text}
										</button>
									</li>
								))}
							</ul>
						)}
					</aside>
				)}

				<main className="min-w-0 flex-1 overflow-auto px-2 py-4 sm:px-4 sm:py-6">
					{error ? (
						<div className="mx-auto max-w-[816px] rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
							{error}
						</div>
					) : (
						<div
							className="mx-auto transition-transform duration-150"
							style={{
								width: "100%",
								maxWidth: "816px",
								// CSS zoom (not transform scale) so the scroll area and
								// centring follow the zoomed size on narrow screens.
								zoom: zoom === 100 ? undefined : zoom / 100,
							}}
						>
							{/* Subtle Google Docs ruler */}
							<div className="ep-no-print mb-2 hidden items-center justify-between overflow-hidden border-b border-line px-12 pb-1 font-mono text-[10px] text-fg-muted select-none lg:flex">
								{Array.from({ length: 17 }, (_, i) => (
									<span key={i} className="flex flex-col items-center">
										<span>{i === 0 ? "" : i}</span>
										<span className="h-1.5 w-px bg-line" />
									</span>
								))}
							</div>

							{/* Paper canvas — clicking anywhere focuses the editor */}
							<div
								onClick={(e) => {
									if (e.target === e.currentTarget && editor && meta?.canWrite) {
										editor.chain().focus("end").run();
									}
								}}
								onContextMenu={(event) => {
									// Only image / link / table get a custom menu; plain text
									// keeps the native menu (spellcheck, paste, …).
									if (!editor) return;
									const target = event.target as Element;
									const img = target.closest<HTMLImageElement>("img[src]");
									const link = target.closest<HTMLAnchorElement>("a[href]");
									const table = target.closest("table");
									if (!img && !link && !table) return;
									event.preventDefault();
									event.stopPropagation();
									const canEdit = Boolean(meta?.canWrite) && mode === "editing";
									const at = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
									const pos = at?.pos ?? editor.state.selection.from;
									const selectAt = () => editor.chain().focus().setTextSelection(pos).run();
									let items: ContextMenuItem[];
									let label: string | undefined;
									if (img?.src) {
										label = img.alt || undefined;
										const nodePos = [pos, pos - 1, at?.inside ?? -1].find((candidate) => {
											if (candidate < 0) return false;
											const node = editor.state.doc.nodeAt(candidate);
											return node?.type.name === "docImage" || node?.type.name === "image";
										});
										items = [
											{ label: t("contextMenu.openImage"), icon: <ExternalLink size={15} />, onSelect: () => window.open(img.src, "_blank", "noopener") },
											{ label: t("contextMenu.copyImageUrl"), icon: <Link2 size={15} />, onSelect: () => void navigator.clipboard?.writeText(img.src).catch(() => undefined) },
											...(canEdit && nodePos !== undefined
												? [
														{ separator: true } as const,
														{
															label: t("contextMenu.replaceImage"),
															icon: <ImageIcon size={15} />,
															onSelect: () => {
																const node = editor.state.doc.nodeAt(nodePos);
																if (node) editor.chain().focus().setTextSelection({ from: nodePos, to: nodePos + node.nodeSize }).run();
																setImagePickerOpen(true);
															},
														},
														{
															label: t("contextMenu.deleteImage"),
															icon: <Trash2 size={15} />,
															danger: true,
															onSelect: () => {
																const node = editor.state.doc.nodeAt(nodePos);
																if (node) editor.chain().focus().deleteRange({ from: nodePos, to: nodePos + node.nodeSize }).run();
															},
														},
													]
												: []),
										];
									} else if (link?.href) {
										label = link.textContent?.trim() || link.href;
										items = [
											{ label: t("contextMenu.openLink"), icon: <ExternalLink size={15} />, onSelect: () => window.open(link.href, "_blank", "noopener") },
											{ label: t("contextMenu.copyLink"), icon: <Link2 size={15} />, onSelect: () => void navigator.clipboard?.writeText(link.href).catch(() => undefined) },
											{ label: t("contextMenu.copyText"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(link.textContent ?? "").catch(() => undefined) },
											...(canEdit
												? [
														{ separator: true } as const,
														{ label: t("contextMenu.editLink"), icon: <Pencil size={15} />, onSelect: () => { selectAt(); promptLink(); } },
														{ label: t("contextMenu.removeLink"), icon: <Trash2 size={15} />, danger: true, onSelect: () => editor.chain().focus().setTextSelection(pos).extendMarkRange("link").unsetLink().run() },
													]
												: []),
										];
									} else {
										items = [
											{ label: t("docs.tableAddRow"), icon: <Plus size={15} />, disabled: !canEdit, onSelect: () => { selectAt(); editor.chain().focus().addRowAfter().run(); } },
											{ label: t("docs.tableAddColumn"), icon: <Plus size={15} />, disabled: !canEdit, onSelect: () => { selectAt(); editor.chain().focus().addColumnAfter().run(); } },
											{ separator: true },
											{ label: t("docs.tableDeleteRow"), icon: <Trash2 size={15} />, disabled: !canEdit, onSelect: () => { selectAt(); editor.chain().focus().deleteRow().run(); } },
											{ label: t("docs.tableDeleteColumn"), icon: <Trash2 size={15} />, disabled: !canEdit, onSelect: () => { selectAt(); editor.chain().focus().deleteColumn().run(); } },
											{ label: t("docs.tableDelete"), icon: <Trash2 size={15} />, danger: true, disabled: !canEdit, onSelect: () => { selectAt(); editor.chain().focus().deleteTable().run(); } },
										];
									}
									openContextMenu({ x: event.clientX, y: event.clientY, label, items });
								}}
								className="ep-doc-paper min-h-[70dvh] cursor-text rounded-sm border border-line bg-surface px-5 py-8 shadow-sm sm:min-h-[1056px] sm:px-14 sm:py-12"
								style={{ fontFamily: activeFontCss, fontSize: `${fontSize}px` }}
							>
								<EditorContent editor={editor} />
							</div>
						</div>
					)}
				</main>
				{suggestionsOpen && editor && (
					<SuggestionsPanel
						fileId={fileId}
						editor={editor}
						canWrite={Boolean(meta?.canWrite)}
						reloadNonce={suggestionsNonce}
						onClose={() => setSuggestionsOpen(false)}
					/>
				)}
			</div>

			{composer && (
				<SuggestionComposer
					initialOriginal={composer.original}
					anchor={composer.anchor}
					requireAuthorName={Boolean(meta?.publicShare)}
					onSubmit={submitSuggestion}
					onClose={() => setComposer(null)}
				/>
			)}

			{/* Bottom status bar */}
			<footer className="ep-no-print flex shrink-0 items-center justify-between gap-3 border-t border-line bg-surface px-3 py-1.5 text-[11px] text-fg-muted sm:px-4 lg:pr-[calc(var(--ep-right-rail-width)+var(--ep-assistant-offset,0px)+0.5rem)] transition-[padding-right] duration-200 motion-reduce:transition-none">
				<div className="flex items-center gap-3">
					<span>{t("docs.words", { count: wordCount })}</span>
					<span>·</span>
					<span>{t("docs.characters", { count: charCount })}</span>
				</div>
				<div className="flex items-center gap-3">
					<span>{!meta ? t("workspace.status.loading") : mode === "suggesting" ? t("docs.suggestingMode") : meta.canWrite ? t("docs.editing") : t("docs.viewOnly")}</span>
					<span>·</span>
					<span>{zoom}%</span>
				</div>
			</footer>

			{wordCountOpen && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setWordCountOpen(false); }}
				>
					<div className="ep-palette-in w-full max-w-xs space-y-3 rounded-2xl border border-line bg-surface p-5 shadow-2xl">
						<h3 className="text-base font-semibold text-fg">{t("workspace.editor.wordCount")}</h3>
						<p className="text-sm text-fg-body">{t("docs.words", { count: wordCount })}</p>
						<p className="text-sm text-fg-body">{t("docs.characters", { count: charCount })}</p>
						<div className="flex justify-end">
							<button type="button" onClick={() => setWordCountOpen(false)} className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted">
								{t("navigation.close")}
							</button>
						</div>
					</div>
				</div>
			)}

			{chartDialogOpen && (
				<InsertLinkedChartDialog
					onClose={() => setChartDialogOpen(false)}
					onInsert={insertLinkedChart}
					onInsertInline={(spec: InlineChartSpec) => {
						editor
							?.chain()
							.focus()
							.insertContent({
								type: "inlineChart",
								attrs: {
									chartId: spec.id,
									title: spec.title,
									chartType: spec.chartType,
									seriesName: spec.seriesName ?? "Hodnota",
									labelsJson: JSON.stringify(spec.labels),
									valuesJson: JSON.stringify(spec.values),
								},
							})
							.run();
						setChartDialogOpen(false);
					}}
				/>
			)}

			<style>{buildDocumentTypographyCss(docTypographyStyles)}</style>

			<HeadingsConfiguratorModal
				open={headingsModalOpen}
				onClose={() => setHeadingsModalOpen(false)}
				styles={docTypographyStyles}
				onChange={setDocTypographyStyles}
				onUpdateFromSelection={updateHeadingStyleFromSelection}
				docId={fileId}
			/>

			<WorkspaceLinkDialog
				open={linkDialogOpen}
				onClose={() => setLinkDialogOpen(false)}
				initialUrl={(editor?.getAttributes("link").href as string | undefined) ?? ""}
				onInsert={handleInsertPickedLink}
			/>

			<WorkspaceImagePicker
				open={imagePickerOpen}
				onClose={() => setImagePickerOpen(false)}
				contextType="doc"
				contextId={fileId}
				onPick={(img) => insertImage(img.url, img.alt)}
			/>

			<EditorPrintDialog
				open={printOpen}
				onClose={() => setPrintOpen(false)}
				kind="docs"
				title={title}
				buildPages={buildPrintPages}
				currentIndex={printCurrentIndex}
				currentLabel={String(printCurrentIndex + 1)}
				hasSelection={hasSelection}
			/>

			<HelpMeCreateDialog
				fileId={fileId}
				open={helpMeCreateOpen}
				onClose={() => setHelpMeCreateOpen(false)}
				onInsert={(html) => {
					editor?.chain().focus().insertContent(html).run();
				}}
			/>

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
						<label className="flex items-center gap-2 text-xs text-fg-muted">
							<Checkbox  checked={templateShared} onChange={(e) => setTemplateShared(e.target.checked)} />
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
