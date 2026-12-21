"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { ArrowDown, ArrowUp, Check, Copy, Download, Image as ImageIcon, Plus, Trash2 } from "@/components/icons";
import { openContextMenu } from "@/components/context-menu";
import { WorkspaceImagePicker } from "@/components/workspace/workspace-image-picker";
import { useLanguage } from "@/components/language-provider";
import { Select, Checkbox } from "@/design-system";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { SaveAsTemplateButton } from "@/components/workspace/template-gallery";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import type { TranslationKey } from "@/lib/i18n/types";
import { responsesToCsv, summarizeFieldResponses, type FormField, type FormFieldType, type FormResponseItem, type WorkspaceForm } from "@/lib/workspace/forms";
import { w1 } from "@/lib/workspace/forms-admin-i18n";
import { FieldWave1Controls, FormsAiPanel, QuizSettingsPanel, ResponsesWave1Panel } from "./wave1-panels";

const FIELD_TYPES: { value: FormFieldType; labelKey?: TranslationKey; wave1Label?: boolean }[] = [
	{ value: "short_text", labelKey: "forms.type.shortText" },
	{ value: "paragraph", labelKey: "forms.type.paragraph" },
	{ value: "multiple_choice", labelKey: "forms.type.multipleChoice" },
	{ value: "checkboxes", labelKey: "forms.type.checkboxes" },
	{ value: "dropdown", labelKey: "forms.type.dropdown" },
	{ value: "email", labelKey: "forms.type.email" },
	{ value: "rating", labelKey: "forms.type.rating" },
	{ value: "file_upload", wave1Label: true },
];

const THEME_COLORS = ["#7c3aed", "#2563eb", "#059669", "#d97706", "#dc2626", "#475569"];

