import { File as FileIcon, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo, Folder, Presentation } from "@mailflare/plugin-sdk/host/components/icons";
import type { DriveItemDto } from "@mailflare/plugin-sdk/host/lib/drive/types";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { createElement } from "react";
import {
	classifyDriveFile,
	createDocxFromHtml,
	createXlsxFromWorkbookJson,
	NATIVE_EXPORT_EXTENSION,
	NATIVE_EXPORT_MIME,
	nativeWorkspaceKind,
	openFormatFor,
	workspaceDisplayName,
	workspaceFileUrl,
} from "@mailflare/plugin-sdk/host/lib/workspace/files";
import type { NativeWorkspaceKind, WorkspaceFileKind } from "@mailflare/plugin-sdk/host/lib/workspace/files";

const extensionOf = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
const SPREADSHEET = /spreadsheet|ms-excel|csv/;
const PRESENTATION = /presentation|ms-powerpoint/;
const ARCHIVE = /zip|compressed|x-tar|gzip|rar|7z/;
const CODE_EXTENSIONS = new Set(["js", "ts", "tsx", "jsx", "json", "html", "css", "py", "rb", "go", "rs", "java", "c", "cpp", "h", "sh", "sql", "yml", "yaml", "xml"]);

// One colour per kind of file. Palette classes, not hex, so the dark theme remaps them.
export function driveIconFor(item: Pick<DriveItemDto, "kind" | "contentType" | "name">) {
	if (item.kind === "folder") return { Icon: Folder, className: "text-amber-500", src: null as string | null };
	// Native Open Workspace files (.open*, legacy .epdoc/.epsheet included)
	// get their format's own icon instead of a generic file icon.
	const format = openFormatFor(item.name, item.contentType);
	if (format) return { Icon: FileText, className: "text-blue-600", src: format.icon };
	const native = nativeWorkspaceKind(item.name, item.contentType);
	if (native === "doc") return { Icon: FileText, className: "text-blue-600", src: "/icons/formats/opendocs.svg" };
	if (native === "sheet") return { Icon: FileSpreadsheet, className: "text-green-600", src: "/icons/formats/opensheets.svg" };
	if (native === "slide") return { Icon: Presentation, className: "text-orange-600", src: "/icons/formats/openslides.svg" };
	const type = item.contentType;
	const extension = extensionOf(item.name);
	if (type.startsWith("image/")) return { Icon: FileImage, className: "text-rose-500", src: null as string | null };
	if (type.startsWith("video/")) return { Icon: FileVideo, className: "text-purple-500", src: null as string | null };
	if (type.startsWith("audio/")) return { Icon: FileAudio, className: "text-orange-500", src: null as string | null };
	if (type === "application/pdf" || extension === "pdf") return { Icon: FileText, className: "text-red-600", src: null as string | null };
	if (SPREADSHEET.test(type) || ["xls", "xlsx", "ods", "csv", "numbers"].includes(extension)) return { Icon: FileSpreadsheet, className: "text-green-600", src: null as string | null };
	if (PRESENTATION.test(type) || ["ppt", "pptx", "odp", "key", "openslides"].includes(extension)) return { Icon: Presentation, className: "text-orange-600", src: null as string | null };
	if (ARCHIVE.test(type) || ["zip", "rar", "7z", "tar", "gz"].includes(extension)) return { Icon: FileArchive, className: "text-yellow-700", src: null as string | null };
	if (CODE_EXTENSIONS.has(extension) || type === "application/json" || type.includes("javascript") || type.includes("xml")) return { Icon: FileCode, className: "text-teal-500", src: null as string | null };
	if (type.startsWith("text/") || type.includes("word") || type.includes("opendocument.text") || ["doc", "docx", "odt", "rtf", "txt", "md", "pages"].includes(extension)) return { Icon: FileText, className: "text-blue-500", src: null as string | null };
	return { Icon: FileIcon, className: "text-neutral-500", src: null as string | null };
}

/**
 * The one way a Drive item's type icon is rendered: `.open*` formats use
 * their SVG file icon, everything else the generic glyph from driveIconFor.
 */
