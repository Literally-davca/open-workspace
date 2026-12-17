import { appRoute } from "@/plugins/app-routes";

export const GET = appRoute("app-drive", "drive/items/[id]/link", "GET");
export const POST = appRoute("app-drive", "drive/items/[id]/link", "POST");
export const PATCH = appRoute("app-drive", "drive/items/[id]/link", "PATCH");
export const DELETE = appRoute("app-drive", "drive/items/[id]/link", "DELETE");
