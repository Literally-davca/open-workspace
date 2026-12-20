import type { ReactNode } from "react";
import { AppToaster } from "@/components/app-toaster";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";
import type { WorkspaceModuleId } from "@/lib/workspace/modules";

export default function MarketLayout({ children }: { children: ReactNode }) {
	// The cast is only until the coordinator adds "market" to
	// WorkspaceModuleId in the shared registry.
	return (
		<WorkspaceModuleGate moduleId={"market" as WorkspaceModuleId}>
			{children}
			<AppToaster />
		</WorkspaceModuleGate>
	);
}
