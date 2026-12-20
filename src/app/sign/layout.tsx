import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function SignLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="sign">{children}</WorkspaceModuleGate>;
}
