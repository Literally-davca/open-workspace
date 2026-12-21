import type { ReactNode } from "react";
import { AppToaster } from "@/components/app-toaster";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { hasAccountingAccess } from "@/lib/accounting/service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

/**
 * Module gate + selected-user gate: with OpenAccounting on, only admins and
 * the users an admin selected may open it (the API enforces the same rule).
 */
export default async function AccountingLayout({ children }: { children: ReactNode }) {
	const env = getEnv();
	const enabled = await isWorkspaceModuleEnabled(env.DB, "accounting");
	if (enabled) {
		const user = await getCurrentUser(env).catch(() => null);
		if (user && !(await hasAccountingAccess(env.DB, user).catch(() => false))) {
			return (
				<div className="flex min-h-dvh items-center justify-center bg-canvas px-4 text-fg">
					<div className="w-full max-w-md rounded-2xl border border-line bg-surface p-8 text-center shadow-sm">
						<h1 className="text-lg font-semibold">OpenAccounting</h1>
						<p className="mt-2 text-sm text-fg-muted">
							OpenAccounting is only for administrators and users an administrator selected in Admin → Plugins.
						</p>
					</div>
				</div>
			);
		}
	}
	return (
		<WorkspaceModuleGate moduleId="accounting">
			{children}
			<AppToaster />
		</WorkspaceModuleGate>
	);
}
