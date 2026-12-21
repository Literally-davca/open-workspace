"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import {
	applyTableQuery,
	displayValue,
	recordTitle,
	TABLE_FIELD_TYPES,
	TABLE_FILTER_OPS,
	TABLE_VIEW_KINDS,
	type AttachmentValue,
	type TableField,
	type TableFieldType,
	type TableFilter,
	type TableRecord,
	type TableSort,
	type TableValue,
	type TableView,
	type TableViewKind,
} from "@/lib/tables/core";
import { tablesText, type TablesStringKey } from "@/lib/tables/i18n";

type TableDetail = {
	id: string;
	baseId: string;
	name: string;
	sortOrder: number;
	fields: TableField[];
	views: TableView[];
};
type Member = { userId: string; email: string; name: string; role: "editor" | "viewer" };
type Detail = {
	base: { id: string; name: string; description: string; role: "owner" | "editor" | "viewer"; publicLinkEnabled: boolean };
	publicToken: string | null;
	tables: TableDetail[];
	members: Member[];
};
type PersonOption = { id: string; name: string; email: string };

const inputClass =
	"rounded-lg border border-line bg-canvas px-2 py-1 text-sm outline-none focus:border-teal-500";
const buttonClass =
	"rounded-full border border-line px-3 py-1.5 text-sm hover:bg-surface-muted disabled:opacity-60";
const primaryClass =
	"rounded-full bg-teal-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60";

