"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Plus, Trash2 } from "@/components/icons";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { FORM_TEMPLATES, type WorkspaceForm } from "@/lib/workspace/forms";

export default function FormsHubPage() {
	const router = useRouter();
	const [forms, setForms] = useState<WorkspaceForm[]>([]);
	const [loading, setLoading] = useState(true);
	const [creating, setCreating] = useState<string | null>(null);
	const [copiedId, setCopiedId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const res = await authFetch("/api/workspace/forms");
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = (await res.json()) as { forms?: WorkspaceForm[] };
			setForms(data.forms ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load forms");
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	async function createFromTemplate(templateId: string) {
		setCreating(templateId);
		setError(null);
		try {
			const res = await authFetch("/api/workspace/forms", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ templateId }),
			});
			const data = (await res.json()) as { form?: WorkspaceForm; error?: string };
			if (!res.ok || !data.form) {
				setError(data.error || "Could not create form");
				return;
			}
			router.push(`/forms/${data.form.id}`);
		} finally {
			setCreating(null);
		}
	}

	async function deleteForm(id: string, title: string) {
		if (!window.confirm(`Delete form "${title}" and all its responses?`)) return;
		const res = await authFetch(`/api/workspace/forms/${encodeURIComponent(id)}`, { method: "DELETE" });
		if (res.ok) {
			setForms((prev) => prev.filter((f) => f.id !== id));
		}
	}

	function copyPublicLink(id: string) {
		const url = `${window.location.origin}/f/${id}`;
		void navigator.clipboard.writeText(url);
		setCopiedId(id);
		setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-12">
			<header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-line bg-surface px-4 sm:px-6">
				<Link href="/forms" className="flex items-center gap-2.5">
					<img src={WORKSPACE_APP_ICONS.forms} alt="" className="h-9 w-9" />
					<span className="text-xl font-medium tracking-tight">OpenForms</span>
				</Link>
				<div className="flex items-center gap-2">
					<Link
						href="/drive"
						className="hidden whitespace-nowrap rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted sm:inline-flex"
					>
						Drive
					</Link>
					<WorkspaceAppControls />
				</div>
			</header>

			{/* Start a new form (Google Forms template gallery) */}
			<section className="border-b border-line bg-surface-subtle px-4 py-8 sm:px-6">
				<div className="mx-auto max-w-5xl">
					<h2 className="mb-4 text-sm font-medium text-fg-muted">Start a new form</h2>
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
						{FORM_TEMPLATES.map((tpl) => (
							<button
								key={tpl.id}
								type="button"
								disabled={creating !== null}
								onClick={() => void createFromTemplate(tpl.id)}
								className="group flex flex-col items-start rounded-2xl border border-line bg-surface p-5 text-left transition-[transform,border-color,box-shadow] duration-150 hover:border-violet-500 hover:shadow-md active:scale-[0.99] disabled:opacity-60"
							>
								<div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-violet-600/10 text-violet-600 dark:bg-violet-400/15 dark:text-violet-300">
									<Plus size={20} />
								</div>
								<p className="text-sm font-semibold text-fg">{creating === tpl.id ? "Creating…" : tpl.name}</p>
								<p className="mt-1 text-xs text-fg-muted">{tpl.description}</p>
							</button>
						))}
					</div>
				</div>
			</section>

			{/* Recent forms */}
			<main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
				<h2 className="mb-4 text-sm font-medium text-fg-muted">Your forms</h2>
				{error && (
					<div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
						{error}
					</div>
				)}
				{loading ? (
					<p className="text-sm text-fg-muted">Loading forms…</p>
				) : forms.length === 0 ? (
					<div className="rounded-2xl border border-dashed border-line bg-surface p-10 text-center">
						<p className="text-sm font-medium text-fg">No forms yet</p>
						<p className="mt-1 text-xs text-fg-muted">Create a blank form or choose a template above to start collecting responses.</p>
					</div>
				) : (
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
						{forms.map((form) => (
							<div key={form.id} className="flex flex-col justify-between overflow-hidden rounded-2xl border border-line bg-surface shadow-2xs transition-shadow hover:shadow-md">
								<div className="h-2 w-full" style={{ backgroundColor: form.themeColor || "#7c3aed" }} />
								<div className="flex-1 p-4">
									<Link href={`/forms/${form.id}`} className="block">
										<h3 className="truncate text-sm font-semibold text-fg hover:text-violet-600">{form.title}</h3>
										{form.description && <p className="mt-1 line-clamp-2 text-xs text-fg-muted">{form.description}</p>}
									</Link>
									<div className="mt-3 flex items-center gap-2 text-[11px] text-fg-muted">
										<span>{form.fields.length} {form.fields.length === 1 ? "question" : "questions"}</span>
										<span>·</span>
										<span>{form.responseCount ?? 0} {(form.responseCount ?? 0) === 1 ? "response" : "responses"}</span>
										<span>·</span>
										<span className={form.acceptingResponses ? "text-emerald-600" : "text-amber-600"}>
											{form.acceptingResponses ? "Open" : "Closed"}
										</span>
									</div>
								</div>
								<div className="flex items-center justify-between border-t border-line bg-surface-subtle px-3 py-2">
									<div className="flex items-center gap-1">
										<Link
											href={`/forms/${form.id}`}
											className="rounded-lg px-2.5 py-1 text-xs font-medium text-fg hover:bg-surface-muted"
										>
											Edit
										</Link>
										<button
											type="button"
											onClick={() => copyPublicLink(form.id)}
											className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-fg-body hover:bg-surface-muted"
										>
											{copiedId === form.id ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
											{copiedId === form.id ? "Copied" : "Link"}
										</button>
									</div>
									<button
										type="button"
										onClick={() => void deleteForm(form.id, form.title)}
										aria-label={`Delete ${form.title}`}
										className="rounded-lg p-1.5 text-fg-muted hover:bg-red-500/10 hover:text-red-600"
									>
										<Trash2 size={14} />
									</button>
								</div>
							</div>
						))}
					</div>
				)}
			</main>
		</div>
	);
}
