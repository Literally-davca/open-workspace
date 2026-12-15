"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Check, Copy, Download, Plus, Trash2 } from "@/components/icons";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { responsesToCsv, type FormField, type FormFieldType, type FormResponseItem, type WorkspaceForm } from "@/lib/workspace/forms";

const FIELD_TYPES: { value: FormFieldType; label: string }[] = [
	{ value: "short_text", label: "Short answer" },
	{ value: "paragraph", label: "Paragraph" },
	{ value: "multiple_choice", label: "Multiple choice" },
	{ value: "checkboxes", label: "Checkboxes" },
	{ value: "dropdown", label: "Dropdown" },
	{ value: "email", label: "Email" },
	{ value: "rating", label: "Rating (1–5)" },
];

const THEME_COLORS = ["#7c3aed", "#2563eb", "#059669", "#d97706", "#dc2626", "#475569"];

export default function FormBuilderPage() {
	const params = useParams<{ id: string }>();
	const formId = params?.id ?? "";
	const [form, setForm] = useState<WorkspaceForm | null>(null);
	const [responses, setResponses] = useState<FormResponseItem[]>([]);
	const [tab, setTab] = useState<"questions" | "responses">("questions");
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [savedNotice, setSavedNotice] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const res = await authFetch(`/api/workspace/forms/${encodeURIComponent(formId)}`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = (await res.json()) as { form: WorkspaceForm; responses?: FormResponseItem[] };
			setForm(data.form);
			setResponses(data.responses ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load form");
		} finally {
			setLoading(false);
		}
	}, [formId]);

	useEffect(() => {
		if (formId) void load();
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
					title: target.title.trim() || "Untitled form",
					description: target.description,
					fields: target.fields,
					acceptingResponses: target.acceptingResponses,
					themeColor: target.themeColor,
				}),
			});
			if (!res.ok) throw new Error(`Save failed (HTTP ${res.status})`);
			setSavedNotice("Saved");
			setTimeout(() => setSavedNotice(null), 1800);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Save failed");
		} finally {
			setSaving(false);
		}
	}

	function addQuestion() {
		if (!form) return;
		const nextField: FormField = {
			id: `q_${Date.now().toString(36)}`,
			type: "short_text",
			label: "Untitled question",
			required: false,
		};
		setForm({ ...form, fields: [...form.fields, nextField] });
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
				merged.options = ["Option 1", "Option 2"];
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
		<div className="min-h-dvh bg-canvas text-fg lg:pr-12">
			<header className="sticky top-0 z-20 border-b border-line bg-surface px-4 py-2 sm:px-6">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex min-w-0 items-center gap-2.5">
						<Link href="/forms" title="Back to Forms">
							<img src={WORKSPACE_APP_ICONS.forms} alt="" className="h-8 w-8 shrink-0" />
						</Link>
						<input
							value={form?.title ?? "Untitled form"}
							onChange={(e) => form && setForm({ ...form, title: e.target.value })}
							className="min-w-0 max-w-[260px] rounded px-2 py-1 text-base font-medium text-fg outline-none hover:bg-surface-muted focus:ring-2 focus:ring-violet-500"
						/>
						{savedNotice && <span className="text-xs font-medium text-emerald-600">{savedNotice}</span>}
					</div>
					<div className="flex items-center gap-2">
						<Link
							href={`/f/${formId}`}
							target="_blank"
							className="whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted"
						>
							Preview
						</Link>
						<button
							type="button"
							onClick={() => {
								void navigator.clipboard.writeText(publicUrl);
								setCopied(true);
								setTimeout(() => setCopied(false), 1800);
							}}
							className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted"
						>
							{copied ? <Check size={13} className="text-emerald-500" /> : <Copy size={13} />}
							{copied ? "Link copied" : "Copy link"}
						</button>
						<button
							type="button"
							disabled={saving || !form}
							onClick={() => void saveForm()}
							className="whitespace-nowrap rounded-full bg-violet-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
						>
							{saving ? "Saving…" : "Save"}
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
						Questions
					</button>
					<button
						type="button"
						onClick={() => {
							setTab("responses");
							void load();
						}}
						className={`inline-flex items-center gap-1.5 border-b-2 pb-1.5 text-xs font-semibold transition-colors ${tab === "responses" ? "border-violet-600 text-violet-600 dark:border-violet-400 dark:text-violet-300" : "border-transparent text-fg-muted hover:text-fg"}`}
					>
						Responses
						<span className="rounded-full bg-surface-muted px-1.5 py-0.5 text-[10px] text-fg">{responses.length}</span>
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
					<p className="text-sm text-fg-muted">Loading form…</p>
				) : tab === "questions" ? (
					<div className="space-y-4">
						{/* Form Header Card */}
						<div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-2xs">
							<div className="h-2.5 w-full" style={{ backgroundColor: form.themeColor }} />
							<div className="space-y-3 p-6">
								<input
									value={form.title}
									onChange={(e) => setForm({ ...form, title: e.target.value })}
									placeholder="Form title"
									className="w-full border-b border-transparent bg-transparent pb-1 text-2xl font-semibold text-fg outline-none focus:border-violet-500"
								/>
								<textarea
									rows={2}
									value={form.description}
									onChange={(e) => setForm({ ...form, description: e.target.value })}
									placeholder="Form description (optional)"
									className="w-full resize-none bg-transparent text-sm text-fg-body outline-none placeholder:text-fg-muted"
								/>
								<div className="flex items-center gap-2 pt-1">
									<span className="text-xs text-fg-muted">Theme:</span>
									{THEME_COLORS.map((color) => (
										<button
											key={color}
											type="button"
											onClick={() => setForm({ ...form, themeColor: color })}
											className={`h-5 w-5 rounded-full transition-transform hover:scale-110 ${form.themeColor === color ? "ring-2 ring-fg ring-offset-2 ring-offset-surface" : ""}`}
											style={{ backgroundColor: color }}
										/>
									))}
								</div>
							</div>
						</div>

						{/* Questions */}
						{form.fields.map((field, idx) => (
							<div key={field.id} className="rounded-2xl border border-line bg-surface p-5 shadow-2xs">
								<div className="flex flex-wrap items-center gap-3">
									<input
										value={field.label}
										onChange={(e) => updateField(idx, { label: e.target.value })}
										placeholder="Question text"
										className="min-w-0 flex-1 rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm font-medium text-fg outline-none focus:border-violet-500"
									/>
									<select
										value={field.type}
										onChange={(e) => updateField(idx, { type: e.target.value as FormFieldType })}
										className="rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-fg"
									>
										{FIELD_TYPES.map((ft) => (
											<option key={ft.value} value={ft.value}>{ft.label}</option>
										))}
									</select>
								</div>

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
													onClick={() => updateField(idx, { options: (field.options ?? []).filter((_, i) => i !== optIdx) })}
													className="rounded p-1 text-fg-muted hover:text-red-600 disabled:opacity-30"
												>
													<Trash2 size={13} />
												</button>
											</div>
										))}
										<button
											type="button"
											onClick={() => updateField(idx, { options: [...(field.options ?? []), `Option ${(field.options?.length ?? 0) + 1}`] })}
											className="text-xs font-medium text-violet-600 hover:underline dark:text-violet-300"
										>
											+ Add option
										</button>
									</div>
								)}

								<div className="mt-4 flex items-center justify-between border-t border-line pt-3 text-xs text-fg-muted">
									<label className="flex cursor-pointer items-center gap-2">
										<input
											type="checkbox"
											checked={field.required}
											onChange={(e) => updateField(idx, { required: e.target.checked })}
										/>
										Required
									</label>
									<div className="flex items-center gap-1">
										<button type="button" disabled={idx === 0} onClick={() => moveField(idx, -1)} className="rounded p-1 hover:bg-surface-muted disabled:opacity-30" title="Move up">
											<ArrowUp size={14} />
										</button>
										<button type="button" disabled={idx >= form.fields.length - 1} onClick={() => moveField(idx, 1)} className="rounded p-1 hover:bg-surface-muted disabled:opacity-30" title="Move down">
											<ArrowDown size={14} />
										</button>
										<button type="button" disabled={form.fields.length <= 1} onClick={() => deleteField(idx)} className="rounded p-1 hover:bg-red-500/10 hover:text-red-600 disabled:opacity-30" title="Delete question">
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
							<Plus size={16} /> Add question
						</button>
					</div>
				) : (
					<div className="space-y-4">
						<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-5">
							<div>
								<h2 className="text-lg font-semibold text-fg">{responses.length} {responses.length === 1 ? "response" : "responses"}</h2>
								<p className="text-xs text-fg-muted">Public link: <span className="font-mono">{publicUrl}</span></p>
							</div>
							<div className="flex items-center gap-3">
								<label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-fg">
									<input
										type="checkbox"
										checked={form.acceptingResponses}
										onChange={(e) => {
											const updated = { ...form, acceptingResponses: e.target.checked };
											setForm(updated);
											void saveForm(updated);
										}}
									/>
									Accepting responses
								</label>
								<button
									type="button"
									disabled={responses.length === 0}
									onClick={exportCsv}
									className="inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted disabled:opacity-40"
								>
									<Download size={13} /> Export CSV
								</button>
							</div>
						</div>

						{responses.length === 0 ? (
							<div className="rounded-2xl border border-line bg-surface p-8 text-center text-sm text-fg-muted">
								Waiting for responses. Share the public link above to start collecting submissions.
							</div>
						) : (
							<div className="overflow-x-auto rounded-2xl border border-line bg-surface">
								<table className="w-full border-collapse text-left text-xs">
									<thead>
										<tr className="border-b border-line bg-surface-subtle text-fg-muted">
											<th className="px-4 py-2.5 font-semibold">Submitted</th>
											{form.fields.map((f) => (
												<th key={f.id} className="px-4 py-2.5 font-semibold">{f.label}</th>
											))}
										</tr>
									</thead>
									<tbody className="divide-y divide-line">
										{responses.map((r) => (
											<tr key={r.id}>
												<td className="whitespace-nowrap px-4 py-2.5 text-fg-muted">{new Date(r.submittedAt).toLocaleString()}</td>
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
		</div>
	);
}
