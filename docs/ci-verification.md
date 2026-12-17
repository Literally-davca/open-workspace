# CI verification: fresh install & integrations

The `Fresh install verification` GitHub Actions workflow
(`.github/workflows/fresh-install.yml`) builds the Docker image once and then
verifies real Docker Compose installs in separate jobs, so one failing
integration does not mask the others:

| Job | What it proves |
| --- | --- |
| `verify (fresh-install)` | Fresh stack with the **default Compose env** (including `FEATURE_REGISTRATION_LOCKED=1`): `/setup` renders without a redirect loop, the first admin can be created through setup, login works, `/register` and `POST /api/auth/register` stay locked (403) afterwards, modules can be enabled, Drive upload/download round-trips, a doc can be created. This is the regression test for the N-01 setup redirect loop. |
| `verify (gotenberg-pdf)` | Export PDF through Gotenberg with LibreOffice returns a real `%PDF-` file. |
| `verify (collabora)` | Collabora profile up, WOPI discovery and `cool.html` reachable through the same-origin proxy, `collaboraUrl` handed to the browser is same-origin (no internal Docker hostname). |
| `verify (clamav)` | Scanning profile up, ClamAV healthy, scanning level set to medium, an EICAR test upload is quarantined (download returns 403). |
| `verify (livekit)` | Meet module enabled, LiveKit token issued, signaling WebSocket connects through the same-origin `/livekit` proxy. |

On failure each job uploads the Compose logs as a workflow artifact.

All checks live in one dependency-free script,
`scripts/verify-fresh-install.mjs`, so CI and local runs behave identically.

## E2E critical flows

The `E2E critical flows` workflow (`.github/workflows/e2e.yml`) runs the
Playwright spec `tests/e2e/critical-flows.spec.ts` — sign-in (wrong and right
password), creating a blank document from the Docs hub, typing + autosave in
the editor (verified across a reload), sharing a document with a second user
(who then opens it), and uploading a file to Drive. Unlike the Compose jobs
it needs no Docker: Playwright starts the production build
(`scripts/e2e-server.mjs`) on a throwaway SQLite data dir, and the spec seeds
the first admin through the real setup flow plus a second account through the
admin API. Chromium is cached keyed by `package-lock.json`; on failure the
trace, screenshot, video and HTML report are uploaded as an artifact. Run it
locally with `npm run build && npm run test:e2e:critical` (see
`tests/e2e/README.md`).

## Run it locally

Against any running instance (fresh or already set up):

```bash
node scripts/verify-fresh-install.mjs \
  --base http://localhost:3000 \
  --setup-token "$EP_SETUP_TOKEN"
```

- On a **fresh** instance the script creates the first admin
  (`admin@test.local` by default; override with `--domain`,
  `--admin-email`, `--admin-password`).
- On an instance that **already has an admin** it logs in with the given
  credentials instead and skips first-admin creation.
- Add integration checks with `--integrations pdf,collabora,clamav,livekit`
  (only enable the ones whose services are actually running; the ClamAV
  check switches the scanning level to medium and uploads the harmless
  EICAR test file).
- Exit code is non-zero if any check fails; every check prints PASS/FAIL.

To reproduce the CI stack locally with Docker:

```bash
docker build -t open-workspace:ci .
cat > docker-compose.ci.yml <<'YAML'
services:
  open-workspace:
    image: open-workspace:ci
    environment:
      EP_SETUP_TOKEN: ci-verify-token
YAML
docker compose -f docker-compose.yml -f docker-compose.ci.yml up -d
node scripts/verify-fresh-install.mjs --base http://localhost:3000 --setup-token ci-verify-token
docker compose -f docker-compose.yml -f docker-compose.ci.yml down -v
```

## Still to verify manually on the homelab

CI runs on a single host with everything on localhost, so these remain
manual checks on the real deployment:

- **LiveKit media**: signaling is covered by CI, but actual audio/video
  needs the RTC ports reachable from browsers — publish/forward
  **7881/TCP** and **7882/UDP** through NAT to the host, then join a Meet
  call from two devices on different networks.
- **Collabora editing**: CI checks discovery and that `cool.html` loads
  through the proxy; open a `.docx` in two browsers and confirm live
  co-editing (WebSocket through your reverse proxy) and saving back.
- **Windows desktop**: tray open, single-instance, self-update without
  installer, WebDAV mount (Windows WebClient service + HTTPS) — none of
  this can run in Linux CI.
- **ClamAV first start**: signature download can take minutes and ~1 GB
  RAM; confirm the `scanning` profile behaves on the homelab's memory
  budget and that the admin scanning page shows ClamAV as available.
- **Real mail flow**: send/receive through your actual provider and check
  scanning of a mail attachment end to end.
