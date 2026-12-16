import type { ToolEntry } from "@mailflare/plugin-sdk";
import { and, asc, eq, or } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { contacts } from "@mailflare/plugin-sdk/host/db/schema";
import { containsLike } from "@mailflare/plugin-sdk/host/db/sql";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import type { ToolRunContext } from "@mailflare/plugin-sdk/host/lib/tools/types";

/*
 * What Contacts gives the Assistant and MCP, through the shared registry: finding an address by name, adding a
 * contact, and deleting one (in chat only as a proposal the user approves). Always the signed-in user's contacts.
 */
export const contactTools: ToolEntry[] = [
	{
		name: "search_contacts",
		description: "Find the user's contacts by part of a name or email address. Use it to get an address before writing to someone named without one.",
		inputSchema: z.object({ query: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(50).default(20) }),
		assistant: true,
		mcp: { scope: "mcp:workspace-read", readOnly: true },
		run: async (context: ToolRunContext, { query, limit }: { query: string; limit?: number }) => ({
			contacts: await getDb(context.env)
				.select({ id: contacts.id, name: contacts.displayName, email: contacts.email, blocked: contacts.blocked, source: contacts.source })
				.from(contacts)
				.where(and(eq(contacts.userId, context.user.id), or(containsLike(contacts.email, query), containsLike(contacts.displayName, query))))
				.orderBy(asc(contacts.email))
				.limit(limit ?? 20),
		}),
	},
	{
		name: "create_contact",
		description: "Add a contact for the user. If the address already exists, its name is updated instead.",
		inputSchema: z.object({ email: z.string().trim().email().max(320), name: z.string().trim().min(1).max(200).optional() }),
		assistant: true,
		mcp: { scope: "mcp:workspace-write" },
		run: async (context: ToolRunContext, { email, name }: { email: string; name?: string }) => {
			const db = getDb(context.env);
			const normalized = email.toLowerCase();
			const [existing] = await db.select().from(contacts).where(and(eq(contacts.userId, context.user.id), eq(contacts.email, normalized))).limit(1);
			if (existing) {
				if (name && name !== existing.displayName) await db.update(contacts).set({ displayName: name }).where(eq(contacts.id, existing.id));
				return { contact: { id: existing.id, name: name ?? existing.displayName, email: existing.email }, status: "updated" };
			}
			const contactId = newId("ctct");
			await db.insert(contacts).values({ id: contactId, userId: context.user.id, email: normalized, displayName: name ?? null, source: "manual" });
			return { contact: { id: contactId, name: name ?? null, email: normalized }, status: "created" };
		},
	},
	{
		name: "delete_contact",
		description: "Delete one of the user's contacts by id (from search_contacts). In chat this only proposes the deletion; the user must approve it.",
		inputSchema: z.object({ contactId: z.string().min(1).max(160) }),
		assistant: true,
		confirmInChat: true,
		mcp: { scope: "mcp:workspace-write", destructive: true },
		run: async (context: ToolRunContext, input: { contactId: string }) => {
			const db = getDb(context.env);
			const [existing] = await db.select().from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.userId, context.user.id))).limit(1);
			if (!existing) throw new Error("Contact not found");
			if (context.origin === "chat") return { action: "delete_contact", status: "pending_approval", input, changes: { name: existing.displayName, email: existing.email } };
			await db.delete(contacts).where(eq(contacts.id, existing.id));
			return { contactId: existing.id, status: "deleted" };
		},
	},
];
