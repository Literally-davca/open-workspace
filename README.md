# Open Workspace

Lightweight, self-hosted Google Workspace alternative (AGPL-3.0 hard-fork of Mailflare) built for low CPU & RAM footprint.

## Included Services
- **Mail** — Threads, labels, rules, canned templates, shared mailbox status, Undo Send, JMAP, IMAP4rev1, Stalwart MTA integration.
- **Drive & Shared Drives** — Native Shared Drives with role-based permissions (`manager`/`editor`/`viewer`), git-style SHA-256 version history, comments & activity log, Recent/Starred views, and RFC 4918 WebDAV mount (`/webdav/`).
- **Docs, Sheets & Slides** — Dedicated hubs (`/docs`, `/sheets`, `/slides`) with custom templates, TipTap Docs, Univer Sheets (400+ formulas), Gotenberg PDF export, and one-click Collabora Online (WOPI) for real-time collaboration & `.docx`/`.xlsx`/`.pptx`.
- **Calendar & Contacts** — CalDAV/CardDAV sync, team calendars, Find a Time free/busy, Org Directory, and shared company contacts.
- **Meet, Chat, Keep, Tasks & Forms** — LiveKit video calls (`/meet`), native Spaces & DM chat (`/chat`), Keep notes (`/keep`), Tasks (`/tasks`), right-side companion rail, Form Forge integration (`/forms`), and global `Ctrl+K` / `Cmd+K` search.
- **Auth & Admin** — Authentik OIDC PKCE + 5-tier RBAC, storage quotas, and active session revocation (`/workspace-security`).

## Resource Footprint (Measured on WSL2 Debian, Linux x64)

Measured on Node.js `v22.14.0` (`NODE_ENV=production`, `NODE_OPTIONS="--max-old-space-size=384"`, SQLite, single Node process, 12 vCPU / 6.8 GB RAM host) via `/proc/<pid>/status` (`VmRSS`/`VmHWM`) and `/proc/<pid>/stat` (`utime+stime` across active route loads and 2.5s steady idle):

| Stage / Enabled Modules | RSS RAM | Peak RSS | Active Request CPU* | Steady Idle CPU |
| --- | ---: | ---: | ---: | ---: |
| Cold Boot (before requests) | 285.3 MB | 285.3 MB | — | 3.0% |
| Baseline (`drive` only — default) | 299.4 MB | 299.4 MB | 124.0% | 0.0% |
| + Communication (`mail`, `calendar`, `contacts`, `chat`, `meet`, `booking`) | 307.7 MB | 307.7 MB | 149.5% | 0.4% |
| + Office & Productivity (`docs`, `sheets`, `slides`, `keep`, `tasks`, `forms`, `sites`, `mind`, `pdfcraft`) | 314.8 MB | 314.8 MB | 137.6% | 0.4% |
| + Business & Data (`crm`, `warehouse`, `dashboards`, `tables`, `accounting`) | 326.3 MB | 326.3 MB | 146.1% | 2.0% |
| + Automation, Market & Admin (`automate`, `market`, `guard`, `vault` — all on) | 289.8 MB† | 329.5 MB | 129.0% | 14.4%‡ |
| Burst Load (60 concurrent requests across all modules) | 329.4 MB | 329.5 MB | 172.1% | 0.8% |

*\*`100%` = 1 full vCPU core during active multi-route rendering bursts. †Post-GC dip. ‡Brief background sweep / V8 GC right after enabling all modules; settles to `0.8%` idle.*

**Takeaway:** Enabling all workspace modules adds only **~30–44 MB RSS** above cold boot (peaking at **329.5 MB RSS** even under a 60-request concurrent burst) and idles at **< 1% CPU**.

## Docker Image
```bash
docker pull ghcr.io/literally-davca/open-workspace:latest
```

## Development
```bash
npm ci
npm run build:node
npm run start:node
```

## License
Licensed under **GNU Affero General Public License v3.0 (AGPL-3.0)**. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
