import type { ReactNode } from "react";
import { AppToaster } from "@/components/app-toaster";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function TablesLayout({ children }: { children: ReactNode }) {
	return (
		<WorkspaceModuleGate moduleId="tables">
			{children}
			<AppToaster />
		</WorkspaceModuleGate>
	);
}
