import Link from "next/link";
import type { ReactNode } from "react";
import { getEnv } from "@/lib/cloudflare";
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

	const def = WORKSPACE_MODULES.find((m) => m.id === moduleId);
	const label = def?.name ?? moduleId;

	return (
		<div className="flex min-h-dvh items-center justify-center bg-canvas px-4 text-fg">
			<div className="w-full max-w-md rounded-2xl border border-line bg-surface p-8 text-center shadow-sm">
				<h1 className="text-lg font-semibold text-fg">{label} is disabled</h1>
				<p className="mt-2 text-sm text-fg-muted">
					This Workspace module is currently turned off by your administrator. Enable it in Admin &rarr; Modules to use it.
				</p>
				<div className="mt-6 flex items-center justify-center gap-3">
					<Link
						href="/drive"
						className="whitespace-nowrap rounded-full border border-line px-4 py-2 text-xs font-medium text-fg hover:bg-surface-muted"
					>
						Back to Drive
					</Link>
					<Link
						href="/plugins"
						className="whitespace-nowrap rounded-full bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
					>
						Admin Modules
					</Link>
				</div>
			</div>
		</div>
	);
}
