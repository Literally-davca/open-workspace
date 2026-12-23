"use client";

/**
 * OpenTables building blocks split out of the base page (patch46 segment C):
 * custom dropdown/multi-picker, add-field/add-view/share forms and the
 * gallery cover thumbnail. The page keeps data loading and view rendering.
 */

import { useEffect, useState, type ReactNode } from "react";
import { authFetch } from "@/lib/auth/client";
import {
	TABLE_FIELD_TYPES,
	TABLE_VIEW_KINDS,
	type AttachmentValue,
	type TableField,
	type TableFieldType,
	type TableView,
	type TableViewKind,
} from "@/lib/tables/core";
import type { TablesStringKey } from "@/lib/tables/i18n";

export type TableDetail = {
	id: string;
	baseId: string;
	name: string;
	sortOrder: number;
	fields: TableField[];
	views: TableView[];
};
export type Member = { userId: string; email: string; name: string; role: "editor" | "viewer" };

export const inputClass =
	"rounded-lg border border-line bg-canvas px-2 py-1 text-sm outline-none focus:border-teal-500";
export const buttonClass =
	"rounded-full border border-line px-3 py-1.5 text-sm hover:bg-surface-muted disabled:opacity-60";
export const primaryClass =
	"rounded-full bg-teal-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60";

