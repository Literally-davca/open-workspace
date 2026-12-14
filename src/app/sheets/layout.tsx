import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function SheetsLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="sheets">{children}</WorkspaceModuleGate>;
}
