"use client";

/*
 * External storage in Drive: connected S3/WebDAV storages shown as folders,
 * with browsing, download, upload, new folder and delete. Admins also get
 * the policy switches (feature off by default) and the full-text index
 * controls. SFTP/SMB mounts can be saved but report clearly that this
 * build has no client library for them yet.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ChevronRight, Download, Folder, FolderPlus, Plus, RefreshCw, Server, Trash2, UploadCloud } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { formatDriveSize } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { externalStorageText, type ExternalStorageStringKey } from "@mailflare/plugin-sdk/host/lib/external-storage/i18n";
import { driveSearchText, type DriveSearchStringKey } from "@mailflare/plugin-sdk/host/lib/drive-search/i18n";

type Mount = {
	id: string; name: string; kind: string; visibility: string; readOnly: boolean; enabled: boolean;
	mine: boolean; implemented: boolean; hasCredentials: boolean; lastError: string | null;
	config: Record<string, unknown>;
};
type Entry = { name: string; path: string; kind: "file" | "folder"; size: number; modifiedAt: string | null };
type Overview = {
	settings: { enabled: boolean; allowUserMounts: boolean; maxUploadBytes: number };
	canCreate: boolean; isAdmin: boolean; encryptionReady: boolean; mounts: Mount[];
};

const inputClass = "h-9 w-full rounded-lg border border-neutral-300 px-3 text-sm outline-none focus:border-blue-500";
const labelClass = "block text-xs font-medium text-neutral-600";

export function DriveExternalView() {
	const { locale } = useLanguage();
	const t = useCallback((key: ExternalStorageStringKey, vars?: Record<string, string | number>) => externalStorageText(locale, key, vars), [locale]);
	const ts = useCallback((key: DriveSearchStringKey, vars?: Record<string, string | number>) => driveSearchText(locale, key, vars), [locale]);
	const [overview, setOverview] = useState<Overview | null>(null);
	const [openMount, setOpenMount] = useState<Mount | null>(null);
	const [path, setPath] = useState("");
	const [entries, setEntries] = useState<Entry[]>([]);
	const [loading, setLoading] = useState(false);
	const [editing, setEditing] = useState<Mount | "new" | null>(null);
	const [form, setForm] = useState<Record<string, string>>({});
	const [flags, setFlags] = useState<Record<string, boolean>>({});
	const [adminSettings, setAdminSettings] = useState<Record<string, unknown> | null>(null);
	const [searchStatus, setSearchStatus] = useState<Record<string, unknown> | null>(null);
	const fileInput = useRef<HTMLInputElement | null>(null);

	const loadOverview = useCallback(async () => {
		const response = await authFetch("/api/drive/external", { redirectOnUnauthorized: false }).catch(() => null);
		if (response?.ok) setOverview(await response.json() as Overview);
	}, []);

	useEffect(() => { void loadOverview(); }, [loadOverview]);

	useEffect(() => {
		if (!overview?.isAdmin) return;
		void authFetch("/api/admin/external-storage", { redirectOnUnauthorized: false })
			.then(async (r) => { if (r.ok) setAdminSettings(((await r.json()) as { settings: Record<string, unknown> }).settings); })
			.catch(() => undefined);
		void authFetch("/api/admin/drive-search", { redirectOnUnauthorized: false })
			.then(async (r) => { if (r.ok) setSearchStatus(await r.json() as Record<string, unknown>); })
			.catch(() => undefined);
	}, [overview?.isAdmin]);

	const browse = useCallback(async (mount: Mount, nextPath: string) => {
		setLoading(true);
		try {
			const response = await authFetch(`/api/drive/external/${mount.id}/files?path=${encodeURIComponent(nextPath)}`, { redirectOnUnauthorized: false });
			const data = await response.json().catch(() => ({})) as { entries?: Entry[]; error?: string };
			if (!response.ok) throw new Error(data.error || t("external.title"));
			setOpenMount(mount);
			setPath(nextPath);
			setEntries(data.entries ?? []);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error));
		} finally {
			setLoading(false);
		}
	}, [t]);

	async function saveMount() {
		const kind = form.kind || "s3";
		const body = {
			name: form.name || "",
			kind,
			visibility: flags.visibilityAll ? "all" : "private",
			readOnly: Boolean(flags.readOnly),
			enabled: true,
			config: {
				endpoint: form.endpoint, bucket: form.bucket, region: form.region, prefix: form.prefix,
				pathStyle: flags.pathStyle !== false, baseUrl: form.baseUrl, host: form.host,
				port: form.port ? Number(form.port) : undefined, username: form.username, share: form.share,
				allowHttp: Boolean(flags.allowHttp),
			},
			secrets: {
				accessKeyId: form.accessKeyId, secretAccessKey: form.secretAccessKey,
				password: form.password, privateKey: form.privateKey,
			},
		};
		const editingId = editing && editing !== "new" ? editing.id : null;
		const response = await authFetch(editingId ? `/api/drive/external/${editingId}` : "/api/drive/external", {
			method: editingId ? "PATCH" : "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}).catch(() => null);
		const data = await response?.json().catch(() => ({})) as { error?: string };
		if (!response?.ok) {
			toast.error(data.error || t("external.title"));
			return;
		}
		toast.success(t("external.saved"));
		setEditing(null);
		await loadOverview();
	}

	function startEdit(mount: Mount | "new") {
		if (mount === "new") {
			setForm({ kind: "s3" });
			setFlags({ pathStyle: true });
		} else {
			const c = mount.config;
			setForm({
				name: mount.name, kind: mount.kind,
				endpoint: String(c.endpoint ?? ""), bucket: String(c.bucket ?? ""), region: String(c.region ?? ""),
				prefix: String(c.prefix ?? ""), baseUrl: String(c.baseUrl ?? ""), host: String(c.host ?? ""),
				port: c.port ? String(c.port) : "", username: String(c.username ?? ""), share: String(c.share ?? ""),
			});
			setFlags({ readOnly: mount.readOnly, visibilityAll: mount.visibility === "all", pathStyle: c.pathStyle !== false, allowHttp: Boolean(c.allowHttp) });
		}
		setEditing(mount);
	}

	async function mountAction(mount: Mount, action: "test" | "delete") {
		if (action === "delete" && !window.confirm(`${t("external.delete")}: ${mount.name}?`)) return;
		const response = await authFetch(`/api/drive/external/${mount.id}`, { method: action === "test" ? "POST" : "DELETE" }).catch(() => null);
		const data = await response?.json().catch(() => ({})) as { error?: string };
		if (!response?.ok) {
			toast.error(data.error || t("external.title"));
			return;
		}
		toast.success(action === "test" ? t("external.testOk") : t("external.deleted"));
		if (action === "delete" && openMount?.id === mount.id) setOpenMount(null);
		await loadOverview();
	}

	async function upload(files: File[]) {
		if (!openMount || !files.length) return;
		for (const file of files) {
			const formData = new FormData();
			formData.set("file", file);
			const response = await authFetch(`/api/drive/external/${openMount.id}/files?path=${encodeURIComponent(path)}`, { method: "POST", body: formData }).catch(() => null);
			const data = await response?.json().catch(() => ({})) as { error?: string };
			if (!response?.ok) toast.error(data.error || file.name);
		}
		await browse(openMount, path);
	}

	async function newFolder() {
		if (!openMount) return;
		const name = window.prompt(t("external.newFolder"));
		if (!name?.trim()) return;
		const target = path ? `${path}/${name.trim()}` : name.trim();
		const response = await authFetch(`/api/drive/external/${openMount.id}/files`, {
			method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: target }),
		}).catch(() => null);
		const data = await response?.json().catch(() => ({})) as { error?: string };
		if (!response?.ok) toast.error(data.error || t("external.newFolder"));
		else await browse(openMount, path);
	}

	async function deleteEntry(entry: Entry) {
		if (!openMount || !window.confirm(`${t("external.delete")}: ${entry.name}?`)) return;
		const response = await authFetch(
			`/api/drive/external/${openMount.id}/files?path=${encodeURIComponent(entry.path)}&kind=${entry.kind}`,
			{ method: "DELETE" },
		).catch(() => null);
		const data = await response?.json().catch(() => ({})) as { error?: string };
		if (!response?.ok) toast.error(data.error || t("external.delete"));
		else await browse(openMount, path);
	}

	async function saveAdminSettings(patch: Record<string, unknown>) {
		const response = await authFetch("/api/admin/external-storage", {
			method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
		}).catch(() => null);
		if (response?.ok) {
			setAdminSettings(((await response.json()) as { settings: Record<string, unknown> }).settings);
			await loadOverview();
		}
	}

	async function driveSearchAction(action: "settings" | "reindex" | "purge", extra: Record<string, unknown> = {}) {
		const response = await authFetch("/api/admin/drive-search", {
			method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }),
		}).catch(() => null);
		if (response?.ok) {
			const data = await response.json() as { result?: { indexed?: number } };
			setSearchStatus(data);
			toast.success(action === "reindex" ? ts("driveSearch.reindexed", { count: data.result?.indexed ?? 0 }) : action === "purge" ? ts("driveSearch.purged") : ts("driveSearch.saved"));
		}
	}

	if (!overview) return <p className="p-6 text-sm text-neutral-500">…</p>;

	const kind = form.kind || "s3";
	const field = (key: string, label: string, type = "text") => (
		<label className={labelClass}>{label}
			<input type={type} className={inputClass} value={form[key] ?? ""} onChange={(e) => setForm({ ...form, [key]: e.target.value })} autoComplete="off" />
		</label>
	);
	const check = (key: string, label: string) => (
		<label className="flex items-center gap-2 text-sm text-neutral-700">
			<input type="checkbox" checked={Boolean(flags[key])} onChange={(e) => setFlags({ ...flags, [key]: e.target.checked })} />
			{label}
		</label>
	);
	const crumbs = path ? path.split("/") : [];
	const searchSettings = (searchStatus?.settings ?? {}) as Record<string, unknown>;

	return (
		<div className="mx-auto w-full max-w-4xl p-5">
			<h2 className="flex items-center gap-2 text-lg font-medium text-neutral-900"><Server size={20} />{t("external.title")}</h2>
			<p className="mt-1 text-sm text-neutral-500">{t("external.hint")}</p>
			{!overview.settings.enabled && <p className="mt-4 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">{t("external.disabled")}</p>}
			{overview.settings.enabled && !overview.canCreate && <p className="mt-4 text-sm text-neutral-500">{t("external.userMountsOff")}</p>}

			{overview.isAdmin && adminSettings && (
				<section className="mt-5 rounded-2xl border border-neutral-200 p-4">
					<h3 className="text-sm font-semibold text-neutral-900">{t("external.adminTitle")}</h3>
					<div className="mt-3 grid gap-2">
						{([
							["enabled", t("external.adminEnabled")],
							["allowUserMounts", t("external.adminUserMounts")],
							["allowPrivateEndpoints", t("external.adminPrivate")],
						] as const).map(([key, label]) => (
							<label key={key} className="flex items-center gap-2 text-sm text-neutral-700">
								<input type="checkbox" checked={Boolean(adminSettings[key])} onChange={(e) => void saveAdminSettings({ [key]: e.target.checked })} />
								{label}
							</label>
						))}
					</div>
					<h3 className="mt-5 text-sm font-semibold text-neutral-900">{ts("driveSearch.title")}</h3>
					<p className="mt-1 text-xs text-neutral-500">{ts("driveSearch.hint")}</p>
					<div className="mt-3 grid gap-2">
						<label className="flex items-center gap-2 text-sm text-neutral-700">
							<input type="checkbox" checked={searchSettings.enabled !== false} onChange={(e) => void driveSearchAction("settings", { settings: { enabled: e.target.checked } })} />
							{ts("driveSearch.enabled")}
						</label>
						<label className="flex items-center gap-2 text-sm text-neutral-700">
							<input type="checkbox" checked={searchSettings.ocrEnabled !== false} onChange={(e) => void driveSearchAction("settings", { settings: { ocrEnabled: e.target.checked } })} />
							{ts("driveSearch.ocr")}
						</label>
					</div>
					<p className="mt-2 text-xs text-neutral-500">
						{ts("driveSearch.indexed", { count: Number(searchStatus?.indexed ?? 0) })} · {ts("driveSearch.pending", { count: Number(searchStatus?.pending ?? 0) })} · {ts("driveSearch.skipped", { count: Number(searchStatus?.skipped ?? 0) })}
					</p>
					<div className="mt-3 flex gap-2">
						<Button type="button" variant="outline" size="sm" onClick={() => void driveSearchAction("reindex")}><RefreshCw size={14} />{ts("driveSearch.reindex")}</Button>
						<Button type="button" variant="outline" size="sm" className="text-red-600" onClick={() => void driveSearchAction("purge")}>{ts("driveSearch.purge")}</Button>
					</div>
				</section>
			)}

			{openMount ? (
				<section className="mt-5">
					<div className="flex flex-wrap items-center gap-1 text-sm">
						<button type="button" className="rounded-full px-2 py-1 hover:bg-neutral-100" onClick={() => setOpenMount(null)}>{t("external.back")}</button>
						<ChevronRight size={14} className="text-neutral-400" />
						<button type="button" className="rounded-full px-2 py-1 font-medium hover:bg-neutral-100" onClick={() => void browse(openMount, "")}>{openMount.name}</button>
						{crumbs.map((crumb, index) => (
							<span key={index} className="flex items-center gap-1">
								<ChevronRight size={14} className="text-neutral-400" />
								<button type="button" className="rounded-full px-2 py-1 hover:bg-neutral-100" onClick={() => void browse(openMount, crumbs.slice(0, index + 1).join("/"))}>{crumb}</button>
							</span>
						))}
						<span className="ml-auto flex gap-2">
							{!openMount.readOnly && <>
								<Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()}><UploadCloud size={14} />{t("external.upload")}</Button>
								<Button type="button" variant="outline" size="sm" onClick={() => void newFolder()}><FolderPlus size={14} />{t("external.newFolder")}</Button>
							</>}
							<Button type="button" variant="outline" size="sm" onClick={() => void browse(openMount, path)}><RefreshCw size={14} /></Button>
						</span>
					</div>
					<input ref={fileInput} type="file" multiple hidden onChange={(e) => { void upload([...(e.target.files ?? [])]); e.target.value = ""; }} />
					<div className="mt-3 divide-y divide-neutral-100 rounded-2xl border border-neutral-200">
						{loading ? <p className="p-4 text-sm text-neutral-500">…</p>
							: entries.length === 0 ? <p className="p-4 text-sm text-neutral-500">{t("external.empty")}</p>
							: entries.map((entry) => (
								<div key={entry.path} className="flex items-center gap-3 px-4 py-2.5 text-sm">
									{entry.kind === "folder" ? <Folder size={18} className="shrink-0 text-neutral-500" /> : <span className="w-[18px] shrink-0 text-center text-neutral-400">·</span>}
									{entry.kind === "folder"
										? <button type="button" className="min-w-0 flex-1 truncate text-left font-medium text-neutral-900 hover:underline" onClick={() => void browse(openMount, entry.path)}>{entry.name}</button>
										: <span className="min-w-0 flex-1 truncate text-neutral-900">{entry.name}</span>}
									<span className="hidden text-xs text-neutral-500 sm:block">{entry.kind === "file" ? formatDriveSize(entry.size) : ""}</span>
									{entry.kind === "file" && (
										<a className="rounded-full p-1.5 text-neutral-600 hover:bg-neutral-100" title={t("external.download")}
											href={`/api/drive/external/${openMount.id}/files?path=${encodeURIComponent(entry.path)}&download=1`}>
											<Download size={16} />
										</a>
									)}
									{!openMount.readOnly && (
										<button type="button" className="rounded-full p-1.5 text-neutral-600 hover:bg-neutral-100" title={t("external.delete")} onClick={() => void deleteEntry(entry)}>
											<Trash2 size={16} />
										</button>
									)}
								</div>
							))}
					</div>
				</section>
			) : (
				<section className="mt-5">
					<div className="grid gap-3 sm:grid-cols-2">
						{overview.mounts.map((mount) => (
							<div key={mount.id} className="rounded-2xl border border-neutral-200 p-4">
								<button type="button" className="flex w-full items-center gap-3 text-left" onClick={() => void browse(mount, "")}>
									<Folder size={28} className="shrink-0 text-neutral-500" />
									<span className="min-w-0">
										<span className="block truncate font-medium text-neutral-900">{mount.name}</span>
										<span className="block text-xs text-neutral-500">{mount.kind.toUpperCase()}{mount.readOnly ? ` · ${t("external.readOnly")}` : ""}{mount.visibility === "all" ? " · everyone" : ""}</span>
									</span>
								</button>
								{!mount.implemented && <p className="mt-2 text-xs text-amber-700">{t("external.notImplemented")}</p>}
								{mount.lastError && <p className="mt-2 truncate text-xs text-red-600" title={mount.lastError}>{mount.lastError}</p>}
								<div className="mt-3 flex flex-wrap gap-2">
									<Button type="button" variant="outline" size="sm" onClick={() => void browse(mount, "")}>{t("external.open")}</Button>
									<Button type="button" variant="outline" size="sm" onClick={() => void mountAction(mount, "test")}>{t("external.test")}</Button>
									{(mount.mine || overview.isAdmin) && <>
										<Button type="button" variant="outline" size="sm" onClick={() => startEdit(mount)}>{t("external.name")}</Button>
										<Button type="button" variant="outline" size="sm" className="text-red-600" onClick={() => void mountAction(mount, "delete")}><Trash2 size={14} /></Button>
									</>}
								</div>
							</div>
						))}
					</div>
					{overview.mounts.length === 0 && overview.settings.enabled && <p className="text-sm text-neutral-500">{t("external.noMounts")}</p>}
					{overview.canCreate && !editing && (
						<Button type="button" className="mt-4" onClick={() => startEdit("new")}><Plus size={16} />{t("external.add")}</Button>
					)}
				</section>
			)}

			{editing && (
				<section className="mt-5 rounded-2xl border border-neutral-200 p-4">
					<div className="grid gap-3 sm:grid-cols-2">
						{field("name", t("external.name"))}
						<label className={labelClass}>{t("external.kind")}
							<select className={inputClass} value={kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
								<option value="s3">S3</option>
								<option value="webdav">WebDAV</option>
								<option value="sftp">SFTP</option>
								<option value="smb">SMB</option>
							</select>
						</label>
						{kind === "s3" && <>{field("endpoint", t("external.endpoint"))}{field("bucket", t("external.bucket"))}{field("region", t("external.region"))}{field("accessKeyId", t("external.accessKey"))}{field("secretAccessKey", t("external.secretKey"), "password")}</>}
						{kind === "webdav" && <>{field("baseUrl", t("external.baseUrl"))}{field("username", t("external.username"))}{field("password", t("external.password"), "password")}</>}
						{(kind === "sftp" || kind === "smb") && <>{field("host", t("external.host"))}{field("port", t("external.port"))}{field("username", t("external.username"))}{field("password", t("external.password"), "password")}{kind === "smb" && field("share", t("external.share"))}{kind === "sftp" && field("privateKey", t("external.privateKey"))}</>}
						{field("prefix", t("external.prefix"))}
					</div>
					{(kind === "sftp" || kind === "smb") && <p className="mt-3 text-xs text-amber-700">{t("external.notImplemented")}</p>}
					{editing !== "new" && <p className="mt-3 text-xs text-neutral-500">{t("external.credentialsKept")}</p>}
					<div className="mt-4 grid gap-2">
						{kind === "s3" && check("pathStyle", t("external.pathStyle"))}
						{check("allowHttp", t("external.allowHttp"))}
						{check("readOnly", t("external.readOnly"))}
						{overview.isAdmin && check("visibilityAll", t("external.visibilityAll"))}
					</div>
					<div className="mt-4 flex gap-2">
						<Button type="button" onClick={() => void saveMount()}>{t("external.save")}</Button>
						<Button type="button" variant="outline" onClick={() => setEditing(null)}>{t("external.back")}</Button>
					</div>
				</section>
			)}
		</div>
	);
}
