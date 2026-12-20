"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "@/components/icons";
import { Select } from "@/design-system";
import { SITE_BLOCK_TYPES, type SiteBlock } from "@/lib/sites/blocks";
import { siteText, type SiteStringKey } from "@/lib/sites/i18n";

export type SitePickers = {
	images: Array<{ id: string; name: string }>;
	documents: Array<{ id: string; name: string }>;
	forms: Array<{ id: string; title: string }>;
};

const inputClass =
	"w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-blue-500";
const labelClass = "block text-xs font-medium text-fg-muted";

function newBlock(type: SiteBlock["type"]): SiteBlock {
	const id = `b-${Math.random().toString(36).slice(2, 10)}`;
	switch (type) {
		case "heading":
			return { id, type, level: 2, text: "" };
		case "text":
			return { id, type, text: "" };
		case "image":
			return { id, type, driveItemId: "", alt: "", caption: "" };
		case "button":
			return { id, type, label: "", url: "" };
		case "form":
			return { id, type, formId: "", title: "" };
		case "document":
			return { id, type, driveItemId: "", title: "" };
		case "calendar":
			return { id, type, title: "" };
		case "html":
			return { id, type, html: "" };
		case "divider":
			return { id, type };
	}
}

/**
 * The block editor: typed blocks mirroring the server model in
 * lib/sites/blocks, including the custom-HTML block (sanitized server-side
 * on save and again at render; no scripts ever reach a published page).
 */
