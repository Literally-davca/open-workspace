"use client";

import { use, useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Download, LockKeyhole, Pencil, Upload } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Input } from "@mailflare/plugin-sdk/host/components/ui/input";
import { formatDriveSize } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { DrivePreviewBody } from "../../(drive)/drive-preview";
import { DriveFileIcon, publicContentUrl, sortDriveItems } from "../../(drive)/drive-utils";
import type { PublicDriveItem, PublicDriveListing } from "./types";

export default function PublicDrivePage({ params }: { params: Promise<{ token: string }> }) {
	const { token } = use(params);
	const { t } = useLanguage();
	const [itemId, setItemId] = useState<string | null>(null);
	const [data, setData] = useState<PublicDriveListing | null>(null);
	const [missing, setMissing] = useState(false);
	const [passwordNeeded, setPasswordNeeded] = useState(false);
	const [passwordWrong, setPasswordWrong] = useState(false);
	const [password, setPassword] = useState("");
	const [busy, setBusy] = useState(false);
	const [reload, setReload] = useState(0);
	const fileInput = useRef<HTMLInputElement>(null);

	const load = useCallback(async () => {
		const search = itemId ? `?item=${encodeURIComponent(itemId)}` : "";
		const response = await fetch(`/api/drive/public/${encodeURIComponent(token)}${search}`);
		if (response.status === 401) {
			const body = await response.json().catch(() => ({})) as { passwordRequired?: boolean; passwordWrong?: boolean };
			if (body.passwordRequired) { setPasswordNeeded(true); setPasswordWrong(!!body.passwordWrong); return; }
		}
		if (!response.ok) throw new Error();
		setData(await response.json() as PublicDriveListing);
		setMissing(false);
		setPasswordNeeded(false);
	}, [token, itemId]);

	useEffect(() => {
		let active = true;
		void load().catch(() => { if (active) setMissing(true); });
		return () => { active = false; };
	}, [load, reload]);

	// A link straight to a native file opens its editor (editable for an
	// edit link, read-only otherwise) instead of landing on a preview whose
	// only action was downloading it. Files reached by browsing a shared
	// folder keep the preview page with an editor button, so Back returns
	// to the folder listing rather than into this redirect again.
	const editorUrl = !itemId ? data?.editor?.url : undefined;
	useEffect(() => {
		if (editorUrl) window.location.replace(editorUrl);
	}, [editorUrl]);

	async function unlock(event: React.FormEvent) {
		event.preventDefault();
		setBusy(true);
		try {
			const response = await fetch(`/api/drive/public/${encodeURIComponent(token)}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ password }),
			});
			if (!response.ok) {
				const body = await response.json().catch(() => ({})) as { passwordWrong?: boolean };
				setPasswordWrong(!!body.passwordWrong || response.status === 401);
				if (response.status === 429) setPasswordWrong(false);
				return;
			}
			setPassword("");
			setPasswordWrong(false);
			setReload((value) => value + 1);
		} finally { setBusy(false); }
	}

	/** Edit links: upload into the shared folder, or replace the shared file. */
	async function upload(file: File) {
		if (!data) return;
		setBusy(true);
		try {
			const search = new URLSearchParams();
			if (itemId) search.set("item", itemId);
			if (data.item.kind === "folder") search.set("name", file.name);
			const response = await fetch(`/api/drive/public/${encodeURIComponent(token)}?${search}`, {
				method: "PUT",
				headers: { "Content-Type": file.type || "application/octet-stream" },
				body: file,
			});
			if (!response.ok) { setMissing(false); return; }
			setReload((value) => value + 1);
		} finally { setBusy(false); }
	}

	if (passwordNeeded) {
		return (
			<main className="safe-area flex min-h-dvh items-center justify-center bg-[#f6f8fc] p-4">
				<form onSubmit={unlock} className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-sm transition-opacity duration-150">
					<LockKeyhole size={28} className="mb-3 text-neutral-500" />
					<h1 className="text-lg font-medium text-neutral-900">{t("drive.linkPasswordTitle")}</h1>
					<p className="mb-4 mt-1 text-sm text-neutral-500">{t("drive.linkPasswordHint")}</p>
					<Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={t("drive.linkPassword")} autoComplete="current-password" autoFocus aria-label={t("drive.linkPassword")} />
					{passwordWrong && <p className="mt-2 text-sm text-red-600">{t("drive.linkPasswordWrong")}</p>}
					<Button type="submit" disabled={busy || !password} className="mt-4 w-full">{t("drive.linkUnlock")}</Button>
				</form>
			</main>
		);
	}
	if (missing) return <main className="safe-area flex min-h-dvh items-center justify-center bg-[#f6f8fc] text-center text-neutral-600"><p className="p-6">{t("drive.publicNotFound")}</p></main>;
	if (!data) return <main className="safe-area min-h-dvh bg-[#f6f8fc]" aria-busy="true" />;
	const { item, items, path } = data;
	const isFile = item.kind === "file";
	const canDownload = data.canDownload !== false;
	const canEdit = !!data.canEdit;
	if (editorUrl) return <main className="safe-area min-h-dvh bg-[#f6f8fc]" aria-busy="true" />;

	return (
		<main className="mx-auto flex min-h-dvh max-w-5xl flex-col bg-[#f6f8fc] p-4 md:p-8 pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] md:pt-[max(2rem,env(safe-area-inset-top))] md:pr-[max(2rem,env(safe-area-inset-right))] md:pb-[max(2rem,env(safe-area-inset-bottom))] md:pl-[max(2rem,env(safe-area-inset-left))]">
			<nav className="mb-4 flex flex-wrap items-center gap-1 text-lg text-neutral-800">
				{path.map((crumb, index) => (
					<span key={crumb.id} className="flex items-center gap-1">
						{index > 0 && <ChevronRight size={18} className="text-neutral-500" />}
						{index === path.length - 1 ? <h1 className="px-2 py-1">{crumb.name}</h1> : <button type="button" onClick={() => setItemId(crumb.id)} className="rounded-full px-2 py-1 hover:bg-neutral-200/60">{crumb.name}</button>}
					</span>
				))}
				<span className="ml-auto flex items-center gap-2">
					{isFile && data.editor && (
						<a href={data.editor.url} className="inline-flex items-center gap-2 rounded-full bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
							<Pencil size={16} />{data.editor.canEdit ? t("drive.linkEditInEditor") : t("drive.linkOpenInEditor")}
						</a>
					)}
					{canEdit && (
						<>
							<input ref={fileInput} type="file" hidden onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = ""; }} />
							<button type="button" disabled={busy} onClick={() => fileInput.current?.click()} className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-neutral-700 shadow-sm transition-shadow duration-150 hover:shadow">
								<Upload size={16} />{isFile ? t("drive.linkReplace") : t("drive.linkUpload")}
							</button>
						</>
					)}
					{isFile && canDownload && <a href={publicContentUrl(token, item.id, true)} className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium ${data.editor ? "bg-white text-neutral-700 shadow-sm transition-shadow duration-150 hover:shadow" : "bg-blue-600 text-white hover:bg-blue-700"}`}><Download size={16} />{t("drive.download")}</a>}
				</span>
			</nav>
			{isFile ? (
				<div className="min-h-[70vh] flex-1 rounded-2xl bg-[#202124] p-3"><DrivePreviewBody src={publicContentUrl(token, item.id)} downloadHref={canDownload ? publicContentUrl(token, item.id, true) : undefined} contentType={item.contentType} name={item.name} /></div>
			) : (
				<div className="rounded-2xl bg-white p-2">
					{items.length === 0 ? <p className="p-10 text-center text-sm text-neutral-500">{t("drive.empty")}</p> : sortDriveItems(items, "name", true).map((entry) => <PublicRow key={entry.id} entry={entry} token={token} canDownload={canDownload} onOpen={setItemId} />)}
				</div>
			)}
		</main>
	);
}

function PublicRow({ entry, token, canDownload, onOpen }: { entry: PublicDriveItem; token: string; canDownload: boolean; onOpen: (id: string) => void }) {
	return (
		<div className="flex items-center gap-4 rounded-lg px-3 text-sm hover:bg-neutral-50">
			<button type="button" onClick={() => onOpen(entry.id)} className="flex min-w-0 flex-1 items-center gap-4 py-3 text-left">
				<DriveFileIcon item={entry} size={16} />
				<span className="truncate text-neutral-900">{entry.name}</span>
			</button>
			{entry.kind === "file" && <span className="hidden shrink-0 text-neutral-500 sm:block">{formatDriveSize(entry.size)}</span>}
			{entry.kind === "file" && canDownload && <a href={publicContentUrl(token, entry.id, true)} aria-label={entry.name} className="shrink-0 rounded-full p-2 text-neutral-600 hover:bg-neutral-200"><Download size={16} /></a>}
		</div>
	);
}
