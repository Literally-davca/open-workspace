"use client";

import { useEffect, useState } from "react";
import { Checkbox, Select } from "@/design-system";
import { authFetch } from "@/lib/auth/client";
import type { FormField, FormResponseItem, FormSettings, WorkspaceForm } from "@/lib/workspace/forms";
import { decodeFileAnswer } from "@/lib/workspace/forms";
import { w1 } from "@/lib/workspace/forms-admin-i18n";

/** Wave 1 builder panels: quiz settings, per-question grading/upload config, AI, manual grading. */

const inputClass =
	"w-full rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-fg outline-none focus:border-violet-500";
const labelClass = "block text-[11px] font-medium text-fg-muted";

export function QuizSettingsPanel({
	form,
	locale,
	onChange,
}: {
	form: WorkspaceForm;
	locale: string;
	onChange: (settings: FormSettings) => void;
}) {
	const settings = form.settings ?? { quizEnabled: false, releaseResults: "after_review" as const };
	return (
		<div className="space-y-2 border-t border-line pt-3">
			<label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-fg">
				<Checkbox
					checked={settings.quizEnabled}
					onChange={(e) => onChange({ ...settings, quizEnabled: e.target.checked })}
				/>
				{w1(locale, "forms.quiz.enable")}
			</label>
			{settings.quizEnabled && (
				<label className={labelClass}>
					{w1(locale, "forms.quiz.release")}
					<Select
						value={settings.releaseResults}
						onChange={(e) =>
							onChange({ ...settings, releaseResults: e.target.value as FormSettings["releaseResults"] })
						}
						className="mt-1 h-9 px-1 text-xs"
					>
						<option value="immediately">{w1(locale, "forms.quiz.releaseImmediately")}</option>
						<option value="after_review">{w1(locale, "forms.quiz.releaseAfterReview")}</option>
						<option value="never">{w1(locale, "forms.quiz.releaseNever")}</option>
					</Select>
				</label>
			)}
		</div>
	);
}

type SharedDriveOption = { id: string; name: string };

