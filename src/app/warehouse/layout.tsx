import type { ReactNode } from "react";
import { AppToaster } from "@/components/app-toaster";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function WarehouseLayout({ children }: { children: ReactNode }) {
	return (
		<WorkspaceModuleGate moduleId="warehouse">
			{children}
			<AppToaster />
		</WorkspaceModuleGate>
	);
}
