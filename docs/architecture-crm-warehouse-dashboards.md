# Architecture Plan: OpenWorkspace Modules, Access Control, Menus & Automation

Status: **Draft (aligned via `/grill-me`, 2026-12-21)**  
Scope: Planning only — no code changes yet.  
Target scale: **Small team/company up to larger multi-role organizations.**

Covers: **OpenCRM, OpenWarehouse, OpenDashboards, OpenTables, OpenSites, OpenMind, OpenAutomate**, plus **central module permissions**, **per-user customizable Apps Menu**, **modular right quick rail**, **unified Assistant panel**, **expanded Assistant capabilities with Admin tool policies**, **BYO AI providers**, **Help center**, **global hide-templates toggle**, and **OpenMarket catalog cleanup**.

## 1. Problems Identified in Current State

- **Monolithic tabbed UIs**:
  - `src/app/crm/page.tsx` (1,072 lines) packs overview, companies, contacts, deals (kanban/list), tickets, activities, import/export, and modals into one page with tabs.
  - `src/app/warehouse/page.tsx` (991 lines) packs overview/alerts, items, stock, movements ledger, transfers, stocktakes, warehouses/locations, roles, and barcodes into one page with tabs.
  - `src/app/dashboards/` already splits list (`page.tsx`) and detail (`[dashboardId]/page.tsx`), unlike CRM and Warehouse.
- **Inconsistent access models**:
  - `src/lib/workspace/modules.ts` only provides global boolean enable/disable flags (`defaultEnabled`), plus hardcoded `adminOnly`.
  - OpenCRM is hardcoded to admins only (no non-admin access, no per-record sharing).
  - OpenWarehouse uses its own `ep_warehouse_members` table (`manager` / `keeper`) and lets any signed-in user read everything.
  - OpenDashboards uses 3 scopes (`instance` / `personal` / `team`) plus per-dashboard sharing (`viewer` / `editor`).
- **Disconnected modules**:
  - OpenDashboards cannot read widgets from OpenCRM or OpenWarehouse (only tasks, calendar, drive, forms, ai_usage, tables, instance).
  - OpenWarehouse only has a free-text `externalRef` field with no wired links.
- **Inconsistent UI components**:
  - OpenCRM uses `Select` from `@/design-system`; OpenDashboards maintains its own custom `Dropdown` in `src/app/dashboards/ui.tsx`.
- **Client-side loading caps & non-transactional writes**:
  - CRM loads 6 endpoints at once (`Promise.all`, `limit=200` per entity) and filters client-side.
  - Warehouse loads 8 endpoints at once (`Promise.all`, `limit=500` items, `limit=1000` stock, `limit=200` movements) and reloads everything after every action.
  - Warehouse multi-line transfers and stocktake approvals post line by line without an atomic transaction.
- **Hardcoded right quick rail**:
  - `src/components/workspace/workspace-side-panel.tsx` (1,003 lines) hardcodes `RailAppId = "calendar" | "keep" | "tasks" | "contacts" | "drive" | "chat" | "mail"`.
- **Flat, non-customizable Apps Menu**:
  - `src/components/apps-menu.tsx` renders 22+ icons in a flat grid with hardcoded `order` values (four apps — `dashboards`, `crm`, `accounting`, `warehouse` — share `order: 66`). No categories, search, pinning, folders, or per-user customization.
- **Additional monolithic module UIs**:
  - `src/app/tables/[baseId]/page.tsx` (1,313 lines) mixes tables, fields, 4 views, filters, sharing, public link, and CSV; capped at 1,000 records per query, orphaned `link` ids on delete, gallery covers show filenames only.
  - `src/app/sites/[id]/page.tsx` (673 lines) + `block-editor.tsx` (243 lines) mix page editing with domains, members, versions, and custom HTML/CSS.
  - `src/app/mind/[id]/page.tsx` (751 lines) packs the whole map editor into one screen.
  - `src/app/automate/page.tsx` (1,208 lines) is a single-page UI; triggers/steps cover only `manual`, `mail`, `form`, `drive`, `schedule`, `webhook`, calendar, tasks, Chat, approval, AI, `set_variable`, `day_brief`, and App Script (`code`). No CRM, Warehouse, Tables, Accounting, Dashboards, Sites, or external HTTP integrations.
- **Split Assistant panel UX**:
  - Mail, Drive, Calendar, Admin, and the launcher place an assistant button in their header.
  - 23 other routes (`FLOATING_PREFIXES` in `src/components/agent/floating-assistant.tsx`) fall back to a floating FAB + right-edge drawer. No toggle between docked vs. floating, and no left/right side switching.
