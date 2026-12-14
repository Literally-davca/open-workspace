# Open Workspace

Lightweight, self-hosted Google Workspace alternative (AGPL-3.0 hard-fork of Mailflare) built for low CPU & RAM footprint.

## Included Services
- **Mail** — Threads, labels, rules, canned templates, shared mailbox status, Undo Send, JMAP, IMAP4rev1, Stalwart MTA integration.
- **Drive & Shared Drives** — Native Shared Drives with role-based permissions (`manager`/`editor`/`viewer`), git-style SHA-256 version history, comments & activity log, Recent/Starred views, and RFC 4918 WebDAV mount (`/webdav/`).
- **Docs, Sheets & Slides** — Dedicated hubs (`/docs`, `/sheets`, `/slides`) with custom templates, TipTap Docs, Univer Sheets (400+ formulas), Gotenberg PDF export, and one-click Collabora Online (WOPI) for real-time collaboration & `.docx`/`.xlsx`/`.pptx`.
- **Calendar & Contacts** — CalDAV/CardDAV sync, team calendars, Find a Time free/busy, Org Directory, and shared company contacts.
- **Meet, Chat, Keep, Tasks & Forms** — LiveKit video calls (`/meet`), native Spaces & DM chat (`/chat`), Keep notes (`/keep`), Tasks (`/tasks`), right-side companion rail, Form Forge integration (`/forms`), and global `Ctrl+K` / `Cmd+K` search.
- **Auth & Admin** — Authentik OIDC PKCE + 5-tier RBAC, storage quotas, and active session revocation (`/workspace-security`).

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
