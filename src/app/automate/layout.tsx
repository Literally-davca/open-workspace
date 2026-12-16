import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function AutomateLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="automate">{children}</WorkspaceModuleGate>;
}