/** Small custom dropdown (no native <select>, per the workspace UI rules). */
export function Dropdown({
	label,
	options,
	onPick,
	disabled,
}: {
	label: string;
	options: { value: string; label: string }[];
	onPick: (value: string) => void;
	disabled?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
	return (
		<span className="relative inline-block">
			<button
				type="button"
				disabled={disabled}
				onClick={(event) => {
					const rect = event.currentTarget.getBoundingClientRect();
					setPos({ left: rect.left, top: rect.bottom + 4 });
					setOpen((value) => !value);
				}}
				className="max-w-56 truncate rounded-lg border border-line bg-canvas px-2 py-1 text-left text-sm hover:bg-surface-muted disabled:opacity-60"
			>
				{label || "—"} <span aria-hidden>▾</span>
			</button>
			{open ? (
				<>
					<span className="fixed inset-0 z-30" onClick={() => setOpen(false)} aria-hidden />
					<span
						className="fixed z-40 block max-h-64 min-w-44 overflow-auto rounded-xl border border-line bg-surface p-1 shadow-lg"
						style={{ left: pos.left, top: pos.top }}
					>
						{options.map((option) => (
							<button
								key={option.value}
								type="button"
								className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-sm hover:bg-surface-muted"
								onClick={() => {
									setOpen(false);
									onPick(option.value);
								}}
							>
								{option.label}
							</button>
						))}
					</span>
				</>
			) : null}
		</span>
	);
}

/** Checkbox-list popover for multi-value cells (multi-select, link, person, attachment). */
export function MultiPicker({
	label,
	options,
	selected,
	onChange,
	disabled,
	footer,
}: {
	label: string;
	options: { value: string; label: string }[];
	selected: string[];
	onChange: (next: string[]) => void;
	disabled?: boolean;
	footer?: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
	return (
		<span className="relative inline-block">
			<button
				type="button"
				disabled={disabled}
				onClick={(event) => {
					const rect = event.currentTarget.getBoundingClientRect();
					setPos({ left: rect.left, top: rect.bottom + 4 });
					setOpen((value) => !value);
				}}
				className="max-w-64 truncate rounded-lg border border-line bg-canvas px-2 py-1 text-left text-sm hover:bg-surface-muted disabled:opacity-60"
			>
				{label || "—"} <span aria-hidden>▾</span>
			</button>
			{open ? (
				<>
					<span className="fixed inset-0 z-30" onClick={() => setOpen(false)} aria-hidden />
					<span
						className="fixed z-40 block max-h-72 min-w-52 overflow-auto rounded-xl border border-line bg-surface p-2 shadow-lg"
						style={{ left: pos.left, top: pos.top }}
					>
						{options.length === 0 ? <span className="block px-1 py-1 text-sm text-fg-muted">—</span> : null}
						{options.map((option) => (
							<label key={option.value} className="flex cursor-pointer items-center gap-2 rounded-lg px-1 py-1 text-sm hover:bg-surface-muted">
								<input
									type="checkbox"
									checked={selected.includes(option.value)}
									onChange={(event) =>
										onChange(
											event.target.checked
												? [...selected, option.value]
												: selected.filter((value) => value !== option.value),
										)
									}
								/>
								<span className="truncate">{option.label}</span>
							</label>
						))}
						{footer}
					</span>
				</>
			) : null}
		</span>
	);
}


export type Translate = (key: TablesStringKey, vars?: Record<string, string | number>) => string;

export function InlineNameForm({
	placeholder,
	submitLabel,
	onSubmit,
}: {
	placeholder: string;
	submitLabel: string;
	onSubmit: (name: string) => void;
}) {
	const [name, setName] = useState("");
	return (
		<span className="flex items-center gap-1">
			<input
				value={name}
				onChange={(event) => setName(event.target.value)}
				placeholder={placeholder}
				maxLength={200}
				className={`${inputClass} w-36`}
			/>
			<button
				type="button"
				disabled={!name.trim()}
				className={buttonClass}
				onClick={() => {
					onSubmit(name.trim());
					setName("");
				}}
			>
				+ {submitLabel}
			</button>
		</span>
	);
}

export function AddFieldForm({
	t,
	tables,
	onAdd,
}: {
	t: Translate;
	tables: TableDetail[];
	onAdd: (input: { name: string; type: TableFieldType; options: { choices?: string[]; linkedTableId?: string } }) => void;
}) {
	const [name, setName] = useState("");
	const [type, setType] = useState<TableFieldType>("text");
	const [choices, setChoices] = useState("");
	const [linkedTableId, setLinkedTableId] = useState(tables[0]?.id ?? "");
	return (
		<section className="mt-8 rounded-2xl border border-line bg-surface p-4 shadow-sm">
			<h2 className="text-sm font-semibold">{t("tables.addField")}</h2>
			<div className="mt-3 flex flex-wrap items-start gap-2">
				<input
					value={name}
					onChange={(event) => setName(event.target.value)}
					placeholder={t("tables.fieldName")}
					maxLength={200}
					className={inputClass}
				/>
				<Dropdown
					label={t(`tables.type.${type}` as TablesStringKey)}
					options={TABLE_FIELD_TYPES.map((candidate) => ({
						value: candidate,
						label: t(`tables.type.${candidate}` as TablesStringKey),
					}))}
					onPick={(next) => setType(next as TableFieldType)}
				/>
				{type === "select" || type === "multi_select" ? (
					<textarea
						value={choices}
						onChange={(event) => setChoices(event.target.value)}
						placeholder={t("tables.choices")}
						rows={3}
						className={inputClass}
					/>
				) : null}
				{type === "link" ? (
					<Dropdown
						label={tables.find((candidate) => candidate.id === linkedTableId)?.name ?? t("tables.linkedTable")}
						options={tables.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
						onPick={setLinkedTableId}
					/>
				) : null}
				<button
					type="button"
					disabled={!name.trim()}
					className={primaryClass}
					onClick={() => {
						onAdd({
							name: name.trim(),
							type,
							options: {
								...(type === "select" || type === "multi_select"
									? { choices: choices.split("\n").map((choice) => choice.trim()).filter(Boolean) }
									: {}),
								...(type === "link" ? { linkedTableId } : {}),
							},
						});
						setName("");
						setChoices("");
					}}
				>
					{t("tables.addField")}
				</button>
			</div>
		</section>
	);
}

export function AddViewForm({
	t,
	fields,
	onAdd,
}: {
	t: Translate;
	fields: TableField[];
	onAdd: (input: { name: string; kind: TableViewKind; config: Record<string, unknown> }) => void;
}) {
	const [name, setName] = useState("");
	const [kind, setKind] = useState<TableViewKind>("grid");
	const [fieldId, setFieldId] = useState("");
	const relevant =
		kind === "kanban"
			? fields.filter((field) => field.type === "select")
			: kind === "calendar"
				? fields.filter((field) => field.type === "date")
				: kind === "gallery"
					? fields.filter((field) => field.type === "attachment")
					: [];
	const chosen = relevant.find((field) => field.id === fieldId) ?? relevant[0];
	return (
		<div className="mt-3 flex flex-wrap items-center gap-2">
			<input
				value={name}
				onChange={(event) => setName(event.target.value)}
				placeholder={t("tables.viewName")}
				maxLength={200}
				className={inputClass}
			/>
			<Dropdown
				label={t(`tables.kind.${kind}` as TablesStringKey)}
				options={TABLE_VIEW_KINDS.map((candidate) => ({
					value: candidate,
					label: t(`tables.kind.${candidate}` as TablesStringKey),
				}))}
				onPick={(next) => setKind(next as TableViewKind)}
			/>
			{kind !== "grid" ? (
				<Dropdown
					label={
						chosen?.name ??
						(kind === "kanban" ? t("tables.groupField") : kind === "calendar" ? t("tables.dateField") : t("tables.coverField"))
					}
					options={relevant.map((field) => ({ value: field.id, label: field.name }))}
					onPick={setFieldId}
				/>
			) : null}
			<button
				type="button"
				disabled={!name.trim() || (kind !== "grid" && kind !== "gallery" && !chosen)}
				className={buttonClass}
				onClick={() => {
					onAdd({
						name: name.trim(),
						kind,
						config: {
							filters: [],
							sorts: [],
							...(kind === "kanban" && chosen ? { groupFieldId: chosen.id } : {}),
							...(kind === "calendar" && chosen ? { dateFieldId: chosen.id } : {}),
							...(kind === "gallery" && chosen ? { coverFieldId: chosen.id } : {}),
						},
					});
					setName("");
				}}
			>
				+ {t("tables.newView")}
			</button>
		</div>
	);
}

export function SharePanel({
	t,
	members,
	publicToken,
	onShare,
	onUnshare,
	onPublicLink,
}: {
	t: Translate;
	members: Member[];
	publicToken: string | null;
	onShare: (email: string, role: "viewer" | "editor") => void;
	onUnshare: (userId: string) => void;
	onPublicLink: (enabled: boolean) => void;
}) {
	const [email, setEmail] = useState("");
	const [role, setRole] = useState<"viewer" | "editor">("viewer");
	const [copied, setCopied] = useState(false);
	const publicUrl = publicToken ? `${window.location.origin}/tables/public/${publicToken}` : "";
	return (
		<section className="mt-8 rounded-2xl border border-line bg-surface p-4 shadow-sm">
			<h2 className="text-sm font-semibold">{t("tables.share")}</h2>
			<ul className="mt-3 space-y-1.5">
				{members.map((member) => (
					<li key={member.userId} className="flex flex-wrap items-center gap-2 text-sm">
						<span>{member.name ? `${member.name} (${member.email})` : member.email}</span>
						<span className="rounded-full border border-line px-2 py-0.5 text-xs text-fg-muted">
							{t(`tables.role.${member.role}` as TablesStringKey)}
						</span>
						<button type="button" className="text-fg-muted hover:text-red-600" onClick={() => onUnshare(member.userId)}>
							{t("tables.shareRemove")}
						</button>
					</li>
				))}
			</ul>
			<div className="mt-3 flex flex-wrap items-center gap-2">
				<input
					value={email}
					onChange={(event) => setEmail(event.target.value)}
					placeholder={t("tables.shareEmail")}
					className={`${inputClass} min-w-64`}
				/>
				<Dropdown
					label={t(`tables.role.${role}` as TablesStringKey)}
					options={[
						{ value: "viewer", label: t("tables.role.viewer") },
						{ value: "editor", label: t("tables.role.editor") },
					]}
					onPick={(next) => setRole(next as "viewer" | "editor")}
				/>
				<button
					type="button"
					disabled={!email.trim()}
					className={primaryClass}
					onClick={() => {
						onShare(email.trim(), role);
						setEmail("");
					}}
				>
					{t("tables.shareAdd")}
				</button>
			</div>
			<div className="mt-5 border-t border-line pt-4">
				<h3 className="text-sm font-semibold">{t("tables.publicLink")}</h3>
				<p className="mt-1 text-xs text-fg-muted">{t("tables.publicLinkHint")}</p>
				{publicToken ? (
					<div className="mt-2 flex flex-wrap items-center gap-2">
						<input readOnly value={publicUrl} className={`${inputClass} min-w-72 flex-1`} />
						<button
							type="button"
							className={buttonClass}
							onClick={async () => {
								await navigator.clipboard.writeText(publicUrl).catch(() => undefined);
								setCopied(true);
							}}
						>
							{copied ? t("tables.copied") : t("tables.copy")}
						</button>
						<button type="button" className={buttonClass} onClick={() => onPublicLink(true)}>
							{t("tables.publicLinkRegenerate")}
						</button>
						<button type="button" className={buttonClass} onClick={() => onPublicLink(false)}>
							{t("tables.publicLinkOff")}
						</button>
					</div>
				) : (
					<button type="button" className={`${buttonClass} mt-2`} onClick={() => onPublicLink(true)}>
						{t("tables.publicLinkOn")}
					</button>
				)}
			</div>
		</section>
	);
}

const IMAGE_NAME = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i;

/**
 * Real gallery cover: image attachments render as thumbnails fetched with
 * auth (blob URL, revoked on unmount); anything else — and any fetch failure —
 * falls back to the file-name tile, never a broken image.
 */
export function GalleryCover({ file }: { file: AttachmentValue }) {
	const [url, setUrl] = useState<string | null>(null);
	const isImage = Boolean(file.id) && IMAGE_NAME.test(file.name || "");
	useEffect(() => {
		if (!isImage) return;
		let objectUrl: string | null = null;
		let cancelled = false;
		authFetch(`/api/drive/items/${encodeURIComponent(file.id)}/content`)
			.then(async (response) => {
				if (!response.ok) return;
				const blob = await response.blob();
				if (cancelled || !blob.type.startsWith("image/")) return;
				objectUrl = URL.createObjectURL(blob);
				setUrl(objectUrl);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
			if (objectUrl) URL.revokeObjectURL(objectUrl);
		};
	}, [file.id, isImage]);
	if (url) {
		return (
			// eslint-disable-next-line @next/next/no-img-element -- authenticated blob thumbnail, not a static asset
			<img
				src={url}
				alt={file.name || ""}
				loading="lazy"
				className="h-28 w-full rounded-t-2xl border border-b-0 border-line object-cover"
			/>
		);
	}
	return (
		<div className="flex h-28 items-center justify-center rounded-t-2xl border border-b-0 border-line bg-teal-600/10 px-3 text-center text-sm text-fg-muted">
			{file.name || file.id}
		</div>
	);
}
