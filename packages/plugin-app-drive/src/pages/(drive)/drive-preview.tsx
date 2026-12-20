"use client";

import { useEffect, useMemo, useState } from "react";
import type { MouseEvent } from "react";
import { Download, FileArchive, Folder, Search } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { formatDriveSize } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { canPreview, formatDriveDateTime } from "./drive-utils";
import { buildSandboxedHtmlDocument, HTML_PREVIEW_MAX_BYTES, isHtmlPreviewFile } from "./drive-html-preview";

/** i18n fallback for wave-1 keys not yet in the catalogs: t() returns the key itself when missing. */
function tf(t: (key: never, vars?: Record<string, string | number>) => string, key: string, fallback: string, vars?: Record<string, string | number>): string {
	const value = t(key as never, vars);
	return value === key ? fallback.replace(/\{(\w+)\}/g, (whole, name: string) => String(vars?.[name] ?? whole)) : value;
}

type ArchiveEntry = {
	index: number;
	name: string;
	size: number;
	compressedSize: number | null;
	modifiedAt: string | null;
	isDirectory: boolean;
	encrypted: boolean;
	downloadable: boolean;
};

type ArchiveListing = {
	format: string;
	entries: ArchiveEntry[];
	truncated: boolean;
	totalEntries: number;
	totalSize: number;
};

const ARCHIVE_NAME = /\.(zip|tar|tgz|tar\.gz|gz|7z|rar)$/i;
const ARCHIVE_TYPE = /zip|x-tar|gzip|x-7z-compressed|x-rar/;

function isArchive(name: string, contentType: string): boolean {
	return ARCHIVE_NAME.test(name) || ARCHIVE_TYPE.test(contentType);
}

/** The Drive item id behind a content URL; null for email attachments and public links, which have no archive endpoint. */
function driveItemId(src: string): string | null {
	const match = /^\/api\/drive\/items\/([^/?]+)\/content/.exec(src);
	return match ? decodeURIComponent(match[1]) : null;
}

/**
 * Archive contents inside the (dark) preview dialog: entry table with search and a
 * per-entry download. Colours are the dialog's own fixed dark palette, like the
 * no-preview state below — no dark: variants, the preview surface does not invert.
 */
