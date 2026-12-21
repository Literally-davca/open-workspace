# OpenCRM

Companies, contacts, deals, support tickets and activities for the people
running the instance — your own clients and jobs first, usable by a small
firm. The module is **off by default**; an admin enables it in
Admin → Plugins / Modules (`crm`).

## Who can use it

Administrators only. The launcher/apps-menu/Ctrl+K tile only ever shows to
admins (and only while the module is on), the session API answers 403 to a
signed-in non-admin, the API-key API requires an admin key owner, and the
assistant tools are not offered to non-admins at all. Every admin sees the
whole CRM — there is no per-record sharing in this wave; `ownerId` /
`assigneeId` mark responsibility and must themselves be active admins.
With the module off, the UI, both APIs and the tools answer as if it did
not exist.

## Model

Own tables (`ep_crm_*`), not the OpenTables model:

- **Company** — name, domain, website, industry, email, phone, address,
  notes, tags, owner.
- **Contact** — company, name, email, phone, job title, notes, tags, owner,
  and an optional link to an OpenContacts contact (`contactId`).
- **Deal** — company/contact, title, pipeline stage
  (`lead → qualified → proposal → negotiation → won/lost`), value in integer
  minor units + currency, probability, expected close date, owner/assignee,
  notes, tags. Kanban (drag between stages) and list views.
- **Ticket** — company/contact, subject, description, status
  (`open/pending/resolved/closed`), priority (`low/normal/high/urgent`),
  assignee, due date; `resolvedAt` is stamped on resolve/close and cleared
  on reopen.
- **Activity** — note/call/email/meeting/task on one record, with an
  optional link by id to a mail message/thread, a calendar event, a task or
  an OpenContacts contact. Links are validated against the owning module
  and never copy its data; deleting a company/contact nulls the relation on
  deals/tickets instead of deleting their history.

Search and the tag filter cover all four record kinds. The overview shows
counts, pipeline totals per stage/currency, open tickets per priority,
tickets coming due and recent activities.

## CSV

Export downloads one entity as CSV (ids and relation ids included, tags
semicolon-joined). Import maps columns by name (comma or semicolon),
validates every row, reports skipped rows and unknown columns, and refuses
files over 2 MB / 5,000 rows. Relation ids in an import must exist.

## REST API

Session API (signed-in admin): CRUD on `/api/crm/companies|contacts|deals|tickets`
(+ `/{id}`), activities on `/api/crm/activities`, plus
`GET /api/crm/overview`, `GET /api/crm/search?q=&tag=`, `GET /api/crm/members`,
`GET /api/crm/link-options?q=`, `GET /api/crm/export?entity=` and
`POST /api/crm/import` (`{entity, csv}`). Lists accept
`q, tag, companyId, contactId, stage, status, priority, assigneeId, ownerId,
limit (≤200), offset`.

API-key API: personal keys with `crm:read` / `crm:write` scopes
(Settings → API keys) whose owner is an administrator; app passwords,
device keys and admin keys are refused.

- `GET|POST /api/v1/crm/{companies|contacts|deals|tickets}`
- `GET|PATCH|DELETE /api/v1/crm/{entity}/{id}`

## Assistant

Admin-only tools: `crm_overview`, `crm_search`, `crm_list`, `crm_activities`
(reads) and `crm_add_activity`. In chat the write only proposes the
activity for the user's approval (`pending_approval`); the assistant never
sends mail from CRM — an `email` activity only records that one happened or
is planned. The floating assistant is available on `/crm`.

## Limits (this wave)

No per-record sharing or non-admin access, no custom fields, no email
ingestion into tickets, no reminders/notifications, UI lists load at most
200 records per entity (search/filter then runs over those; the API itself
paginates), CSV import creates new records only (no upsert by id).
