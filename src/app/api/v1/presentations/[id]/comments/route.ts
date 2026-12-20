import { editorCommentHandlers } from "@/lib/mcp/api-v1";

const handlers = editorCommentHandlers("slide", "presentations");
export const GET = handlers.GET;
export const POST = handlers.POST;
