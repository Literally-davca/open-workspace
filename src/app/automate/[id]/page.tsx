import { AutomateApp } from "@/components/automate/automate-app";

export default async function AutomateEditorPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return <AutomateApp view="editor" flowId={id} />;
}
