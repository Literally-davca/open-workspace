import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function MindLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="mind">{children}</WorkspaceModuleGate>;
}