- **OpenMarket "coming-soon" mismatch**:
  - Per `docs/market.md`, add-ons never execute server-side code (manifest + link/sandboxed iframe + scoped MCP token only).
  - Three of the five `coming-soon` entries in `src/lib/market/catalog.ts` conflict with this model or belong in core modules: `backups-s3-webdav`, `import-nextcloud-m365`, and `qualified-signatures` (tied to unavailable OpenSign).
  - Five `available` entries simply link to built-in features without visually separating them from external add-ons.
- **No granular admin controls for Assistant tools**:
  - `src/lib/tools/registry.ts` only checks `isWorkspaceModuleEnabled()` and `tool.available(user)`. There are no per-tool, per-category, or per-role admin switches, and modules like OpenCRM, OpenWarehouse, OpenDashboards, OpenSites, OpenMind, OpenTables, and OpenAutomate are missing write/action tools.

---

## 2. Agreed Decisions

### 2.1 Central Module Access Matrix (Roles, Groups & Users)
- **Two-layer model**:
  1. Global module enable/disable toggle (`WORKSPACE_MODULES`).
  2. Central access matrix: `module × (role | group | user) → none | read | write | manager`.
- **Default on enable**: when an admin switches a module on, **only Admins** get access by default; the admin then grants roles, groups, or individual users.
- **OpenCRM**: remove hardcoded `adminOnly` restriction — assign CRM to sales/team members via the same central matrix.
- **Alignment of existing modules**: map OpenWarehouse (`keeper` → `write`, `manager` → `manager`) and OpenAccounting (selected users) onto the central matrix instead of maintaining parallel ad-hoc permission tables.

### 2.2 Information Architecture & Unified Design System
- **Dedicated left sidebar + separate sub-routes** per module:
  - **OpenCRM**:
    - `/crm` (Overview)
    - `/crm/deals` (Kanban & list)
    - `/crm/companies`
    - `/crm/contacts`
    - `/crm/tickets`
    - `/crm/settings` (CSV import/export, config, module access shortcut)
  - **OpenWarehouse**:
    - `/warehouse` (Overview & alerts)
    - `/warehouse/stock`
    - `/warehouse/movements`
    - `/warehouse/transfers`
    - `/warehouse/stocktakes`
    - `/warehouse/items` (Catalog + barcode labels)
    - `/warehouse/settings` (Warehouses, locations, CSV import/export, access shortcut)
  - **OpenDashboards**:
    - `/dashboards` (List + role-based starter templates)
    - `/dashboards/[dashboardId]` (Clean detail view)
- **Progressive disclosure**: daily operations sit at top level; setup, catalog config, locations, CSV import/export, and roles live under `Settings`.
- **Unified design system across all of OpenWorkspace**: replace one-off controls (e.g. `Dropdown` in `src/app/dashboards/ui.tsx`) and raw styled inputs with shared `@/design-system` components (selects, filter bars, empty states, tables/cards, slide-over details).

### 2.3 Cross-Module Links & OpenDashboards
- **Dashboards widgets**: support widgets from **any enabled module the viewer has at least `read` access to** (CRM, Warehouse, Tasks, Calendar, Drive, Forms, AI usage, Tables, Instance, and later Accounting). Permissions are evaluated strictly per viewer.
- **Role-based starter templates**: provide ready-made templates in OpenDashboards (e.g. Sales/CRM, Warehouse, Admin/Company) so users do not start from a blank screen.
- **CRM ↔ Warehouse linking**: lightweight, optional ID/relation links with **no hard dependency** — when both modules are enabled, users can link items/companies/deals; when one is disabled, the other continues working normally.

### 2.4 Modular Right Quick Rail (`workspace-side-panel.tsx`)
- Replace hardcoded `RailAppId` union with a **plugin-slot registry** so modules can register their own mini-panels.
- **New panels to add**:
  1. **OpenCRM mini-view**: quick company/contact search, add note/activity, open deals, my tickets.
  2. **OpenWarehouse mini-view**: SKU/EAN lookup (scanner/camera/typing), instant stock check, low-stock/expiry alerts, quick receipt/issue.
  3. **OpenDashboards mini-view**: pinned KPI stats / favorite dashboard snapshot.
  4. **Cross-module Notifications center**: low stock, expiring batches, assigned tickets, pending approvals.
  5. **Global Quick Actions (`+`)**: new task, note, CRM activity, stock movement.
