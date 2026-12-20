import { editorCollectionHandlers } from "@/lib/mcp/api-v1";

const handlers = editorCollectionHandlers("sheet", "spreadsheets");
export const GET = handlers.GET;
export const POST = handlers.POST;