export function DriveFileIcon({ item, size = 16, className }: { item: Pick<DriveItemDto, "kind" | "contentType" | "name">; size?: number; className?: string }) {
	const { Icon, className: iconClass, src } = driveIconFor(item);
	if (src) {
		return createElement("img", { src, alt: "", "aria-hidden": true, width: size, height: size, className: `shrink-0 ${className ?? ""}`.trim() });
	}
	return createElement(Icon, { size, className: `shrink-0 ${iconClass} ${className ?? ""}`.trim(), fill: "currentColor", stroke: "transparent" });
}

export type DriveSortKey = "name" | "owner" | "updatedAt" | "size";

export function sortDriveItems<T extends Pick<DriveItemDto, "kind" | "name" | "updatedAt"> & { ownerName?: string; role?: string; size?: number }>(items: T[], key: DriveSortKey, ascending: boolean): T[] {
	const direction = ascending ? 1 : -1;
	const text = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
	return [...items].sort((a, b) => {
		if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
		let compared: number;
		if (key === "updatedAt") compared = a.updatedAt.localeCompare(b.updatedAt);
		else if (key === "size") compared = (a.size ?? 0) - (b.size ?? 0);
		else if (key === "owner") compared = text(a.role === "owner" ? "" : a.ownerName ?? "", b.role === "owner" ? "" : b.ownerName ?? "");
		else compared = 0;
		return (compared || text(a.name, b.name)) * direction;
	});
}

/** URL of a file's bytes: a Drive file, or an email attachment when the item comes from mail. */
export function driveFileUrl(item: Pick<DriveItemDto, "id" | "source">, download = false): string {
	return item.source ? `/api/drive/attachments/${encodeURIComponent(item.id)}/content${download ? "?download=1" : ""}` : contentUrl(item.id, download);
}

export function emailUrl(source: NonNullable<DriveItemDto["source"]>): string {
	return `/${source.direction === "outbound" ? "sent" : "inbox"}/${encodeURIComponent(source.messageId)}`;
}

export function contentUrl(id: string, download = false): string {
	return `/api/drive/items/${encodeURIComponent(id)}/content${download ? "?download=1" : ""}`;
}

export function publicContentUrl(token: string, itemId: string, download = false): string {
	return `/api/drive/public/${encodeURIComponent(token)}?item=${encodeURIComponent(itemId)}&${download ? "download=1" : "content=1"}`;
}

/** The app id whose module must be enabled for each editor, as /api/apps reports it. */
const EDITOR_APP_ID: Record<WorkspaceFileKind, string> = {
	doc: "app-docs",
	sheet: "app-sheets",
	slide: "app-slides",
};

export type DriveEditorTarget = { kind: WorkspaceFileKind | "mind"; appId: string; url: string };

/**
 * Where a Drive file opens in a Workspace editor, or null when it should stay a preview:
 * folders, trashed items and email attachments (their id is not a Drive item the editor
 * API can load) never go to an editor. View-only shares do: the editors load canWrite
 * from the file API and stay read-only, and the API refuses writes without edit access.
 */
export function driveEditorTarget(item: Pick<DriveItemDto, "id" | "kind" | "name" | "contentType" | "trashedAt" | "source">): DriveEditorTarget | null {
	if (item.kind !== "file" || item.trashedAt || item.source) return null;
	// OpenMind maps are Drive files too, but not a WorkspaceFileKind (the
	// files API only serves doc/sheet/slide); route them to their own editor.
	if (openFormatFor(item.name, item.contentType)?.kind === "mind") {
		return { kind: "mind", appId: "app-mind", url: `/mind/${item.id}` };
	}
	const kind = classifyDriveFile(item.name, item.contentType);
	if (!kind) return null;
	return { kind, appId: EDITOR_APP_ID[kind], url: workspaceFileUrl(kind, item.id) };
}

export function canPreview(contentType: string, name = ""): boolean {
	// HTML previews render only through the sandboxed srcDoc path in
	// drive-preview.tsx (sandbox="" + deny-by-default CSP), never as a
	// same-origin iframe src.
	return contentType.startsWith("image/") && contentType !== "image/svg+xml" || contentType.startsWith("video/") || contentType.startsWith("audio/") || contentType === "application/pdf" || contentType === "text/plain" || contentType === "text/csv" || contentType === "application/json" || contentType === "text/html" || contentType === "application/xhtml+xml" || /\.html?$/i.test(name);
}

