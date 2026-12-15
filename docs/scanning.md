# Antivirus scanning

Open Workspace scans incoming mail attachments and Drive uploads. Settings live in
**Admin → Scanning**: level, what happens when malware is found, a local SHA-256
blocklist, recent results with quarantine release, and a Drive rescan button.

## Levels

| Level | What runs | Load |
| --- | --- | --- |
| Off | Nothing | — |
| **Mild** (default) | In-process heuristics: executable/macro/container types, double extensions, hidden characters in names, magic bytes vs. claimed extension, Office macros (`vbaProject.bin`) and embedded objects, ZIP directory listing, HTML disguised as a document, EICAR test signature, local SHA-256 blocklist | Negligible, no external service |
| Medium | Mild + **ClamAV** signature scanning of every attachment and Drive upload | ClamAV sidecar, ~1 GB RAM while running |
| Thorough | Medium + recursive archive unpacking (ZIP/TAR/GZIP, depth ≤ 3, ≤ 200 entries, ≤ 100 MB unpacked, compression-ratio guard against zip bombs), MalwareBazaar hash lookup, outbound mail attachments | Highest; archive unpacking is CPU-bound |

Files over 100 MB are recorded as skipped. Suspicious heuristic findings are only
flagged; the configured action applies to malicious verdicts (ClamAV, blocklist,
MalwareBazaar, disguised program binaries, EICAR).

## Action on findings

- **Quarantine** (default): the file stays stored but cannot be opened or downloaded
  (Drive content and mail attachment downloads return 403) until an admin releases it
  in Admin → Scanning.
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

## Where scanning hooks in

- Incoming mail attachments (all levels), in the inbound queue processing.
- Drive uploads at completion (including shared drives), before encryption.
- Outbound mail attachments (thorough only).
- Admin-triggered Drive rescan in batches of 50.
- Quarantine is enforced on Drive content (including public links) and mail
  attachment downloads.
