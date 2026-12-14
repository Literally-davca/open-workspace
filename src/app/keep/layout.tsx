import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function KeepLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="keep">{children}</WorkspaceModuleGate>;
}
