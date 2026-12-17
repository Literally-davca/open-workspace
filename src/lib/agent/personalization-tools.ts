import { z } from "zod";
import type { ToolEntry } from "@mailflare/plugin-sdk";
import type { ToolRunContext } from "@/lib/tools/types";
import { CHOICE_KINDS, CHOICE_PURPOSES, createChoice } from "./choices";
import {
	ADDRESS_FORMS, WRITING_LANGUAGES, deleteRecipientRule, listRecipientRules,
	listWritingProfiles, normalizeRecipient, upsertRecipientRule,
} from "./writing-style";

/*
 * Assistant tools for asking and for writing style. `ask_user_choice` turns a
 * question into structured buttons in the chat (permission, yes/no confirm,
 * or a pick from variants); the answer is validated and audited server-side
 * and handed back to the model when the chat resumes. It is chat-only: over
 * MCP there is no user present to answer. Recipient writing rules are only
 * proposed in chat and saved after the user approves, like other changes.
 */

export const personalizationToolSchemas = {
	ask_user_choice: z.object({
		kind: z.enum(CHOICE_KINDS).default("options").describe("permission: may I do X (yes/no). confirm: is this right (yes/no). options: pick one of 2-6 variants."),
		purpose: z.enum(CHOICE_PURPOSES).default("general").describe("memory: before saving something sensitive about the user. action: before doing something consequential. general: anything else."),
		title: z.string().trim().min(1).max(300).describe("The question, in the user's language."),
		detail: z.string().trim().max(2_000).optional().describe("What exactly would happen for each answer, so the user can decide."),
		options: z.array(z.object({
			label: z.string().trim().min(1).max(120),
			detail: z.string().trim().max(300).optional(),
		})).min(2).max(6).optional().describe("For kind options: the variants. For permission/confirm you may pass two labels (yes-label, no-label); defaults are Yes/No."),
	}),
	get_writing_style: z.object({}),
	set_recipient_writing_rule: z.object({
		recipient: z.string().trim().min(1).max(320).describe("Email address, *@domain for a whole domain, or * for everyone."),
		addressForm: z.enum(ADDRESS_FORMS).default("neutral").describe("tykani: informal address (Czech tykání). vykani: formal (vykání). neutral: no rule."),
		greeting: z.string().trim().max(200).optional().describe("Preferred greeting, e.g. \"Dobrý den, pane Nováku,\" or \"Ahoj Petro,\"."),
		signOff: z.string().trim().max(200).optional(),
		formalityShift: z.number().int().min(-2).max(2).default(0).describe("-2 much more casual .. +2 much more formal, relative to the usual tone."),
		language: z.enum(WRITING_LANGUAGES).nullable().optional().describe("Language to write to this recipient in."),
		notes: z.string().trim().max(1_000).optional(),
		remove: z.boolean().default(false).describe("True deletes the rule for this recipient instead of saving it."),
	}),
} as const;

export type PersonalizationToolName = keyof typeof personalizationToolSchemas;

export async function runPersonalizationTool(context: ToolRunContext, name: PersonalizationToolName, rawInput: unknown): Promise<unknown> {
	if (name === "ask_user_choice") {
		if (context.origin !== "chat") throw new Error("Choices can only be asked in the chat, where the user can answer");
		const input = personalizationToolSchemas.ask_user_choice.parse(rawInput);
		const choice = await createChoice(context.env.DB, {
			userId: context.user.id,
			conversationId: context.conversationId ?? null,
			kind: input.kind,
			purpose: input.purpose,
			title: input.title,
			detail: input.detail,
			options: input.options,
		});
		return {
			action: "ask_user_choice",
			status: "pending_choice",
			choice: {
				id: choice.id, kind: choice.kind, purpose: choice.purpose,
				title: choice.title, detail: choice.detail, options: choice.options,
				expiresAt: choice.expiresAt,
			},
			note: "The question is shown to the user as buttons. Stop here and wait for their answer; do not assume one, and do not do the thing you asked about yet.",
		};
	}
	if (name === "get_writing_style") {
		const [profiles, rules] = await Promise.all([
			listWritingProfiles(context.env.DB, context.user.id),
			listRecipientRules(context.env.DB, context.user.id),
		]);
		return {
			profiles: profiles.map(({ language, profileText, learnConsent, sampleCount, learnedAt }) => ({ language, profileText, learnConsent, sampleCount, learnedAt })),
			recipientRules: rules,
		};
	}
	const input = personalizationToolSchemas.set_recipient_writing_rule.parse(rawInput);
	const recipient = normalizeRecipient(input.recipient);
	if (!recipient) throw new Error("Recipient must be an email address, *@domain, or *");
	if (context.origin === "chat") {
		// Untrusted mail must not be able to rewrite how the user addresses people.
		return {
			action: "set_recipient_writing_rule",
			status: "pending_approval",
			input: { ...input, recipient },
			changes: input.remove
				? { recipient, remove: true }
				: { recipient, addressForm: input.addressForm, greeting: input.greeting ?? "", signOff: input.signOff ?? "", formalityShift: input.formalityShift, language: input.language ?? null, notes: input.notes ?? "" },
		};
	}
	if (input.remove) {
		return { recipient, removed: await deleteRecipientRule(context.env.DB, context.user.id, recipient) };
	}
	const rule = await upsertRecipientRule(context.env.DB, context.user.id, { ...input, recipient });
	return { recipient, rule, status: "saved" };
}

const DESCRIPTIONS: Record<PersonalizationToolName, string> = {
	ask_user_choice: "Ask the user a structured question with buttons in the chat instead of guessing: kind permission (may I do this), confirm (yes/no), or options (pick one of 2-6 variants). Use it before saving a sensitive memory about the user (purpose memory), before a consequential or irreversible action (purpose action), or when several variants are plausible and the choice changes the result. The question is shown as buttons; the server validates and audits the answer and you receive it when the chat resumes. After calling this, stop and wait — never assume the answer and never do the thing you asked about first.",
	get_writing_style: "Read the user's writing style: the editable cs/en style profiles and the per-recipient rules (tykání/vykání, greeting, sign-off, formality shift, language). Read-only. Draft tools apply these on their own; read them when the user asks what is set or before proposing a rule change.",
	set_recipient_writing_rule: "Save or remove a per-recipient writing rule: address form (tykani/vykani), greeting, sign-off, formality shift (-2..+2) and language for an email address, a whole *@domain, or * for everyone. In chat this is only a proposal and saves after the user approves it. Use it when the user says how to address someone, e.g. \"Petrovi tykej\" or \"firmě X vždy vykej a formálněji\".",
};

export function personalizationTools(): ToolEntry[] {
	const entry = (name: PersonalizationToolName, extra: Partial<ToolEntry>): ToolEntry => ({
		name,
		description: DESCRIPTIONS[name],
		inputSchema: personalizationToolSchemas[name],
		run: (context: ToolRunContext, input: unknown) => runPersonalizationTool(context, name, input),
		...extra,
	} as ToolEntry);
	return [
		entry("ask_user_choice", {}),
		entry("get_writing_style", { mcp: { scope: "mcp:read", readOnly: true } }),
		entry("set_recipient_writing_rule", { confirmInChat: true }),
	];
}
