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

Compose runs the official Cisco Talos image, `clamav/clamav:1.5-debian`
([Docker Hub](https://hub.docker.com/r/clamav/clamav/tags)). The tag is pinned to the
1.5 feature line — upstream recommends feature-version tags for stability and security,
while `latest`/`stable` would silently jump to a new feature release on redeploy — so
bump it deliberately when moving feature lines (mind the ClamAV EOL policy; signature
downloads are blocked for end-of-life versions). The `-debian` variant is multi-arch
(amd64/arm64/ppc64le); the plain Alpine tags are amd64-only and fail to pull on ARM
hosts. The non-`_base` image ships preloaded signatures.

The app reaches clamd via `CLAMAV_HOST` / `CLAMAV_PORT` (defaults in Compose point at
the `open-workspace-clamav` service, port 3310). Port 3310 is only exposed inside the
Compose network, never published on the host: clamd's TCP protocol has no
authentication. Signatures persist in the `workspace_clamav` volume and the freshclam
daemon inside the container checks for updates once a day; the healthcheck runs the
image's own `clamdcheck.sh`. When clamd is unreachable, medium and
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

**First start is slow.** The image's preloaded signatures seed an empty named
volume, so freshclam normally only fetches incremental updates on first start,
but clamd still has to load the full signature set into memory; on a slow disk
that takes several minutes before the container turns healthy (the Compose
healthcheck allows 10 minutes for this). If the volume starts truly empty
(e.g. a bind mount, or after wiping it), freshclam first downloads the full
signature set (~300 MB). Subsequent starts reuse the volume and only fetch
incremental updates. If the container keeps exiting, check `docker logs` /
`docker inspect` for `OOMKilled` before anything else, and note that repeated
full freshclam downloads from the same IP can be rate-limited (HTTP 429) by
the ClamAV mirror — the persisted volume avoids re-downloading.

On Cloudflare Workers there is no raw TCP, so ClamAV is unavailable there and scanning
runs at heuristic level regardless of the setting.

**Admin diagnostics.** Admin → Scanning shows the live connection state: the
`CLAMAV_HOST:CLAMAV_PORT` the app dials, engine and signature version/date from
clamd's `VERSION` reply, PING latency, when the check ran, the last successful
contact and the last error with its time (kept in app-process memory, so they
reset when the app container restarts), plus a checklist matched to the failure
class (hostname does not resolve / connection refused / timeout). A
**Re-check connection** button re-runs the check. What the app cannot see is
the container itself — its state, exit code and logs live in Coolify/Docker,
which is what the next section is for.

## ClamAV on Coolify

Coolify has no UI for selecting Compose profiles, and its profile handling is
unreliable: a profile service may never be started, or may be started and then
left showing **exited**. Work through this in order:

1. **Enable the profile via environment.** In the Coolify resource →
   **Environment Variables**, add `COMPOSE_PROFILES=scanning` (use
   `scanning,collabora` if you also want Collabora). Then **Redeploy** —
   a plain restart does not re-read profiles, so the service set does not
   change. Do not try to start the container by hand from the Coolify UI;
   the next redeploy would recreate the stack without it again.
2. **Check host RAM first.** clamd needs its 3 GiB container limit
   (`CLAMAV_MEM_LIMIT`, 4g preferred) *plus* everything else on the host
   (app, database, Gotenberg, Coolify itself). On a 4 GB VPS that does not
   fit and the kernel OOM-kills clamd — in Coolify that is just "exited".
   Either give the host more RAM/swap or leave the profile off and stay on
   the mild level. Note Coolify's **Resource Limits** panel does not apply
   to Compose resources; the limit must come from the Compose file, which
   is why `docker-compose.yml` sets both `mem_limit` and
   `deploy.resources.limits.memory` from `CLAMAV_MEM_LIMIT`.
3. **Wait out the first start.** Signature download (if the volume is
   empty) plus loading the set into RAM takes minutes; the container is
   `starting` (healthcheck `start_period` 600 s) meanwhile. Only judge it
   after ~10 minutes, then check Admin → Scanning: it should show
   **Connected** with engine/signature versions.
4. **If it still shows exited, get the exit code and logs** (next
   subsection) before changing anything else — the fix depends entirely on
   which failure it is.

Hardening already in `docker-compose.yml` for this failure mode:
`restart: always` (a container Coolify stopped during a redeploy otherwise
stays exited forever under `unless-stopped`), `stop_grace_period: 60s` (the
default 10 s SIGKILL can leave a stale freshclam lock / half-written
signature file that makes every next start exit immediately),
`memswap_limit` so the reload peak can spill into swap instead of an OOM
kill, `FRESHCLAM_CONF_TestDatabases=no` and `ConcurrentDatabaseReload=no`
(the two known RAM peaks next to the running clamd), capped scan threads,
a small tmpfs on `/tmp`, and capped container logs so a crash loop cannot
fill the host disk.

### Getting the log and exit code

In Coolify: open the resource → the `open-workspace-clamav` container →
**Logs**. Copy the last ~100 lines, especially the first error line after
each start. The UI does not show the exit code, so for that (and if logs
are empty) use SSH on the server:

```bash
docker ps -a --filter name=clamav
docker logs --tail 200 <container-id-or-name>
docker inspect -f 'exit={{.State.ExitCode}} oom={{.State.OOMKilled}} restarts={{.RestartCount}} finished={{.State.FinishedAt}} error={{.State.Error}}' <container-id-or-name>
free -h
df -h
```

Reading the result:

| Exit code / log | Meaning | Fix |
| --- | --- | --- |
| `137`, `oom=true`, or log ends mid-load with no error | OOM-killed (container limit or whole host) | More host RAM/swap, `CLAMAV_MEM_LIMIT=4g`, or drop the profile. Check `free -h` and what else runs on the host |
| `1` with `Can't lock` / `Failed to lock` / `Another freshclam daemon` | Stale freshclam lock in the volume after a hard kill | Stop the service, clear the lock (below), start again |
| `1` with `Permission denied` writing `/var/lib/clamav/...` | Volume ownership broken (bind/file mount instead of the named volume, or a previous root-owned write) | `chown` the volume back to `clamav:clamav` (below); keep the named volume |
| `1` with `Can't open/parse main.cvd` (or `daily.cvd`) | Corrupt/partial signature file, usually from a kill during download | Delete the `*.cvd`/`*.cld` files in the volume (below); freshclam re-downloads them |
| freshclam `429` / `403` / `Can't query database.clamav.net` | Mirror rate limit (repeated full downloads from one IP) or DNS/egress problem | Stop crash-looping it, wait, check DNS/outbound HTTPS from the server; the persisted volume avoids full re-downloads |
| `143` | SIGTERM — something stopped it (Coolify redeploy/healthcheck, host shutdown) | Should now restart by itself (`restart: always`); if it does not, `COMPOSE_PROFILES` is probably not set |
| `0` and it stays exited | Clean exit: profile not enabled for this deploy, or the service was removed from the stack | Set `COMPOSE_PROFILES=scanning` and redeploy |
| No container at all in `docker ps -a` | Profile never enabled | Same as above; also confirm the app and ClamAV are in the same Coolify resource |

Clearing a stale lock / corrupt signatures / wrong ownership (service
stopped first; find the real volume name with
`docker volume ls | grep clamav` — Coolify prefixes it):

```bash
docker run --rm --entrypoint sh -v <volume-name>:/var/lib/clamav clamav/clamav:1.5-debian \
  -c 'ls -la /var/lib/clamav; rm -f /var/lib/clamav/freshclam.lock; chown -R clamav:clamav /var/lib/clamav'
# only for a corrupt-database error, additionally delete the signature files:
#   rm -f /var/lib/clamav/*.cvd /var/lib/clamav/*.cld
```

Then redeploy (or start the service) and watch Admin → Scanning turn
**Connected**. If you report the problem, send: the last ~100 log lines,
the `docker inspect` line above (exit code + `oom=` + restarts), `free -h`
output, and whether `COMPOSE_PROFILES=scanning` is set on the resource.
Without the log and exit code the cause cannot be distinguished — OOM, a
stale lock, corrupt signatures and a missing profile all look identical
("exited") from the outside.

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