export function FieldWave1Controls({
	field,
	quizEnabled,
	locale,
	onChange,
}: {
	field: FormField;
	quizEnabled: boolean;
	locale: string;
	onChange: (patch: Partial<FormField>) => void;
}) {
	const [drives, setDrives] = useState<SharedDriveOption[]>([]);
	useEffect(() => {
		if (field.type !== "file_upload") return;
		let active = true;
		void authFetch("/api/drive/shared-drives")
			.then((res) => (res.ok ? res.json() : { sharedDrives: [] }))
			.then((data) => {
				const parsed = data as { sharedDrives?: SharedDriveOption[] };
				if (active) setDrives(parsed.sharedDrives ?? []);
			})
			.catch(() => undefined);
		return () => {
			active = false;
		};
	}, [field.type]);

	return (
		<div className="mt-3 space-y-3 border-t border-line pt-3">
			{field.type === "file_upload" && (
				<div className="grid gap-2 sm:grid-cols-2">
					<label className={labelClass}>
						{w1(locale, "forms.upload.sharedDrive")}
						<Select
							value={field.upload?.sharedDriveId ?? ""}
							onChange={(e) =>
								onChange({
									upload: {
										sharedDriveId: e.target.value,
										folderId: field.upload?.folderId,
										maxFiles: field.upload?.maxFiles ?? 1,
										maxSizeMb: field.upload?.maxSizeMb ?? 10,
										allowedExtensions: field.upload?.allowedExtensions ?? [],
									},
								})
							}
							className="mt-1 h-9 w-full px-1 text-xs"
						>
							<option value="">{w1(locale, "forms.upload.chooseDrive")}</option>
							{drives.map((drive) => (
								<option key={drive.id} value={drive.id}>
									{drive.name}
								</option>
							))}
						</Select>
					</label>
					<label className={labelClass}>
						{w1(locale, "forms.upload.folderId")}
						<input
							value={field.upload?.folderId ?? ""}
							onChange={(e) =>
								field.upload &&
								onChange({ upload: { ...field.upload, folderId: e.target.value.trim() || undefined } })
							}
							className={`${inputClass} mt-1`}
						/>
					</label>
					<label className={labelClass}>
						{w1(locale, "forms.upload.maxFiles")}
						<input
							type="number"
							min={1}
							max={10}
							value={field.upload?.maxFiles ?? 1}
							onChange={(e) =>
								field.upload &&
								onChange({ upload: { ...field.upload, maxFiles: Math.max(1, Math.min(10, Number(e.target.value) || 1)) } })
							}
							className={`${inputClass} mt-1`}
						/>
					</label>
					<label className={labelClass}>
						{w1(locale, "forms.upload.maxSizeMb")}
						<input
							type="number"
							min={1}
							max={100}
							value={field.upload?.maxSizeMb ?? 10}
							onChange={(e) =>
								field.upload &&
								onChange({ upload: { ...field.upload, maxSizeMb: Math.max(1, Math.min(100, Number(e.target.value) || 10)) } })
							}
							className={`${inputClass} mt-1`}
						/>
					</label>
					<label className={`${labelClass} sm:col-span-2`}>
						{w1(locale, "forms.upload.extensions")}
						<input
							value={(field.upload?.allowedExtensions ?? []).join(", ")}
							onChange={(e) =>
								field.upload &&
								onChange({
									upload: {
										...field.upload,
										allowedExtensions: e.target.value
											.split(",")
											.map((v) => v.trim().toLowerCase().replace(/^\./, ""))
											.filter(Boolean),
									},
								})
							}
							placeholder="pdf, png, docx"
							className={`${inputClass} mt-1`}
						/>
					</label>
				</div>
			)}
			{quizEnabled && (
				<div className="grid gap-2 sm:grid-cols-2">
					<label className={labelClass}>
						{w1(locale, "forms.quiz.points")}
						<input
							type="number"
							min={0}
							max={1000}
							step="0.5"
							value={field.points ?? 0}
							onChange={(e) => onChange({ points: Math.max(0, Number(e.target.value) || 0) })}
							className={`${inputClass} mt-1`}
						/>
					</label>
					<label className="flex cursor-pointer items-center gap-2 self-end pb-1 text-xs text-fg">
						<Checkbox
							checked={Boolean(field.manualReview)}
							onChange={(e) => onChange({ manualReview: e.target.checked })}
						/>
						{w1(locale, "forms.quiz.manualReview")}
					</label>
					{!field.manualReview && field.type !== "file_upload" && (
						<label className={`${labelClass} sm:col-span-2`}>
							{w1(locale, "forms.quiz.correctAnswers")}
							<textarea
								rows={2}
								value={(field.correctAnswers ?? []).join("\n")}
								onChange={(e) =>
									onChange({
										correctAnswers: e.target.value
											.split("\n")
											.map((v) => v.trim())
											.filter(Boolean),
									})
								}
								className={`${inputClass} mt-1`}
							/>
						</label>
					)}
					<label className={labelClass}>
						{w1(locale, "forms.quiz.feedbackCorrect")}
						<input
							value={field.feedbackCorrect ?? ""}
							onChange={(e) => onChange({ feedbackCorrect: e.target.value })}
							className={`${inputClass} mt-1`}
						/>
					</label>
					<label className={labelClass}>
						{w1(locale, "forms.quiz.feedbackIncorrect")}
						<input
							value={field.feedbackIncorrect ?? ""}
							onChange={(e) => onChange({ feedbackIncorrect: e.target.value })}
							className={`${inputClass} mt-1`}
						/>
					</label>
				</div>
			)}
		</div>
	);
}