export default function FormBuilderPage() {
	const { t, locale } = useLanguage();
	const params = useParams<{ id: string }>();
	const formId = params?.id ?? "";
	const [form, setForm] = useState<WorkspaceForm | null>(null);
	const [responses, setResponses] = useState<FormResponseItem[]>([]);
	const [responsesTotal, setResponsesTotal] = useState(0);
	const [tab, setTab] = useState<"questions" | "responses">("questions");
	const [responsesView, setResponsesView] = useState<"summary" | "table">("summary");
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [savedNotice, setSavedNotice] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [imagePickerFieldIdx, setImagePickerFieldIdx] = useState<number | null>(null);
	const showError = useCallback((message: string | null) => {
		setError(message);
		if (message) toast.error(message, { id: "form-editor-error" });
	}, []);

	// Opening the editor only needs the form plus the response count for
	// the tab badge, so the first load asks for a single response row and
	// reads responsesTotal; the full paginated download (summary
	// analytics, CSV export) happens when the Responses tab is opened.
	const load = useCallback(async (includeResponses = true) => {
		setLoading(true);
		setError(null);
		try {
			const pageSize = includeResponses ? 500 : 1;
			const allResponses: FormResponseItem[] = [];
			let loadedForm: WorkspaceForm | null = null;
			let total: number | null = null;
			for (let offset = 0; ; offset += pageSize) {
				const res = await authFetch(`/api/workspace/forms/${encodeURIComponent(formId)}?limit=${pageSize}&offset=${offset}`);
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const data = (await res.json()) as {
					form: WorkspaceForm;
					responses?: FormResponseItem[];
					responsesTotal?: number;
					hasMoreResponses?: boolean;
				};
				loadedForm = data.form;
				if (typeof data.responsesTotal === "number") total = data.responsesTotal;
				allResponses.push(...(data.responses ?? []));
				if (!includeResponses || !data.hasMoreResponses) break;
			}
			setForm(loadedForm);
			if (includeResponses) setResponses(allResponses);
			setResponsesTotal(total ?? allResponses.length);
		} catch (err) {
			showError(err instanceof Error ? err.message : t("forms.errorLoadForm"));
		} finally {
			setLoading(false);
		}
	}, [formId, showError, t]);

	useEffect(() => {
		if (formId) void load(false);
	}, [formId, load]);

	async function saveForm(override?: WorkspaceForm) {
		const target = override ?? form;
		if (!target) return;
		setSaving(true);
		setError(null);
		try {
			const res = await authFetch(`/api/workspace/forms/${encodeURIComponent(formId)}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					title: target.title.trim() || t("forms.untitledForm"),
					description: target.description,
					fields: target.fields.map((f) => ({
						...f,
						scaleMinLabel: f.scaleMinLabel?.trim() || undefined,
						scaleMaxLabel: f.scaleMaxLabel?.trim() || undefined,
					})),
					acceptingResponses: target.acceptingResponses,
					themeColor: target.themeColor,
					settings: target.settings,
				}),
			});
			if (!res.ok) throw new Error(t("forms.saveFailedHttp", { status: res.status }));
			setSavedNotice(t("common.saved"));
			toast.success(t("common.saved"), { id: "form-saved" });
			setTimeout(() => setSavedNotice(null), 1800);
		} catch (err) {
			showError(err instanceof Error ? err.message : t("forms.saveFailed"));
		} finally {
			setSaving(false);
		}
	}

	function addQuestion() {
		if (!form) return;
		const nextField: FormField = {
			id: `q_${Date.now().toString(36)}`,
			type: "short_text",
			label: t("forms.untitledQuestion"),
			required: false,
		};
		setForm({ ...form, fields: [...form.fields, nextField] });
	}

	function duplicateField(idx: number) {
		if (!form) return;
		const source = form.fields[idx];
		if (!source) return;
		const copy: FormField = {
			...source,
			id: `q_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
			options: source.options ? [...source.options] : undefined,
		};
		const next = [...form.fields];
		next.splice(idx + 1, 0, copy);
		setForm({ ...form, fields: next });
	}

	function updateField(idx: number, patch: Partial<FormField>) {
		if (!form) return;
		const next = form.fields.map((f, i) => {
			if (i !== idx) return f;
			const merged = { ...f, ...patch };
			if (
				(merged.type === "multiple_choice" || merged.type === "checkboxes" || merged.type === "dropdown") &&
				(!merged.options || merged.options.length === 0)
			) {
				merged.options = [t("forms.option", { number: 1 }), t("forms.option", { number: 2 })];
			}
			if (merged.type === "file_upload" && !merged.upload) {
				merged.upload = { sharedDriveId: "", maxFiles: 1, maxSizeMb: 10, allowedExtensions: [] };
			}
			return merged;
		});
		setForm({ ...form, fields: next });
	}

	function moveField(idx: number, dir: -1 | 1) {
		if (!form) return;
		const target = idx + dir;
		if (target < 0 || target >= form.fields.length) return;
		const next = [...form.fields];
		const [item] = next.splice(idx, 1);
		next.splice(target, 0, item!);
		setForm({ ...form, fields: next });
	}

	function deleteField(idx: number) {
		if (!form || form.fields.length <= 1) return;
		setForm({ ...form, fields: form.fields.filter((_, i) => i !== idx) });
	}

	function exportCsv() {
		if (!form) return;
		const csv = responsesToCsv(form.fields, responses);
		const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `${form.title.replace(/[^a-z0-9-_]+/gi, "_") || "form"}-responses.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}

	const publicUrl = typeof window !== "undefined" ? `${window.location.origin}/f/${formId}` : `/f/${formId}`;

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<header className="sticky top-0 z-30 border-b border-line bg-surface px-4 py-2 shadow-[0_1px_6px_rgba(60,64,67,0.08)] sm:px-6">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex min-w-0 items-center gap-2.5">
						<Link href="/forms" title={t("forms.backToForms")}>
							<img src={WORKSPACE_APP_ICONS.forms} alt="" className="h-8 w-8 shrink-0" />
						</Link>
						{/* Static label only: the title is edited in the form
						    header card below — two editable copies of the same
						    title read as a duplicate. */}
						<span
							title={form?.title ?? t("forms.untitledForm")}
							className="min-w-0 max-w-[260px] truncate px-2 py-1 text-base font-medium text-fg"
						>
							{form?.title || t("forms.untitledForm")}
						</span>
						{savedNotice && <span className="text-xs font-medium text-emerald-600">{savedNotice}</span>}
					</div>
					<div className="flex items-center gap-2">
						<Link
							href={`/f/${formId}`}
							target="_blank"
							className="whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted"
						>
							{t("drive.preview")}
						</Link>
						<button
							type="button"
							onClick={() => {
								void navigator.clipboard?.writeText(publicUrl).then(() => {
									setCopied(true);
									toast.success(t("forms.linkCopied"), { id: "form-link-copied" });
									setTimeout(() => setCopied(false), 1800);
								}).catch(() => undefined);
							}}
							className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted"
						>
							{copied ? <Check size={13} className="text-emerald-500" /> : <Copy size={13} />}
							{copied ? t("forms.linkCopied") : t("drive.copyLink")}
						</button>
						{form && (
							<SaveAsTemplateButton
								kind="form"
								label={t("workspace.saveAsTemplate")}
								defaultName={form.title}
								defaultDescription={form.description}
								getContent={() =>
									JSON.stringify({
										description: form.description,
										fields: form.fields.map((f) => ({
											...f,
											scaleMinLabel: f.scaleMinLabel?.trim() || undefined,
											scaleMaxLabel: f.scaleMaxLabel?.trim() || undefined,
										})),
										themeColor: form.themeColor,
									})
								}
								className="whitespace-nowrap rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg-body transition-[transform,background-color] duration-150 hover:bg-surface-muted active:scale-[0.97]"
							/>
						)}
						<button
							type="button"
							disabled={saving || !form}
							onClick={() => void saveForm()}
							className="whitespace-nowrap rounded-full bg-violet-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
						>
							{saving ? t("workspace.status.saving") : t("common.save")}
						</button>
						<WorkspaceAppControls />
					</div>
				</div>

				{/* Google Forms center tabs */}
				<div className="mt-2 flex items-center justify-center gap-6">
					<button
						type="button"
						onClick={() => setTab("questions")}
						className={`border-b-2 pb-1.5 text-xs font-semibold transition-colors ${tab === "questions" ? "border-violet-600 text-violet-600 dark:border-violet-400 dark:text-violet-300" : "border-transparent text-fg-muted hover:text-fg"}`}
					>
						{t("forms.questions")}
					</button>
					<button
						type="button"
						onClick={() => {
							setTab("responses");
							void load();
						}}
						className={`inline-flex items-center gap-1.5 border-b-2 pb-1.5 text-xs font-semibold transition-colors ${tab === "responses" ? "border-violet-600 text-violet-600 dark:border-violet-400 dark:text-violet-300" : "border-transparent text-fg-muted hover:text-fg"}`}
					>
						{t("forms.responses")}
						<span className="rounded-full bg-surface-muted px-1.5 py-0.5 text-[10px] text-fg">{responsesTotal}</span>
					</button>
				</div>
			</header>

			<main className="mx-auto max-w-3xl px-4 py-6">
				{error && (
					<div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
						{error}
					</div>
				)}
				{loading || !form ? (
					<p className="text-sm text-fg-muted">{t("forms.loadingForm")}</p>
				) : tab === "questions" ? (
					<div className="space-y-4">
						{/* Form Header Card */}
						<div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-2xs">
							<div className="h-2.5 w-full" style={{ backgroundColor: form.themeColor }} />
							<div className="space-y-3 p-6">
								<input
									value={form.title}
									onChange={(e) => setForm({ ...form, title: e.target.value })}
									placeholder={t("forms.titlePlaceholder")}
									className="w-full border-b border-transparent bg-transparent pb-1 text-2xl font-semibold text-fg outline-none focus:border-violet-500"
								/>
								<textarea
									rows={2}
									value={form.description}
									onChange={(e) => setForm({ ...form, description: e.target.value })}
									placeholder={t("forms.descriptionPlaceholder")}
									className="w-full resize-none bg-transparent text-sm text-fg-body outline-none placeholder:text-fg-muted"
								/>
								<div className="flex items-center gap-2 pt-1">
									<span className="text-xs text-fg-muted">{t("forms.theme")}</span>
									{THEME_COLORS.map((color) => (
										<button
											key={color}
											type="button"
											aria-label={`${t("forms.theme")}: ${color}`}
											aria-pressed={form.themeColor === color}
											onClick={() => setForm({ ...form, themeColor: color })}
											className={`h-5 w-5 rounded-full transition-transform hover:scale-110 ${form.themeColor === color ? "ring-2 ring-fg ring-offset-2 ring-offset-surface" : ""}`}
											style={{ backgroundColor: color }}
										/>
									))}
								</div>
								<QuizSettingsPanel form={form} locale={locale} onChange={(settings) => setForm({ ...form, settings })} />
							</div>
						</div>

						<FormsAiPanel formId={formId} locale={locale} onAppendFields={(fields) => setForm((prev) => (prev ? { ...prev, fields: [...prev.fields, ...fields] } : prev))} onError={showError} />

						{/* Questions */}
						{form.fields.map((field, idx) => (
							<div
								key={field.id}
								className="rounded-2xl border border-line bg-surface p-5 shadow-2xs"
								onContextMenu={(event) => {
									// Text fields keep the native menu (spellcheck/paste).
									if ((event.target as Element).closest("input, textarea, select, [contenteditable]")) return;
									event.preventDefault();
									event.stopPropagation();
									openContextMenu({
										x: event.clientX,
										y: event.clientY,
										label: field.label,
										items: [
											{ label: t("forms.duplicateQuestion"), icon: <Copy size={15} />, onSelect: () => duplicateField(idx) },
											{ label: t("forms.moveUp"), icon: <ArrowUp size={15} />, disabled: idx === 0, onSelect: () => moveField(idx, -1) },
											{ label: t("forms.moveDown"), icon: <ArrowDown size={15} />, disabled: idx >= form.fields.length - 1, onSelect: () => moveField(idx, 1) },
											{ separator: true },
											{ label: field.required ? t("contextMenu.markOptional") : t("contextMenu.markRequired"), icon: <Check size={15} />, onSelect: () => updateField(idx, { required: !field.required }) },
											...(field.type === "multiple_choice" || field.type === "checkboxes" || field.type === "dropdown"
												? [{ label: t("forms.addOption"), icon: <Plus size={15} />, onSelect: () => updateField(idx, { options: [...(field.options ?? []), t("forms.option", { number: (field.options?.length ?? 0) + 1 })] }) }]
												: []),
											{ label: t("docs.insertImage"), icon: <ImageIcon size={15} />, onSelect: () => setImagePickerFieldIdx(idx) },
											...(field.imageUrl
												? [{ label: t("contextMenu.deleteImage"), icon: <Trash2 size={15} />, onSelect: () => updateField(idx, { imageUrl: undefined }) }]
												: []),
											{ label: t("forms.addQuestion"), icon: <Plus size={15} />, onSelect: addQuestion },
											{ separator: true },
											{ label: t("forms.deleteQuestion"), icon: <Trash2 size={15} />, danger: true, disabled: form.fields.length <= 1, onSelect: () => deleteField(idx) },
										],
									});
								}}
							>
								<div className="flex flex-wrap items-center gap-3">
									<input
										value={field.label}
										onChange={(e) => updateField(idx, { label: e.target.value })}
										placeholder={t("forms.questionPlaceholder")}
										className="min-w-0 flex-1 rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm font-medium text-fg outline-none focus:border-violet-500"
									/>
									<Select
										value={field.type}
										onChange={(e) => updateField(idx, { type: e.target.value as FormFieldType })}
										className="h-9 px-1 text-xs font-medium"
									>
										{FIELD_TYPES.map((ft) => (
											<option key={ft.value} value={ft.value}>{ft.labelKey ? t(ft.labelKey) : w1(locale, "forms.type.fileUpload")}</option>
										))}
									</Select>
									<button
										type="button"
										onClick={() => setImagePickerFieldIdx(idx)}
										title={t("docs.insertImage")}
										aria-label={t("docs.insertImage")}
										className="rounded-lg border border-line p-2 text-fg-muted hover:bg-surface-subtle hover:text-fg"
									>
										<ImageIcon size={14} />
									</button>
								</div>

								{field.imageUrl && (
									<div className="relative mt-3 inline-block max-w-md overflow-hidden rounded-xl border border-line">
										{/* eslint-disable-next-line @next/next/no-img-element */}
										<img src={field.imageUrl} alt="" className="max-h-52 w-full object-contain" />
										<button
											type="button"
											onClick={() => updateField(idx, { imageUrl: undefined })}
											title={t("contextMenu.deleteImage")}
											aria-label={t("contextMenu.deleteImage")}
											className="absolute top-1.5 right-1.5 rounded-full bg-black/65 px-2 py-0.5 text-xs text-white"
										>
											×
										</button>
									</div>
								)}

								{(field.type === "multiple_choice" || field.type === "checkboxes" || field.type === "dropdown") && (
									<div className="mt-3 space-y-2 pl-1">
										{(field.options ?? []).map((opt, optIdx) => (
											<div key={optIdx} className="flex items-center gap-2">
												<input
													value={opt}
													onChange={(e) => {
														const nextOpts = [...(field.options ?? [])];
														nextOpts[optIdx] = e.target.value;
														updateField(idx, { options: nextOpts });
													}}
													className="min-w-0 flex-1 rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-fg outline-none focus:border-violet-500"
												/>
												<button
													type="button"
													disabled={(field.options?.length ?? 0) <= 1}
												aria-label={t("forms.deleteOption")}
													onClick={() => updateField(idx, { options: (field.options ?? []).filter((_, i) => i !== optIdx) })}
													className="rounded p-1 text-fg-muted hover:text-red-600 disabled:opacity-30"
												>
													<Trash2 size={13} />
												</button>
											</div>
										))}
										<button
											type="button"
											onClick={() => updateField(idx, { options: [...(field.options ?? []), t("forms.option", { number: (field.options?.length ?? 0) + 1 })] })}
											className="text-xs font-medium text-violet-600 hover:underline dark:text-violet-300"
										>
											{t("forms.addOption")}
										</button>
									</div>
								)}

								{field.type === "rating" && (
									<div className="mt-3 flex flex-wrap gap-2 pl-1">
										<input
											value={field.scaleMinLabel ?? ""}
											maxLength={100}
											onChange={(e) => updateField(idx, { scaleMinLabel: e.target.value })}
											placeholder={t("forms.scaleMinLabelPlaceholder")}
											aria-label={t("forms.scaleMinLabelPlaceholder")}
											className="min-w-0 flex-1 basis-40 rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-fg outline-none focus:border-violet-500"
										/>
										<input
											value={field.scaleMaxLabel ?? ""}
											maxLength={100}
											onChange={(e) => updateField(idx, { scaleMaxLabel: e.target.value })}
											placeholder={t("forms.scaleMaxLabelPlaceholder")}
											aria-label={t("forms.scaleMaxLabelPlaceholder")}
											className="min-w-0 flex-1 basis-40 rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-fg outline-none focus:border-violet-500"
										/>
									</div>
								)}

								<FieldWave1Controls field={field} quizEnabled={Boolean(form.settings?.quizEnabled)} locale={locale} onChange={(patch) => updateField(idx, patch)} />
							<div className="mt-4 flex items-center justify-between border-t border-line pt-3 text-xs text-fg-muted">
									<label className="flex cursor-pointer items-center gap-2">
										<Checkbox
											checked={field.required}
											onChange={(e) => updateField(idx, { required: e.target.checked })}
										/>
										{t("forms.required")}
									</label>
									<div className="flex items-center gap-1">
										<button type="button" disabled={idx === 0} onClick={() => moveField(idx, -1)} className="rounded p-1 hover:bg-surface-muted disabled:opacity-30" title={t("forms.moveUp")}>
											<ArrowUp size={14} />
										</button>
										<button type="button" disabled={idx >= form.fields.length - 1} onClick={() => moveField(idx, 1)} className="rounded p-1 hover:bg-surface-muted disabled:opacity-30" title={t("forms.moveDown")}>
											<ArrowDown size={14} />
										</button>
										<button type="button" onClick={() => duplicateField(idx)} className="rounded p-1 hover:bg-surface-muted" title={t("forms.duplicateQuestion")} aria-label={t("forms.duplicateQuestion")}>
											<Copy size={14} />
										</button>
										<button type="button" disabled={form.fields.length <= 1} onClick={() => deleteField(idx)} className="rounded p-1 hover:bg-red-500/10 hover:text-red-600 disabled:opacity-30" title={t("forms.deleteQuestion")} aria-label={t("forms.deleteQuestion")}>
											<Trash2 size={14} />
										</button>
									</div>
								</div>
							</div>
						))}

						<button
							type="button"
							onClick={addQuestion}
							className="flex w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-line bg-surface py-3.5 text-sm font-medium text-fg-body transition-colors hover:border-violet-500 hover:text-violet-600"
						>
							<Plus size={16} /> {t("forms.addQuestion")}
						</button>
					</div>
				) : (
					<div className="space-y-4">
						<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-5">
							<div>
								<h2 className="text-lg font-semibold text-fg">{t("forms.responsesCount", { count: responses.length })}</h2>
								<p className="text-xs text-fg-muted">{t("forms.publicLink")} <span className="font-mono">{publicUrl}</span></p>
							</div>
							<div className="flex items-center gap-3">
								<label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-fg">
									<Checkbox
										checked={form.acceptingResponses}
										onChange={(e) => {
											const updated = { ...form, acceptingResponses: e.target.checked };
											setForm(updated);
											void saveForm(updated);
										}}
									/>
									{t("forms.acceptingResponses")}
								</label>
								<button
									type="button"
									disabled={responses.length === 0}
									onClick={exportCsv}
									className="inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted disabled:opacity-40"
								>
									<Download size={13} /> {t("forms.exportCsv")}
								</button>
							</div>
						</div>

						<ResponsesWave1Panel form={form} responses={responses} locale={locale} onReload={() => void load()} onError={showError} />

						{responses.length > 0 && (
							<div className="flex items-center gap-1 self-start rounded-full border border-line bg-surface p-1" role="group" aria-label={t("forms.analytics.title")}>
								<button
									type="button"
									aria-pressed={responsesView === "summary"}
									onClick={() => setResponsesView("summary")}
									className={`rounded-full px-3 py-1 text-xs font-medium ${responsesView === "summary" ? "bg-violet-600 text-white" : "text-fg-muted hover:text-fg"}`}
								>
									{t("forms.analytics.viewSummary")}
								</button>
								<button
									type="button"
									aria-pressed={responsesView === "table"}
									onClick={() => setResponsesView("table")}
									className={`rounded-full px-3 py-1 text-xs font-medium ${responsesView === "table" ? "bg-violet-600 text-white" : "text-fg-muted hover:text-fg"}`}
								>
									{t("forms.analytics.viewTable")}
								</button>
							</div>
						)}

						{responses.length === 0 ? (
							<div className="rounded-2xl border border-line bg-surface p-8 text-center text-sm text-fg-muted">
								{t("forms.analytics.waiting")}
							</div>
						) : responsesView === "summary" ? (
							<div className="space-y-4">
								<p className="text-xs text-fg-muted">{t("forms.analytics.title")}</p>
								{form.fields.map((field) => {
									const summary = summarizeFieldResponses(field, responses);
									return (
										<section key={field.id} className="rounded-2xl border border-line bg-surface p-5">
											<div className="flex flex-wrap items-baseline justify-between gap-2">
												<h3 className="min-w-0 break-words text-sm font-semibold text-fg">{field.label}</h3>
												<span className="shrink-0 text-xs text-fg-muted">{t("forms.analytics.answered", { count: summary.answered })}</span>
											</div>
											{summary.answered === 0 ? (
												<p className="mt-3 text-sm text-fg-muted">{summary.kind === "text" ? t("forms.analytics.noTextAnswers") : t("forms.analytics.noAnswers")}</p>
											) : summary.kind === "text" ? (
												<ul className="mt-3 space-y-2">
													{summary.entries.map((entry, i) => (
														<li
														key={i}
														className="flex items-start justify-between gap-3 rounded-lg bg-surface-subtle px-3 py-2 text-sm text-fg"
														onContextMenu={(event) => {
															event.preventDefault();
															event.stopPropagation();
															openContextMenu({
																x: event.clientX,
																y: event.clientY,
																label: field.label,
																items: [
																	{ label: t("contextMenu.copyText"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(entry.text).catch(() => undefined) },
																	{ label: t("forms.exportCsv"), icon: <Download size={15} />, onSelect: exportCsv },
																],
															});
														}}
													>
															<span className="min-w-0 break-words">{entry.text}</span>
															<span className="shrink-0 text-[11px] text-fg-muted">{new Date(entry.submittedAt).toLocaleDateString(locale)}</span>
														</li>
													))}
												</ul>
											) : (
												<div className="mt-3 space-y-2.5">
													{summary.kind === "rating" && summary.average !== null && (
														<p className="text-sm text-fg-body">
															{t("forms.analytics.average", { average: new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(summary.average) })}
														</p>
													)}
													{summary.rows.map((row) => (
														<div key={String(row.value)}>
															<div className="mb-1 flex items-baseline justify-between gap-3 text-xs">
																<span className="min-w-0 break-words text-fg">
																	{row.value}
																	{summary.kind === "rating" && row.value === 1 && field.scaleMinLabel ? <span className="text-fg-muted"> · {field.scaleMinLabel}</span> : null}
																	{summary.kind === "rating" && row.value === 5 && field.scaleMaxLabel ? <span className="text-fg-muted"> · {field.scaleMaxLabel}</span> : null}
																</span>
																<span className="shrink-0 text-fg-muted">{row.count} ({Math.round(row.percent)} %)</span>
															</div>
															<div className="h-2.5 overflow-hidden rounded-full bg-surface-muted" role="img" aria-label={`${row.value}: ${row.count} (${Math.round(row.percent)} %)`}>
																<div className="h-full rounded-full bg-violet-600 dark:bg-violet-400" style={{ width: `${row.percent}%` }} />
															</div>
														</div>
													))}
													{field.type === "checkboxes" && <p className="text-[11px] text-fg-muted">{t("forms.analytics.checkboxesHint")}</p>}
												</div>
											)}
										</section>
									);
								})}
							</div>
						) : (
							<div className="overflow-x-auto rounded-2xl border border-line bg-surface">
								<table className="w-full border-collapse text-left text-xs">
									<thead>
										<tr className="border-b border-line bg-surface-subtle text-fg-muted">
											<th className="px-4 py-2.5 font-semibold">{t("forms.submitted")}</th>
											{form.fields.map((f) => (
												<th key={f.id} className="px-4 py-2.5 font-semibold">{f.label}</th>
											))}
										</tr>
									</thead>
									<tbody className="divide-y divide-line">
										{responses.map((r) => (
											<tr
												key={r.id}
												onContextMenu={(event) => {
													event.preventDefault();
													event.stopPropagation();
													const text = form.fields.map((f) => `${f.label}: ${Array.isArray(r.answers[f.id]) ? (r.answers[f.id] as string[]).join(", ") : (r.answers[f.id] || "—")}`).join("\n");
													openContextMenu({
														x: event.clientX,
														y: event.clientY,
														label: new Date(r.submittedAt).toLocaleString(locale),
														items: [
															{ label: t("contextMenu.copyResponse"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(text).catch(() => undefined) },
															{ label: t("forms.exportCsv"), icon: <Download size={15} />, onSelect: exportCsv },
														],
													});
												}}
											>
												<td className="whitespace-nowrap px-4 py-2.5 text-fg-muted">{new Date(r.submittedAt).toLocaleString(locale)}</td>
												{form.fields.map((f) => {
													const v = r.answers[f.id];
													return (
														<td key={f.id} className="px-4 py-2.5 text-fg">
															{Array.isArray(v) ? v.join(", ") : (v || "—")}
														</td>
													);
												})}
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</div>
				)}
			</main>
			<WorkspaceImagePicker
				open={imagePickerFieldIdx !== null}
				onClose={() => setImagePickerFieldIdx(null)}
				contextType="form"
				contextId={formId}
				onPick={(img) => {
					if (imagePickerFieldIdx !== null) {
						updateField(imagePickerFieldIdx, { imageUrl: img.url });
					}
				}}
			/>
		</div>
	);
}
