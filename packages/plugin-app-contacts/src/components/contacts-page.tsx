"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, MailSend01, Plus, Search, UsersRound } from "@mailflare/plugin-sdk/host/components/icons";
import { openContextMenu } from "@mailflare/plugin-sdk/host/components/context-menu";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { useCompose } from "@mailflare/plugin-sdk/host/components/compose/compose-context";
import { useSelectedMailbox } from "@mailflare/plugin-sdk/host/components/mailbox-provider";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { Button } from "@mailflare/plugin-sdk/host/components/ui/button";
import { Input } from "@mailflare/plugin-sdk/host/components/ui/input";
import { List } from "@mailflare/plugin-sdk/host/components/ui/list";
import { SectionRowSkeleton } from "@mailflare/plugin-sdk/host/components/page-skeletons";
import { mobilePrimaryActionClass } from "@mailflare/plugin-sdk/host/components/page-header-utils";
import { formatEmailAddress } from "@mailflare/plugin-sdk/host/lib/email/address";
import { ContactDeleteDialog } from "./contact-delete-dialog";
import { ContactEditDialog } from "./contact-edit-dialog";
import { ContactRow } from "./contact-row";
import { CONTACT_COLUMNS } from "./contacts-page-utils";
import type { ContactListItem } from "./contacts-page-types";
import { fetchContacts } from "./contacts-page-utils";

const SEARCH_DEBOUNCE_MS = 250;

