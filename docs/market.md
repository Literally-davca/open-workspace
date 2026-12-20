# OpenMarket

OpenMarket is the add-on catalog for an Open Workspace instance. An admin
enables the module in **Admin → Modules** (it is off by default, like every
module except Drive), then manages add-ons at `/market`. Signed-in users can
browse the catalog and open installed, enabled add-ons; only admins can
install, register private add-ons, or manage tokens.

## Security model

An add-on **never runs as code inside the Open Workspace server**. There is
no upload, no plugin runtime and no server-side execution of add-on code. An
add-on is exactly three things:

1. **A manifest** — id, name and description (EN + CS), version, vendor,
   declared permission scopes, and an https URL for its UI.
2. **Isolated UI** — either a plain link to that URL (opened in a new tab
   with `rel="noopener noreferrer"`), or an iframe with
   `sandbox="allow-scripts allow-forms allow-popups"` and
   `referrerPolicy="no-referrer"`. The sandbox deliberately excludes
   `allow-same-origin`, so the framed page gets an opaque origin: no access
   to the workspace session, cookies, DOM or storage.
3. **A scoped API token** — issued by an admin at install time (or later),
   shown exactly once, and limited to a subset of the scopes the manifest
   declared.

Consequences worth knowing:

- **Scopes are an allow-list** (below). A manifest asking for anything else
  is rejected. Raw mail scopes (`read`, `send`, `jmap`), all admin scopes
  (`domains`, `accounts`, `mailboxes`, `storage`, `plugins`, `backups`) and
  `*` can never be granted to an add-on. In particular an add-on can never
  send mail by itself: `mail:request-send` only creates a send request a
  person approves, and `mail:draft` only creates drafts.
- **Read-only by default.** At install, only the declared read-only scopes
  are pre-granted. Granting any write scope needs the admin to tick it *and*
  explicitly approve write access; the API enforces both.
- **The token is an ordinary API key.** It is an `api_keys` row
  (`kind = "mcp"`) minted with the existing `generateApiKey()` (SHA-256 hash
  at rest, plaintext shown once), owned by the installing admin, with its
  mailbox restriction in `mcp_key_mailboxes`. The existing MCP auth path
  enforces the scopes, the key is visible in the admin's API-key settings,
  and revocation is deleting the row. OpenMarket keeps no second token
  store — `ep_market_installs.api_key_id` just points at the key.
- **Step-up.** Minting a token that reaches beyond the calendar needs the
  same fresh step-up confirmation (passkey/password) as minting an MCP API
  key by hand.
- **Disabling revokes.** Disabling or uninstalling an add-on deletes its
  token immediately. Re-enabling does not resurrect it; the admin issues a
  fresh token. Rotating a token revokes the previous one.
- **Mail scopes need mailboxes.** A token with any `mail:*` scope is
  restricted to the mailboxes the admin picks at install; it acts as the
  installing admin within those mailboxes only.
- **URLs are https-only**, with a public host name and no embedded
  credentials. `http:`, `javascript:` and `data:` URLs are rejected in the
  manifest, homepage and icon.

## Scopes

Manifest scopes are human-facing names that translate onto the token scopes
Open Workspace already enforces for MCP API keys. The add-on uses the token
as a Bearer token against the MCP/API endpoint.

| Manifest scope | Access | Token scope | Meaning |
| --- | --- | --- | --- |
| `drive:read` | read | `mcp:drive-read` | Read files in Drive |
| `drive:write` | write | `mcp:drive-write` | Create/change files in Drive |
| `workspace:read` | read | `mcp:workspace-read` | Read tasks, notes, forms, workspace data |
| `workspace:write` | write | `mcp:workspace-write` | Create/change workspace data |
| `calendar:read` | read | `mcp:calendar-read` | Read calendar events |
| `calendar:write` | write | `mcp:calendar-write` | Create/change calendar events |
| `mail:read` | read | `mcp:read` | Read mail in the chosen mailboxes |
| `mail:draft` | write | `mcp:draft` | Create mail drafts (never sends) |
| `mail:organize` | write | `mcp:organize` | Labels, archive, move |
| `mail:request-send` | write | `mcp:request-send` | Request a send for human approval |

