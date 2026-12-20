import type { ReactNode } from "react";
import { AppToaster } from "@/components/app-toaster";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";

export default function SignLayout({ children }: { children: ReactNode }) {
	return (
		<WorkspaceModuleGate moduleId="sign">
			{children}
			{/* Toasts keep errors visible wherever the action was triggered
			    (settings at the page bottom, wizard Send below the pages);
			    without a mounted toaster they would vanish. */}
			<AppToaster />
		</WorkspaceModuleGate>
	);
}
