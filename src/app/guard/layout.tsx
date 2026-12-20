import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function GuardLayout({ children }: { children: ReactNode }) {
	// NOTE for integration: "guard" is added to WorkspaceModuleId by the
	// coordinator; until then this literal is an expected tsc error.
	return <WorkspaceModuleGate moduleId="guard">{children}</WorkspaceModuleGate>;
}
