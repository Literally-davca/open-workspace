"use client";

import { Node as TiptapNode, mergeAttributes } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { File, LockKeyhole } from "@/components/icons";
import { useResolvedFiles } from "@/components/workspace/file-mentions";
import { useLanguage } from "@/components/language-provider";

function OwDocumentChipView({ node, editor, getPos }: NodeViewProps) {
	const { t } = useLanguage();
	const fileId = String(node.attrs.fileId ?? "");
	const fallbackName = String(node.attrs.name ?? fileId);
	const href = String(node.attrs.href ?? "");
	const targetLabel = node.attrs.targetLabel ? String(node.attrs.targetLabel) : "";

	const resolvedMap = useResolvedFiles(fileId ? [fileId] : []);
	const entry = resolvedMap.get(fileId);

	const accessible = entry ? entry.accessible : true;
	const liveName = entry?.accessible && entry.name ? entry.name : fallbackName;
	const liveHref =
		entry?.accessible && entry.href
			? node.attrs.targetFragment
				? `${entry.href}#${String(node.attrs.targetFragment)}`
				: entry.href
			: href;

	const convertToTextLink = () => {
		if (!editor.isEditable || typeof getPos !== "function") return;
		const pos = getPos();
		if (typeof pos !== "number") return;
		const text = targetLabel ? `${liveName} · ${targetLabel}` : liveName;
		// File names / target labels are user-controlled: escape them
		// before interpolating into the HTML string TipTap parses,
		// otherwise a crafted document name injects markup into the
		// editor of whoever converts the chip to a text link.
		const escapeHtml = (value: string) =>
			value
				.replace(/&/g, "&amp;")
				.replace(/</g, "&lt;")
				.replace(/>/g, "&gt;")
				.replace(/"/g, "&quot;");
		editor
			.chain()
			.focus()
			.deleteRange({ from: pos, to: pos + node.nodeSize })
			.insertContent(`<a href="${escapeHtml(liveHref)}">${escapeHtml(text)}</a> `)
			.run();
	};

	if (!accessible) {
		return (
			<NodeViewWrapper as="span" className="mx-0.5 inline-flex align-middle">
				<span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-subtle px-2 py-0.5 text-xs text-fg-muted">
					<LockKeyhole className="h-3 w-3" />
					{t("workspace.owLink.noAccess")}
				</span>
			</NodeViewWrapper>
		);
	}

	return (
		<NodeViewWrapper as="span" className="group relative mx-0.5 inline-flex align-middle">
			<a
				href={liveHref}
				target="_blank"
				rel="noreferrer"
				contentEditable={false}
				className="inline-flex items-center gap-1 rounded-full border border-blue-500/30 bg-blue-500/10 px-2.5 py-0.5 text-xs font-medium text-blue-700 no-underline transition hover:bg-blue-500/20 dark:text-blue-300"
			>
				<File className="h-3 w-3 shrink-0" />
				<span className="max-w-[200px] truncate">{liveName}</span>
				{targetLabel && (
					<span className="max-w-[120px] truncate border-l border-blue-500/30 pl-1.5 text-[11px] opacity-80">
						{targetLabel}
					</span>
				)}
			</a>
			{editor.isEditable && (
				<button
					type="button"
					onClick={(e) => {
						e.preventDefault();
						convertToTextLink();
					}}
					title={t("workspace.owLink.toTextLink")} aria-label={t("workspace.owLink.toTextLink")}
					className="ml-0.5 hidden rounded-full border border-line bg-surface px-1.5 py-0.5 text-[10px] text-fg-muted shadow-xs hover:text-fg focus-visible:inline-flex group-hover:inline-flex group-focus-within:inline-flex [@media(hover:none)]:inline-flex"
				>
					Text
				</button>
			)}
		</NodeViewWrapper>
	);
}

export const OwDocumentLinkNode = TiptapNode.create({
	name: "owDocumentLink",
	group: "inline",
	inline: true,
	atom: true,

	addAttributes() {
		return {
			fileId: { default: "" },
			name: { default: "" },
			href: { default: "" },
			targetFragment: { default: null },
			targetLabel: { default: null },
		};
	},

	parseHTML() {
		return [
			{
				tag: "a[data-ow-doc-link]",
				getAttrs: (el) => {
					const element = el as HTMLElement;
					return {
						fileId: element.getAttribute("data-ow-doc-link") || "",
						name: element.getAttribute("data-ow-doc-name") || element.textContent || "",
						href: element.getAttribute("href") || "",
						targetFragment: element.getAttribute("data-ow-target-fragment") || null,
						targetLabel: element.getAttribute("data-ow-target-label") || null,
					};
				},
			},
		];
	},

	renderHTML({ HTMLAttributes }) {
		const name = String(HTMLAttributes.name || HTMLAttributes.fileId || "Document");
		const targetLabel = HTMLAttributes.targetLabel ? ` · ${String(HTMLAttributes.targetLabel)}` : "";
		return [
			"a",
			mergeAttributes(
				{
					href: HTMLAttributes.href || "#",
					"data-ow-doc-link": HTMLAttributes.fileId || "",
					"data-ow-doc-name": name,
					...(HTMLAttributes.targetFragment ? { "data-ow-target-fragment": HTMLAttributes.targetFragment } : {}),
					...(HTMLAttributes.targetLabel ? { "data-ow-target-label": HTMLAttributes.targetLabel } : {}),
					class: "ow-doc-chip",
				},
			),
			`${name}${targetLabel}`,
		];
	},

	addNodeView() {
		return ReactNodeViewRenderer(OwDocumentChipView);
	},
});
