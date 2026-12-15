"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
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
import { ChevronLeft, Menu } from "@/components/icons";
import { TextStateSwap } from "@/components/ui/micro-interactions";
import { WorkspaceEditorHeader, type EditorMenuGroup } from "@/components/workspace/editor-header";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";

type DocMeta = {
	id: string;
	name: string;
	canWrite: boolean;
	updatedAt: string;
	collaboraEnabled: boolean;
	collaboraUrl: string | null;
};

type OutlineHeading = {
	level: number;
	text: string;
	pos: number;
};

const FONT_FAMILIES = [
	{ id: "sans", label: "Sans", value: "var(--font-geist-sans), system-ui, -apple-system, sans-serif" },
	{ id: "serif", label: "Serif", value: "Georgia, 'Times New Roman', serif" },
	{ id: "mono", label: "Mono", value: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" },
] as const;

const ZOOM_LEVELS = [75, 90, 100, 115, 125, 150] as const;

const HIGHLIGHT_SWATCHES = [
	{ name: "Yellow", color: "#fef08a" },
	{ name: "Green", color: "#bbf7d0" },
	{ name: "Blue", color: "#bfdbfe" },
	{ name: "Pink", color: "#fbcfe8" },
] as const;

export function DocsEditor({ fileId }: { fileId: string }) {
	const [meta, setMeta] = useState<DocMeta | null>(null);
	const [loadedContent, setLoadedContent] = useState<string | null>(null);
	const [title, setTitle] = useState("Untitled document");
	const [status, setStatus] = useState<"loading" | "saved" | "unsaved" | "saving" | "error">("loading");
	const [error, setError] = useState<string | null>(null);
	const [templateSaved, setTemplateSaved] = useState(false);
	const [templateModalOpen, setTemplateModalOpen] = useState(false);
	const [templateName, setTemplateName] = useState("");
	const [templateShared, setTemplateShared] = useState(false);

	// Google Docs UI controls
	const [outlineOpen, setOutlineOpen] = useState(true);
	const [headings, setHeadings] = useState<OutlineHeading[]>([]);
	const [wordCount, setWordCount] = useState(0);
	const [charCount, setCharCount] = useState(0);
	const [zoom, setZoom] = useState<number>(100);
	const [fontFamily, setFontFamily] = useState<(typeof FONT_FAMILIES)[number]["id"]>("sans");
	const [fontSize, setFontSize] = useState<number>(15);
	const [reloadNonce, setReloadNonce] = useState(0);

	const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const titleRef = useRef(title);
	titleRef.current = title;
	const pendingHtmlRef = useRef<string | null>(null);
	const canWriteRef = useRef(true);
	const appliedKeyRef = useRef<string | null>(null);

	const persist = useCallback(
		async (html: string, nextTitle?: string) => {
			if (!canWriteRef.current) return;
			if (saveTimer.current) {
				clearTimeout(saveTimer.current);
				saveTimer.current = null;
			}
			pendingHtmlRef.current = null;
			setStatus("saving");
			try {
				const rawName = (nextTitle ?? titleRef.current).trim() || "Untitled document";
				const finalName = rawName.endsWith(".epdoc") || rawName.includes(".") ? rawName : `${rawName}.epdoc`;
				const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ name: finalName, content: html }),
				});
				if (!res.ok) throw new Error("Save failed");
				setStatus("saved");
			} catch {
				pendingHtmlRef.current = html;
				setStatus("error");
			}
		},
		[fileId],
	);

	const flushPendingDoc = useCallback(() => {
		if (!canWriteRef.current || pendingHtmlRef.current === null) return;
		const html = pendingHtmlRef.current;
		pendingHtmlRef.current = null;
		const rawName = titleRef.current.trim() || "Untitled document";
		const finalName = rawName.endsWith(".epdoc") || rawName.includes(".") ? rawName : `${rawName}.epdoc`;
		try {
			void fetch(`/api/workspace/files/${encodeURIComponent(fileId)}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name: finalName, content: html }),
				credentials: "include",
				keepalive: true,
			});
		} catch {
			// ignore unload errors
		}
	}, [fileId]);

	const syncDocStats = useCallback((instance: NonNullable<ReturnType<typeof useEditor>>) => {
		const nextHeadings: OutlineHeading[] = [];
		instance.state.doc.descendants((node, pos) => {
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
		const plain = instance.getText().trim();
		setCharCount(plain.length);
		setWordCount(plain ? plain.split(/\s+/).length : 0);
	}, []);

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
			Placeholder.configure({ placeholder: "Start writing your document…" }),
		],
		content: "<p></p>",
		editorProps: {
			attributes: {
				class: "ep-doc-prose max-w-none min-h-[820px] focus:outline-none",
			},
		},
		onUpdate: ({ editor: instance }) => {
			syncDocStats(instance);
			if (!canWriteRef.current) return;
			pendingHtmlRef.current = instance.getHTML();
			setStatus("unsaved");
			if (saveTimer.current) clearTimeout(saveTimer.current);
			saveTimer.current = setTimeout(() => {
				saveTimer.current = null;
				void persist(instance.getHTML());
			}, 1200);
		},
	});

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
				setTitle(data.file.name.replace(/\.epdoc$/i, ""));
				setLoadedContent(data.content || "<p></p>");
				pendingHtmlRef.current = null;
				setStatus("saved");
			})
			.catch((err) => {
				if (!active) return;
				setError(err instanceof Error ? err.message : "Failed to load document");
				setStatus("error");
			});
		return () => {
			active = false;
			if (saveTimer.current) clearTimeout(saveTimer.current);
			flushPendingDoc();
		};
	}, [fileId, reloadNonce, flushPendingDoc]);

	// 2. Apply loaded content & editability once both editor and fetched data are ready.
	useEffect(() => {
		if (!editor || !meta || loadedContent === null) return;
		const key = `${meta.id}:${reloadNonce}`;
		editor.setEditable(Boolean(meta.canWrite));
		if (appliedKeyRef.current !== key) {
			appliedKeyRef.current = key;
			editor.commands.setContent(loadedContent, { emitUpdate: false });
			syncDocStats(editor);
		}
	}, [editor, meta, loadedContent, reloadNonce, syncDocStats]);

	useEffect(() => {
		const onBeforeUnload = (e: BeforeUnloadEvent) => {
			if (pendingHtmlRef.current !== null) {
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
		};
		window.addEventListener("beforeunload", onBeforeUnload);
		window.addEventListener("pagehide", flushPendingDoc);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("beforeunload", onBeforeUnload);
			window.removeEventListener("pagehide", flushPendingDoc);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [editor, flushPendingDoc, persist]);

	const exportPdf = useCallback(async () => {
		if (!editor) return;
		setError(null);
		const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:system-ui,-apple-system,sans-serif;max-width:740px;margin:24px auto;line-height:1.6}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d1d5db;padding:6px 10px}</style></head><body>${editor.getHTML()}</body></html>`;
		const res = await authFetch("/api/drive/convert", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ html, filename: `${title || "document"}.pdf` }),
		});
		if (!res.ok) {
			const errData = (await res.json().catch(() => ({}))) as { error?: string };
			setError(errData.error || `PDF export failed (HTTP ${res.status})`);
			return;
		}
		const blob = await res.blob();
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `${title || "document"}.pdf`;
		a.click();
		URL.revokeObjectURL(url);
	}, [editor, title]);

	const promptLink = useCallback(() => {
		if (!editor) return;
		const previous = (editor.getAttributes("link").href as string | undefined) ?? "";
		const url = window.prompt("Enter link URL (leave empty to remove):", previous);
		if (url === null) return;
		if (!url.trim()) {
			editor.chain().focus().unsetLink().run();
		} else {
			const normalized = /^https?:\/\//i.test(url.trim()) || url.trim().startsWith("mailto:") ? url.trim() : `https://${url.trim()}`;
			editor.chain().focus().extendMarkRange("link").setLink({ href: normalized }).run();
		}
	}, [editor]);

	async function saveAsTemplate(e: React.FormEvent) {
		e.preventDefault();
		if (!editor) return;
		const finalName = templateName.trim() || title || "Document template";
		const res = await authFetch("/api/workspace/templates", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				kind: "doc",
				name: finalName,
				description: "Saved from Docs editor",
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

	const menus = useMemo<EditorMenuGroup[]>(
		() => [
			{
				label: "File",
				items: [
					{ label: "Save now", shortcut: "Ctrl+S", onClick: () => editor && void persist(editor.getHTML()), disabled: !meta?.canWrite },
					{
						label: "Save as template",
						onClick: () => {
							setTemplateName(title || "Document template");
							setTemplateShared(false);
							setTemplateModalOpen(true);
						},
					},
					{ label: "Export as PDF", dividerBefore: true, onClick: () => void exportPdf() },
					{ label: "Print", shortcut: "Ctrl+P", onClick: () => window.print() },
				],
			},
			{
				label: "Edit",
				items: [
					{ label: "Undo", shortcut: "Ctrl+Z", onClick: () => editor?.chain().focus().undo().run(), disabled: !meta?.canWrite },
					{ label: "Redo", shortcut: "Ctrl+Y", onClick: () => editor?.chain().focus().redo().run(), disabled: !meta?.canWrite },
				],
			},
			{
				label: "Insert",
				items: [
					{ label: "Link", onClick: promptLink, disabled: !meta?.canWrite },
					{ label: "Table (3×3)", onClick: () => editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), disabled: !meta?.canWrite },
					{ label: "Horizontal divider", onClick: () => editor?.chain().focus().setHorizontalRule().run(), disabled: !meta?.canWrite },
					{ label: "Code block", onClick: () => editor?.chain().focus().toggleCodeBlock().run(), disabled: !meta?.canWrite },
				],
			},
			{
				label: "Format",
				items: [
					{ label: "Bold", shortcut: "Ctrl+B", onClick: () => editor?.chain().focus().toggleBold().run(), disabled: !meta?.canWrite },
					{ label: "Italic", shortcut: "Ctrl+I", onClick: () => editor?.chain().focus().toggleItalic().run(), disabled: !meta?.canWrite },
					{ label: "Underline", shortcut: "Ctrl+U", onClick: () => editor?.chain().focus().toggleUnderline().run(), disabled: !meta?.canWrite },
					{ label: "Strikethrough", onClick: () => editor?.chain().focus().toggleStrike().run(), disabled: !meta?.canWrite },
					{ label: "Heading 1", dividerBefore: true, onClick: () => editor?.chain().focus().toggleHeading({ level: 1 }).run(), disabled: !meta?.canWrite },
					{ label: "Heading 2", onClick: () => editor?.chain().focus().toggleHeading({ level: 2 }).run(), disabled: !meta?.canWrite },
					{ label: "Heading 3", onClick: () => editor?.chain().focus().toggleHeading({ level: 3 }).run(), disabled: !meta?.canWrite },
					{ label: "Clear formatting", dividerBefore: true, onClick: () => editor?.chain().focus().unsetAllMarks().clearNodes().run(), disabled: !meta?.canWrite },
				],
			},
		],
		[editor, exportPdf, meta?.canWrite, persist, promptLink, title],
	);

	const activeFontCss = FONT_FAMILIES.find((f) => f.id === fontFamily)?.value ?? FONT_FAMILIES[0].value;
	const btnClass = (active?: boolean) =>
		`rounded-md px-2 py-1 text-xs font-medium transition-colors ${active ? "bg-blue-600/15 text-blue-700 dark:bg-blue-400/20 dark:text-blue-200" : "text-fg-body hover:bg-surface-muted hover:text-fg"}`;

	return (
		<div className="flex min-h-dvh flex-col bg-canvas text-fg">
			<div className="ep-no-print">
				<WorkspaceEditorHeader
					fileId={fileId}
					backHref="/docs"
					backTitle="Back to Docs"
					icon={WORKSPACE_APP_ICONS.docs}
					title={title}
					onTitleChange={setTitle}
					onTitleBlur={() => editor && void persist(editor.getHTML(), title)}
					canWrite={Boolean(meta?.canWrite)}
					focusRingClass="focus:ring-blue-500"
					menus={menus}
					onVersionRestored={() => setReloadNonce((n) => n + 1)}
					statusNode={
						<span aria-live="polite">
							<TextStateSwap
								activeKey={status}
								states={{ loading: "Loading…", unsaved: "Unsaved changes", saving: "Saving…", saved: "Saved to Drive", error: "Error" }}
							/>
						</span>
					}
					actions={
						<>
							{templateSaved && <span className="hidden text-xs font-medium text-emerald-600 sm:inline">Template saved</span>}
							<Link
								href={`/craft/wordcraft/${fileId}`}
								className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted md:inline-flex"
							>
								WordCraft (WASM)
							</Link>
							{meta?.collaboraUrl && (
								<a
									href={meta.collaboraUrl}
									target="_blank"
									rel="noopener noreferrer"
									className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted md:inline-flex"
								>
									Collabora
								</a>
							)}
							<Link
								href="/drive"
								className="hidden whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted sm:inline-flex"
							>
								Drive
							</Link>
						</>
					}
				/>

				{/* Google Docs Formatting Toolbar */}
				{editor && meta?.canWrite && (
					<div className="sticky top-[62px] z-10 border-b border-line bg-canvas/95 px-3 py-2 backdrop-blur-xs lg:pr-14">
						<div className="mx-auto flex max-w-5xl flex-wrap items-center gap-0.5 rounded-full border border-line bg-surface px-3 py-1 shadow-2xs">
							<button type="button" onClick={() => setOutlineOpen((v) => !v)} title="Toggle document outline" className={btnClass(outlineOpen)}>
								<Menu size={14} />
							</button>
							<button type="button" onClick={() => editor.chain().focus().undo().run()} title="Undo (Ctrl+Z)" className={btnClass()}>Undo</button>
							<button type="button" onClick={() => editor.chain().focus().redo().run()} title="Redo (Ctrl+Y)" className={btnClass()}>Redo</button>
							<button type="button" onClick={() => window.print()} title="Print" className={btnClass()}>Print</button>
							<span className="mx-1 h-4 w-px bg-line" />

							<select
								aria-label="Zoom"
								value={zoom}
								onChange={(e) => setZoom(Number(e.target.value))}
								className="rounded-md bg-transparent px-1.5 py-1 text-xs font-medium text-fg-body outline-none hover:bg-surface-muted"
							>
								{ZOOM_LEVELS.map((z) => (
									<option key={z} value={z}>{z}%</option>
								))}
							</select>

							<select
								aria-label="Font family"
								value={fontFamily}
								onChange={(e) => setFontFamily(e.target.value as (typeof FONT_FAMILIES)[number]["id"])}
								className="rounded-md bg-transparent px-1.5 py-1 text-xs font-medium text-fg-body outline-none hover:bg-surface-muted"
							>
								{FONT_FAMILIES.map((f) => (
									<option key={f.id} value={f.id}>{f.label}</option>
								))}
							</select>

							<div className="inline-flex items-center rounded-md border border-line px-1">
								<button type="button" onClick={() => setFontSize((s) => Math.max(11, s - 1))} className="px-1 text-xs text-fg-muted hover:text-fg" title="Decrease font size">−</button>
								<span className="min-w-6 text-center text-[11px] font-medium text-fg">{fontSize}</span>
								<button type="button" onClick={() => setFontSize((s) => Math.min(26, s + 1))} className="px-1 text-xs text-fg-muted hover:text-fg" title="Increase font size">+</button>
							</div>

							<span className="mx-1 h-4 w-px bg-line" />
							<button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} className={btnClass(editor.isActive("heading", { level: 1 }))}>H1</button>
							<button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} className={btnClass(editor.isActive("heading", { level: 2 }))}>H2</button>
							<button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} className={btnClass(editor.isActive("heading", { level: 3 }))}>H3</button>
							<span className="mx-1 h-4 w-px bg-line" />
							<button type="button" onClick={() => editor.chain().focus().toggleBold().run()} title="Bold" className={btnClass(editor.isActive("bold"))}><strong>B</strong></button>
							<button type="button" onClick={() => editor.chain().focus().toggleItalic().run()} title="Italic" className={btnClass(editor.isActive("italic"))}><em>I</em></button>
							<button type="button" onClick={() => editor.chain().focus().toggleUnderline().run()} title="Underline" className={btnClass(editor.isActive("underline"))}><u>U</u></button>
							<button type="button" onClick={() => editor.chain().focus().toggleStrike().run()} title="Strikethrough" className={btnClass(editor.isActive("strike"))}><s>S</s></button>

							<div className="inline-flex items-center gap-0.5 pl-1" title="Highlight color">
								{HIGHLIGHT_SWATCHES.map((sw) => (
									<button
										key={sw.name}
										type="button"
										onClick={() => editor.chain().focus().toggleHighlight({ color: sw.color }).run()}
										title={`Highlight ${sw.name}`}
										className={`h-4 w-4 rounded-full border border-line transition-transform hover:scale-110 ${editor.isActive("highlight", { color: sw.color }) ? "ring-2 ring-blue-500" : ""}`}
										style={{ backgroundColor: sw.color }}
									/>
								))}
							</div>

							<span className="mx-1 h-4 w-px bg-line" />
							<button type="button" onClick={promptLink} title="Insert link" className={btnClass(editor.isActive("link"))}>Link</button>
							<button type="button" onClick={() => editor.chain().focus().setTextAlign("left").run()} className={btnClass(editor.isActive({ textAlign: "left" }))}>Left</button>
							<button type="button" onClick={() => editor.chain().focus().setTextAlign("center").run()} className={btnClass(editor.isActive({ textAlign: "center" }))}>Center</button>
							<button type="button" onClick={() => editor.chain().focus().setTextAlign("right").run()} className={btnClass(editor.isActive({ textAlign: "right" }))}>Right</button>
							<span className="mx-1 h-4 w-px bg-line" />
							<button type="button" onClick={() => editor.chain().focus().toggleBulletList().run()} className={btnClass(editor.isActive("bulletList"))}>Bullets</button>
							<button type="button" onClick={() => editor.chain().focus().toggleOrderedList().run()} className={btnClass(editor.isActive("orderedList"))}>Numbered</button>
							<button type="button" onClick={() => editor.chain().focus().toggleBlockquote().run()} className={btnClass(editor.isActive("blockquote"))}>Quote</button>
							<button type="button" onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} className={btnClass(editor.isActive("table"))}>+ Table</button>
							<button
								type="button"
								onClick={() => void persist(editor.getHTML())}
								className="ml-auto rounded-full bg-surface-muted px-3 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover"
							>
								Save
							</button>
						</div>
					</div>
				)}
			</div>

			{/* Main workspace: Collapsible Document Outline + Paper + Ruler */}
			<div className="relative flex min-h-0 flex-1 lg:pr-12">
				{outlineOpen && (
					<aside className="ep-no-print hidden w-60 shrink-0 border-r border-line bg-canvas p-4 xl:block">
						<div className="mb-3 flex items-center justify-between">
							<span className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Document outline</span>
							<button
								type="button"
								onClick={() => setOutlineOpen(false)}
								title="Hide outline"
								className="rounded-full p-1 text-fg-muted hover:bg-surface-muted hover:text-fg"
							>
								<ChevronLeft size={14} />
							</button>
						</div>
						{headings.length === 0 ? (
							<p className="text-xs leading-relaxed text-fg-muted">
								Headings you add (H1, H2, H3) will appear here for quick navigation.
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

				<main className="flex-1 overflow-auto px-4 py-6">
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
								transform: zoom === 100 ? undefined : `scale(${zoom / 100})`,
								transformOrigin: "top center",
							}}
						>
							{/* Subtle Google Docs ruler */}
							<div className="ep-no-print mb-2 hidden items-center justify-between border-b border-line px-12 pb-1 font-mono text-[10px] text-fg-muted select-none sm:flex">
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
								className="ep-doc-paper min-h-[1056px] cursor-text rounded-sm border border-line bg-surface px-8 py-10 shadow-sm sm:px-14 sm:py-12"
								style={{ fontFamily: activeFontCss, fontSize: `${fontSize}px` }}
							>
								<EditorContent editor={editor} />
							</div>
						</div>
					)}
				</main>
			</div>

			{/* Bottom status bar */}
			<footer className="ep-no-print flex shrink-0 items-center justify-between border-t border-line bg-surface px-4 py-1.5 text-[11px] text-fg-muted lg:pr-14">
				<div className="flex items-center gap-3">
					<span>{wordCount} {wordCount === 1 ? "word" : "words"}</span>
					<span>·</span>
					<span>{charCount} {charCount === 1 ? "character" : "characters"}</span>
				</div>
				<div className="flex items-center gap-3">
					<span>{meta?.canWrite ? "Editing" : "View only"}</span>
					<span>·</span>
					<span>{zoom}%</span>
				</div>
			</footer>

			{templateModalOpen && (
				<div
					className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
					onMouseDown={(e) => { if (e.target === e.currentTarget) setTemplateModalOpen(false); }}
				>
					<form onSubmit={(e) => void saveAsTemplate(e)} className="ep-palette-in w-full max-w-sm space-y-4 rounded-2xl border border-line bg-surface p-5 shadow-2xl">
						<h3 className="text-base font-semibold text-fg">Save as template</h3>
						<input
							required
							value={templateName}
							onChange={(e) => setTemplateName(e.target.value)}
							placeholder="Template name"
							className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-blue-500"
						/>
						<label className="flex items-center gap-2 text-xs text-fg-muted">
							<input type="checkbox" checked={templateShared} onChange={(e) => setTemplateShared(e.target.checked)} />
							Share with all workspace users
						</label>
						<div className="flex justify-end gap-2">
							<button type="button" onClick={() => setTemplateModalOpen(false)} className="whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-muted">
								Cancel
							</button>
							<button type="submit" className="whitespace-nowrap rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700">
								Save template
							</button>
						</div>
					</form>
				</div>
			)}
		</div>
	);
}
