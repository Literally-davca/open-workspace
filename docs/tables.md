# OpenTables

Relational tables in the style of Airtable. The module is **off by default**;
an admin enables it in Admin → Plugins / Modules (`tables`). With the module
off, the UI, the session API, the public share link and the API-key API all
answer as if it did not exist.

## Model

- **Base** — a container owned by one account, shared with others as
  viewer/editor, optionally exposed through a public read-only link.
- **Table** — inside a base; starts with one text field and a grid view.
- **Field** (column) — typed: `text`, `number`, `date` (YYYY-MM-DD),
  `checkbox`, `select`, `multi_select`, `link` (records of another table in
  the same base), `attachment` (Drive files the attaching user owns or that
  are shared with them; attaching requires OpenDrive to be on), `person`
  (workspace accounts). A field's type is immutable; rename and choice edits
  are allowed, but removing a choice that records still use is refused.
- **Record** — values keyed by field id. Unknown field ids are refused.
- **View** — `grid`, `kanban` (columns from a select field, drag cards to
  change it), `calendar` (by a date field), `gallery` (cover from an
  attachment field). Every view stores filters, sorts and optional grouping;
  editing them in the toolbar saves them into the view (editors only).

## Sharing

- Owner: everything, including members, the public link and deleting the base.
- Editor: tables, fields, views and records.
- Viewer: read-only.
- Public link: anyone with the token can read the base. Attachment ids and
  person emails are not exposed (names only); turning the link off or
  regenerating it invalidates the old token immediately.
- A base the signed-in user has no role on answers 404, like a missing base.

## CSV

Export downloads the table as CSV (link/person cells hold ids, so the file
re-imports). Import maps columns by field name (comma or semicolon
delimiter), coerces values per field type, reports skipped rows, and skips
attachment columns (a CSV cannot carry Drive files). Limit 5,000 rows.

## REST API (API key)

Personal API keys with the `tables:read` / `tables:write` scopes (Settings →
API keys). App passwords, device keys and admin keys are refused.

- `GET /api/v1/tables/bases` — bases the key owner can access, with schema.
- `GET /api/v1/tables/tables/{tableId}/records?viewId=&search=&limit=`
- `POST /api/v1/tables/tables/{tableId}/records` — `{ "values": { fieldId: value } }`
- `GET|PATCH|DELETE /api/v1/tables/tables/{tableId}/records/{recordId}`

Writes need `tables:write` and editor access to the base; the key acts as its
owner account for all permission checks.

## Assistant tools

While the module is on, the floating assistant (and MCP, under the workspace
read/write scopes) gets `tables_list_bases`, `tables_create_table`,
`tables_add_record` and `tables_query_records`.

## Storage

`ep_tables_bases`, `ep_tables_members`, `ep_tables_tables`,
`ep_tables_fields`, `ep_tables_views`, `ep_tables_records` — created lazily
by the module and mirrored by migrations in all three dialects; included in
backups (workspace group). Record values are JSON keyed by field id.

## Known limits

- Records are read up to 1,000 per table query (no server pagination yet).
- Deleting a record does not unlink it from link cells elsewhere; the stale
  id stays visible until an editor clears it.
- Gallery covers show the attachment name, not an image preview.
- No realtime co-editing; the last save wins per record.
