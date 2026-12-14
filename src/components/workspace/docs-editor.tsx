"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { TextStateSwap } from "@/components/ui/micro-interactions";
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

export function DocsEditor({ fileId }: { fileId: string }) {
	const [meta, setMeta] = useState<DocMeta | null>(null);
	const [title, setTitle] = useState("Untitled document");
	const [status, setStatus] = useState<"loading" | "saved" | "saving" | "error">("loading");
	const [error, setError] = useState<string | null>(null);
	const [templateSaved, setTemplateSaved] = useState(false);
	const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const titleRef = useRef(title);
	titleRef.current = title;

	const persist = useCallback(
		async (html: string, nextTitle?: string) => {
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
				setStatus("error");
			}
		},
		[fileId],
	);

	const editor = useEditor({
		immediatelyRender: false,
		extensions: [
			StarterKit,
			Underline,
			Highlight,
			TiptapLink.configure({ openOnClick: false }),
			TextAlign.configure({ types: ["heading", "paragraph"] }),
			Table.configure({ resizable: true }),
			TableRow,
			TableHeader,
			TableCell,
			Placeholder.configure({ placeholder: "Start writing your document…" }),
		],
		content: "",
		editorProps: {
			attributes: {
				class: "prose prose-neutral max-w-none min-h-[880px] focus:outline-none",
			},
		},
		onUpdate: ({ editor: instance }) => {
			if (saveTimer.current) clearTimeout(saveTimer.current);
			saveTimer.current = setTimeout(() => {
				void persist(instance.getHTML());
			}, 1200);
		},
	});

	useEffect(() => {
		let active = true;
		void authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}`)
			.then(async (res) => {
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				return (await res.json()) as { file: DocMeta; content: string };
			})
			.then((data) => {
				if (!active) return;
				setMeta(data.file);
				setTitle(data.file.name.replace(/\.epdoc$/i, ""));
				editor?.commands.setContent(data.content || "<p></p>", { emitUpdate: false });
				editor?.setEditable(data.file.canWrite);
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
		};
	}, [fileId, editor]);

	async function exportPdf() {
		if (!editor) return;
		const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:system-ui,-apple-system,sans-serif;max-width:740px;margin:24px auto;line-height:1.6}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d1d5db;padding:6px 10px}</style></head><body>${editor.getHTML()}</body></html>`;
		const res = await authFetch("/api/drive/convert", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ html, filename: `${title || "document"}.pdf` }),
		});
		if (!res.ok) return;
		const blob = await res.blob();
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `${title || "document"}.pdf`;
		a.click();
		URL.revokeObjectURL(url);
	}

	async function saveAsTemplate() {
		if (!editor) return;
		const res = await authFetch("/api/workspace/templates", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				kind: "doc",
				name: title || "Document template",
				description: "Saved from Docs editor",
				content: editor.getHTML(),
				isShared: true,
			}),
		});
		if (res.ok) {
			setTemplateSaved(true);
			setTimeout(() => setTemplateSaved(false), 2500);
		}
	}

	const btnClass = (active?: boolean) =>
		`rounded px-2 py-1 text-xs font-medium transition-colors ${active ? "bg-blue-100 text-blue-800" : "text-neutral-700 hover:bg-neutral-200/70"}`;

	return (
		<div className="flex min-h-dvh flex-col bg-[#f9fbfd] text-neutral-900">
			<header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-neutral-200 bg-white px-4">
				<div className="flex min-w-0 items-center gap-2.5">
					<Link href="/docs" title="Back to Docs">
						<img src={WORKSPACE_APP_ICONS.docs} alt="" className="h-8 w-8 shrink-0" />
					</Link>
					<input
						value={title}
						onChange={(e) => setTitle(e.target.value)}
						onBlur={() => editor && void persist(editor.getHTML(), title)}
						disabled={!meta?.canWrite}
						className="min-w-0 rounded px-2 py-1 text-base font-medium text-neutral-800 outline-none hover:bg-neutral-100 focus:bg-white focus:ring-2 focus:ring-blue-500"
					/>
					<span className="shrink-0 text-xs text-neutral-500">
						<TextStateSwap
							activeKey={status}
							states={{ loading: "Loading…", saving: "Saving…", saved: "Saved to Drive", error: "Error" }}
						/>
					</span>
				</div>

				<div className="flex shrink-0 items-center gap-2">
					<button
						type="button"
						onClick={() => void saveAsTemplate()}
						className="whitespace-nowrap rounded-full border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-neutral-100 active:scale-[0.97]"
					>
						<TextStateSwap activeKey={templateSaved ? "saved" : "idle"} states={{ idle: "Save as template", saved: "Saved as template" }} />
					</button>
					<button type="button" onClick={() => void exportPdf()} className="rounded-full border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100">
						Export PDF
					</button>
					{meta?.collaboraUrl && (
						<a
							href={meta.collaboraUrl}
							target="_blank"
							rel="noopener noreferrer"
							className="rounded-full bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
						>
							Open in Collabora
						</a>
					)}
					<Link href="/drive" className="rounded-full border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100">
						Drive
					</Link>
				</div>
			</header>

			{editor && meta?.canWrite && (
				<div className="sticky top-14 z-10 mx-auto mt-3 flex w-full max-w-4xl flex-wrap items-center gap-1 rounded-full border border-neutral-200 bg-[#edf2fa] px-3 py-1.5 shadow-2xs">
					<button type="button" onClick={() => editor.chain().focus().undo().run()} className={btnClass()}>Undo</button>
					<button type="button" onClick={() => editor.chain().focus().redo().run()} className={btnClass()}>Redo</button>
					<span className="mx-1 h-4 w-px bg-neutral-300" />
					<button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} className={btnClass(editor.isActive("heading", { level: 1 }))}>H1</button>
					<button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} className={btnClass(editor.isActive("heading", { level: 2 }))}>H2</button>
					<button type="button" onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} className={btnClass(editor.isActive("heading", { level: 3 }))}>H3</button>
					<span className="mx-1 h-4 w-px bg-neutral-300" />
					<button type="button" onClick={() => editor.chain().focus().toggleBold().run()} className={btnClass(editor.isActive("bold"))}><strong>B</strong></button>
					<button type="button" onClick={() => editor.chain().focus().toggleItalic().run()} className={btnClass(editor.isActive("italic"))}><em>I</em></button>
					<button type="button" onClick={() => editor.chain().focus().toggleUnderline().run()} className={btnClass(editor.isActive("underline"))}><u>U</u></button>
					<button type="button" onClick={() => editor.chain().focus().toggleHighlight().run()} className={btnClass(editor.isActive("highlight"))}>Highlight</button>
					<span className="mx-1 h-4 w-px bg-neutral-300" />
					<button type="button" onClick={() => editor.chain().focus().setTextAlign("left").run()} className={btnClass(editor.isActive({ textAlign: "left" }))}>Left</button>
					<button type="button" onClick={() => editor.chain().focus().setTextAlign("center").run()} className={btnClass(editor.isActive({ textAlign: "center" }))}>Center</button>
					<button type="button" onClick={() => editor.chain().focus().setTextAlign("right").run()} className={btnClass(editor.isActive({ textAlign: "right" }))}>Right</button>
					<span className="mx-1 h-4 w-px bg-neutral-300" />
					<button type="button" onClick={() => editor.chain().focus().toggleBulletList().run()} className={btnClass(editor.isActive("bulletList"))}>Bullets</button>
					<button type="button" onClick={() => editor.chain().focus().toggleOrderedList().run()} className={btnClass(editor.isActive("orderedList"))}>Numbered</button>
					<button type="button" onClick={() => editor.chain().focus().toggleBlockquote().run()} className={btnClass(editor.isActive("blockquote"))}>Quote</button>
					<button type="button" onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} className={btnClass(editor.isActive("table"))}>+ Table</button>
					<button type="button" onClick={() => void persist(editor.getHTML())} className="ml-auto rounded-full bg-white px-3 py-1 text-xs font-medium text-neutral-700 shadow-2xs hover:bg-neutral-50">
						Save
					</button>
				</div>
			)}

			<main className="mx-auto my-6 w-full max-w-[816px] flex-1 px-4">
				{error ? (
					<div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">{error}</div>
				) : (
					<div className="min-h-[1056px] rounded-sm border border-neutral-200 bg-white px-12 py-12 shadow-sm">
						<EditorContent editor={editor} />
					</div>
				)}
			</main>
		</div>
	);
}