## Official catalog vs private add-ons

The official catalog lives in code (`src/lib/market/catalog.ts`) and is
honest about today: entries marked **available** are capabilities that
already ship as built-in modules/pages (installing records the add-on, links
to the built-in surface and can issue a token for an external tool), and
entries marked **coming soon** cannot be installed and no token can be
issued for them — their declared scopes are only a preview.

**Private add-ons** are manifests an admin registers for this instance only
(stored in `ep_market_addons`). They are how an organisation adds its own
internal tool or a third-party service today: host the add-on UI yourself
over https, register the manifest, install it, and hand the one-time token
to the add-on's backend.

## Writing a private add-on

1. Host your UI over https (any static host or your own service). It must
   work framed if you choose `iframe` mode — check your
   `X-Frame-Options` / CSP `frame-ancestors` — and it must not expect the
   workspace session: inside the sandbox it has an opaque origin and no
   cookies. Keep state on your own backend, keyed by whatever the user
   tells you, or use `link` mode and run your own sign-in.
2. Write the manifest:

   ```json
   {
     "id": "my-addon",
     "name": { "en": "My add-on", "cs": "Můj add-on" },
     "description": {
       "en": "Syncs project files from Drive.",
       "cs": "Synchronizuje projektové soubory z Drive."
     },
     "version": "1.0.0",
     "vendor": "Example s.r.o.",
     "homepage": "https://example.com/my-addon",
     "ui": { "mode": "iframe", "url": "https://addon.example.com/" },
     "scopes": ["drive:read", "workspace:read"]
   }
   ```

   Rules: `id` is 2–64 chars of lowercase letters, digits and dashes and
   must not collide with an official catalog id; `description` is required
   in both EN and CS (`name` may be a plain string); `version` looks like
   `1.2.3`; every URL is https; `scopes` only from the table above, and
   only what you actually need — the admin grants a subset, read-only by
   default. Unknown fields are rejected, so typos fail loudly.
3. An admin pastes the manifest at `/market` → **Add a private add-on**,
   installs it, grants scopes (write needs explicit approval), picks
   mailboxes if you asked for mail scopes, and copies the one-time token.
4. Your backend calls the instance's MCP/API endpoint with
   `Authorization: Bearer <token>`. Treat the token as a secret: it acts
   as the installing admin within the granted scopes/mailboxes. If it
   leaks, the admin revokes or rotates it at `/market` and the old token
   dies immediately.

## Data

Two lazily created tables (no migration needed to switch the module on):
`ep_market_addons` (private manifests) and `ep_market_installs` (one row
per installed add-on: enabled flag, granted scopes, mailbox ids, and the
`api_keys` id + display prefix of the live token). Uninstalling removes the
install row and revokes the token; removing a private add-on requires
uninstalling it first.

## Limits

- No server-side add-on code, webhooks or background jobs — an add-on is UI
  plus API calls it makes itself.
- One install per add-on per instance; the token belongs to the installing
  admin, so if that account is disabled/deleted the token stops working
  (the same rule as every API key).
- Official "available" entries point at built-in surfaces; there is no
  third-party hosted UI behind them yet.
- The token reaches the MCP tool surface, not every REST route; scopes map
  to MCP scopes as shown above.

## Detail dialog and Whiteboard

An add-on's **Details** open as a modal dialog over the catalog (about,
permissions, install/token sections, actions pinned in the dialog footer),
not as a section below the catalog. Issuing a token closes the dialog so
the one-time token banner is visible.

The catalog holds integrations/extensions of external services only.
First-party product areas still in the thinking phase — **OpenWhiteboard**,
**OpenCRM**, **OpenAccounting** and **OpenDashboards** (dashboards &
reports) — are listed in Admin → Plugins as unavailable modules (the
OpenSign pattern): no app tile, cannot be switched on until they exist.
CRM/accounting/dashboards were removed from this catalog on 2026-12-20.
