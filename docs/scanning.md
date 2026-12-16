# Antivirus scanning

Open Workspace scans incoming mail attachments and Drive uploads. Settings live in
**Admin → Scanning**: level, what happens when malware is found, a local SHA-256
blocklist, recent results with quarantine release, and a Drive rescan button.

## Levels

| Level | What runs | Load |
| --- | --- | --- |
| Off | Nothing | — |
| **Mild** (default) | In-process heuristics: executable/macro/container types, double extensions, hidden characters in names, magic bytes vs. claimed extension, Office macros (`vbaProject.bin`) and embedded objects, ZIP directory listing, HTML disguised as a document, EICAR test signature, local SHA-256 blocklist | Negligible, no external service |
| Medium | Mild + **ClamAV** signature scanning of every attachment and Drive upload | ClamAV sidecar, ~1.2–1.5 GiB RAM resident (3 GiB container limit, see below) |
| Thorough | Medium + recursive archive unpacking (ZIP/TAR/GZIP, depth ≤ 3, ≤ 200 entries, ≤ 100 MB unpacked, compression-ratio guard against zip bombs), MalwareBazaar hash lookup, outbound mail attachments | Highest; archive unpacking is CPU-bound |

Files over 100 MB are recorded as skipped. Suspicious heuristic findings are only
flagged; the configured action applies to malicious verdicts (ClamAV, blocklist,
MalwareBazaar, disguised program binaries, EICAR).

## Action on findings

- **Quarantine** (default): the file stays stored but cannot be opened or downloaded
  (Drive content, copy, save-to-Drive, shared links, the workspace editor, WebDAV and
  mail attachment downloads return 403) until an admin releases it in Admin → Scanning.
  A later clean/flagged/skipped scan never lifts quarantine by itself, deleting a scan
  record cannot lift it either (quarantined records cannot be deleted; release first,
  which is audited with who/when), and if the scan tables cannot be read the file is
  treated as quarantined (fail closed).
- **Block**: Drive uploads are rejected and deleted; mail attachments are stripped
  (the message stays); outbound mail with a blocked attachment is refused.
- **Flag**: record and warn only; access is unchanged.

## ClamAV sidecar

ClamAV is an optional Compose profile so it only consumes RAM when you want it:

```bash
docker compose --profile scanning up -d
```

The app reaches it via `CLAMAV_HOST` / `CLAMAV_PORT` (defaults in Compose point at the
`open-workspace-clamav` service). Signatures persist in the `workspace_clamav` volume
and update via freshclam inside the container. When clamd is unreachable, medium and
thorough scans **degrade to heuristics and say so** — the admin page shows ClamAV as
unavailable and each affected result is marked degraded. Nothing fails silently.

**RAM requirement.** clamd holds the entire signature set in memory
(~1.2–1.5 GiB resident) and briefly needs about twice that when it reloads
updated signatures. Upstream recommends **3 GiB minimum / 4 GiB preferred**
for the container, so Compose sets `mem_limit: 3g` (override with
`CLAMAV_MEM_LIMIT`, e.g. `4g`) and `ConcurrentDatabaseReload no`, which halves
the reload peak at the cost of pausing scans for the seconds a reload takes.
Do not lower the limit towards the resident size: the container then starts
fine but gets OOM-killed (exit 137, looks like a plain "exited" container in
Coolify) at the first daily signature reload. If the host cannot spare ~3 GiB,
leave the profile off and stay on the mild level.

**First start is slow.** On first start freshclam downloads the full signature
set (~300 MB) into the volume and clamd then loads it; on a slow link or disk
that takes several minutes before the container turns healthy (the Compose
healthcheck allows 10 minutes for this). Subsequent starts reuse the volume
and only fetch incremental updates. If the container keeps exiting, check
`docker logs` / `docker inspect` for `OOMKilled` before anything else, and
note that repeated freshclam downloads from the same IP can be rate-limited
(HTTP 429) by the ClamAV mirror — the persisted volume avoids re-downloading.

On Cloudflare Workers there is no raw TCP, so ClamAV is unavailable there and scanning
runs at heuristic level regardless of the setting.

## MalwareBazaar

Thorough level only, toggleable in admin. Only the SHA-256 hash is sent to
abuse.ch — never file contents. Set `ABUSECH_AUTH_KEY` (same key as the spam filter)
for authenticated lookups. Lookup failures degrade visibly, they do not block mail.

## Encrypted Drive files (EPENC1)

Uploads are scanned as plaintext **before** encryption. The admin Drive rescan
decrypts EPENC1 files **in memory only** for the scan; plaintext is never written
back or logged. The server already holds the drive encryption key, so rescan does
not widen the trust boundary — but it is an explicit admin action for that reason.
During rescan, a "block" action quarantines instead of deleting existing files.
Rescan runs one batch at a time, skips files over the 100 MB scan limit in SQL
(they are never buffered), and one undecryptable file does not abort the batch.

Drive encryption at rest (Admin → Plugins) requires a dedicated
`DRIVE_ENCRYPTION_KEY` of at least 32 characters in the server environment —
generate one with `openssl rand -hex 32` and keep a copy in your password
manager. Without a strong key, enabling encryption is refused and writes that
the policy says must be encrypted fail with a clear error instead of being
stored in plaintext or under a known/default key; the same fail-closed rule
applies if the encryption policy cannot be read from the database during a
write. Copying, saving a mail attachment to Drive, and restoring a version
re-encrypt to the target owner's policy (buffered up to 100 MB; above that an
already-encrypted object is copied byte for byte and a plaintext one is refused
rather than stored against policy).

Files encrypted by older versions — which derived the key from an empty
`DRIVE_ENCRYPTION_KEY`, a hard-coded default, or `BACKUP_RECOVERY_SECRET` /
`EP_SETUP_TOKEN` — remain readable: decryption tries the configured key first
and those legacy derivations only as a read-only fallback. New data is never
encrypted with them. To retire a legacy key, set a strong `DRIVE_ENCRYPTION_KEY`;
files are re-encrypted under it as they are rewritten, copied or restored.

## Where scanning hooks in

- Incoming mail attachments (all levels), in the inbound queue processing.
- Drive uploads at completion (including shared drives), before encryption.
- Outbound mail attachments (thorough only).
- Admin-triggered Drive rescan in batches of 50.
- Quarantine is enforced on Drive content (including public links) and mail
  attachment downloads.
