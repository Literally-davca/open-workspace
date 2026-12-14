import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function TasksLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="tasks">{children}</WorkspaceModuleGate>;
}
