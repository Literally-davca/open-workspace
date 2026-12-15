import Link from "next/link";
import type { ReactNode } from "react";
import { getEnv } from "@/lib/cloudflare";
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
	const def = WORKSPACE_MODULES.find((m) => m.id === moduleId);
	const label = def?.name ?? moduleId;

	return (
		<div className="flex min-h-dvh items-center justify-center bg-canvas px-4 text-fg">
			<div className="w-full max-w-md rounded-2xl border border-line bg-surface p-8 text-center shadow-sm">
				<h1 className="text-lg font-semibold text-fg">{t("workspace.moduleDisabled.title", { name: label })}</h1>
				<p className="mt-2 text-sm text-fg-muted">
					{t("workspace.moduleDisabled.body")}
				</p>
				<div className="mt-6 flex items-center justify-center gap-3">
					<Link
						href="/drive"
						className="whitespace-nowrap rounded-full border border-line px-4 py-2 text-xs font-medium text-fg hover:bg-surface-muted"
					>
						{t("workspace.moduleDisabled.backToDrive")}
					</Link>
					<Link
						href="/plugins"
						className="whitespace-nowrap rounded-full bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
					>
						{t("workspace.moduleDisabled.adminModules")}
					</Link>
				</div>
			</div>
		</div>
	);
}
