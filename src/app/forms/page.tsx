"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Check, Copy, ExternalLink, Link2, Pencil, RotateCcw, Trash2 } from "@/components/icons";
import { openContextMenu } from "@/components/context-menu";
import { useLanguage } from "@/components/language-provider";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import type { TranslationKey } from "@/lib/i18n/types";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import type { WorkspaceForm } from "@/lib/workspace/forms";
import { TemplateGallery } from "@/components/workspace/template-gallery";
import { confirmDestructive } from "@/design-system";

/** Display names for the built-in form templates (ids from FORM_TEMPLATES). */
const TEMPLATE_KEYS: Record<string, { name: TranslationKey; description: TranslationKey }> = {
	feedback: { name: "forms.template.feedback.name", description: "forms.template.feedback.description" },
	rsvp: { name: "forms.template.rsvp.name", description: "forms.template.rsvp.description" },
	order: { name: "forms.template.order.name", description: "forms.template.order.description" },
	satisfaction: { name: "forms.template.satisfaction.name", description: "forms.template.satisfaction.description" },
	vacation: { name: "forms.template.vacation.name", description: "forms.template.vacation.description" },
	"job-application": { name: "forms.template.jobApplication.name", description: "forms.template.jobApplication.description" },
};

export default function FormsHubPage() {
	const { t } = useLanguage();
	const router = useRouter();
	const [forms, setForms] = useState<WorkspaceForm[]>([]);
	const [loading, setLoading] = useState(true);
	const [creating, setCreating] = useState<string | null>(null);
	const [copiedId, setCopiedId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [view, setView] = useState<"forms" | "trash">("forms");

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const res = await authFetch(view === "trash" ? "/api/workspace/forms?trashed=1" : "/api/workspace/forms");
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = (await res.json()) as { forms?: WorkspaceForm[] };
			setForms(data.forms ?? []);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("forms.errorLoad"));
		} finally {
			setLoading(false);
		}
	}, [t, view]);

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
				setError(data.error || t("forms.errorCreate"));
				toast.error(data.error || t("forms.errorCreate"), { id: "form-create-error" });
				return;
			}
			// Keep the creating state until the editor replaces this page;
			// clearing it here made the hub look idle while navigation ran.
			router.push(`/forms/${data.form.id}`);
			return;
		} catch {
			setError(t("forms.errorCreate"));
			toast.error(t("forms.errorCreate"), { id: "form-create-error" });
		}
		setCreating(null);
	}

	async function restoreForm(id: string) {
		setError(null);
		try {
			const res = await authFetch(`/api/workspace/forms/${encodeURIComponent(id)}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ restore: true }),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			setForms((prev) => prev.filter((f) => f.id !== id));
			toast.success(t("forms.restored"), { id: `form-restored-${id}` });
		} catch {
			setError(t("forms.errorRestore"));
			toast.error(t("forms.errorRestore"), { id: `form-restore-error-${id}` });
		}
	}

	async function deleteForm(id: string, title: string) {
		// In-app confirm: a native window.confirm can be suppressed by the
		// browser, which made Delete silently do nothing. Deleting only moves
		// the form to the trash now (responses kept); permanent deletion lives
		// in the trash view.
		if (!(await confirmDestructive(t("forms.trashConfirm", { title })))) return;
		setError(null);
		try {
			const res = await authFetch(`/api/workspace/forms/${encodeURIComponent(id)}`, { method: "DELETE" });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			setForms((prev) => prev.filter((f) => f.id !== id));
			toast(
				(toastState) => (
					<span className="flex items-center gap-3">
						<span>{t("forms.trashed", { title })}</span>
						<button
							type="button"
							className="font-semibold text-accent-strong hover:underline"
							onClick={() => {
								toast.dismiss(toastState.id);
								void restoreForm(id).then(() => {
									if (view === "forms") void load();
								});
							}}
						>
							{t("undo.button")}
						</button>
					</span>
				),
				{ id: `form-trashed-${id}`, duration: 6000 },
			);
		} catch {
			setError(t("forms.errorDelete"));
			toast.error(t("forms.errorDelete"), { id: `form-delete-error-${id}` });
		}
	}

	async function deleteFormForever(id: string, title: string) {
		if (!(await confirmDestructive(t("forms.deleteForeverConfirm", { title })))) return;
		setError(null);
		try {
			const res = await authFetch(`/api/workspace/forms/${encodeURIComponent(id)}?permanent=1`, { method: "DELETE" });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			setForms((prev) => prev.filter((f) => f.id !== id));
		} catch {
			setError(t("forms.errorDelete"));
			toast.error(t("forms.errorDelete"), { id: `form-delete-error-${id}` });
		}
	}

	function copyPublicLink(id: string) {
		const url = `${window.location.origin}/f/${id}`;
		void navigator.clipboard?.writeText(url).then(() => {
			setCopiedId(id);
			toast.success(t("forms.linkCopied"), { id: `form-link-copied-${id}` });
			setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
		}).catch(() => undefined);
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader
				sticky
				icon={WORKSPACE_APP_ICONS.forms}
				title={t("apps.forms")}
				href="/forms"
				search={<HeaderPaletteSearch />}
				actions={(
					<Link
						href="/drive"
						className="hidden whitespace-nowrap rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted sm:inline-flex"
					>
						{t("drive.title")}
					</Link>
				)}
			/>

			{/* Start a new form (Google Forms template gallery) */}
			<section className="border-b border-line bg-surface-subtle px-4 py-8 sm:px-6">
				<div className="mx-auto max-w-5xl">
					<h2 className="mb-4 text-sm font-medium text-fg-muted">{t("forms.startNew")}</h2>
					<TemplateGallery
						kind="form"
						creatingId={creating}
						onUse={(tpl) => void createFromTemplate(tpl.id)}
						nameKeys={TEMPLATE_KEYS}
						blank={{
							label: t("forms.template.blank.name"),
							description: t("forms.template.blank.description"),
							onClick: () => void createFromTemplate("blank"),
						}}
					/>
				</div>
			</section>

			{/* Recent forms */}
			<main className="mx-auto max-w-5xl px-4 py-8 max-md:pb-24 sm:px-6">
				<div className="mb-4 flex items-center gap-2">
					<h2 className="text-sm font-medium text-fg-muted">
						{view === "trash" ? t("forms.trash") : t("forms.yourForms")}
					</h2>
					<span className="ml-auto flex gap-1" role="tablist" aria-label={t("forms.yourForms")}>
						<button
							type="button"
							role="tab"
							aria-selected={view === "forms"}
							onClick={() => setView("forms")}
							className={`rounded-full px-3 py-1 text-xs font-medium ${view === "forms" ? "bg-accent-tint text-accent-strong" : "text-fg-muted hover:bg-surface-muted"}`}
						>
							{t("forms.yourForms")}
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={view === "trash"}
							onClick={() => setView("trash")}
							className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium ${view === "trash" ? "bg-accent-tint text-accent-strong" : "text-fg-muted hover:bg-surface-muted"}`}
						>
							<Trash2 size={12} /> {t("forms.trash")}
						</button>
					</span>
				</div>
				{view === "trash" && <p className="mb-4 text-xs text-fg-muted">{t("forms.trashHint")}</p>}
				{error && (
					<div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
						{error}
					</div>
				)}
				{loading ? (
					<p className="text-sm text-fg-muted">{t("forms.loadingForms")}</p>
				) : forms.length === 0 ? (
					<div className="rounded-2xl border border-dashed border-line bg-surface p-10 text-center">
						<p className="text-sm font-medium text-fg">{view === "trash" ? t("forms.trashEmptyTitle") : t("forms.emptyTitle")}</p>
						<p className="mt-1 text-xs text-fg-muted">{view === "trash" ? t("forms.trashHint") : t("forms.emptyHint")}</p>
					</div>
				) : (
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
						{forms.map((form) => (
							<div
								key={form.id}
								className="flex flex-col justify-between overflow-hidden rounded-2xl border border-line bg-surface shadow-2xs transition-shadow hover:shadow-md"
								onContextMenu={(event) => {
									event.preventDefault();
									event.stopPropagation();
									openContextMenu({
										x: event.clientX,
										y: event.clientY,
										label: form.title,
										items: view === "trash" ? [
											{ label: t("common.restore"), icon: <RotateCcw size={15} />, onSelect: () => void restoreForm(form.id) },
											{ separator: true },
											{ label: t("forms.deleteForever"), icon: <Trash2 size={15} />, danger: true, onSelect: () => void deleteFormForever(form.id, form.title) },
										] : [
											{ label: t("common.edit"), icon: <Pencil size={15} />, onSelect: () => router.push(`/forms/${form.id}`) },
											{ label: t("contextMenu.openInNewTab"), icon: <ExternalLink size={15} />, onSelect: () => window.open(`/forms/${form.id}`, "_blank", "noopener") },
											{ label: t("drive.preview"), icon: <ExternalLink size={15} />, onSelect: () => window.open(`/f/${form.id}`, "_blank", "noopener") },
											{ separator: true },
											{ label: t("contextMenu.copyLink"), icon: <Link2 size={15} />, onSelect: () => copyPublicLink(form.id) },
											{ label: t("contextMenu.copyName"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(form.title).catch(() => undefined) },
											{ separator: true },
											{ label: t("common.delete"), icon: <Trash2 size={15} />, danger: true, onSelect: () => void deleteForm(form.id, form.title) },
										],
									});
								}}
							>
								<div className="h-2 w-full" style={{ backgroundColor: form.themeColor || "#7c3aed" }} />
								<div className="flex-1 p-4">
									{view === "trash" ? (
										<div className="block">
											<h3 className="truncate text-sm font-semibold text-fg">{form.title}</h3>
											{form.description && <p className="mt-1 line-clamp-2 text-xs text-fg-muted">{form.description}</p>}
										</div>
									) : (
										<Link href={`/forms/${form.id}`} className="block">
											<h3 className="truncate text-sm font-semibold text-fg hover:text-violet-600">{form.title}</h3>
											{form.description && <p className="mt-1 line-clamp-2 text-xs text-fg-muted">{form.description}</p>}
										</Link>
									)}
									<div className="mt-3 flex items-center gap-2 text-[11px] text-fg-muted">
										<span>{t("forms.questionsCount", { count: form.fieldCount ?? form.fields.length })}</span>
										<span>·</span>
										<span>{t("forms.responsesCount", { count: form.responseCount ?? 0 })}</span>
										<span>·</span>
										<span className={form.acceptingResponses ? "text-emerald-600" : "text-amber-600"}>
											{form.acceptingResponses ? t("forms.open") : t("forms.closed")}
										</span>
									</div>
								</div>
								<div className="flex items-center justify-between border-t border-line bg-surface-subtle px-3 py-2">
									{view === "trash" ? (
										<>
											<button
												type="button"
												onClick={() => void restoreForm(form.id)}
												className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-fg hover:bg-surface-muted"
											>
												<RotateCcw size={12} /> {t("common.restore")}
											</button>
											<button
												type="button"
												onClick={() => void deleteFormForever(form.id, form.title)}
												className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-fg-muted hover:bg-red-500/10 hover:text-red-600"
											>
												<Trash2 size={12} /> {t("forms.deleteForever")}
											</button>
										</>
									) : (
									<>
									<div className="flex items-center gap-1">
										<Link
											href={`/forms/${form.id}`}
											className="rounded-lg px-2.5 py-1 text-xs font-medium text-fg hover:bg-surface-muted"
										>
											{t("common.edit")}
										</Link>
										<button
											type="button"
											onClick={() => copyPublicLink(form.id)}
											className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-fg-body hover:bg-surface-muted"
										>
											{copiedId === form.id ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
											{copiedId === form.id ? t("common.copied") : t("forms.link")}
										</button>
									</div>
									<button
										type="button"
										onClick={() => void deleteForm(form.id, form.title)}
										aria-label={t("forms.deleteNamed", { title: form.title })}
										className="rounded-lg p-1.5 text-fg-muted hover:bg-red-500/10 hover:text-red-600"
									>
										<Trash2 size={14} />
									</button>
									</>
									)}
								</div>
							</div>
						))}
					</div>
				)}
			</main>
		</div>
	);
}
