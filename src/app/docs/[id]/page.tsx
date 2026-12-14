import { DocsEditor } from "@/components/workspace/docs-editor";

export default async function DocDetailPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return <DocsEditor fileId={id} />;
}
