"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Ban, Copy, Link2, LockKeyhole, Trash2, X } from "@mailflare/plugin-sdk/host/components/icons";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@mailflare/plugin-sdk/host/components/ui/dialog";
import { Input } from "@mailflare/plugin-sdk/host/components/ui/input";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import type { DriveItemDto, DriveShareDto, DriveShareLinkDto, DriveShareLinkPermission, DriveShareRole } from "@mailflare/plugin-sdk/host/lib/drive/types";
import { Select } from "@mailflare/plugin-sdk/host/components/ui/select";

const selectClass = "h-10 text-sm";

/** Expiry presets in days; "" never expires, "custom" reveals a day count. */
const EXPIRY_PRESETS = ["", "1", "7", "30", "90", "365"] as const;

export function DriveShareDialog({ item, onClose, onChanged }: { item: DriveItemDto | null; onClose: () => void; onChanged: () => void }) {
	const { t } = useLanguage();
	const [shares, setShares] = useState<DriveShareDto[]>([]);
	const [links, setLinks] = useState<DriveShareLinkDto[]>([]);
	const [legacyToken, setLegacyToken] = useState<string | null>(null);
	/** The token of the link just created; the server keeps only its hash, so this is the one chance to copy it. */
	const [freshToken, setFreshToken] = useState<string | null>(null);
	const [email, setEmail] = useState("");
	const [role, setRole] = useState<DriveShareRole>("view");
	const [busy, setBusy] = useState(false);
	// New-link form.
	const [permission, setPermission] = useState<DriveShareLinkPermission>("download");
	const [expiry, setExpiry] = useState<string>("30");
	const [password, setPassword] = useState("");
	const [maxViews, setMaxViews] = useState("");
	const [maxDownloads, setMaxDownloads] = useState("");
	const [label, setLabel] = useState("");
	const id = item?.id;

	// Clear the previous item's sharing state as soon as a different item (or language) is shown.
	const [loadedFor, setLoadedFor] = useState({ id, t });
	if (loadedFor.id !== id || loadedFor.t !== t) {
		setLoadedFor({ id, t });
		setShares([]); setLinks([]); setLegacyToken(null); setFreshToken(null); setEmail(""); setPassword("");
	}

	const load = useCallback(() => {
		if (!id) return () => undefined;
		// A slow response for an earlier item must not fill in the item shown now.
		let active = true;
		void Promise.all([
			authFetch(`/api/drive/items/${id}/shares`),
			authFetch(`/api/drive/items/${id}/link`),
		]).then(async ([sharesResponse, linksResponse]) => {
			if (!active) return;
			if (!sharesResponse.ok) { toast.error(t("drive.shareFailed")); return; }
			const data = await sharesResponse.json() as { shares: DriveShareDto[] };
			if (!active) return;
			setShares(data.shares);
			if (linksResponse.ok) {
				const linkData = await linksResponse.json() as { links: DriveShareLinkDto[]; legacyLinkToken: string | null };
				if (!active) return;
				setLinks(linkData.links);
				setLegacyToken(linkData.legacyLinkToken);
			}
		}).catch(() => {
			if (active) toast.error(t("drive.shareFailed"));
		});
		return () => { active = false; };
	}, [id, t]);

	useEffect(() => load(), [load]);
	// View/download counters change while the dialog sits open (the owner
	// opens the link in another tab to check it); refetch on focus so the
	// counts do not stay at 0 until the dialog is reopened.
	useEffect(() => {
		if (!id) return;
		const reload = () => { if (document.visibilityState === "visible") load(); };
		window.addEventListener("focus", reload);
		document.addEventListener("visibilitychange", reload);
		return () => { window.removeEventListener("focus", reload); document.removeEventListener("visibilitychange", reload); };
	}, [id, load]);

	async function request(input: string, init: RequestInit) {
		setBusy(true);
		try {
			const response = await authFetch(input, init);
			const data = await response.json().catch(() => ({})) as {
				shares?: DriveShareDto[]; links?: DriveShareLinkDto[]; linkToken?: string | null; error?: string;
			};
			if (!response.ok) { toast.error(data.error ?? t("drive.shareFailed")); return null; }
			onChanged();
			return data;
		} finally { setBusy(false); }
	}

	async function addPerson(event: React.FormEvent) {
		event.preventDefault();
		if (!item || !email.trim()) return;
		const data = await request(`/api/drive/items/${item.id}/shares`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, role }) });
		if (data?.shares) { setShares(data.shares); setEmail(""); }
	}

	/** The shares POST upserts by email, so changing a role is the same call with the new role. */
	async function changeRole(share: DriveShareDto, nextRole: DriveShareRole) {
		if (!item || share.role === nextRole) return;
		const data = await request(`/api/drive/items/${item.id}/shares`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: share.email, role: nextRole }) });
		if (data?.shares) setShares(data.shares);
	}

	async function removePerson(shareId: string) {
		if (!item) return;
		const data = await request(`/api/drive/items/${item.id}/shares?shareId=${encodeURIComponent(shareId)}`, { method: "DELETE" });
		if (data?.shares) setShares(data.shares);
	}

	async function createLink() {
		if (!item) return;
		const body: Record<string, unknown> = { permission, label: label.trim() };
		if (expiry) body.expiresInDays = Number(expiry);
		if (password) body.password = password;
		if (maxViews.trim()) body.maxViews = Number(maxViews);
		if (maxDownloads.trim()) body.maxDownloads = Number(maxDownloads);
		const data = await request(`/api/drive/items/${item.id}/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
		if (data) {
			if (data.links) setLinks(data.links);
			setFreshToken(data.linkToken ?? null);
			setPassword(""); setLabel(""); setMaxViews(""); setMaxDownloads("");
			toast.success(t("drive.linkCreated"));
		}
	}

	async function patchLink(linkId: string, patch: Record<string, unknown>) {
		if (!item) return;
		const data = await request(`/api/drive/items/${item.id}/link`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ linkId, ...patch }) });
		if (data?.links) setLinks(data.links);
	}

	async function removeLink(linkId: string) {
		if (!item) return;
		const data = await request(`/api/drive/items/${item.id}/link?linkId=${encodeURIComponent(linkId)}`, { method: "DELETE" });
		if (data?.links) setLinks(data.links);
	}

	async function disableLegacyLink() {
		if (!item) return;
		const data = await request(`/api/drive/items/${item.id}/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false }) });
		if (data) { setLegacyToken(null); if (data.links) setLinks(data.links); }
	}

	const freshUrl = freshToken ? `${window.location.origin}/d/${freshToken}` : "";
	const legacyUrl = legacyToken ? `${window.location.origin}/d/${legacyToken}` : "";
	const permissionLabel = (value: DriveShareLinkPermission) =>
		value === "view" ? t("drive.linkPermissionView") : value === "edit" ? t("drive.linkPermissionEdit") : t("drive.linkPermissionDownload");

	return (
		<Dialog open={!!item} onOpenChange={(open) => { if (!open) onClose(); }}>
			<DialogContent className="max-h-[calc(100vh-4rem)] overflow-y-auto">
				<DialogHeader><DialogTitle className="pr-6 truncate">{t("drive.shareTitle", { name: item?.name ?? "" })}</DialogTitle></DialogHeader>
				<form onSubmit={addPerson} className="flex gap-2">
					<Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder={t("drive.shareEmail")} aria-label={t("drive.shareEmail")} />
					<Select value={role} onChange={(event) => setRole(event.target.value as DriveShareRole)} className={selectClass} aria-label={t("drive.peopleWithAccess")}>
						<option value="view">{t("drive.canView")}</option>
						<option value="comment">{t("drive.canComment")}</option>
						<option value="edit">{t("drive.canEdit")}</option>
					</Select>
					<Button type="submit" disabled={busy || !email.trim()}>{t("drive.shareAdd")}</Button>
				</form>
				<h3 className="mb-2 mt-6 text-sm font-medium text-neutral-900">{t("drive.peopleWithAccess")}</h3>
				{shares.length === 0 ? <p className="text-sm text-neutral-500">{t("drive.noPeople")}</p> : (
					<ul className="space-y-1">
						{shares.map((share) => (
							<li key={share.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-neutral-50">
								<span className="min-w-0 flex-1"><span className="block truncate text-neutral-900">{share.name}</span><span className="block truncate text-xs text-neutral-500">{share.email}</span></span>
								<Select value={share.role} onChange={(event) => void changeRole(share, event.target.value as DriveShareRole)} disabled={busy} className="h-8 shrink-0 text-xs" aria-label={t("drive.changeRoleFor", { name: share.name || share.email })}>
									<option value="view">{t("drive.canView")}</option>
									<option value="comment">{t("drive.canComment")}</option>
									<option value="edit">{t("drive.canEdit")}</option>
								</Select>
								<button type="button" onClick={() => void removePerson(share.id)} disabled={busy} aria-label={t("drive.remove")} className="rounded-full p-1 text-neutral-500 hover:bg-neutral-200"><X size={14} /></button>
							</li>
						))}
					</ul>
				)}

				<h3 className="mb-2 mt-6 text-sm font-medium text-neutral-900">{t("drive.linksTitle")}</h3>
				<p className="mb-3 text-xs text-neutral-500">{t("drive.linksHint")}</p>
				{legacyToken && (
					<div className="mb-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm transition-opacity duration-150">
						<p className="flex items-center gap-2 text-neutral-700"><Link2 size={16} className="shrink-0 text-neutral-500" />{t("drive.legacyLink")}</p>
						<div className="mt-2 flex gap-2">
							<Input readOnly value={legacyUrl} onFocus={(event) => event.currentTarget.select()} aria-label={t("drive.copyLink")} />
							<Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void disableLegacyLink()}>{t("drive.linkDisable")}</Button>
						</div>
					</div>
				)}
				{links.length === 0 && !legacyToken ? <p className="text-sm text-neutral-500">{t("drive.noLinks")}</p> : (
					<ul className="space-y-2">
						{links.map((link) => (
							<li key={link.id} className="rounded-lg border border-neutral-200 p-3 text-sm transition-[border-color,opacity] duration-150 hover:border-neutral-300">
								<div className="flex items-center gap-2">
									<Link2 size={16} className="shrink-0 text-neutral-500" />
									<span className="min-w-0 flex-1 truncate font-medium text-neutral-900">{link.label || permissionLabel(link.permission)}</span>
									{link.hasPassword && <LockKeyhole size={14} className="shrink-0 text-neutral-500" aria-label={t("drive.linkPasswordSet")} />}
									<span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${link.status === "active" ? "bg-green-50 text-green-700" : "bg-neutral-100 text-neutral-500"}`}>
										{t(`drive.linkStatus.${link.status}`)}
									</span>
								</div>
								<p className="mt-1 text-xs text-neutral-500">
									{permissionLabel(link.permission)}
									{" · "}{link.expiresAt ? t("drive.linkExpires", { date: new Date(link.expiresAt).toLocaleDateString() }) : t("drive.linkNoExpiry")}
									{" · "}{t("drive.linkViews", { count: link.viewCount })}{link.maxViews !== null ? ` / ${link.maxViews}` : ""}
									{" · "}{t("drive.linkDownloads", { count: link.downloadCount })}{link.maxDownloads !== null ? ` / ${link.maxDownloads}` : ""}
								</p>
								<div className="mt-2 flex flex-wrap items-center gap-2">
									<Select value={link.permission} disabled={busy || link.status === "revoked"} onChange={(event) => void patchLink(link.id, { permission: event.target.value })} className="h-8 text-xs" aria-label={t("drive.linkPermission")}>
										<option value="view">{t("drive.linkPermissionView")}</option>
										<option value="download">{t("drive.linkPermissionDownload")}</option>
										<option value="edit">{t("drive.linkPermissionEdit")}</option>
									</Select>
									{link.status !== "revoked" ? (
										<Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void patchLink(link.id, { revoked: true })}>
											<Ban size={14} />{t("drive.linkRevoke")}
										</Button>
									) : (
										<Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void patchLink(link.id, { revoked: false })}>{t("drive.linkRestore")}</Button>
									)}
									<Button type="button" variant="outline" size="sm" disabled={busy} className="text-red-600 hover:text-red-700" onClick={() => void removeLink(link.id)}>
										<Trash2 size={14} />{t("drive.linkDelete")}
									</Button>
								</div>
							</li>
						))}
					</ul>
				)}

				<div className="mt-4 rounded-lg border border-neutral-200 p-3">
					<h4 className="mb-3 text-sm font-medium text-neutral-900">{t("drive.linkCreate")}</h4>
					<div className="grid grid-cols-2 gap-2">
						<label className="text-xs text-neutral-500">{t("drive.linkPermission")}
							<Select value={permission} onChange={(event) => setPermission(event.target.value as DriveShareLinkPermission)} className={`${selectClass} mt-1 w-full`} aria-label={t("drive.linkPermission")}>
								<option value="view">{t("drive.linkPermissionView")}</option>
								<option value="download">{t("drive.linkPermissionDownload")}</option>
								<option value="edit">{t("drive.linkPermissionEdit")}</option>
							</Select>
						</label>
						<label className="text-xs text-neutral-500">{t("drive.linkExpiry")}
							<Select value={expiry} onChange={(event) => setExpiry(event.target.value)} className={`${selectClass} mt-1 w-full`} aria-label={t("drive.linkExpiry")}>
								{EXPIRY_PRESETS.map((days) => (
									<option key={days || "never"} value={days}>{days ? t("drive.linkExpiryDays", { days }) : t("drive.linkNoExpiry")}</option>
								))}
							</Select>
						</label>
						<label className="text-xs text-neutral-500">{t("drive.linkPassword")}
							<Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={t("drive.linkPasswordOptional")} autoComplete="new-password" className="mt-1" aria-label={t("drive.linkPassword")} />
						</label>
						<label className="text-xs text-neutral-500">{t("drive.linkLabel")}
							<Input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} className="mt-1" aria-label={t("drive.linkLabel")} />
						</label>
						<label className="text-xs text-neutral-500">{t("drive.linkMaxViews")}
							<Input type="number" min={1} value={maxViews} onChange={(event) => setMaxViews(event.target.value)} placeholder={t("drive.linkUnlimited")} className="mt-1" aria-label={t("drive.linkMaxViews")} />
						</label>
						<label className="text-xs text-neutral-500">{t("drive.linkMaxDownloads")}
							<Input type="number" min={1} value={maxDownloads} onChange={(event) => setMaxDownloads(event.target.value)} placeholder={t("drive.linkUnlimited")} className="mt-1" aria-label={t("drive.linkMaxDownloads")} />
						</label>
					</div>
					<Button type="button" disabled={busy} className="mt-3" onClick={() => void createLink()}>
						<Link2 size={16} />{t("drive.linkCreate")}
					</Button>
					{freshToken && (
						<div className="mt-3 transition-opacity duration-150">
							<p className="mb-1 text-xs text-neutral-500">{t("drive.linkCopyNow")}</p>
							<div className="flex gap-2">
								<Input readOnly value={freshUrl} onFocus={(event) => event.currentTarget.select()} aria-label={t("drive.copyLink")} />
								<Button type="button" variant="outline" onClick={() => { void navigator.clipboard.writeText(freshUrl).then(() => toast.success(t("drive.linkCopied"))); }}><Copy size={16} />{t("drive.copyLink")}</Button>
							</div>
						</div>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}