export function BlockEditor({
	blocks,
	pickers,
	locale,
	readOnly,
	onChange,
}: {
	blocks: SiteBlock[];
	pickers: SitePickers;
	locale: string;
	readOnly: boolean;
	onChange: (blocks: SiteBlock[]) => void;
}) {
	const t = (key: SiteStringKey) => siteText(locale, key);
	const update = (index: number, block: SiteBlock) =>
		onChange(blocks.map((candidate, i) => (i === index ? block : candidate)));
	const move = (index: number, delta: number) => {
		const next = [...blocks];
		const target = index + delta;
		if (target < 0 || target >= next.length) return;
		[next[index], next[target]] = [next[target]!, next[index]!];
		onChange(next);
	};

	return (
		<div className="space-y-4">
			{blocks.map((block, index) => (
				<section key={block.id} className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
					<div className="mb-3 flex items-center justify-between gap-2">
						<span className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
							{t(`sites.block.${block.type}` as SiteStringKey)}
						</span>
						{!readOnly && (
							<span className="flex items-center gap-1">
								<button type="button" aria-label={t("sites.block.moveUp")} onClick={() => move(index, -1)} className="rounded-full p-1.5 text-fg-muted hover:bg-surface-muted hover:text-fg">
									<ArrowUp size={15} />
								</button>
								<button type="button" aria-label={t("sites.block.moveDown")} onClick={() => move(index, 1)} className="rounded-full p-1.5 text-fg-muted hover:bg-surface-muted hover:text-fg">
									<ArrowDown size={15} />
								</button>
								<button
									type="button"
									aria-label={t("sites.block.remove")}
									onClick={() => onChange(blocks.filter((_, i) => i !== index))}
									className="rounded-full p-1.5 text-fg-muted hover:bg-surface-muted hover:text-red-600"
								>
									<Trash2 size={15} />
								</button>
							</span>
						)}
					</div>
					{block.type === "heading" && (
						<div className="flex gap-3">
							<label className={labelClass}>
								{t("sites.block.level")}
								<Select
									value={String(block.level)}
									disabled={readOnly}
									onChange={(e) => update(index, { ...block, level: Number(e.target.value) as 1 | 2 | 3 })}
									className="mt-1 h-9 px-1 text-sm"
								>
									<option value="1">H1</option>
									<option value="2">H2</option>
									<option value="3">H3</option>
								</Select>
							</label>
							<input
								value={block.text}
								disabled={readOnly}
								onChange={(e) => update(index, { ...block, text: e.target.value })}
								placeholder={t("sites.block.headingPlaceholder")}
								className={`${inputClass} self-end`}
							/>
						</div>
					)}
					{block.type === "text" && (
						<textarea
							value={block.text}
							disabled={readOnly}
							rows={5}
							onChange={(e) => update(index, { ...block, text: e.target.value })}
							placeholder={t("sites.block.textPlaceholder")}
							className={inputClass}
						/>
					)}
					{block.type === "image" && (
						<div className="space-y-3">
							<Select
								value={block.driveItemId}
								disabled={readOnly}
								onChange={(e) => update(index, { ...block, driveItemId: e.target.value })}
								className="h-10 w-full px-2 text-sm"
							>
								<option value="">{t("sites.block.pickImage")}</option>
								{pickers.images.map((image) => (
									<option key={image.id} value={image.id}>{image.name}</option>
								))}
							</Select>
							<div className="grid gap-3 sm:grid-cols-2">
								<label className={labelClass}>
									{t("sites.block.alt")}
									<input value={block.alt} disabled={readOnly} onChange={(e) => update(index, { ...block, alt: e.target.value })} className={`${inputClass} mt-1`} />
								</label>
								<label className={labelClass}>
									{t("sites.block.caption")}
									<input value={block.caption} disabled={readOnly} onChange={(e) => update(index, { ...block, caption: e.target.value })} className={`${inputClass} mt-1`} />
								</label>
							</div>
						</div>
					)}
					{block.type === "button" && (
						<div className="grid gap-3 sm:grid-cols-2">
							<label className={labelClass}>
								{t("sites.block.label")}
								<input value={block.label} disabled={readOnly} onChange={(e) => update(index, { ...block, label: e.target.value })} className={`${inputClass} mt-1`} />
							</label>
							<label className={labelClass}>
								{t("sites.block.url")}
								<input value={block.url} disabled={readOnly} onChange={(e) => update(index, { ...block, url: e.target.value })} placeholder="https://…" className={`${inputClass} mt-1`} />
							</label>
						</div>
					)}
					{block.type === "form" && (
						<Select
							value={block.formId}
							disabled={readOnly}
							onChange={(e) => {
								const form = pickers.forms.find((candidate) => candidate.id === e.target.value);
								update(index, { ...block, formId: e.target.value, title: form?.title ?? block.title });
							}}
							className="h-10 w-full px-2 text-sm"
						>
							<option value="">{t("sites.block.pickForm")}</option>
							{pickers.forms.map((form) => (
								<option key={form.id} value={form.id}>{form.title}</option>
							))}
						</Select>
					)}
					{block.type === "document" && (
						<Select
							value={block.driveItemId}
							disabled={readOnly}
							onChange={(e) => {
								const doc = pickers.documents.find((candidate) => candidate.id === e.target.value);
								update(index, { ...block, driveItemId: e.target.value, title: doc?.name ?? block.title });
							}}
							className="h-10 w-full px-2 text-sm"
						>
							<option value="">{t("sites.block.pickDocument")}</option>
							{pickers.documents.map((doc) => (
								<option key={doc.id} value={doc.id}>{doc.name}</option>
							))}
						</Select>
					)}
					{block.type === "calendar" && (
						<div className="space-y-2">
							<input
								value={block.title}
								disabled={readOnly}
								onChange={(e) => update(index, { ...block, title: e.target.value })}
								placeholder={t("sites.block.calendar")}
								className={inputClass}
							/>
							<p className="text-xs text-fg-muted">{t("sites.block.calendarHint")}</p>
						</div>
					)}
					{block.type === "html" && (
						<div className="space-y-2">
							<textarea
								value={block.html}
								disabled={readOnly}
								rows={8}
								spellCheck={false}
								onChange={(e) => update(index, { ...block, html: e.target.value })}
								placeholder={t("sites.block.htmlPlaceholder")}
								className={`${inputClass} font-mono text-xs`}
							/>
							<p className="text-xs text-fg-muted">{t("sites.block.htmlHint")}</p>
						</div>
					)}
					{block.type === "divider" && <hr className="border-line" />}
				</section>
			))}
			{!readOnly && (
				<div className="flex flex-wrap items-center gap-2">
					<span className="inline-flex items-center gap-1 text-xs font-medium text-fg-muted">
						<Plus size={14} /> {t("sites.addBlock")}:
					</span>
					{SITE_BLOCK_TYPES.map((type) => (
						<button
							key={type}
							type="button"
							onClick={() => onChange([...blocks, newBlock(type)])}
							className="rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted"
						>
							{t(`sites.block.${type}` as SiteStringKey)}
						</button>
					))}
				</div>
			)}
		</div>
	);
}