export function ContactsPage() {
	const { t } = useLanguage();
	const queryClient = useQueryClient();
	const { selectedMailbox } = useSelectedMailbox();
	const { openComposer } = useCompose();
	const mailboxId = selectedMailbox?.id ?? "";
	const [input, setInput] = useState("");
	const [query, setQuery] = useState("");
	const [tab, setTab] = useState<"contacts" | "directory">("contacts");
	const [editOpen, setEditOpen] = useState(false);
	const [editing, setEditing] = useState<ContactListItem | null>(null);
	const [deleting, setDeleting] = useState<ContactListItem | null>(null);

	useEffect(() => {
		const timer = setTimeout(() => setQuery(input.trim()), SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [input]);

	const contacts = useQuery({
		queryKey: ["contacts", mailboxId, query],
		enabled: !!mailboxId && tab === "contacts",
		queryFn: () => fetchContacts(mailboxId, query),
	});

	const directory = useQuery({
		queryKey: ["contacts-directory", query],
		enabled: tab === "directory",
		queryFn: async () => {
			const res = await authFetch(`/api/contacts/directory?q=${encodeURIComponent(query)}`, { redirectOnUnauthorized: false });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = (await res.json()) as { entries?: { id: string; kind: string; name: string; email: string; label?: string }[] };
			return data.entries ?? [];
		},
	});

	function exportCsv() {
		const rows = tab === "directory"
			? (directory.data ?? []).map((e) => [e.name, e.email, e.label ?? e.kind])
			: (contacts.data ?? []).map((c) => [c.displayName ?? "", c.email, ""]);
		const escapeCsv = (v: string) => `"${v.replaceAll('"', '""')}"`;
		const csv = ["Name,Email,Label", ...rows.map((r) => r.map(escapeCsv).join(","))].join("\r\n");
		const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = tab === "directory" ? "org-directory.csv" : "contacts.csv";
		a.click();
		URL.revokeObjectURL(url);
	}

	function refresh() {
		void queryClient.invalidateQueries({ queryKey: ["contacts", mailboxId] });
	}

	function openCreate() {
		setEditing(null);
		setEditOpen(true);
	}

	const items = contacts.data ?? [];

	return (
		// No own page padding/heading: the contacts layout already renders the
		// AppHeader (icon + title) and a padded <main>, so repeating either
		// here duplicated the title and pushed content off the header's edge.
		<div>
		<div className="w-full min-w-0 space-y-6">
			<div className="flex flex-wrap items-center justify-end gap-3">
				<h1 className="sr-only">{t("contacts.title")}</h1>
				<div className="flex flex-wrap items-center justify-end gap-2">
					<Button type="button" variant="outline" size="sm" onClick={exportCsv}>
						<Download className="h-4 w-4" />
						{t("contacts.exportCsv")}
					</Button>
					<Button type="button" className={mobilePrimaryActionClass} onClick={openCreate} disabled={!mailboxId} title={!mailboxId ? t("contacts.addNeedsMailbox") : undefined} aria-describedby={!mailboxId ? "contacts-add-hint" : undefined}>
						<Plus className="h-4 w-4" />
						{t("contacts.add")}
					</Button>
				</div>
			</div>

			{!mailboxId && <p id="contacts-add-hint" className="text-sm text-fg-muted">{t("contacts.addNeedsMailbox")}</p>}

			<div className="flex items-center gap-2">
				<button
					type="button"
					onClick={() => setTab("contacts")}
					className={`whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${tab === "contacts" ? "bg-blue-600 text-white" : "bg-white text-neutral-600 hover:bg-neutral-100"}`}
				>
					{t("contacts.myContacts")}
				</button>
				<button
					type="button"
					onClick={() => setTab("directory")}
					className={`whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${tab === "directory" ? "bg-blue-600 text-white" : "bg-white text-neutral-600 hover:bg-neutral-100"}`}
				>
					{t("contacts.orgDirectory")}
				</button>
			</div>

			<div className="relative">
				<Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
				<Input
					type="search"
					value={input}
					onChange={(event) => setInput(event.target.value)}
					placeholder={t("contacts.search")}
					aria-label={t("contacts.search")}
					className="bg-white pl-9"
				/>
			</div>

			{tab === "directory" ? (
				<section className="space-y-3">
					{directory.isLoading && <SectionRowSkeleton />}
					{directory.isError && (
						<p role="alert" className="rounded-2xl bg-white px-5 py-4 text-sm text-red-600">
							{t("contacts.directoryLoadFailed")}
						</p>
					)}
					{!directory.isLoading && !directory.isError && (directory.data ?? []).length === 0 && (
						<div className="flex flex-col items-center gap-2 rounded-2xl bg-white px-5 py-12 text-center">
							<UsersRound className="h-8 w-8 text-neutral-300" />
							<p className="text-sm font-medium text-neutral-700">{t("contacts.directoryEmpty")}</p>
						</div>
					)}
					{(directory.data ?? []).length > 0 && (
						<List>
							{(directory.data ?? []).map((entry) => (
								<div
									key={`${entry.kind}-${entry.id}`}
									className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
									onContextMenu={(event) => {
										event.preventDefault();
										event.stopPropagation();
										openContextMenu({
											x: event.clientX,
											y: event.clientY,
											label: entry.name,
											items: [
												{ label: t("contacts.sendEmail", { name: entry.name }), icon: <MailSend01 size={15} />, onSelect: () => openComposer({ to: [formatEmailAddress(entry.email, entry.name)] }) },
												{ separator: true },
												{ label: t("contextMenu.copyEmail"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(entry.email).catch(() => undefined) },
												{ label: t("contextMenu.copyName"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(entry.name).catch(() => undefined) },
											],
										});
									}}
								>
									<div className="min-w-0">
										<p className="truncate font-medium text-neutral-900">{entry.name}</p>
										<p className="truncate text-xs text-neutral-500">{entry.email}</p>
									</div>
									<div className="flex shrink-0 items-center gap-2">
										{entry.label && (
											<span className="max-w-32 truncate rounded-full bg-neutral-100 px-2.5 py-0.5 text-[11px] font-medium text-neutral-600 max-sm:hidden">
												{entry.label}
											</span>
										)}
										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={() => openComposer({ to: [formatEmailAddress(entry.email, entry.name)] })}
										>
											{t("contacts.emailAction")}
										</Button>
									</div>
								</div>
							))}
						</List>
					)}
				</section>
			) : (
			<section className="space-y-3">
				{contacts.isLoading && <SectionRowSkeleton />}
				{contacts.isError && (
					<p role="alert" className="rounded-2xl bg-white px-5 py-4 text-sm text-red-600">
						{t("contacts.loadFailed")}
					</p>
				)}
				{!contacts.isLoading && !contacts.isError && items.length === 0 && (
					<div className="flex flex-col items-center gap-2 rounded-2xl bg-white px-5 py-12 text-center">
						<UsersRound className="h-8 w-8 text-neutral-300" />
						<p className="text-sm font-medium text-neutral-700">
							{query ? t("contacts.emptySearch") : t("contacts.empty")}
						</p>
						{!query && <p className="text-xs text-neutral-500">{t("contacts.emptyHint")}</p>}
					</div>
				)}
				{items.length > 0 && (
					<List>
						<div className={`${CONTACT_COLUMNS} bg-white px-4 py-3 sm:px-5 text-xs font-medium uppercase text-neutral-500`}>
							<span className="w-10" />
							<span>{t("common.name")}</span>
							<span className="hidden md:block">{t("contact.lastSeen")}</span>
							<span className="w-[7.5rem]" />
						</div>
						{items.map((contact) => (
							<ContactRow
								key={contact.id}
								mailboxId={mailboxId}
								contact={contact}
								onEmail={(item) => openComposer({ to: [formatEmailAddress(item.email, item.displayName)] })}
								onEdit={(item) => {
									setEditing(item);
									setEditOpen(true);
								}}
								onDelete={setDeleting}
							/>
						))}
					</List>
				)}
			</section>
			)}
		</div>

			<ContactEditDialog
				mailboxId={mailboxId}
				contact={editing}
				open={editOpen}
				onOpenChange={setEditOpen}
				onSaved={refresh}
			/>
			<ContactDeleteDialog
				mailboxId={mailboxId}
				contact={deleting}
				onOpenChange={(open) => {
					if (!open) setDeleting(null);
				}}
				onDeleted={refresh}
			/>
		</div>
	);
}