export function FormsAiPanel({
	formId,
	locale,
	onAppendFields,
	onError,
}: {
	formId: string;
	locale: string;
	onAppendFields: (fields: FormField[]) => void;
	onError: (message: string) => void;
}) {
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [count, setCount] = useState(5);
	const [file, setFile] = useState<File | null>(null);

	async function generate() {
		if (!file) return;
		setBusy(true);
		setNotice(null);
		try {
			const body = new FormData();
			body.set("action", "questions-from-pdf");
			body.set("count", String(count));
			body.set("file", file);
			const res = await authFetch(`/api/workspace/forms/${encodeURIComponent(formId)}/ai`, {
				method: "POST",
				body,
			});
			const data = (await res.json().catch(() => ({}))) as { fields?: FormField[]; error?: string };
			if (!res.ok || !data.fields) throw new Error(data.error || w1(locale, "forms.ai.failed"));
			onAppendFields(data.fields);
			setNotice(w1(locale, "forms.ai.appended", { count: data.fields.length }));
		} catch (err) {
			onError(err instanceof Error ? err.message : w1(locale, "forms.ai.failed"));
		} finally {
			setBusy(false);
		}
	}

	return (
		<section className="rounded-2xl border border-line bg-surface p-5">
			<h2 className="text-sm font-semibold text-fg">
				{w1(locale, "forms.ai.title")} — {w1(locale, "forms.ai.fromPdf")}
			</h2>
			<p className="mt-1 text-xs text-fg-muted">{w1(locale, "forms.ai.fromPdfHint")}</p>
			<div className="mt-3 flex flex-wrap items-center gap-2">
				<input
					type="file"
					accept="application/pdf,.pdf"
					aria-label={w1(locale, "forms.ai.fromPdf")}
					onChange={(e) => setFile(e.target.files?.[0] ?? null)}
					className="block max-w-full text-xs text-fg file:mr-3 file:rounded-full file:border-0 file:bg-surface-muted file:px-3.5 file:py-1.5 file:text-xs file:font-medium file:text-fg disabled:opacity-50"
				/>
				<input
					type="number"
					min={1}
					max={20}
					value={count}
					onChange={(e) => setCount(Math.max(1, Math.min(20, Number(e.target.value) || 5)))}
					aria-label={w1(locale, "forms.ai.generate")}
					className="w-16 rounded-lg border border-line bg-surface-subtle px-2 py-1.5 text-xs text-fg"
				/>
				<button
					type="button"
					disabled={busy || !file}
					onClick={() => void generate()}
					className="rounded-full bg-violet-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
				>
					{busy ? w1(locale, "forms.ai.generating") : w1(locale, "forms.ai.generate")}
				</button>
				{notice && <span className="text-xs text-emerald-600">{notice}</span>}
			</div>
		</section>
	);
}

