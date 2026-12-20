"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { Select } from "@/components/ui/select";
import { useLanguage } from "@/components/language-provider";
import { tx } from "@/components/mail-i18n-fallback";
import { authFetch } from "@/lib/auth/client";

type Member = { id: string; targetAddress: string; canSendAs: boolean };
type Group = {
	id: string;
	domainId: string;
	localPart: string;
	displayName: string | null;
	allowExternalSenders: boolean;
	enabled: boolean;
	managerUserId: string | null;
	replyToMode: "group" | "sender";
	members: Member[];
};
type Domain = { id: string; hostname: string };

/**
 * Distribution lists admin. Admins manage everything (including external
 * members and the group manager); a group manager sees only their groups and
 * may add/remove internal members.
 */
export default function GroupsPage() {
	const { t } = useLanguage();
	const [groups, setGroups] = useState<Group[]>([]);
	const [domains, setDomains] = useState<Domain[]>([]);
	const [isAdmin, setIsAdmin] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [localPart, setLocalPart] = useState("");
	const [domainId, setDomainId] = useState("");
	const [displayName, setDisplayName] = useState("");
	const [memberDraft, setMemberDraft] = useState<Record<string, string>>({});
	const [memberSendAs, setMemberSendAs] = useState<Record<string, boolean>>({});
	const errorRef = useRef<HTMLParagraphElement | null>(null);
	// Actions sit deep in the group list while the error banner is at the top,
	// so a failure was easy to miss entirely: toast it and scroll to it too.
	useEffect(() => {
		if (!error) return;
		toast.error(error);
		errorRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
	}, [error]);

	const load = useCallback(async () => {
		const response = await authFetch("/api/admin/groups");
		const data = (await response.json()) as { groups?: Group[]; domains?: Domain[]; isAdmin?: boolean; error?: string };
		if (!response.ok) {
			setError(data.error ?? tx(t, "mail.groups.loadFailed", "Could not load distribution groups."));
			return;
		}
		setGroups(data.groups ?? []);
		setDomains(data.domains ?? []);
		setIsAdmin(Boolean(data.isAdmin));
		setDomainId((current) => current || data.domains?.[0]?.id || "");
	}, [t]);

	useEffect(() => {
		void load();
	}, [load]);

	const hostname = (group: Group) => domains.find((domain) => domain.id === group.domainId)?.hostname ?? "";

	async function act(action: () => Promise<Response>): Promise<boolean> {
		setError(null);
		const response = await action();
		if (!response.ok) {
			const data = (await response.json().catch(() => ({}))) as { error?: string };
			setError(data.error ?? tx(t, "mail.groups.actionFailed", "The change could not be saved."));
			return false;
		}
		await load();
		return true;
	}

	async function createGroup(event: React.FormEvent) {
		event.preventDefault();
		const created = await act(() =>
			authFetch("/api/admin/groups", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ domainId, localPart, displayName: displayName || undefined }),
			}),
		);
		// Keep the typed address on failure so it can be fixed, not retyped.
		if (created) {
			setLocalPart("");
			setDisplayName("");
		}
	}

	return (
		<div className="min-w-0">
			<h1 className="text-2xl font-medium md:text-3xl">{tx(t, "mail.groups.title", "Distribution groups")}</h1>
			<p className="mt-1 text-sm text-neutral-600">
				{tx(t, "mail.groups.hint", "Mail to a group address is delivered to every member. Replies go back to the group unless you change Reply-To.")}
			</p>
			{error && <p ref={errorRef} role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

			{isAdmin && (
				<form onSubmit={createGroup} className="mt-6 flex flex-wrap items-end gap-2 rounded-2xl border border-neutral-200 bg-white p-4">
					<label className="text-sm">
						<span className="mb-1 block text-neutral-600">{tx(t, "mail.groups.address", "Address")}</span>
						<input value={localPart} onChange={(e) => setLocalPart(e.target.value)} required placeholder="team" className="h-10 rounded-lg border border-neutral-300 px-3" />
					</label>
					<label className="text-sm">
						<span className="mb-1 block text-neutral-600">{tx(t, "mail.groups.domain", "Domain")}</span>
						<Select value={domainId} onChange={(e) => setDomainId(e.target.value)} aria-label={tx(t, "mail.groups.domain", "Domain")} containerClassName="flex w-full rounded-none border-0 p-0" className="h-10 rounded-md border border-neutral-200 bg-white px-3 text-sm shadow-sm shadow-neutral-200/50">
							{domains.map((domain) => (
								<option key={domain.id} value={domain.id}>@{domain.hostname}</option>
							))}
						</Select>
					</label>
					<label className="text-sm">
						<span className="mb-1 block text-neutral-600">{tx(t, "mail.groups.displayName", "Display name")}</span>
						<input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="h-10 rounded-lg border border-neutral-300 px-3" />
					</label>
					<button type="submit" disabled={!domainId} className="h-10 rounded-full bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
						{tx(t, "mail.groups.create", "Create group")}
					</button>
					{domains.length === 0 && (
						<p className="w-full text-sm text-neutral-600">{tx(t, "mail.groups.noDomains", "Add a domain first — a group address needs one.")}</p>
					)}
				</form>
			)}

			<div className="mt-6 space-y-4">
				{groups.map((group) => (
					<section key={group.id} className="rounded-2xl border border-neutral-200 bg-white p-4">
						<div className="flex flex-wrap items-center gap-2">
							<h2 className="font-semibold">{group.displayName || `${group.localPart}@${hostname(group)}`}</h2>
							<code className="rounded bg-neutral-100 px-1.5 py-0.5 text-xs">{group.localPart}@{hostname(group)}</code>
							{!group.enabled && (
								<span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs">{tx(t, "mail.groups.disabled", "Disabled")}</span>
							)}
							<span className="ml-auto flex flex-wrap items-center gap-3 text-sm">
								<label className="flex items-center gap-1.5">
									{tx(t, "mail.groups.replyTo", "Reply-To")}
									<Select
										value={group.replyToMode}
										onChange={(e) => void act(() => authFetch(`/api/admin/groups/${group.id}`, {
											method: "PATCH",
											headers: { "Content-Type": "application/json" },
											body: JSON.stringify({ replyToMode: e.target.value }),
										}))}
										className="h-8 rounded-lg border border-neutral-300 px-1"
									>
										<option value="group">{tx(t, "mail.groups.replyToGroup", "Group")}</option>
										<option value="sender">{tx(t, "mail.groups.replyToSender", "Sender")}</option>
									</Select>
								</label>
								<label className="flex items-center gap-1.5">
									<input
										type="checkbox"
										checked={group.allowExternalSenders}
										onChange={(e) => void act(() => authFetch(`/api/admin/groups/${group.id}`, {
											method: "PATCH",
											headers: { "Content-Type": "application/json" },
											body: JSON.stringify({ allowExternalSenders: e.target.checked }),
										}))}
									/>
									{tx(t, "mail.groups.allowExternalSenders", "Anyone can send to this group")}
								</label>
								{isAdmin && (
									<button
										type="button"
										onClick={() => void act(() => authFetch(`/api/admin/groups/${group.id}`, { method: "DELETE" }))}
										className="text-red-600 hover:underline"
									>
										{tx(t, "mail.groups.delete", "Delete")}
									</button>
								)}
							</span>
						</div>
						{isAdmin && (
							<label className="mt-3 flex flex-wrap items-center gap-2 text-sm text-neutral-600">
								{tx(t, "mail.groups.manager", "Group manager (user ID)")}
								<input
									defaultValue={group.managerUserId ?? ""}
									placeholder="usr_…"
									className="h-8 w-56 rounded-lg border border-neutral-300 px-2"
									onBlur={(e) => {
										const value = e.target.value.trim() || null;
										if (value !== group.managerUserId) {
											void act(() => authFetch(`/api/admin/groups/${group.id}`, {
												method: "PATCH",
												headers: { "Content-Type": "application/json" },
												body: JSON.stringify({ managerUserId: value }),
											}));
										}
									}}
								/>
							</label>
						)}
						<ul className="mt-3 divide-y divide-neutral-100">
							{group.members.map((member) => {
								const external = hostname(group) !== "" && !member.targetAddress.endsWith(`@${hostname(group)}`);
								return (
									<li key={member.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
										<span>{member.targetAddress}</span>
										{external && (
											<span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
												{tx(t, "mail.groups.externalMember", "External")}
											</span>
										)}
										{member.canSendAs && (
											<span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs text-blue-800">
												{tx(t, "mail.groups.canSendAs", "Can send as group")}
											</span>
										)}
										<button
											type="button"
											onClick={() => void act(() => authFetch(
												`/api/admin/groups/${group.id}/members?targetAddress=${encodeURIComponent(member.targetAddress)}`,
												{ method: "DELETE" },
											))}
											className="ml-auto text-red-600 hover:underline"
										>
											{tx(t, "mail.groups.removeMember", "Remove")}
										</button>
									</li>
								);
							})}
							{group.members.length === 0 && (
								<li className="py-2 text-sm text-neutral-500">{tx(t, "mail.groups.noMembers", "No members yet.")}</li>
							)}
						</ul>
						<form
							className="mt-3 flex flex-wrap items-center gap-2"
							onSubmit={(event) => {
								event.preventDefault();
								void act(() => authFetch(`/api/admin/groups/${group.id}/members`, {
									method: "POST",
									headers: { "Content-Type": "application/json" },
									body: JSON.stringify({
										targetAddress: memberDraft[group.id] ?? "",
										canSendAs: Boolean(memberSendAs[group.id]),
									}),
								})).then(() => setMemberDraft((draft) => ({ ...draft, [group.id]: "" })));
							}}
						>
							<input
								value={memberDraft[group.id] ?? ""}
								onChange={(e) => setMemberDraft((draft) => ({ ...draft, [group.id]: e.target.value }))}
								type="email"
								required
								placeholder="member@example.com"
								aria-label={tx(t, "mail.groups.addMember", "Add member")}
								className="h-9 rounded-lg border border-neutral-300 px-3 text-sm"
							/>
							<label className="flex items-center gap-1.5 text-sm">
								<input
									type="checkbox"
									checked={Boolean(memberSendAs[group.id])}
									onChange={(e) => setMemberSendAs((state) => ({ ...state, [group.id]: e.target.checked }))}
								/>
								{tx(t, "mail.groups.canSendAs", "Can send as group")}
							</label>
							<button type="submit" className="h-9 rounded-full border border-neutral-300 px-3 text-sm font-medium hover:bg-neutral-50">
								{tx(t, "mail.groups.addMember", "Add member")}
							</button>
							{!isAdmin && (
								<span className="text-xs text-neutral-500">
									{tx(t, "mail.groups.externalAdminOnly", "External members can only be added by an admin.")}
								</span>
							)}
						</form>
					</section>
				))}
				{groups.length === 0 && (
					<p className="text-sm text-neutral-500">{tx(t, "mail.groups.empty", "No distribution groups yet.")}</p>
				)}
			</div>
		</div>
	);
}
