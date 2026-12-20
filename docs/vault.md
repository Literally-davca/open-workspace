# OpenVault

OpenVault is the admin-only preservation module: retention policies, legal
holds, search and export across mail, Drive and chat — plus AI
conversations when an admin explicitly enables them. It is off by default
like the other wave-2/3 modules; an admin enables it in Admin → Modules,
and only admins can open it in Admin → OpenVault (`/vault`) or call
`/api/vault/*` (the data spans every user, so there is no per-user view).
It is an admin setting, not an app, so it never appears in the
launcher/apps menu.

**OpenVault is not a backup.** It keeps snapshots for search and export.
Drive file bytes are not copied, content snapshots are capped, and a
snapshot only refreshes when indexing runs. Keep the regular backups
running.

## How it works

### Index

Indexing is an explicit admin action ("Run indexing now", or
`POST /api/vault/index`). Each run captures up to 500 not-yet-indexed
items per enabled source, oldest first, so repeated runs walk the whole
backlog; once everything is captured, runs refresh the newest items.
Sources and what is snapshotted:

| Source | Table | Snapshot |
| --- | --- | --- |
| Mail | `messages` | subject, from/to/cc, text body (capped at 256 Ki chars), direction/status/thread metadata |
| Drive | `drive_items` | metadata only: name, kind, size, content type, revision, parent, storage key, trashed/updated times — **not the file bytes** |
| Chat | `ep_chat_messages` | author, room, message body (capped) |
| AI | `agent_conversations` + `agent_chat_messages` | title and the conversation transcript (capped); **only when the AI policy is enabled** (default off) |

Every index row carries a SHA-256 content hash over the snapshot. The
index is a snapshot, not a live view: editing or deleting the source item
does not rewrite the vault copy until a later indexing run refreshes it,
and deleting the source never removes the vault copy by itself — the
retention purge is the only way content leaves the vault.

### Retention policies

Per source: capture on/off and an optional retention in days (empty =
keep forever). Defaults: mail, Drive and chat captured and kept forever;
AI conversations not captured.

Retention never deletes on its own. The Retention tab (or
`GET /api/vault/retention`) is a dry-run list of items past their
retention, excluding anything on legal hold. The explicit admin purge
(`POST /api/vault/retention/purge`, max 100 items per run) deletes those
items from their source — mail through the normal permanent-delete path,
Drive through the normal item deletion (descendants included), chat and
AI rows directly — and tombstones the vault row: metadata and hash stay
for the audit trail, the content snapshot is dropped.

### Legal holds

A hold covers a custodian (one user, or everyone), a source (one, or all)
and optionally one specific item, with a required reason and who placed
it when. Releasing a hold keeps the row for the audit trail.

Holds are enforced where permanent deletion actually happens, not just in
the vault UI:

- Drive: `deleteDriveItems` (trash emptying, single/bulk permanent
  delete, the 30-day trash retention, account cleanup) keeps held items
  and their folder chain, deletes the rest, and throws a clear
  `VaultHoldError`.
- Mail: `deleteMessageWithObjects` (bulk permanent delete, empty trash)
  refuses a held message before removing anything.

A hold therefore beats normal deletion and retention alike; the admin
must release it in OpenVault first. Note the batch behaviour: emptying a
trash that contains one held Drive file deletes the rest and reports the
hold error, and the daily trash retention will keep reporting the held
items until the hold is released — they are never silently deleted.

Not covered by enforcement (yet): deleting a whole account/mailbox at
the database level, chat/AI message deletion by their own UIs (holds
still block the vault retention purge for them), and attachment-only
purges. The vault snapshot of a held item also survives source deletion
paths that bypass the two funnels above, which is the preservation point,
but treat the list above as the enforcement boundary.

### Search and export

Search runs over the index (title, participants, content; filters:
source, owner, date range) and flags results that are on legal hold.
An export (from search results or criteria, max 1000 items) stores a JSON
manifest: every item's metadata and content snapshot, its content hash,
and a hash chain over all items seeded from the export id, ending in the
manifest hash shown in the UI. Removing, reordering or editing any item
breaks the chain, so a downloaded export can be verified offline by
recomputing it (`verifyManifest` in `src/lib/vault/core.ts`). Downloads
are admin-only JSON files.

### Audit

Policy changes, hold placement/release, indexing runs, export creation
and download, and retention purges are written to the admin audit log
(`vault.*` actions).

## Storage

Four lazily created tables (no migration needed to switch the module on):
`ep_vault_policies`, `ep_vault_holds`, `ep_vault_items`,
`ep_vault_exports`. Timestamps are epoch milliseconds; content/manifest
columns widen to `LONGTEXT` on MySQL.

## Limits

- Not a backup, not WORM storage, and not a substitute for backups or
  for legal advice. Anyone with database access can alter the tables;
  the manifest hash detects tampering of an export file, not of the DB.
- Drive exports contain metadata, not file content. Export the files
  themselves from Drive if you need the bytes.
- Text snapshots cap at 256 Ki characters per item (flagged as truncated
  in the metadata); mail HTML bodies and attachments are not snapshotted.
- Capture is pull-based: items created and permanently deleted between
  indexing runs never reach the vault. Run indexing on a schedule
  (external cron hitting the API, or manually) if that gap matters.
- One indexing run captures 500 items per source and one purge deletes
  100; large backlogs need repeated runs.
