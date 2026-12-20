import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function VaultLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="vault">{children}</WorkspaceModuleGate>;
}
