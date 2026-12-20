import { z } from "zod";
import { hasDuplicateFieldIds, normalizeUploadConfig } from "@/lib/workspace/forms";

/** Shared field validation for form create/update, incl. quiz + upload config. */
export const formFieldSchema = z.object({
	id: z.string().min(1).max(64),
	type: z.enum([
		"short_text",
		"paragraph",
		"multiple_choice",
		"checkboxes",
		"dropdown",
		"email",
		"rating",
		"file_upload",
	]),
	label: z.string().trim().min(1).max(300),
	required: z.boolean().default(false),
	options: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
	scaleMinLabel: z.string().trim().max(100).optional(),
	scaleMaxLabel: z.string().trim().max(100).optional(),
	imageUrl: z.string().trim().max(500).optional(),
	points: z.number().min(0).max(1000).optional(),
	correctAnswers: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
	feedbackCorrect: z.string().trim().max(1000).optional(),
	feedbackIncorrect: z.string().trim().max(1000).optional(),
	manualReview: z.boolean().optional(),
	upload: z
		.object({
			sharedDriveId: z.string().trim().min(1).max(191),
			folderId: z.string().trim().max(191).optional(),
			maxFiles: z.number().int().min(1).max(10).optional(),
			maxSizeMb: z.number().int().min(1).max(100).optional(),
			allowedExtensions: z.array(z.string().trim().max(12)).max(40).optional(),
		})
		.optional()
		.transform((value) => (value ? (normalizeUploadConfig(value) ?? undefined) : undefined)),
});

export const formFieldsSchema = z
	.array(formFieldSchema)
	.max(100)
	.refine((fields) => !hasDuplicateFieldIds(fields), "Duplicate field id")
	.refine(
		(fields) => fields.every((field) => field.type !== "file_upload" || field.upload !== undefined),
		"File upload questions need a destination shared drive",
	);

export const formSettingsSchema = z.object({
	quizEnabled: z.boolean(),
	releaseResults: z.enum(["immediately", "after_review", "never"]),
});
