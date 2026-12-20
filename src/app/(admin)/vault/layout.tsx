import type { ReactNode } from "react";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

// Vault lives in Admin settings, not among the apps (David,
// 2026-12-20). The admin layout provides the shell; this only keeps the
// plugin gate, so a disabled module shows the enable hint instead of data.
export default function VaultLayout({ children }: { children: ReactNode }) {
	return <WorkspaceModuleGate moduleId="vault">{children}</WorkspaceModuleGate>;
}