/** Small custom dropdown (no native <select>, per the workspace UI rules). */
function Dropdown({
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
function MultiPicker({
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
	footer?: React.ReactNode;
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

export default function TableBasePage() {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: TablesStringKey, vars?: Record<string, string | number>) => tablesText(locale, key, vars),
		[locale],
	);
	const params = useParams<{ baseId: string }>();
	const baseId = params.baseId;
	const router = useRouter();

	const [detail, setDetail] = useState<Detail | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [tableId, setTableId] = useState<string | null>(null);
	const [viewId, setViewId] = useState<string | null>(null);
	const [records, setRecords] = useState<TableRecord[]>([]);
	const [linked, setLinked] = useState<Record<string, string>>({});
	const [people, setPeople] = useState<Record<string, string>>({});
	const [peopleOptions, setPeopleOptions] = useState<PersonOption[]>([]);
	const [linkedOptions, setLinkedOptions] = useState<Record<string, { value: string; label: string }[]>>({});
	const [search, setSearch] = useState("");
	const [filters, setFilters] = useState<TableFilter[]>([]);
	const [sorts, setSorts] = useState<TableSort[]>([]);
	const [groupBy, setGroupBy] = useState<string>("");
	const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
	const importRef = useRef<HTMLInputElement>(null);

	const table = detail?.tables.find((candidate) => candidate.id === tableId) ?? detail?.tables[0] ?? null;
	const view = table?.views.find((candidate) => candidate.id === viewId) ?? table?.views[0] ?? null;
	const canEdit = detail?.base.role === "owner" || detail?.base.role === "editor";
	const isOwner = detail?.base.role === "owner";

	const api = useCallback(async (path: string, init?: RequestInit) => {
		const response = await authFetch(path, {
			...init,
			headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
		});
		const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
		if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : `HTTP ${response.status}`);
		return data;
	}, []);

	const loadDetail = useCallback(async () => {
		const data = (await api(`/api/tables/bases/${baseId}`)) as unknown as Detail;
		setDetail(data);
		setTableId((current) =>
			current && data.tables.some((candidate) => candidate.id === current) ? current : (data.tables[0]?.id ?? null),
		);
		return data;
	}, [api, baseId]);

	const loadRecords = useCallback(
		async (forTable: TableDetail) => {
			const data = await api(`/api/tables/tables/${forTable.id}/records`);
			setRecords((data.records as TableRecord[]) ?? []);
			setLinked((data.linked as Record<string, string>) ?? {});
			setPeople((data.people as Record<string, string>) ?? {});
			// Options for link pickers: records of each linked table.
			const options: Record<string, { value: string; label: string }[]> = {};
			for (const field of forTable.fields) {
				if (field.type !== "link" || !field.options.linkedTableId) continue;
				const linkedTable = detail?.tables.find((candidate) => candidate.id === field.options.linkedTableId);
				if (!linkedTable) continue;
				const linkedData = await api(`/api/tables/tables/${linkedTable.id}/records`);
				options[linkedTable.id] = ((linkedData.records as TableRecord[]) ?? []).map((record) => ({
					value: record.id,
					label: recordTitle(linkedTable.fields, record),
				}));
			}
			setLinkedOptions(options);
		},
		[api, detail?.tables],
	);

	useEffect(() => {
		loadDetail().catch(() => setError(t("tables.notFound")));
		authFetch("/api/workspace/members")
			.then(async (response) => {
				if (!response.ok) return;
				const data = (await response.json()) as { members: PersonOption[] };
				setPeopleOptions(data.members ?? []);
			})
			.catch(() => undefined);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [baseId]);

	useEffect(() => {
		if (table) loadRecords(table).catch(() => toast.error(t("tables.loadFailed")));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [table?.id]);

	useEffect(() => {
		if (view) {
			setFilters(view.config.filters ?? []);
			setSorts(view.config.sorts ?? []);
			setGroupBy(view.config.groupByFieldId ?? "");
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [view?.id]);

	const applied = useMemo(
		() =>
			table
				? applyTableQuery(table.fields, records, { filters, sorts, groupByFieldId: groupBy || undefined, search }, { linked, people })
				: { records: [], groups: null },
		[table, records, filters, sorts, groupBy, search, linked, people],
	);

	async function mutate(action: () => Promise<unknown>, reload: "records" | "detail" | "both" = "records") {
		try {
			await action();
			if (reload !== "records") await loadDetail();
			if (reload !== "detail" && table) {
				const fresh = reload === "both" ? (await loadDetail()).tables.find((c) => c.id === table.id) : table;
				if (fresh) await loadRecords(fresh);
			}
		} catch (e) {
			toast.error(e instanceof Error ? e.message : t("tables.saveFailed"));
		}
	}

	async function saveCell(record: TableRecord, field: TableField, value: TableValue) {
		setRecords((current) =>
			current.map((candidate) =>
				candidate.id === record.id ? { ...candidate, values: { ...candidate.values, [field.id]: value } } : candidate,
			),
		);
		await mutate(
			() =>
				api(`/api/tables/tables/${table!.id}/records/${record.id}`, {
					method: "PATCH",
					body: JSON.stringify({ values: { [field.id]: value } }),
				}),
			"records",
		);
	}

	/** Persist filter/sort/group edits into the saved view (editors only). */
	async function persistViewConfig(next: { filters: TableFilter[]; sorts: TableSort[]; groupBy: string }) {
		setFilters(next.filters);
		setSorts(next.sorts);
		setGroupBy(next.groupBy);
		if (!canEdit || !table || !view) return;
		try {
			await api(`/api/tables/tables/${table.id}/views/${view.id}`, {
				method: "PATCH",
				body: JSON.stringify({
					config: { ...view.config, filters: next.filters, sorts: next.sorts, groupByFieldId: next.groupBy || undefined },
				}),
			});
		} catch (e) {
			toast.error(e instanceof Error ? e.message : t("tables.saveFailed"));
		}
	}

	function cellEditor(record: TableRecord, field: TableField) {
		const value = record.values[field.id];
		const label = displayValue(field, value, { linked, people });
		if (!canEdit) return <span className="text-sm">{label}</span>;
		switch (field.type) {
			case "text":
				return (
					<input
						key={`${record.id}-${field.id}-${String(value ?? "")}`}
						defaultValue={typeof value === "string" ? value : ""}
						className={`${inputClass} w-full min-w-28`}
						onBlur={(event) => {
							if (event.target.value !== (value ?? "")) void saveCell(record, field, event.target.value || null);
						}}
					/>
				);
			case "number":
				return (
					<input
						key={`${record.id}-${field.id}-${String(value ?? "")}`}
						type="number"
						defaultValue={typeof value === "number" ? value : ""}
						className={`${inputClass} w-28`}
						onBlur={(event) => {
							const next = event.target.value === "" ? null : Number(event.target.value);
							if (next !== (value ?? null)) void saveCell(record, field, next);
						}}
					/>
				);
			case "date":
				return (
					<input
						type="date"
						value={typeof value === "string" ? value : ""}
						className={inputClass}
						onChange={(event) => void saveCell(record, field, event.target.value || null)}
					/>
				);
			case "checkbox":
				return (
					<input
						type="checkbox"
						checked={Boolean(value)}
						onChange={(event) => void saveCell(record, field, event.target.checked)}
					/>
				);
			case "select":
				return (
					<Dropdown
						label={label}
						options={[
							{ value: "", label: "—" },
							...(field.options.choices ?? []).map((choice) => ({ value: choice, label: choice })),
						]}
						onPick={(next) => void saveCell(record, field, next || null)}
					/>
				);
			case "multi_select":
				return (
					<MultiPicker
						label={label}
						options={(field.options.choices ?? []).map((choice) => ({ value: choice, label: choice }))}
						selected={Array.isArray(value) ? (value as string[]) : []}
						onChange={(next) => void saveCell(record, field, next)}
					/>
				);
			case "link":
				return (
					<MultiPicker
						label={label}
						options={linkedOptions[field.options.linkedTableId ?? ""] ?? []}
						selected={Array.isArray(value) ? (value as string[]) : []}
						onChange={(next) => void saveCell(record, field, next)}
					/>
				);
			case "person":
				return (
					<MultiPicker
						label={label}
						options={peopleOptions.map((person) => ({
							value: person.id,
							label: person.name ? `${person.name} (${person.email})` : person.email,
						}))}
						selected={Array.isArray(value) ? (value as string[]) : []}
						onChange={(next) => void saveCell(record, field, next)}
					/>
				);
			case "attachment":
				return <AttachmentCell record={record} field={field} />;
		}
	}

	function AttachmentCell({ record, field }: { record: TableRecord; field: TableField }) {
		const value = (Array.isArray(record.values[field.id]) ? record.values[field.id] : []) as AttachmentValue[];
		const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
		const [query, setQuery] = useState("");
		useEffect(() => {
			const timer = setTimeout(() => {
				authFetch(`/api/tables/drive-files?q=${encodeURIComponent(query)}`)
					.then(async (response) => {
						if (!response.ok) return;
						const data = (await response.json()) as { files: { id: string; name: string }[] };
						setFiles(data.files ?? []);
					})
					.catch(() => undefined);
			}, 250);
			return () => clearTimeout(timer);
		}, [query]);
		const options = [
			...value.map((file) => ({ value: file.id, label: file.name || file.id })),
			...files.filter((file) => !value.some((existing) => existing.id === file.id)).map((file) => ({ value: file.id, label: file.name })),
		];
		return (
			<MultiPicker
				label={value.map((file) => file.name || file.id).join(", ")}
				options={options}
				selected={value.map((file) => file.id)}
				onChange={(next) =>
					void saveCell(
						record,
						field,
						next.map((id) => ({ id, name: options.find((option) => option.value === id)?.label ?? "" })),
					)
				}
				footer={
					<input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t("tables.driveSearch")}
						className={`${inputClass} mt-2 w-full`}
					/>
				}
			/>
		);
	}

	function recordCard(record: TableRecord, fields: TableField[]) {
		return (
			<div key={record.id} className="rounded-xl border border-line bg-surface p-3 shadow-sm">
				<p className="truncate text-sm font-medium">{recordTitle(fields, record, { linked, people })}</p>
				{fields.slice(1, 5).map((field) => {
					const text = displayValue(field, record.values[field.id], { linked, people });
					return text ? (
						<p key={field.id} className="mt-1 truncate text-xs text-fg-muted">
							{field.name}: {text}
						</p>
					) : null;
				})}
			</div>
		);
	}

	function renderGrid() {
		if (!table) return null;
		const groups = applied.groups ?? [{ key: "", label: "", records: applied.records }];
		return (
			<div className="space-y-6">
				{groups.map((group) => (
					<div key={group.key || "__all"}>
						{applied.groups ? (
							<h3 className="mb-2 text-sm font-semibold">
								{group.label || t("tables.ungrouped")}{" "}
								<span className="font-normal text-fg-muted">({group.records.length})</span>
							</h3>
						) : null}
						<div className="overflow-x-auto rounded-2xl border border-line bg-surface shadow-sm">
							<table className="w-full border-collapse text-sm">
								<thead>
									<tr className="border-b border-line text-left">
										{table.fields.map((field) => (
											<th key={field.id} className="whitespace-nowrap px-3 py-2 font-medium">
												{field.name}{" "}
												<span className="text-xs font-normal text-fg-muted">
													{t(`tables.type.${field.type}` as TablesStringKey)}
												</span>
												{canEdit ? (
													<button
														type="button"
														title={t("tables.deleteField")}
														className="ml-1 text-fg-muted hover:text-red-600"
														onClick={() => {
															if (window.confirm(t("tables.confirmDeleteField"))) {
																void mutate(
																	() => api(`/api/tables/tables/${table.id}/fields/${field.id}`, { method: "DELETE" }),
																	"both",
																);
															}
														}}
													>
														×
													</button>
												) : null}
											</th>
										))}
										{canEdit ? <th className="px-3 py-2" /> : null}
									</tr>
								</thead>
								<tbody>
									{group.records.map((record) => (
										<tr key={record.id} className="border-b border-line/60 last:border-0">
											{table.fields.map((field) => (
												<td key={field.id} className="px-3 py-1.5 align-top">
													{cellEditor(record, field)}
												</td>
											))}
											{canEdit ? (
												<td className="px-3 py-1.5">
													<button
														type="button"
														title={t("tables.deleteRecord")}
														className="text-fg-muted hover:text-red-600"
														onClick={() => {
															if (!window.confirm(t("tables.confirmDeleteRecord"))) return;
															void mutate(
																() => api(`/api/tables/tables/${table.id}/records/${record.id}`, { method: "DELETE" }),
																"records",
															);
														}}
													>
														×
													</button>
												</td>
											) : null}
										</tr>
									))}
								</tbody>
							</table>
							{group.records.length === 0 ? (
								<p className="px-3 py-4 text-sm text-fg-muted">{t("tables.noRecords")}</p>
							) : null}
						</div>
					</div>
				))}
			</div>
		);
	}

	function renderKanban() {
		if (!table || !view) return null;
		const groupField = table.fields.find((field) => field.id === view.config.groupFieldId);
		if (!groupField) return renderGrid();
		const columns = [...(groupField.options.choices ?? []), ""];
		return (
			<div className="flex gap-4 overflow-x-auto pb-4">
				{columns.map((choice) => {
					const columnRecords = applied.records.filter(
						(record) => (record.values[groupField.id] ?? "") === choice,
					);
					return (
						<div
							key={choice || "__none"}
							className="w-64 shrink-0 rounded-2xl border border-line bg-surface-muted/50 p-3"
							onDragOver={(event) => event.preventDefault()}
							onDrop={(event) => {
								const recordId = event.dataTransfer.getData("text/plain");
								const record = records.find((candidate) => candidate.id === recordId);
								if (record && canEdit) void saveCell(record, groupField, choice || null);
							}}
						>
							<h3 className="mb-2 text-sm font-semibold">
								{choice || t("tables.ungrouped")}{" "}
								<span className="font-normal text-fg-muted">({columnRecords.length})</span>
							</h3>
							<div className="space-y-2">
								{columnRecords.map((record) => (
									<div
										key={record.id}
										draggable={canEdit}
										onDragStart={(event) => event.dataTransfer.setData("text/plain", record.id)}
									>
										{recordCard(record, table.fields)}
									</div>
								))}
							</div>
						</div>
					);
				})}
			</div>
		);
	}

	function renderCalendar() {
		if (!table || !view) return null;
		const dateField = table.fields.find((field) => field.id === view.config.dateFieldId);
		if (!dateField) return renderGrid();
		const [year, monthNumber] = month.split("-").map(Number);
		const first = new Date(Date.UTC(year, monthNumber - 1, 1));
		const startOffset = (first.getUTCDay() + 6) % 7; // Monday first
		const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
		const cells: (string | null)[] = [
			...Array.from({ length: startOffset }, () => null),
			...Array.from({ length: daysInMonth }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`),
		];
		const byDate = new Map<string, TableRecord[]>();
		const undated: TableRecord[] = [];
		for (const record of applied.records) {
			const value = record.values[dateField.id];
			if (typeof value === "string" && value.startsWith(month)) {
				byDate.set(value, [...(byDate.get(value) ?? []), record]);
			} else if (!value) undated.push(record);
		}
		const shiftMonth = (delta: number) => {
			const next = new Date(Date.UTC(year, monthNumber - 1 + delta, 1));
			setMonth(next.toISOString().slice(0, 7));
		};
		return (
			<div>
				<div className="mb-3 flex items-center gap-2">
					<button type="button" className={buttonClass} onClick={() => shiftMonth(-1)}>‹</button>
					<span className="text-sm font-semibold">
						{first.toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: "UTC" })}
					</span>
					<button type="button" className={buttonClass} onClick={() => shiftMonth(1)}>›</button>
				</div>
				<div className="grid grid-cols-7 gap-1">
					{cells.map((day, index) => (
						<div key={index} className="min-h-24 rounded-xl border border-line bg-surface p-1.5">
							{day ? (
								<>
									<p className="text-xs text-fg-muted">{Number(day.slice(8))}</p>
									{(byDate.get(day) ?? []).map((record) => (
										<p key={record.id} className="mt-1 truncate rounded-md bg-teal-600/10 px-1.5 py-0.5 text-xs">
											{recordTitle(table.fields, record, { linked, people })}
										</p>
									))}
								</>
							) : null}
						</div>
					))}
				</div>
				{undated.length ? (
					<div className="mt-4">
						<h3 className="mb-2 text-sm font-semibold">{t("tables.noDate")}</h3>
						<div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
							{undated.map((record) => recordCard(record, table.fields))}
						</div>
					</div>
				) : null}
			</div>
		);
	}

	function renderGallery() {
		if (!table || !view) return null;
		const coverField = table.fields.find((field) => field.id === view.config.coverFieldId);
		return (
			<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
				{applied.records.map((record) => {
					const cover = coverField
						? ((record.values[coverField.id] as AttachmentValue[] | null) ?? [])[0]
						: undefined;
					return (
						<div key={record.id}>
							{cover ? (
								<div className="flex h-28 items-center justify-center rounded-t-2xl border border-b-0 border-line bg-teal-600/10 px-3 text-center text-sm text-fg-muted">
									{cover.name || cover.id}
								</div>
							) : null}
							{recordCard(record, table.fields)}
						</div>
					);
				})}
				{applied.records.length === 0 ? <p className="text-sm text-fg-muted">{t("tables.noRecords")}</p> : null}
			</div>
		);
	}

	if (error) {
		return (
			<div className="min-h-dvh bg-canvas text-fg">
				<AppHeader sticky icon={WORKSPACE_APP_ICONS.tables} title={t("tables.title")} href="/tables" search={<HeaderPaletteSearch />} />
				<main className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
					<p className="text-sm text-fg-muted">{error}</p>
					<Link href="/tables" className="mt-3 inline-block text-sm text-teal-700 hover:underline">
						{t("tables.back")}
					</Link>
				</main>
			</div>
		);
	}
	if (!detail || !table || !view) {
		return (
			<div className="min-h-dvh bg-canvas text-fg">
				<AppHeader sticky icon={WORKSPACE_APP_ICONS.tables} title={t("tables.title")} href="/tables" search={<HeaderPaletteSearch />} />
				<main className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
					<p className="text-sm text-fg-muted">…</p>
				</main>
			</div>
		);
	}

	const fieldOptions = table.fields.map((field) => ({ value: field.id, label: field.name }));

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader sticky icon={WORKSPACE_APP_ICONS.tables} title={detail.base.name} href="/tables" search={<HeaderPaletteSearch />} />
			<main className="mx-auto w-full max-w-7xl px-4 py-6 max-md:pb-24 sm:px-6">
				<div className="flex flex-wrap items-center gap-3">
					<Link href="/tables" className="text-sm text-teal-700 hover:underline">
						← {t("tables.back")}
					</Link>
					<span className="rounded-full border border-line px-2 py-0.5 text-xs text-fg-muted">
						{t(`tables.role.${detail.base.role}` as TablesStringKey)}
					</span>
					{!canEdit ? <span className="text-xs text-fg-muted">{t("tables.readOnly")}</span> : null}
					<span className="ml-auto text-xs text-fg-muted">
						{t("tables.recordsCount", { count: applied.records.length })}
					</span>
				</div>

				{/* Tables */}
				<div className="mt-4 flex flex-wrap items-center gap-2 border-b border-line pb-2">
					{detail.tables.map((candidate) => (
						<button
							key={candidate.id}
							type="button"
							onClick={() => {
								setTableId(candidate.id);
								setViewId(candidate.views[0]?.id ?? null);
							}}
							className={`rounded-full px-3 py-1.5 text-sm ${candidate.id === table.id ? "bg-teal-600 font-semibold text-white" : "hover:bg-surface-muted"}`}
						>
							{candidate.name}
						</button>
					))}
					{canEdit ? (
						<InlineNameForm
							placeholder={t("tables.tableName")}
							submitLabel={t("tables.newTable")}
							onSubmit={(name) =>
								void mutate(async () => {
									const data = await api(`/api/tables/bases/${baseId}/tables`, {
										method: "POST",
										body: JSON.stringify({ name }),
									});
									const created = data.table as TableDetail;
									setTableId(created.id);
									setViewId(created.views[0]?.id ?? null);
								}, "detail")
							}
						/>
					) : null}
					{canEdit ? (
						<span className="ml-auto flex gap-2">
							<button
								type="button"
								className={buttonClass}
								onClick={() => {
									const name = window.prompt(t("tables.renameTable"), table.name);
									if (name?.trim()) {
										void mutate(
											() => api(`/api/tables/tables/${table.id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
											"detail",
										);
									}
								}}
							>
								{t("tables.renameTable")}
							</button>
							<button
								type="button"
								className={buttonClass}
								onClick={() => {
									if (window.confirm(t("tables.confirmDeleteTable"))) {
										void mutate(() => api(`/api/tables/tables/${table.id}`, { method: "DELETE" }), "detail");
									}
								}}
							>
								{t("tables.deleteTable")}
							</button>
						</span>
					) : null}
				</div>

				{/* Views */}
				<div className="mt-3 flex flex-wrap items-center gap-2">
					{table.views.map((candidate) => (
						<button
							key={candidate.id}
							type="button"
							onClick={() => setViewId(candidate.id)}
							className={`rounded-full border px-3 py-1 text-sm ${candidate.id === view.id ? "border-teal-600 bg-teal-600/10 font-medium" : "border-line hover:bg-surface-muted"}`}
						>
							{candidate.name} · {t(`tables.kind.${candidate.kind}` as TablesStringKey)}
						</button>
					))}
					{canEdit && table.views.length > 1 ? (
						<button
							type="button"
							className={buttonClass}
							onClick={() => {
								if (!window.confirm(t("tables.confirmDeleteView"))) return;
								void mutate(() => api(`/api/tables/tables/${table.id}/views/${view.id}`, { method: "DELETE" }), "detail");
							}}
						>
							{t("tables.deleteView")}
						</button>
					) : null}
				</div>
				{canEdit ? (
					<AddViewForm
						t={t}
						fields={table.fields}
						onAdd={(input) =>
							void mutate(async () => {
								const data = await api(`/api/tables/tables/${table.id}/views`, {
									method: "POST",
									body: JSON.stringify(input),
								});
								setViewId((data.view as TableView).id);
							}, "detail")
						}
					/>
				) : null}

				{/* Toolbar: search, filters, sorts, grouping, record/CSV actions */}
				<div className="mt-4 flex flex-wrap items-center gap-2">
					<input
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						placeholder={t("tables.search")}
						className={`${inputClass} min-w-48`}
					/>
					<span className="text-sm text-fg-muted">{t("tables.groupBy")}:</span>
					<Dropdown
						label={table.fields.find((field) => field.id === groupBy)?.name ?? t("tables.none")}
						options={[{ value: "", label: t("tables.none") }, ...fieldOptions]}
						onPick={(next) => void persistViewConfig({ filters, sorts, groupBy: next })}
					/>
					{canEdit ? (
						<button
							type="button"
							className={primaryClass}
							onClick={() =>
								void mutate(
									() => api(`/api/tables/tables/${table.id}/records`, { method: "POST", body: JSON.stringify({ values: {} }) }),
									"records",
								)
							}
						>
							{t("tables.addRecord")}
						</button>
					) : null}
					<a href={`/api/tables/tables/${table.id}/export`} className={buttonClass}>
						{t("tables.exportCsv")}
					</a>
					{canEdit ? (
						<>
							<button type="button" className={buttonClass} onClick={() => importRef.current?.click()}>
								{t("tables.importCsv")}
							</button>
							<input
								ref={importRef}
								type="file"
								accept=".csv,text/csv"
								className="hidden"
								onChange={async (event) => {
									const file = event.target.files?.[0];
									event.target.value = "";
									if (!file) return;
									const text = await file.text();
									await mutate(async () => {
										const result = await api(`/api/tables/tables/${table.id}/import`, {
											method: "POST",
											body: JSON.stringify({ csv: text }),
										});
										toast.success(t("tables.importDone", { count: Number(result.imported ?? 0) }));
										const errors = (result.errors as unknown[]) ?? [];
										if (errors.length) toast.error(t("tables.importErrors", { count: errors.length }));
									}, "records");
								}}
							/>
						</>
					) : null}
				</div>

				<div className="mt-2 space-y-1.5">
					{filters.map((filter, index) => (
						<div key={index} className="flex flex-wrap items-center gap-2 text-sm">
							<span className="text-fg-muted">{t("tables.filter")}:</span>
							<Dropdown
								label={table.fields.find((field) => field.id === filter.fieldId)?.name ?? ""}
								options={fieldOptions}
								onPick={(next) =>
									void persistViewConfig({
										filters: filters.map((f, i) => (i === index ? { ...f, fieldId: next } : f)),
										sorts,
										groupBy,
									})
								}
							/>
							<Dropdown
								label={t(`tables.op.${filter.op}` as TablesStringKey)}
								options={TABLE_FILTER_OPS.map((op) => ({ value: op, label: t(`tables.op.${op}` as TablesStringKey) }))}
								onPick={(next) =>
									void persistViewConfig({
										filters: filters.map((f, i) => (i === index ? { ...f, op: next as TableFilter["op"] } : f)),
										sorts,
										groupBy,
									})
								}
							/>
							{filter.op !== "is_empty" && filter.op !== "is_not_empty" ? (
								<input
									defaultValue={String(filter.value ?? "")}
									className={inputClass}
									onBlur={(event) =>
										void persistViewConfig({
											filters: filters.map((f, i) => (i === index ? { ...f, value: event.target.value } : f)),
											sorts,
											groupBy,
										})
									}
								/>
							) : null}
							<button
								type="button"
								className="text-fg-muted hover:text-red-600"
								onClick={() =>
									void persistViewConfig({ filters: filters.filter((_, i) => i !== index), sorts, groupBy })
								}
							>
								×
							</button>
						</div>
					))}
					<button
						type="button"
						className={buttonClass}
						onClick={() =>
							void persistViewConfig({
								filters: [...filters, { fieldId: table.fields[0].id, op: "contains", value: "" }],
								sorts,
								groupBy,
							})
						}
					>
						+ {t("tables.addFilter")}
					</button>
					{sorts.map((sort, index) => (
						<div key={index} className="flex flex-wrap items-center gap-2 text-sm">
							<span className="text-fg-muted">{t("tables.sort")}:</span>
							<Dropdown
								label={table.fields.find((field) => field.id === sort.fieldId)?.name ?? ""}
								options={fieldOptions}
								onPick={(next) =>
									void persistViewConfig({
										filters,
										sorts: sorts.map((s, i) => (i === index ? { ...s, fieldId: next } : s)),
										groupBy,
									})
								}
							/>
							<Dropdown
								label={sort.direction === "desc" ? t("tables.desc") : t("tables.asc")}
								options={[
									{ value: "asc", label: t("tables.asc") },
									{ value: "desc", label: t("tables.desc") },
								]}
								onPick={(next) =>
									void persistViewConfig({
										filters,
										sorts: sorts.map((s, i) => (i === index ? { ...s, direction: next as "asc" | "desc" } : s)),
										groupBy,
									})
								}
							/>
							<button
								type="button"
								className="text-fg-muted hover:text-red-600"
								onClick={() =>
									void persistViewConfig({ filters, sorts: sorts.filter((_, i) => i !== index), groupBy })
								}
							>
								×
							</button>
						</div>
					))}
					<button
						type="button"
						className={buttonClass}
						onClick={() =>
							void persistViewConfig({ filters, sorts: [...sorts, { fieldId: table.fields[0].id, direction: "asc" }], groupBy })
						}
					>
						+ {t("tables.addSort")}
					</button>
				</div>

				<div className="mt-5">
					{view.kind === "kanban"
						? renderKanban()
						: view.kind === "calendar"
							? renderCalendar()
							: view.kind === "gallery"
								? renderGallery()
								: renderGrid()}
				</div>

				{canEdit ? (
					<AddFieldForm
						t={t}
						tables={detail.tables}
						onAdd={(input) =>
							void mutate(() => api(`/api/tables/tables/${table.id}/fields`, { method: "POST", body: JSON.stringify(input) }), "both")
						}
					/>
				) : null}

				{isOwner ? (
					<SharePanel
						t={t}
						members={detail.members}
						publicToken={detail.publicToken}
						onShare={(email, role) =>
							void mutate(() => api(`/api/tables/bases/${baseId}/members`, { method: "POST", body: JSON.stringify({ email, role }) }), "detail")
						}
						onUnshare={(userId) => {
							if (!window.confirm(t("tables.confirmRemoveMember"))) return;
							void mutate(() => api(`/api/tables/bases/${baseId}/members`, { method: "DELETE", body: JSON.stringify({ userId }) }), "detail");
						}}
						onPublicLink={(enabled) =>
							void mutate(() => api(`/api/tables/bases/${baseId}/public-link`, { method: "POST", body: JSON.stringify({ enabled }) }), "detail")
						}
					/>
				) : null}

				{isOwner ? (
					<div className="mt-8">
						<button
							type="button"
							className="rounded-full border border-red-300 px-4 py-1.5 text-sm text-red-700 hover:bg-red-50"
							onClick={async () => {
								if (!window.confirm(t("tables.confirmDeleteBase"))) return;
								try {
									await api(`/api/tables/bases/${baseId}`, { method: "DELETE" });
									router.push("/tables");
								} catch (e) {
									toast.error(e instanceof Error ? e.message : t("tables.saveFailed"));
								}
							}}
						>
							{t("tables.deleteBase")}
						</button>
					</div>
				) : null}
			</main>
		</div>
	);
}

type Translate = (key: TablesStringKey, vars?: Record<string, string | number>) => string;

function InlineNameForm({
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

function AddFieldForm({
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

function AddViewForm({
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

function SharePanel({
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
