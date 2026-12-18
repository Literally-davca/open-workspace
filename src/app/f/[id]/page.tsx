"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { Select, Checkbox, Radio } from "@/design-system";
import type { FormField } from "@/lib/workspace/forms";

type PublicForm = {
	id: string;
	title: string;
	description: string;
	fields: FormField[];
	acceptingResponses: boolean;
	themeColor: string;
};

export default function PublicFormResponderPage() {
	const { t } = useLanguage();
	const params = useParams<{ id: string }>();
	const formId = params?.id ?? "";
	const [form, setForm] = useState<PublicForm | null>(null);
	const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
	const [loading, setLoading] = useState(true);
	const [submitting, setSubmitting] = useState(false);
	const [submitted, setSubmitted] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let active = true;
		void fetch(`/api/workspace/forms/${encodeURIComponent(formId)}?public=1`)
			.then(async (res) => {
				const data = (await res.json().catch(() => ({}))) as { form?: PublicForm; error?: string };
				if (!res.ok || !data.form) throw new Error(data.error || t("forms.public.notFound"));
				if (active) setForm(data.form);
			})
			.catch((err) => {
				if (active) setError(err instanceof Error ? err.message : t("forms.public.notFound"));
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => { active = false; };
	}, [formId, t]);

	async function onSubmit(e: React.FormEvent) {
		e.preventDefault();
		if (!form) return;
		setSubmitting(true);
		setError(null);
		try {
			const res = await fetch(`/api/workspace/forms/${encodeURIComponent(formId)}/submit`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ answers }),
			});
			const data = (await res.json().catch(() => ({}))) as { error?: string };
			if (!res.ok) {
				setError(data.error || t("forms.public.submitFailed"));
				return;
			}
			setSubmitted(true);
		} catch {
			setError(t("forms.public.networkError"));
		} finally {
			setSubmitting(false);
		}
	}

	function toggleCheckbox(fieldId: string, option: string) {
		setAnswers((prev) => {
			const current = Array.isArray(prev[fieldId]) ? (prev[fieldId] as string[]) : [];
			const next = current.includes(option) ? current.filter((x) => x !== option) : [...current, option];
			return { ...prev, [fieldId]: next };
		});
	}

	return (
		<div className="min-h-dvh bg-canvas px-4 py-8 text-fg">
			<div className="mx-auto max-w-2xl space-y-4">
				{loading ? (
					<div className="rounded-2xl border border-line bg-surface p-8 text-center text-sm text-fg-muted">{t("forms.public.loading")}</div>
				) : !form ? (
					<div className="rounded-2xl border border-line bg-surface p-8 text-center text-sm text-red-600">{error || t("forms.public.notFound")}</div>
				) : submitted ? (
					<div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
						<div className="h-2.5 w-full" style={{ backgroundColor: form.themeColor }} />
						<div className="p-8">
							<h1 className="text-2xl font-semibold text-fg">{form.title}</h1>
							<p className="mt-2 text-sm text-fg-body">{t("forms.public.recorded")}</p>
							<button
								type="button"
								onClick={() => {
									setAnswers({});
									setSubmitted(false);
								}}
								className="mt-5 text-xs font-medium text-violet-600 hover:underline dark:text-violet-300"
							>
								{t("forms.public.submitAnother")}
							</button>
						</div>
					</div>
				) : !form.acceptingResponses ? (
					<div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
						<div className="h-2.5 w-full" style={{ backgroundColor: form.themeColor }} />
						<div className="p-8">
							<h1 className="text-2xl font-semibold text-fg">{form.title}</h1>
							<p className="mt-2 text-sm text-fg-muted">{t("forms.public.closed")}</p>
						</div>
					</div>
				) : (
					<form onSubmit={(e) => void onSubmit(e)} className="space-y-4">
						<div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
							<div className="h-2.5 w-full" style={{ backgroundColor: form.themeColor }} />
							<div className="p-6">
								<h1 className="text-2xl font-semibold text-fg">{form.title}</h1>
								{form.description && <p className="mt-2 whitespace-pre-wrap text-sm text-fg-body">{form.description}</p>}
							</div>
						</div>

						{form.fields.map((field) => (
							<div key={field.id} className="rounded-2xl border border-line bg-surface p-6 shadow-2xs">
								<label className="block text-sm font-medium text-fg">
									{field.label}
									{field.required && <span className="ml-1 text-red-500">*</span>}
								</label>
								{field.imageUrl && (
									<div className="mt-3 overflow-hidden rounded-xl border border-line">
										{/* eslint-disable-next-line @next/next/no-img-element */}
										<img src={field.imageUrl} alt="" className="max-h-72 w-full object-contain bg-surface-subtle" />
									</div>
								)}

								<div className="mt-3">
									{field.type === "short_text" || field.type === "email" ? (
										<input
											type={field.type === "email" ? "email" : "text"}
											required={field.required}
											value={typeof answers[field.id] === "string" ? (answers[field.id] as string) : ""}
											onChange={(e) => setAnswers((prev) => ({ ...prev, [field.id]: e.target.value }))}
											placeholder={field.type === "email" ? "you@example.com" : t("forms.public.yourAnswer")}
											className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-violet-500"
										/>
									) : field.type === "paragraph" ? (
										<textarea
											rows={4}
											required={field.required}
											value={typeof answers[field.id] === "string" ? (answers[field.id] as string) : ""}
											onChange={(e) => setAnswers((prev) => ({ ...prev, [field.id]: e.target.value }))}
											placeholder={t("forms.public.yourAnswer")}
											className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-2 text-sm text-fg outline-none focus:border-violet-500"
										/>
									) : field.type === "multiple_choice" ? (
										<div className="space-y-2">
											{(field.options ?? []).map((opt) => (
												<label key={opt} className="flex cursor-pointer items-center gap-2.5 text-sm text-fg-body">
													<Radio
														name={field.id}
														required={field.required}
														checked={answers[field.id] === opt}
														onChange={() => setAnswers((prev) => ({ ...prev, [field.id]: opt }))}
													/>
													{opt}
												</label>
											))}
										</div>
									) : field.type === "checkboxes" ? (
										<div className="space-y-2">
											{(field.options ?? []).map((opt) => (
												<label key={opt} className="flex cursor-pointer items-center gap-2.5 text-sm text-fg-body">
													<Checkbox
														checked={Array.isArray(answers[field.id]) && (answers[field.id] as string[]).includes(opt)}
														onChange={() => toggleCheckbox(field.id, opt)}
													/>
													{opt}
												</label>
											))}
										</div>
									) : field.type === "dropdown" ? (
										<Select
											required={field.required}
											value={typeof answers[field.id] === "string" ? (answers[field.id] as string) : ""}
											onChange={(e) => setAnswers((prev) => ({ ...prev, [field.id]: e.target.value }))}
											containerClassName="w-full bg-surface-subtle" className="h-10 px-1 text-sm"
										>
											<option value="">{t("forms.public.choose")}</option>
											{(field.options ?? []).map((opt) => (
												<option key={opt} value={opt}>{opt}</option>
											))}
										</Select>
									) : (
										<div>
											<div className="flex flex-wrap items-center gap-2">
												{[1, 2, 3, 4, 5].map((n) => (
													<button
														key={n}
														type="button"
														aria-pressed={answers[field.id] === String(n)}
														onClick={() => setAnswers((prev) => ({ ...prev, [field.id]: String(n) }))}
														className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border text-sm font-semibold transition-colors ${answers[field.id] === String(n) ? "border-violet-600 bg-violet-600 text-white" : "border-line bg-surface-subtle text-fg hover:bg-surface-muted"}`}
													>
														{n}
													</button>
												))}
											</div>
											{(field.scaleMinLabel || field.scaleMaxLabel) && (
												<div className="mt-2 flex items-start justify-between gap-4 text-xs text-fg-muted">
													<span className="min-w-0 break-words">{field.scaleMinLabel ?? ""}</span>
													<span className="min-w-0 break-words text-right">{field.scaleMaxLabel ?? ""}</span>
												</div>
											)}
										</div>
									)}
								</div>
							</div>
						))}

						{error && (
							<div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
								{error}
							</div>
						)}

						<div className="flex items-center justify-between pt-2">
							<button
								type="submit"
								disabled={submitting}
								className="rounded-full px-6 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50"
								style={{ backgroundColor: form.themeColor }}
							>
								{submitting ? t("forms.public.submitting") : t("forms.public.submit")}
							</button>
							<span className="text-[11px] text-fg-muted">{t("forms.public.poweredBy")}</span>
						</div>
					</form>
				)}
			</div>
		</div>
	);
}
