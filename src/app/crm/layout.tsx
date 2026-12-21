import type { ReactNode } from "react";
import { AppToaster } from "@/components/app-toaster";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function CrmLayout({ children }: { children: ReactNode }) {
	return (
		<WorkspaceModuleGate moduleId="crm">
			{children}
			<AppToaster />
		</WorkspaceModuleGate>
	);
}
