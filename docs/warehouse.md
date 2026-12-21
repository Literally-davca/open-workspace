# OpenWarehouse

Stock management for one workspace: multiple warehouses, items with
internal SKUs and EAN-13 barcodes, locations, an immutable movement
ledger, transfers, stocktakes and alerts. The module is **off by
default**; an admin enables it in Admin → Plugins / Modules
(`warehouse`). With the module off, the UI, the session API and the
API-key API all answer as if it did not exist.

## Model

- **Warehouse** — code + name (+ description/address). Archiving keeps
  history; deleting is only for warehouses that never held anything.
- **Location** — a position inside a warehouse: code plus optional
  zone / rack / shelf / bin. Stock may also sit in a warehouse without a
  location.
- **Item** — SKU (internal code, unique), name, EAN-13 (check digit
  validated, unique), an extra free barcode, unit, minimum stock, price
  (integer cents + currency), batch tracking flag, and a free
  `externalRef` seam (e.g. `crm:company/123`, `accounting:item/9`) so
  OpenCRM/OpenAccounting can link later without a hard dependency —
  those modules may be off.
- **Stock** — balance per item × warehouse × location × batch × expiry.
  Quantities are integer milli-units: `pcs`/`pack` must be whole,
  `kg`/`l`/`m` may carry up to three decimals. No floats anywhere.
- **Movement** — the ledger: receipt, issue, correction (signed, reason
  required), transfer out/in, stocktake. Rows are only ever inserted,
  carry the balance after, the reason and the user, and stock never
  goes below zero. A mistake is fixed with a correction movement.
- **Transfer** — draft → sent (stock leaves the source) → received
  (stock lands at the destination; a line may arrive short and the
  shortfall is recorded, never invented). Cancelling a sent transfer
  returns the stock to the source.
- **Stocktake** — snapshots expected balances for a warehouse (or one
  location), keepers count, a manager approves. Approval posts each
  difference (counted − snapshot) as a stocktake movement, so movements
  recorded while counting are preserved. Lines can be added for stock
  found on the shelf but missing from the snapshot.
- **Alerts** — total stock at or below the item minimum, batches
  expiring within 30 days or already expired, and stocked items with no
  movement for 90 days. Shown in the UI; a movement that drops an item
  to/below its minimum also pushes (Web Push) to admins and warehouse
  members.

## Roles

- **Administrator** (workspace role): everything, including granting
  warehouse roles.
- **Manager** (`ep_warehouse_members.role = 'manager'`): warehouses,
  locations, items, CSV item import, stocktake approval/cancel.
- **Keeper** (skladník): movements, transfers, stocktake creation and
  counting, CSV stock import.
- **Everyone else** signed in: read-only (stock, items, movements,
  alerts). There is no per-warehouse ACL — roles are workspace-wide.

## Barcodes and labels

Lookup accepts SKU, EAN or the extra barcode (typed, scanner keyboard,
or camera via `BarcodeDetector` where the browser supports it). Labels
print inline SVG rendered by the shared core encoder: EAN-13 when the
item has one, otherwise Code 128 (subset B) of the SKU. No barcode
library is bundled.

## CSV

- Items: `sku,name,description,ean,barcode,unit,min_stock,price,currency,track_batch,external_ref`
  — import upserts by SKU; export downloads the same shape.
- Stock: `sku,warehouse_code,location_code,batch,expiry_date,qty` —
  import sets absolute balances as correction movements with the reason
  `CSV import`; export lists non-zero balances.
- Comma or semicolon delimiter; up to 5,000 rows; per-row errors are
  reported, valid rows still apply.

## REST API (API key)

Personal API keys with the `warehouse:read` / `warehouse:write` scopes
(Settings → API keys). App passwords, device keys and admin keys are
refused. The key owner's warehouse role still applies to writes.

- `GET /api/v1/warehouse/items?search=&limit=`
- `GET /api/v1/warehouse/stock?warehouseId=&itemId=&search=`
- `GET /api/v1/warehouse/alerts`
- `GET /api/v1/warehouse/movements?itemId=&warehouseId=&limit=`
- `POST /api/v1/warehouse/movements` — `{ itemId, warehouseId,
  locationId?, batch?, expiryDate?, kind, qty, reason? }`
  (`warehouse:write` + keeper role or above)

The session API under `/api/warehouse/*` mirrors the UI (warehouses,
locations, items, lookup, stock, movements, transfers, stocktakes,
alerts, members, export/import).

## Assistant tools

While the module is on, the floating assistant (and MCP, under the
workspace read scope) gets `warehouse_list_stock`,
`warehouse_list_warehouses`, `warehouse_find_item`, `warehouse_alerts`
and `warehouse_propose_movement`. The proposal tool validates a
receipt/issue/correction/transfer against real stock and returns it for
the user's confirmation — the assistant never changes stock itself.

## Limits

- No realtime: the page reloads after each action.
- Multi-line operations (transfer send/receive, stocktake approval)
  validate first, then post line by line; there is no cross-dialect
  transaction, so a database failure mid-way can leave earlier lines
  posted (each with its ledger row, so the state stays explainable).
- Stock lists are capped (1,000 rows per query, 500 items); search
  narrows them.
- Prices are informational (no valuation/FIFO); currency is per item.
