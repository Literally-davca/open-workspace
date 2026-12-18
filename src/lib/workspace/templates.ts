import {
	BUILTIN_TEMPLATES,
	isValidTemplateContent,
	localizeBuiltinTemplate,
	templatePreviewLines,
	type TemplateCategory,
	type TemplateKind,
} from "./files";
import {
	FORM_TEMPLATES,
	formTemplateContent,
	formTemplatePreviewLines,
	localizeFormTemplate,
	parseFormTemplateContent,
} from "./forms";
import {
	TASK_TEMPLATES,
	localizeTaskTemplate,
	parsePlanTemplateContent,
	planTemplateContent,
	planTemplatePreviewLines,
} from "./planner-utils";

export type { TemplateCategory, TemplateKind };

export const TEMPLATE_KINDS: TemplateKind[] = ["doc", "sheet", "slide", "form", "task"];

export function isTemplateKind(value: unknown): value is TemplateKind {
	return typeof value === "string" && (TEMPLATE_KINDS as string[]).includes(value);
}

/** A built-in template of any kind, with content in the stored string form. */
export type AnyBuiltinTemplate = {
	id: string;
	kind: TemplateKind;
	name: string;
	description: string;
	category: TemplateCategory;
	builtin: true;
	content: string;
};

/**
 * Built-in templates for one kind (or all), localized for the creator.
 * The blank form stays out of the gallery: every hub renders its own blank
 * card, exactly like Docs/Sheets/Slides.
 */
export function builtinTemplates(kind: TemplateKind | null, locale: string): AnyBuiltinTemplate[] {
	// Filter before localizing: a hub asks for one kind, and localizing every
	// builtin of every kind on each listing was pure waste.
	const all: AnyBuiltinTemplate[] = [
		...BUILTIN_TEMPLATES.filter((raw) => !kind || raw.kind === kind).map((raw) => {
			const tpl = localizeBuiltinTemplate(raw, locale);
			return {
				id: tpl.id,
				kind: tpl.kind as TemplateKind,
				name: tpl.name,
				description: tpl.description,
				category: tpl.category,
				builtin: true as const,
				content: tpl.content,
			};
		}),
		...(kind && kind !== "form" ? [] : FORM_TEMPLATES).filter((tpl) => tpl.id !== "blank").map((raw) => {
			const tpl = localizeFormTemplate(raw, locale);
			return {
				id: tpl.id,
				kind: "form" as const,
				name: tpl.name,
				description: tpl.description,
				category: tpl.category,
				builtin: true as const,
				content: formTemplateContent(tpl),
			};
		}),
		...(kind && kind !== "task" ? [] : TASK_TEMPLATES).map((raw) => {
			const tpl = localizeTaskTemplate(raw, locale);
			return {
				id: tpl.id,
				kind: "task" as const,
				name: tpl.name,
				description: tpl.description,
				category: tpl.category,
				builtin: true as const,
				content: planTemplateContent(tpl),
			};
		}),
	];
	return kind ? all.filter((tpl) => tpl.kind === kind) : all;
}

export function findBuiltinTemplate(
	kind: TemplateKind,
	id: string,
	locale: string,
): AnyBuiltinTemplate | undefined {
	return builtinTemplates(kind, locale).find((tpl) => tpl.id === id);
}

/**
 * Whether stored template content is usable for its kind. Empty content is a
 * blank start for files; a form/plan template without questions/buckets is
 * not a template at all, so it is refused.
 */
export function isValidAnyTemplateContent(kind: TemplateKind, content: string): boolean {
	if (kind === "form") return parseFormTemplateContent(content) !== null;
	if (kind === "task") return parsePlanTemplateContent(content) !== null;
	return isValidTemplateContent(kind, content);
}

/** Short plain-text preview lines for a gallery card, per kind. */
export function anyTemplatePreviewLines(kind: TemplateKind, content: string, maxLines = 6): string[] {
	if (kind === "form") return formTemplatePreviewLines(content, maxLines);
	if (kind === "task") return planTemplatePreviewLines(content, maxLines);
	return templatePreviewLines(kind, content, maxLines);
}
