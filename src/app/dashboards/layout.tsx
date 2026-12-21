import type { ReactNode } from "react";
import { AppToaster } from "@/components/app-toaster";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function DashboardsLayout({ children }: { children: ReactNode }) {
	return (
		<WorkspaceModuleGate moduleId="dashboards">
			{children}
			<AppToaster />
		</WorkspaceModuleGate>
	);
}
