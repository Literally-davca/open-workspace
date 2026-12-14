import { readFileSync } from "node:fs";
import net from "node:net";
import tls from "node:tls";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { mailboxes, messages, users } from "@/db/schema";
import { verifyPassword } from "@/lib/auth/password";
import { parseImapCommand } from "./imap-parser";

export type ImapServerOptions = {
	port: number;
	host?: string;
	hostname?: string;
	tls?: { keyPath: string; certPath: string } | null;
};

type ImapFolderName = "INBOX" | "Sent" | "Drafts" | "Trash" | "Spam";

const STANDARD_FOLDERS: ImapFolderName[] = ["INBOX", "Sent", "Drafts", "Trash", "Spam"];

function folderToStatus(folder: string): string {
	const upper = folder.toUpperCase();
	if (upper === "SENT") return "sent";
	if (upper === "DRAFTS") return "draft";
	if (upper === "TRASH") return "trash";
	if (upper === "SPAM" || upper === "JUNK") return "spam";
	return "received";
}

function unquote(token: string): string {
	const trimmed = token.trim();
	if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
		return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
	}
	return trimmed;
}

function buildRfc822(msg: typeof messages.$inferSelect): string {
	const dateStr = msg.createdAt ? new Date(msg.createdAt).toUTCString() : new Date().toUTCString();
	const headers = [
		`From: ${msg.fromAddr || "unknown@localhost"}`,
		`To: ${msg.toAddr || "unknown@localhost"}`,
		`Subject: ${msg.subject || "(no subject)"}`,
		`Date: ${dateStr}`,
		`Message-ID: <${msg.id}@workspace.local>`,
		"MIME-Version: 1.0",
		'Content-Type: text/plain; charset="utf-8"',
	].join("\r\n");
	const body = msg.textBody || msg.htmlBody?.replace(/<[^>]+>/g, " ") || "";
	return `${headers}\r\n\r\n${body}`;
}

/**
 * Lightweight IMAP4rev1 / IMAPS server backed directly by Mailflare's database
 * so classic desktop/mobile clients (Apple Mail, Thunderbird, Outlook) can read
 * Workspace mailboxes natively without an external bridge.
 */