/** "před 2 hodinami" / "2 hours ago" for the last week, then a plain locale date. */
export function formatDriveDate(locale: string, iso: string): string {
	const date = new Date(iso);
	const diffMs = date.getTime() - Date.now();
	const abs = Math.abs(diffMs);
	const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	if (abs < 60_000) return relative.format(0, "second");
	if (abs < 3_600_000) return relative.format(Math.round(diffMs / 60_000), "minute");
	if (abs < 86_400_000) return relative.format(Math.round(diffMs / 3_600_000), "hour");
	if (abs < 7 * 86_400_000) return relative.format(Math.round(diffMs / 86_400_000), "day");
	return new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }).format(date);
}

export function formatDriveDateTime(locale: string, iso: string): string {
	return new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

/** Native Open Workspace kind of a Drive item, or null for folders, attachments and foreign files. */
export function driveNativeKind(item: Pick<DriveItemDto, "kind" | "name" | "contentType" | "source">): NativeWorkspaceKind | null {
	if (item.kind !== "file" || item.source) return null;
	return nativeWorkspaceKind(item.name, item.contentType);
}

/**
 * Name shown in listings: native `.open*` (and legacy) extensions are hidden
 * (the stored name keeps them). `workspaceDisplayName` self-gates on the
 * file-backed formats; gating here on `driveNativeKind` (doc/sheet/slide
 * only) left `.openmind` visible in listings.
 */
export function driveDisplayName(item: Pick<DriveItemDto, "kind" | "name" | "contentType" | "source">): string {
	if (item.kind !== "file" || item.source) return item.name;
	return workspaceDisplayName(item.name, item.contentType);
}

/**
 * i18n key of the human-readable type label shown next to the name, or null
 * when the extension already says it. A legacy .pptx deck is labelled plainly
 * "Presentation" until opening it migrates it to .openslides.
 */
export function driveTypeLabelKey(item: Pick<DriveItemDto, "kind" | "name" | "contentType" | "source">): "drive.typeDocument" | "drive.typeSpreadsheet" | "drive.typePresentation" | "drive.typeOpenPresentation" | null {
	const native = driveNativeKind(item);
	if (native === "doc") return "drive.typeDocument";
	if (native === "sheet") return "drive.typeSpreadsheet";
	if (native === "slide") return "drive.typeOpenPresentation";
	if (item.kind === "file" && !item.source && classifyDriveFile(item.name, item.contentType) === "slide") return "drive.typePresentation";
	return null;
}

/** Office extension a native file exports to ("docx"/"xlsx"/"pptx"), or null when no export applies. */
export function driveExportExtension(item: Pick<DriveItemDto, "kind" | "name" | "contentType" | "source">): string | null {
	const native = driveNativeKind(item);
	return native ? NATIVE_EXPORT_EXTENSION[native] : null;
}

/**
 * Downloads a native file converted to its Office format (.docx/.xlsx/.pptx)
 * so it opens outside Open Workspace. Conversion runs in the browser from
 * the file's own content (a deck already is a PPTX zip, so it passes through
 * byte for byte); the original stays untouched. Throws on failure so the
 * caller can toast.
 */
export async function downloadDriveExport(item: Pick<DriveItemDto, "id" | "kind" | "name" | "contentType" | "source">): Promise<void> {
	const native = driveNativeKind(item);
	if (!native) throw new Error("Not a native Open Workspace file");
	const response = await authFetch(contentUrl(item.id));
	if (!response.ok) throw new Error(`Export download failed (${response.status})`);
	const extension = NATIVE_EXPORT_EXTENSION[native];
	const mime = NATIVE_EXPORT_MIME[native];
	const blob =
		native === "slide"
			? new Blob([await response.arrayBuffer()], { type: mime })
			: (() => {
					return response.text().then((text) => {
						const bytes = native === "doc" ? createDocxFromHtml(text) : createXlsxFromWorkbookJson(text);
						return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: mime });
					});
				})();
	const url = URL.createObjectURL(await blob);
	try {
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = `${driveDisplayName(item)}.${extension}`;
		document.body.appendChild(anchor);
		anchor.click();
		anchor.remove();
	} finally {
		window.setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
}
