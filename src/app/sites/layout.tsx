import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function SitesLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="sites">{children}</WorkspaceModuleGate>;
}
