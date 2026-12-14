import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function SlidesLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="slides">{children}</WorkspaceModuleGate>;
}
