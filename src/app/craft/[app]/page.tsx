import { notFound } from "next/navigation";
import { CraftStudio } from "@/components/workspace/craft-studio";
import { WorkspaceModuleGate } from "@/components/workspace/module-disabled-gate";
import { CRAFT_APPS, isCraftAppId } from "@/lib/workspace/craft-apps";

export default async function CraftAppPage({ params }: { params: Promise<{ app: string }> }) {
	const { app } = await params;
	if (!isCraftAppId(app)) notFound();
	const def = CRAFT_APPS[app];
	return (
		<WorkspaceModuleGate moduleId={def.moduleId}>
			<CraftStudio appId={app} />
		</WorkspaceModuleGate>
	);
}
