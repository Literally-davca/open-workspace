/*
 * Stock alerts over the existing Web Push seam (sendPushContent, the same
 * one Drive review notifications use). Routes call this after a movement
 * that left an item at or below its minimum; delivery is best-effort and
 * never fails the stock change itself. The full alert list (expiry, stale)
 * lives in the UI — push is only for the moment stock runs low.
 */

import { formatQtyMilli } from "./core";
import { warehouseNotifyUserIds, type WarehouseItem } from "./service";
import { sendPushContent } from "@/lib/push/server";

export async function notifyLowStock(env: CloudflareEnv, item: WarehouseItem): Promise<void> {
	try {
		const userIds = await warehouseNotifyUserIds(env.DB);
		if (userIds.length === 0) return;
		await sendPushContent(env, userIds, {
			title: `Low stock: ${item.sku}`,
			body: `${item.name} is down to ${formatQtyMilli(item.totalMilli)} ${item.unit} (minimum ${formatQtyMilli(item.minStockMilli)}).`,
			tag: `warehouse-low-${item.id}`,
			url: "/warehouse",
		});
	} catch {
		// Push is a courtesy; the alert is in the UI either way.
	}
}
