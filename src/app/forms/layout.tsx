import type { ReactNode } from "react";
import { AppToaster } from "@/components/app-toaster";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function FormsLayout({ children }: { children: ReactNode }) {
	return (
		<WorkspaceModuleGate moduleId="forms">
			{/* "Moved to trash" + Undo toast, visible wherever the hub is scrolled. */}
			<AppToaster />
			{children}
		</WorkspaceModuleGate>
	);
}
