import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function DocsLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="docs">{children}</WorkspaceModuleGate>;
}