- **Visibility**: automatically driven by the central module access matrix (`none` hides the icon completely); users can still reorder and hide permitted icons.
- **Capacity safeguard**: with 7 existing + 5 new items (up to 12 icons), define sensible defaults and overflow/scrolling for smaller screens so the rail stays clean.

### 2.5 Scalability & Data Integrity
- **Server-side pagination, search & filters** on every sub-route. Remove full-module `Promise.all` fetches and fixed client-side caps (200 / 500 / 1000).
- **Atomic transactions** for multi-line warehouse operations (transfer send/receive, stocktake approval) wherever the active DB dialect supports transactions, avoiding partial writes on mid-way failures.

### 2.6 Customizable Apps Menu (`src/components/apps-menu.tsx`)
- **Categories by default**: group apps into clear categories (`Komunikace`, `Soubory & Office`, `Produktivita`, `Byznys & Data`, `Admin / Tvorba`) instead of a flat 22+ icon grid with colliding `order: 66` values.
- **Per-user customization**:
  - Pin favorites to the top.
  - Drag-and-drop reorder.
  - Hide apps from the main menu (still accessible via "All apps" / `Ctrl+K`).
  - Create custom folders/groups (e.g. "Obchod", "Denní práce", "Nástroje").
  - Inline search directly inside the Apps Menu.
- **Persistence & defaults**: store per-user layout **server-side in the user profile** (synced across web and desktop). Admins can configure default categories/order.
- **Access gating**: automatically filtered by the central module access matrix (`none` hides the app completely).

### 2.7 OpenTables (`src/app/tables/[baseId]/page.tsx`)
- **Split layout**: left sidebar (tables & views inside the base) + clean view toolbar (filters, sorts, grouping) + separate modal/sub-view for Sharing, Public link, and CSV import/export (all using `@/design-system`).
- **Resolve known limits**:
  - Server-side pagination (remove the 1,000-record cap).
  - Clean up stale `link` field references when a linked record is deleted.
  - Render real image previews in Gallery view instead of attachment filenames only.

### 2.8 OpenSites (`src/app/sites/[id]/page.tsx`)
- **Split Editor vs. Site Settings**:
  - **Editor**: left page list + canvas + right block inspector.
  - **Site Settings**: separate sub-pages/section for Domains, Members, Visibility, Global CSS, and Version History.
- **Cleaner day-to-day UX**:
  - Hide custom HTML/CSS source behind an **Advanced / Code** toggle.
  - Live responsive preview (**Desktop / Tablet / Mobile**) alongside the editor.
  - Clear publish status in the top bar (Draft vs. Published version + 1-click Publish / view live).

### 2.9 OpenMind (`src/app/mind/[id]/page.tsx`)
- **Canvas-first layout**: minimalist top bar (title, save/sync state, share, export), floating bottom toolbar (zoom, add node, template, outline toggle), node properties shown in a contextual right panel only when a node is selected.
- **UX upgrades**:
  - **Map ↔ Outline view** toggle for fast keyboard editing and large maps.
  - Quick branch conversion from node context menu (OpenTasks, OpenDocs, optionally CRM note).
  - Categorized template picker and cleaner recent/shared maps overview on `/mind`.

### 2.10 OpenAutomate (`src/app/automate/page.tsx`)
- **Split UI**: left sidebar + sub-routes (`Toky`, `Šablony`, `Historie běhů`, `Čekající schválení`) + dedicated flow editor (`/automate/[id]`) with step-by-step integration picker.
- **New integrations (triggers & actions)**:
  - **OpenCRM**: triggers (new deal, stage change, new ticket); actions (create activity/deal/ticket, update record).
  - **OpenWarehouse**: triggers (below minimum, expiry, movement); actions (create movement/transfer, find item).
  - **OpenTables**: triggers (new/updated record); actions (add/update/query record).
  - **OpenAccounting**: triggers (new/paid/overdue invoice); actions (create draft invoice/expense).
  - **OpenDashboards / Notifications / OpenSites**: send notification to center, trigger site publish/rebuild, forward KPI report.
  - **External HTTP Request / API**: `GET`/`POST`/`PATCH` with headers, auth, and JSON response parsing.
- **Permission enforcement**: every step runs under the **flow owner's** permissions from the central module access matrix (no flow may read or write a module its owner cannot access).

### 2.11 Unified Assistant Panel (`src/components/agent/floating-assistant.tsx` & `agent-panel.tsx`)
- **Single header entry point**: render the Assistant button in `AppHeader` across OpenWorkspace (whenever AI assistant is enabled), backed by one shared panel host. Keep a FAB fallback only for pages without `AppHeader`.
- **View modes**:
  - **Docked side panel** (right or left)
  - **Floating window** (draggable & resizable)
  - **Full-size** overlay
