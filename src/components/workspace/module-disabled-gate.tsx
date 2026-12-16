import Link from "next/link";
import type { ReactNode } from "react";
import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getServerTranslator } from "@/lib/i18n/server";
import { isWorkspaceModuleEnabled, WORKSPACE_MODULES, type WorkspaceModuleId } from "@/lib/workspace/modules";

export async function WorkspaceModuleGate({
	moduleId,
	children,
}: {
	moduleId: WorkspaceModuleId;
	children: ReactNode;
}) {
	const enabled = await isWorkspaceModuleEnabled(getEnv().DB, moduleId);
	if (enabled) return <>{children}</>;

	const t = await getServerTranslator();
	const user = await getCurrentUser(getEnv()).catch(() => null);
	const isAdmin = user?.role === "admin";
	const def = WORKSPACE_MODULES.find((m) => m.id === moduleId);
	const label = def?.name ?? moduleId;

	return (
		<div className="flex min-h-dvh items-center justify-center bg-canvas px-4 text-fg">
			<div className="w-full max-w-md rounded-2xl border border-line bg-surface p-8 text-center shadow-sm">
				<h1 className="text-lg font-semibold text-fg">{t("workspace.moduleDisabled.title", { name: label })}</h1>
				<p className="mt-2 text-sm text-fg-muted">
					{isAdmin ? t("workspace.moduleDisabled.body") : t("workspace.moduleDisabled.bodyUser")}
				</p>
				<div className="mt-6 flex items-center justify-center gap-3">
					<Link
						href="/launch"
						className="whitespace-nowrap rounded-full border border-line px-4 py-2 text-xs font-medium text-fg hover:bg-surface-muted"
					>
						{t("workspace.moduleDisabled.backToLauncher")}
					</Link>
					{isAdmin && (
						<Link
							href="/plugins"
							className="whitespace-nowrap rounded-full bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
						>
							{t("workspace.moduleDisabled.adminModules")}
						</Link>
					)}
				</div>
			</div>
		</div>
	);
}
