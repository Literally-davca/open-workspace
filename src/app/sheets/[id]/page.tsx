import { SheetsEditor } from "@/components/workspace/sheets-editor";

export default async function SheetDetailPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return <SheetsEditor fileId={id} />;
}
