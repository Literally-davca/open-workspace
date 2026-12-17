import { appRoute } from "@/plugins/app-routes";

export const GET = appRoute("app-drive", "drive/public/[token]", "GET");
export const POST = appRoute("app-drive", "drive/public/[token]", "POST");
export const PUT = appRoute("app-drive", "drive/public/[token]", "PUT");
