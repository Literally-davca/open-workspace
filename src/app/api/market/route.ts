import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { NO_STORE, requireMarketUser } from "@/lib/market/http";
import { listAddonViews, listInstallViews } from "@/lib/market/service";
import { listAccessibleMailboxes } from "@/lib/mailboxes/access";

/**
 * Catalog + installs for any signed-in user. Non-admins only see enabled
 * installs (what they may open); token/mailbox detail and the mailbox
 * picker data are admin-only.
 */
export async function GET(request: Request) {
	const auth = await requireMarketUser(request);
	if (auth.error) return auth.error;
	const user = auth.user!;
	const isAdmin = user.role === "admin";
	const [addons, installs] = await Promise.all([
		listAddonViews(auth.env),
		listInstallViews(auth.env),
	]);
	const visibleInstalls = isAdmin
		? installs
		: installs
				.filter((install) => install.enabled)
				.map((install) => ({
					...install,
					grantedScopes: [],
					mailboxIds: [],
					tokenStatus: "none" as const,
					tokenPrefix: null,
					tokenCreatedAt: null,
				}));
	const mailboxes = isAdmin
		? (await listAccessibleMailboxes(getDb(auth.env), user)).map((mailbox) => ({
				id: mailbox.id,
				address: `${mailbox.localPart}@${mailbox.hostname}`,
			}))
		: [];
	return NextResponse.json({ addons, installs: visibleInstalls, isAdmin, mailboxes }, NO_STORE);
}
