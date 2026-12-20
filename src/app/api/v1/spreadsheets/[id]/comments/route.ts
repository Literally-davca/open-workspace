import { editorCommentHandlers } from "@/lib/mcp/api-v1";

const handlers = editorCommentHandlers("sheet", "spreadsheets");
export const GET = handlers.GET;
export const POST = handlers.POST;