export function ResponsesWave1Panel({
	form,
	responses,
	locale,
	onReload,
	onError,
}: {
	form: WorkspaceForm;
	responses: FormResponseItem[];
	locale: string;
	onReload: () => void;
	onError: (message: string) => void;
}) {
	const [busy, setBusy] = useState<string | null>(null);
	const [summary, setSummary] = useState<{ summary: string; citedResponseIds: string[] } | null>(null);
	const [draftScores, setDraftScores] = useState<Record<string, Record<string, string>>>({});
	const quiz = form.settings?.quizEnabled;

	async function releaseAll() {
		setBusy("release");
		try {
			const res = await authFetch(`/api/workspace/forms/${encodeURIComponent(form.id)}/release`, { method: "POST" });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			onReload();
		} catch (err) {
			onError(err instanceof Error ? err.message : w1(locale, "forms.ai.failed"));
		} finally {
			setBusy(null);
		}
	}

	async function gradeResponse(response: FormResponseItem, release: boolean) {
		const draft = draftScores[response.id] ?? {};
		const scores: Record<string, { earned: number }> = {};
		for (const [fieldId, value] of Object.entries(draft)) {
			const earned = Number(value);
			if (Number.isFinite(earned)) scores[fieldId] = { earned };
		}
		setBusy(response.id);
		try {
			const res = await authFetch(
				`/api/workspace/forms/${encodeURIComponent(form.id)}/responses/${encodeURIComponent(response.id)}`,
				{
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ scores, release }),
				},
			);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			onReload();
		} catch (err) {
			onError(err instanceof Error ? err.message : w1(locale, "forms.ai.failed"));
		} finally {
			setBusy(null);
		}
	}

	async function summarize() {
		setBusy("summary");
		try {
			const res = await authFetch(`/api/workspace/forms/${encodeURIComponent(form.id)}/ai`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "summarize" }),
			});
			const data = (await res.json().catch(() => ({}))) as {
				summary?: string;
				citedResponseIds?: string[];
				error?: string;
			};
			if (!res.ok || !data.summary) throw new Error(data.error || w1(locale, "forms.ai.failed"));
			setSummary({ summary: data.summary, citedResponseIds: data.citedResponseIds ?? [] });
		} catch (err) {
			onError(err instanceof Error ? err.message : w1(locale, "forms.ai.failed"));
		} finally {
			setBusy(null);
		}
	}

	const labelById = new Map(form.fields.map((f) => [f.id, f.label]));
	return (
		<section className="space-y-3 rounded-2xl border border-line bg-surface p-5">
			<div className="flex flex-wrap items-center gap-2">
				<button
					type="button"
					disabled={busy !== null || responses.length === 0}
					onClick={() => void summarize()}
					className="rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted disabled:opacity-40"
				>
					{busy === "summary" ? w1(locale, "forms.ai.generating") : w1(locale, "forms.ai.summarize")}
				</button>
				{quiz && (
					<button
						type="button"
						disabled={busy !== null || responses.length === 0}
						onClick={() => void releaseAll()}
						className="rounded-full bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-40"
					>
						{w1(locale, "forms.quiz.releaseResults")}
					</button>
				)}
			</div>
			{summary && (
				<div className="rounded-xl bg-surface-subtle p-4 text-sm text-fg">
					<p className="whitespace-pre-wrap">{summary.summary}</p>
					{summary.citedResponseIds.length > 0 && (
						<p className="mt-2 text-xs text-fg-muted">
							{w1(locale, "forms.ai.summarySources")}:{" "}
							{summary.citedResponseIds.map((responseId) => (
								<a
									key={responseId}
									href={`#response-${responseId}`}
									className="mr-2 font-mono text-violet-600 hover:underline dark:text-violet-300"
								>
									{responseId.slice(0, 12)}…
								</a>
							))}
						</p>
					)}
				</div>
			)}
			{quiz &&
				responses.map((response) => (
					<div key={response.id} id={`response-${response.id}`} className="rounded-xl border border-line p-4">
						<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
							<span className="font-mono text-fg-muted">{response.id}</span>
							{response.grade ? (
								<span className="font-medium text-fg">
									{w1(locale, "forms.quiz.score", {
										earned: response.grade.earned,
										max: response.grade.max,
										percent: response.grade.percent ?? 0,
									})}
									{response.grade.releasedAt ? ` · ${w1(locale, "forms.quiz.released")}` : ""}
								</span>
							) : (
								<span className="text-fg-muted">—</span>
							)}
						</div>
						{response.grade?.pendingManual && (
							<p className="mt-1 text-xs text-amber-600">{w1(locale, "forms.quiz.pendingReview")}</p>
						)}
						<div className="mt-2 space-y-2">
							{(response.grade?.fields ?? [])
								.filter((f) => f.status === "pending" || f.status === "manual")
								.map((fieldGrade) => {
									const answer = response.answers[fieldGrade.fieldId];
									const answerText = Array.isArray(answer)
										? answer
												.map((v) => decodeFileAnswer(v)?.name ?? v)
												.join(", ")
										: (answer ?? "");
									return (
										<div key={fieldGrade.fieldId} className="flex flex-wrap items-center gap-2 text-xs">
											<span className="min-w-0 flex-1">
												<span className="font-medium text-fg">{labelById.get(fieldGrade.fieldId)}</span>
												<span className="block break-words text-fg-muted">{answerText || "—"}</span>
											</span>
											<input
												type="number"
												min={0}
												max={fieldGrade.max}
												step="0.5"
												aria-label={`${w1(locale, "forms.quiz.points")} — ${labelById.get(fieldGrade.fieldId) ?? ""}`}
												value={draftScores[response.id]?.[fieldGrade.fieldId] ?? String(fieldGrade.earned)}
												onChange={(e) =>
													setDraftScores((prev) => ({
														...prev,
														[response.id]: { ...prev[response.id], [fieldGrade.fieldId]: e.target.value },
													}))
												}
												className="w-20 rounded-lg border border-line bg-surface-subtle px-2 py-1 text-xs text-fg"
											/>
											<span className="text-fg-muted">/ {fieldGrade.max}</span>
										</div>
									);
								})}
						</div>
						<div className="mt-3 flex gap-2">
							<button
								type="button"
								disabled={busy !== null}
								onClick={() => void gradeResponse(response, false)}
								className="rounded-full border border-line px-3 py-1 text-xs font-medium text-fg hover:bg-surface-muted disabled:opacity-40"
							>
								{w1(locale, "forms.quiz.gradeResponse")}
							</button>
							<button
								type="button"
								disabled={busy !== null}
								onClick={() => void gradeResponse(response, true)}
								className="rounded-full border border-line px-3 py-1 text-xs font-medium text-fg hover:bg-surface-muted disabled:opacity-40"
							>
								{w1(locale, "forms.quiz.gradeResponse")} + {w1(locale, "forms.quiz.releaseResults")}
							</button>
						</div>
					</div>
				))}
		</section>
	);
}