- **Clean panel layout** (refactor `agent-panel.tsx`, currently 782 lines mixing `@/components/ui/*` and `@/design-system`):
  - Minimal header: New chat, History, Settings, View mode (docked/floating, left/right, full-size), Close.
  - Separate drawer/tabs for **History**, **Jobs**, and **Settings** (model, memory, writing style, MCP).
  - Standardize all controls on `@/design-system`.
- **Layout behavior**: when docked on the right, sit beside the right quick rail without overlapping it and reserve `--ep-assistant-offset` so page content shrinks cleanly. On mobile, always open as a bottom sheet / fullscreen view.
- **New chat interactivity**:
  - **Inline interactive cards & forms** for module actions directly inside messages (CRM deal, warehouse movement, dashboard widget, OpenTables row).
  - **Universal approval card + Undo button** for write actions across modules (replacing fragmented one-off approval cards).
  - **`@` mentions** in the composer to attach workspace context (Drive file, CRM company, warehouse item, table, email) + **`/` slash commands** for quick prompt templates.
  - **Inline live charts / mini-stats** directly in assistant replies without leaving the chat.

### 2.12 OpenMarket Catalog Cleanup (`src/lib/market/catalog.ts`)
- **Clear separation in UI**: split **Built-in features** (shortcuts to existing modules/settings) from **External add-ons & integrations** (official + private manifests).
- **Clean up `coming-soon` entries**:
  - Move `backups-s3-webdav` → core (`Admin → Backups`); remove from OpenMarket.
  - Move `import-nextcloud-m365` → core (`Settings → Import`); remove from OpenMarket.
  - Remove `qualified-signatures` from OpenMarket (belongs with unavailable **OpenSign** module).
  - Keep `github-gitlab` as the first real external integration (webhook + OpenAutomate friendly), clearly marked `coming soon`.
  - Resolve `rss-reader` either as a small first-party module or as an external add-on.
- Keep genuinely future external integrations clearly displayed as **coming soon**.

### 2.13 Expanded Assistant Capabilities & Admin Tool Policies (`src/lib/tools/registry.ts`)
- **Three-layer enforcement** (same registry for Chat Assistant & MCP):
  1. Module is globally enabled (`WORKSPACE_MODULES`).
  2. User holds the required level in the **central module access matrix** (`read` / `write` / `manager`).
  3. Tool/category is allowed in **Admin → AI Assistant tool policy** (per role, group, or user; off/read-only/read+write).
- **New capabilities to add**:
  - **OpenCRM & OpenWarehouse writes**: create/update companies, contacts, deals, tickets; create warehouse items and propose transfers/stocktakes.
  - **OpenTables & OpenDashboards writes**: update/delete records, create bases/views; create dashboards and add widgets.
  - **OpenSites, OpenMind & OpenAutomate actions**: edit page blocks; create maps, add nodes, convert branches; create/toggle/run flows and handle pending approvals.
  - **Personal account & UI preferences**: adjust Apps Menu layout, right rail pinning/order, and personal preferences.
  - **Cross-module agentic workflows**: multi-step actions across modules (e.g., email → CRM deal + task + Drive folder).
- **Confirmation policy**: write and sensitive actions require `confirmInChat` approval by default; admins can configure policy (`always ask` vs. `allow without prompt` for explicitly chosen safe tools).

### 2.14 Supported AI Providers & User BYO Keys (`src/lib/agent/provider{,-constants}.ts`)
- **Admin allow-list**: admins choose which providers are enabled on the instance (`openai`, `anthropic`, `openrouter`, `groq`, `cloudflare`, custom HTTPS / Ollama) and toggle whether users are allowed to connect their own API keys (BYO).
- **Per-user BYO keys**: encrypted server-side storage bound to the user profile, used only for that user's requests (so background jobs & MCP also work). Fallback to the instance provider only if explicitly allowed by the admin. Separate usage/cost tracking between instance keys and BYO keys.

### 2.15 Help Center Expansion (`src/app/help/`, `src/lib/help/articles.ts`)
- **Full module coverage**: add structured guides for **CRM, Warehouse, Dashboards, Tables, Sites, Mind, Automate, Market, Guard, Vault, and Accounting**, grouped cleanly by category and audience (**User** vs. **Admin**).
- **Navigation & discovery**: full-text search, sidebar chapter navigation, and an **"Ask the assistant"** button directly on articles and in `/help`.
- **Contextual links**: a `?` shortcut in every module header opens its matching `/help` section directly.
- **Module-aware visibility**: dynamically filter or badge articles based on which modules are enabled on the instance so users are not cluttered with guides for disabled modules.

