import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function FormsLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="forms">{children}</WorkspaceModuleGate>;
}