export function startImapServer(env: CloudflareEnv, options: ImapServerOptions) {
	const hostname = options.hostname || "mail.localhost";

	const handleSocket = (socket: net.Socket) => {
		let buffer = "";
		let authedUser: typeof users.$inferSelect | null = null;
		let authedMailboxId: string | null = null;
		let selectedFolder: string | null = null;
		let selectedMessages: (typeof messages.$inferSelect)[] = [];

		const send = (line: string) => {
			if (!socket.destroyed) socket.write(`${line}\r\n`);
		};

		socket.setTimeout(5 * 60_000);
		socket.on("timeout", () => {
			send("* BYE Idle timeout");
			socket.end();
		});
		socket.on("error", () => socket.destroy());

		send(`* OK [CAPABILITY IMAP4rev1] ${hostname} Workspace IMAP4rev1 ready`);

		async function loadFolder(folder: string) {
			if (!authedMailboxId) return [];
			const db = getDb(env);
			const status = folderToStatus(folder);
			selectedMessages = await db
				.select()
				.from(messages)
				.where(and(eq(messages.mailboxId, authedMailboxId), eq(messages.status, status)))
				.orderBy(desc(messages.createdAt))
				.limit(500);
			return selectedMessages;
		}

		async function processLine(line: string) {
			const parsed = parseImapCommand(line);
			if (!parsed) return;
			const { tag, command, args } = parsed;

			if (command === "CAPABILITY") {
				send("* CAPABILITY IMAP4rev1");
				send(`${tag} OK CAPABILITY completed`);
				return;
			}
			if (command === "NOOP") {
				send(`${tag} OK NOOP completed`);
				return;
			}
			if (command === "LOGOUT") {
				send("* BYE Workspace IMAP signing off");
				send(`${tag} OK LOGOUT completed`);
				socket.end();
				return;
			}

			if (command === "LOGIN") {
				if (args.length < 2) {
					send(`${tag} BAD LOGIN requires username and password`);
					return;
				}
				const email = unquote(args[0]!).toLowerCase();
				const password = unquote(args[1]!);
				const db = getDb(env);
				const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
				if (!user || user.disabled || user.deletedAt || !(await verifyPassword(password, user.passwordHash))) {
					send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`);
					return;
				}
				const [mbx] = await db.select().from(mailboxes).where(eq(mailboxes.userId, user.id)).limit(1);
				authedUser = user;
				authedMailboxId = mbx?.id ?? null;
				send(`${tag} OK LOGIN completed`);
				return;
			}

			if (!authedUser) {
				send(`${tag} NO Authenticate first`);
				return;
			}

			if (command === "LIST" || command === "LSUB") {
				for (const folder of STANDARD_FOLDERS) {
					send(`* ${command} (\\HasNoChildren) "/" "${folder}"`);
				}
				send(`${tag} OK ${command} completed`);
				return;
			}

			if (command === "SELECT" || command === "EXAMINE") {
				const folder = unquote(args[0] || "INBOX");
				selectedFolder = folder;
				const list = await loadFolder(folder);
				send(`* ${list.length} EXISTS`);
				send("* 0 RECENT");
				send("* OK [UIDVALIDITY 1] UIDs valid");
				send("* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)");
				send(`${tag} OK [${command === "SELECT" ? "READ-WRITE" : "READ-ONLY"}] ${command} completed`);
				return;
			}

			if (command === "STATUS") {
				const folder = unquote(args[0] || "INBOX");
				const list = await loadFolder(folder);
				const unseen = list.filter((m) => !m.read).length;
				send(`* STATUS "${folder}" (MESSAGES ${list.length} UNSEEN ${unseen} UIDNEXT ${list.length + 1})`);
				send(`${tag} OK STATUS completed`);
				return;
			}

			if (command === "SEARCH" || (command === "UID" && args[0]?.toUpperCase() === "SEARCH")) {
				const ids = selectedMessages.map((_, idx) => idx + 1).join(" ");
				send(`* SEARCH${ids ? ` ${ids}` : ""}`);
				send(`${tag} OK SEARCH completed`);
				return;
			}

			if (command === "FETCH" || (command === "UID" && args[0]?.toUpperCase() === "FETCH")) {
				const isUid = command === "UID";
				const seqSpec = isUid ? args[1] ?? "1:*" : args[0] ?? "1:*";
				const items = (isUid ? args.slice(2) : args.slice(1)).join(" ").toUpperCase();
				const [startRaw, endRaw] = seqSpec.split(":");
				const start = Math.max(1, Number(startRaw) || 1);
				const end = endRaw === "*" || !endRaw ? selectedMessages.length : Math.min(selectedMessages.length, Number(endRaw) || start);

				for (let seq = start; seq <= end; seq++) {
					const msg = selectedMessages[seq - 1];
					if (!msg) continue;
					const flags = msg.read ? "\\Seen" : "";
					const raw = buildRfc822(msg);
					const bytes = Buffer.byteLength(raw, "utf8");
					if (items.includes("BODY[]") || items.includes("RFC822") && !items.includes("RFC822.SIZE")) {
						send(`* ${seq} FETCH (UID ${seq} FLAGS (${flags}) RFC822.SIZE ${bytes} BODY[] {${bytes}}\r\n${raw})`);
					} else {
						send(`* ${seq} FETCH (UID ${seq} FLAGS (${flags}) RFC822.SIZE ${bytes})`);
					}
				}
				send(`${tag} OK FETCH completed`);
				return;
			}

			if (command === "STORE" || (command === "UID" && args[0]?.toUpperCase() === "STORE")) {
				const isUid = command === "UID";
				const seq = Number(isUid ? args[1] : args[0]);
				const action = (isUid ? args.slice(2) : args.slice(1)).join(" ").toUpperCase();
				const msg = selectedMessages[seq - 1];
				if (msg) {
					const db = getDb(env);
					if (action.includes("\\SEEN")) {
						const read = !action.includes("-FLAGS");
						await db.update(messages).set({ read }).where(eq(messages.id, msg.id));
						msg.read = read;
					}
					if (action.includes("\\DELETED")) {
						await db.update(messages).set({ status: "trash" }).where(eq(messages.id, msg.id));
					}
				}
				send(`${tag} OK STORE completed`);
				return;
			}

			if (command === "EXPUNGE") {
				if (selectedFolder) await loadFolder(selectedFolder);
				send(`${tag} OK EXPUNGE completed`);
				return;
			}

			send(`${tag} BAD Unsupported command ${command}`);
		}

		socket.on("data", (chunk) => {
			buffer += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
			let idx: number;
			while ((idx = buffer.indexOf("\n")) !== -1) {
				const line = buffer.slice(0, idx).replace(/\r$/, "");
				buffer = buffer.slice(idx + 1);
				void processLine(line).catch((err) => {
					console.error("IMAP command error", err);
					send("* BAD Internal server error");
				});
			}
		});
	};

	const server = options.tls
		? tls.createServer(
				{
					key: readFileSync(options.tls.keyPath),
					cert: readFileSync(options.tls.certPath),
				},
				handleSocket,
			)
		: net.createServer(handleSocket);

	server.listen(options.port, options.host ?? "0.0.0.0", () => {
		console.log(`Workspace IMAP server listening on ${options.host ?? "0.0.0.0"}:${options.port} (${options.tls ? "IMAPS TLS" : "plain"})`);
	});

	return server;
}