### 2.16 Global Hide Templates Toggle (`src/components/workspace/template-gallery.tsx`)
- **Controls**: global per-user toggle (in **Settings** + a quick **"Hide templates"** button directly inside the template gallery), plus an admin-configurable instance default.
- **Scope**: hides all built-in template galleries/pickers across **Docs, Sheets, Slides, Forms, Mind, Dashboards, and Automate**, leaving direct **"Create blank"** actions.
- **Excludes**: user-owned canned email templates (`src/components/compose/template-menu.tsx`) stay separate and unaffected.

---

## 3. Unified Phased Rollout Order

1. **Phase 1 — Central module access matrix, customizable Apps Menu, unified Assistant panel, tool policies & BYO AI providers**
   - Data model, API enforcement, Admin UI for assigning `none | read | write | manager` per role/group/user (default-to-admin on enable; lift hardcoded `adminOnly` on OpenCRM; align Warehouse & Accounting).
   - Server-synced per-user Apps Menu (categories, pinning, drag reorder, hide, custom folders, inline search) gated by the central matrix.
   - Unified Assistant button in `AppHeader` (with FAB fallback only where there is no `AppHeader`), supporting docked left/right, floating drag/resize, full-size, and mobile bottom sheet.
   - Admin → AI Assistant tool policy matrix (module/category + per-tool switches, read vs. write, confirmation policy) wired into `src/lib/tools/registry.ts`.
   - Admin allow-list of supported AI providers + encrypted per-user BYO API keys with separate usage/cost tracking.
   - Global hide-templates toggle (per-user setting + quick button in `template-gallery.tsx` + admin default) covering Docs, Sheets, Slides, Forms, Mind, Dashboards, and Automate (email canned templates stay separate).
2. **Phase 2 — OpenCRM, OpenWarehouse & OpenDashboards refactor**
   - Split `src/app/crm/page.tsx` and `src/app/warehouse/page.tsx` into sidebar + sub-routes with `Settings` separation.
   - Standardize `@/design-system` usage across OpenWorkspace (remove ad-hoc wrappers like `Dropdown` in `dashboards/ui.tsx`).
   - Switch to server-side pagination, search, and filters.
   - Add atomic transactions for warehouse transfers and stocktake approvals.
   - Add permission-aware Dashboards widgets (CRM, Warehouse, etc.), role-based starter templates, and optional CRM ↔ Warehouse relation links.
3. **Phase 3 — OpenTables, OpenSites, OpenMind & OpenMarket cleanup**
   - OpenTables: sidebar + separated Sharing/Public/CSV, server-side pagination, stale `link` cleanup, Gallery image previews.
   - OpenSites: Editor vs. Settings split, Advanced/Code toggle for HTML/CSS, Desktop/Tablet/Mobile preview, Draft vs. Live top bar.
   - OpenMind: canvas-first layout, Map ↔ Outline toggle, branch conversion context menu, categorized templates on `/mind`.
   - OpenMarket: separate built-in shortcuts vs. external add-ons; remove `backups-s3-webdav`, `import-nextcloud-m365`, and `qualified-signatures`; keep external `coming soon` integrations (`github-gitlab`, decide `rss-reader` placement).
   - Help Center (`/help`): cover all new modules (User vs. Admin), full-text search + sidebar chapters, "Ask the assistant", contextual `?` links, and module-aware filtering.
4. **Phase 4 — OpenAutomate UI split & integration registry**
   - Split `src/app/automate/page.tsx` into sidebar + sub-routes + `/automate/[id]`.
   - Ship triggers & actions for OpenCRM, OpenWarehouse, OpenTables, OpenAccounting, OpenDashboards/Notifications/OpenSites, and External HTTP Request, strictly enforced against the flow owner's central module permissions.
5. **Phase 5 — Modular right quick rail**
   - Introduce plugin-slot registry in `workspace-side-panel.tsx`.
   - Ship mini-views for OpenCRM, OpenWarehouse, OpenDashboards, plus Notifications center and Global Quick Actions (`+`).
   - Enforce central module permissions and add sensible defaults / overflow handling.

## 4. Explicitly Deferred (Not in This Wave)
- Full ERP coupling (stock reservation from CRM deals, auto-issue on deal won).
- Per-warehouse ACLs and per-record CRM sharing (revisit if needed by larger deployments after Phases 1–5).