function ArchivePreview({ itemId, downloadHref, onDownload }: { itemId: string; downloadHref: string; onDownload?: (event: MouseEvent) => void }) {
	const { t, locale } = useLanguage();
	const [listing, setListing] = useState<ArchiveListing | null>(null);
	const [errorCode, setErrorCode] = useState<string | null>(null);
	const [query, setQuery] = useState("");

	useEffect(() => {
		let cancelled = false;
		setListing(null);
		setErrorCode(null);
		authFetch(`/api/drive/items/${encodeURIComponent(itemId)}/archive`, { redirectOnUnauthorized: false })
			.then(async (response) => {
				const data = await response.json().catch(() => null) as (ArchiveListing & { error?: string }) | null;
				if (cancelled) return;
				if (!response.ok || !data || data.error) setErrorCode(data?.error ?? "generic");
				else setListing(data);
			})
			.catch(() => { if (!cancelled) setErrorCode("generic"); });
		return () => { cancelled = true; };
	}, [itemId]);

	const shown = useMemo(() => {
		if (!listing) return [];
		const needle = query.trim().toLowerCase();
		return needle ? listing.entries.filter((entry) => entry.name.toLowerCase().includes(needle)) : listing.entries;
	}, [listing, query]);

	if (errorCode) {
		const message = errorCode === "unsupported_7z" || errorCode === "unsupported_rar"
			? t("drive.archive.error.unsupported", { format: errorCode === "unsupported_7z" ? "7z" : "RAR" })
			: errorCode === "too_large" ? t("drive.archive.error.tooLarge")
			: errorCode === "corrupt" ? t("drive.archive.error.corrupt")
			: errorCode === "quarantined" ? t("drive.archive.error.quarantined")
			: t("drive.archive.error.generic");
		return (
			<div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center text-sm text-[#e8eaed]">
				<FileArchive size={40} className="text-[#9aa0a6]" />
				<p className="max-w-md">{message}</p>
				<a href={downloadHref} onClick={onDownload} className="inline-flex items-center gap-2 rounded-full bg-[#e8eaed] px-4 py-2 font-medium text-[#202124]"><Download size={16} />{t("drive.download")}</a>
			</div>
		);
	}
	if (!listing) {
		return <div className="flex h-full items-center justify-center text-sm text-[#e8eaed]">{t("drive.archive.loading")}</div>;
	}
	return (
		<div className="mx-auto flex h-full w-full max-w-3xl flex-col overflow-hidden rounded-lg bg-[#202124] text-[#e8eaed]">
			<div className="flex flex-wrap items-center gap-3 border-b border-[rgb(255_255_255/0.12)] px-4 py-3">
				<span className="flex items-center gap-2 text-sm font-medium"><FileArchive size={18} className="text-[#fdd663]" />{t("drive.archive.contents")}</span>
				<span className="text-xs text-[#9aa0a6]">
					{t("drive.archive.summary", { shown: shown.length, total: listing.totalEntries, size: formatDriveSize(listing.totalSize) })}
				</span>
				<label className="ml-auto flex min-w-44 flex-1 items-center gap-2 rounded-full bg-[rgb(255_255_255/0.1)] px-3 py-1.5 sm:max-w-64">
					<Search size={15} className="shrink-0 text-[#9aa0a6]" />
					<input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t("drive.archive.search")}
						aria-label={t("drive.archive.search")}
						className="w-full min-w-0 bg-transparent text-sm text-[#e8eaed] outline-none placeholder:text-[#9aa0a6]"
					/>
				</label>
			</div>
			<div className="min-h-0 flex-1 overflow-auto">
				<table className="w-full text-left text-sm">
					<thead className="sticky top-0 bg-[#202124] text-xs text-[#9aa0a6]">
						<tr>
							<th scope="col" className="px-4 py-2 font-medium">{t("drive.name")}</th>
							<th scope="col" className="hidden px-4 py-2 font-medium sm:table-cell">{t("drive.modified")}</th>
							<th scope="col" className="px-4 py-2 text-right font-medium">{t("drive.fileSize")}</th>
							<th scope="col" className="w-12 px-2 py-2"><span className="sr-only">{t("drive.download")}</span></th>
						</tr>
					</thead>
					<tbody>
						{shown.map((entry) => (
							<tr key={entry.index} className="border-t border-[rgb(255_255_255/0.06)] hover:bg-[rgb(255_255_255/0.05)]">
								<td className="max-w-0 px-4 py-2">
									<span className="flex items-center gap-2">
										{entry.isDirectory
											? <Folder size={16} className="shrink-0 text-[#fdd663]" />
											: <FileArchive size={16} className="shrink-0 text-[#9aa0a6]" />}
										<span className="truncate" title={entry.name}>{entry.name}</span>
										{entry.encrypted && <span className="shrink-0 rounded-full bg-[rgb(255_255_255/0.12)] px-2 py-0.5 text-[11px] text-[#bdc1c6]">{t("drive.archive.encrypted")}</span>}
									</span>
								</td>
								<td className="hidden whitespace-nowrap px-4 py-2 text-[#bdc1c6] sm:table-cell">
									{entry.modifiedAt ? formatDriveDateTime(locale, entry.modifiedAt) : "—"}
								</td>
								<td className="whitespace-nowrap px-4 py-2 text-right text-[#bdc1c6]">
									{entry.isDirectory ? "—" : formatDriveSize(entry.size)}
								</td>
								<td className="px-2 py-2 text-right">
									{entry.downloadable && (
										<a
											href={`/api/drive/items/${encodeURIComponent(itemId)}/archive?entry=${entry.index}`}
											aria-label={t("drive.archive.downloadEntry", { name: entry.name })}
											title={t("drive.download")}
											className="inline-flex rounded-full p-1.5 hover:bg-[rgb(255_255_255/0.15)]"
										>
											<Download size={16} />
										</a>
									)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
				{shown.length === 0 && (
					<p className="px-4 py-8 text-center text-sm text-[#9aa0a6]">
						{listing.entries.length === 0 ? t("drive.archive.empty") : t("drive.archive.noMatches")}
					</p>
				)}
			</div>
			{listing.truncated && (
				<p className="border-t border-[rgb(255_255_255/0.12)] px-4 py-2 text-xs text-[#9aa0a6]">
					{t("drive.archive.truncated", { count: listing.entries.length })}
				</p>
			)}
		</div>
	);
}

/**
 * HTML preview in a fully sandboxed iframe: the bytes are fetched (the
 * content route keeps serving HTML as an opaque download), wrapped with a
 * deny-by-default CSP and rendered via srcDoc with sandbox="" — no
 * scripts, forms, popups or same-origin access, and no external
 * subresources. A banner says so, because a static render of a scripted
 * page can look broken without explanation.
 */
function HtmlPreview({ src, name, downloadHref, onDownload }: { src: string; name: string; downloadHref?: string; onDownload?: (event: MouseEvent) => void }) {
	const { t } = useLanguage();
	const [documentHtml, setDocumentHtml] = useState<string | null>(null);
	const [failed, setFailed] = useState<"tooLarge" | "generic" | null>(null);

	useEffect(() => {
		let cancelled = false;
		setDocumentHtml(null);
		setFailed(null);
		authFetch(src, { redirectOnUnauthorized: false })
			.then(async (response) => {
				if (!response.ok) throw new Error("generic");
				const declared = Number(response.headers.get("content-length") ?? 0);
				if (declared > HTML_PREVIEW_MAX_BYTES) throw new Error("tooLarge");
				const buffer = await response.arrayBuffer();
				if (buffer.byteLength > HTML_PREVIEW_MAX_BYTES) throw new Error("tooLarge");
				if (cancelled) return;
				setDocumentHtml(buildSandboxedHtmlDocument(new TextDecoder("utf-8", { fatal: false }).decode(buffer)));
			})
			.catch((error: unknown) => {
				if (!cancelled) setFailed(error instanceof Error && error.message === "tooLarge" ? "tooLarge" : "generic");
			});
		return () => { cancelled = true; };
	}, [src]);

	if (failed) {
		return (
			<div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center text-sm text-[#e8eaed]">
				<p className="max-w-md">{failed === "tooLarge"
					? tf(t, "drive.htmlPreview.tooLarge", "This HTML file is too large for a safe preview. Download it to open it locally.")
					: t("drive.noPreview")}</p>
				{downloadHref && <a href={downloadHref} onClick={onDownload} className="inline-flex items-center gap-2 rounded-full bg-[#e8eaed] px-4 py-2 font-medium text-[#202124]"><Download size={16} />{t("drive.download")}</a>}
			</div>
		);
	}
	if (documentHtml === null) {
		return <div className="flex h-full items-center justify-center text-sm text-[#e8eaed]">{tf(t, "drive.htmlPreview.loading", "Loading preview…")}</div>;
	}
	return (
		<div className="flex h-full flex-col gap-2">
			<p role="note" className="rounded-lg bg-[rgb(255_255_255/0.08)] px-3 py-1.5 text-xs text-[#bdc1c6]">
				{tf(t, "drive.htmlPreview.sandboxNote", "Safe preview: scripts and external content are blocked, so interactive parts of this page will not run.")}
			</p>
			<iframe
				title={name}
				srcDoc={documentHtml}
				sandbox=""
				referrerPolicy="no-referrer"
				className="min-h-0 w-full flex-1 rounded-lg"
				style={{ background: "#fff", colorScheme: "light" }}
			/>
		</div>
	);
}

export function DrivePreviewBody({ src, downloadHref, onDownload, contentType, name }: { src: string; downloadHref?: string; onDownload?: (event: MouseEvent) => void; contentType: string; name: string }) {
	const { t } = useLanguage();
	const itemId = isArchive(name, contentType) ? driveItemId(src) : null;
	if (itemId && downloadHref) return <ArchivePreview itemId={itemId} downloadHref={downloadHref} onDownload={onDownload} />;
	if (isHtmlPreviewFile(name, contentType)) return <HtmlPreview src={src} name={name} downloadHref={downloadHref} onDownload={onDownload} />;
	if (!canPreview(contentType, name)) {
		return (
			<div className="flex h-full flex-col items-center justify-center gap-4 text-sm text-[#e8eaed]">
				<p>{t("drive.noPreview")}</p>
				{downloadHref && <a href={downloadHref} onClick={onDownload} className="inline-flex items-center gap-2 rounded-full bg-[#e8eaed] px-4 py-2 font-medium text-[#202124]"><Download size={16} />{t("drive.download")}</a>}
			</div>
		);
	}
	if (contentType.startsWith("image/")) return <img src={src} alt={name} className="mx-auto max-h-full max-w-full object-contain" />;
	if (contentType.startsWith("video/")) return <video src={src} controls className="mx-auto max-h-full max-w-full" />;
	if (contentType.startsWith("audio/")) return <div className="flex h-full items-center justify-center"><audio src={src} controls /></div>;
	return <iframe src={src} title={name} className="h-full w-full rounded-lg" style={{ background: "#fff", colorScheme: "light" }} />;
}
