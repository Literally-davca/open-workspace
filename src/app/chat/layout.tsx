import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function ChatLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="chat">{children}</WorkspaceModuleGate>;
}
