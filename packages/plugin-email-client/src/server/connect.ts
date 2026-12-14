import { emailClientAccounts } from "@mailflare/plugin-sdk/host/db/schema";
import { openMailSocket } from "@mailflare/plugin-sdk/host/lib/mail-connectors/socket";
import { Imap } from "./imap";
import { unseal } from "./secrets";
import type { SmtpConfig } from "./smtp";

export type Account = typeof emailClientAccounts.$inferSelect;

export const secretContext = (account: Pick<Account, "id" | "userId" | "imapHost" | "smtpHost">) =>
	`email-client:${account.id}:${account.userId}:${account.imapHost}:${account.smtpHost}`;

export const connector = (env: CloudflareEnv) => (options: { hostname: string; port: number; tls: "on" | "starttls" | "off" }) => openMailSocket(env, options);

export async function openAccount(env: CloudflareEnv, account: Account): Promise<Imap> {
	const password = await unseal(env, account.secret, secretContext(account));
	return Imap.open(connector(env), { host: account.imapHost, port: account.imapPort, security: account.imapSecurity }, account.username, password);
}

export async function smtpConfig(env: CloudflareEnv, account: Account): Promise<SmtpConfig> {
	return {
		hostname: account.smtpHost,
		port: account.smtpPort,
		security: account.smtpSecurity,
		username: account.username,
		password: await unseal(env, account.secret, secretContext(account)),
		clientName: account.email.slice(account.email.lastIndexOf("@") + 1),
		connect: connector(env),
	};
}
