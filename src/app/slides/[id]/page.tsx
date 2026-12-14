import { SlidesEditor } from "@/components/workspace/slides-editor";

export default async function SlideDetailPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return <SlidesEditor fileId={id} />;
}
