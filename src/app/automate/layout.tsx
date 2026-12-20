import type { ReactNode } from "react";
import { AppToaster } from "@/components/app-toaster";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function AutomateLayout({ children }: { children: ReactNode }) {
	return (
		<WorkspaceModuleGate moduleId="automate">
			{/* Save/run errors must be visible wherever the editor is scrolled;
			    the inline banner sits at the top of a long page. */}
			<AppToaster />
			{children}
		</WorkspaceModuleGate>
	);
}
