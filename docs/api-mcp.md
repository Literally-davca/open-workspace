# Public API, MCP tool groups and App Script

Wave 3 additions: an App Script step inside OpenAutomate, a public REST API
for the editors, per-module MCP tool groups, and a small CLI.

## App Script (OpenAutomate "code" step)

There is no separate OpenScript app. In OpenAutomate, add the **App Script
(code)** step to a flow. The step runs your JavaScript as the flow owner.

Parameters:

| Parameter | Meaning |
| --- | --- |
| `code` | JavaScript, max 16 000 characters. `async`/`await` allowed; `return` a value. |
| `allowedDomains` | Comma-separated exact hosts or `*.domain` that `ow.fetch` may call. Empty (default) = no internet at all. |
| `timeoutSeconds` | 1–30, default 5. |
| `saveAs` | Variable that receives the result text. |

Inside the script the only API is `ow`:

```js
ow.log("subject:", ow.trigger.subject);
const res = await ow.fetch("https://api.example.com/lookup?q=" + encodeURIComponent(ow.trigger.subject));
ow.setVariable("answer", res.json().answer);
return res.status;
```

- `ow.variables`, `ow.trigger`, `ow.steps`, `ow.flow`, `ow.owner` — read-only
  JSON copies of the run context. `{{variables}}` are **not** substituted into
  code (that would let whoever sent the triggering mail inject code); read
  `ow.variables` instead.
- `ow.setVariable(name, value)` and/or returning `{ variables: {…} }` writes
  flow variables for later steps. A returned string/object becomes the step
  output (`text`/`result`); `ow.log(...)` lines (max 50) are in the run history.
- `ow.sleep(ms)` (max 10 s). There is no `require`, `process`, filesystem,
  environment, timers, `eval` or `Function`.
- `ow.fetch(url, { method, headers, body })` → `{ status, ok, headers, text, json() }`.
  HTTPS only, default port only, host must be in `allowedDomains`, at most 10
  calls, 10 s and 256 KB response / 64 KB request per call. Private,
  localhost, link-local and cloud-metadata addresses are blocked literally
  and after DNS resolution; redirects are re-validated against the same rules.

### Sandbox limits (honest)

The script runs in a worker thread (hard timeout, 64 MB memory cap, empty
environment) inside a `node:vm` context with string code generation disabled,
and the host bridge only exchanges JSON strings, so the usual
`constructor.constructor("return process")()` escapes fail. That said,
**`node:vm` is not a hard security boundary** (Node's documentation says so)
and the worker shares the server process. Treat App Script as code the flow
owner runs as themselves — the same trust level as the flow's other actions —
not as a sandbox for untrusted third-party code. DNS is checked before
connecting; a rebinding race between check and connect is not fully excluded.
Code steps require the Node runtime; on a Workers-only deployment the step
fails with a clear error. Every run is audit-logged (`automate.code`, with the
allowed domains, never the code).

## Public REST API (editors)

Base: `/api/v1/documents`, `/api/v1/spreadsheets`, `/api/v1/presentations`.

Auth: `Authorization: Bearer ep_…` with an API key created in
**Settings → API keys**. Scopes are read-only by default:

| Scope | Allows |
| --- | --- |
| `api:read` | list/get/export/comments (GET) |
| `api:write` | additionally create + comment (implies read) |

The MCP equivalents `mcp:editors-read` / `mcp:editors-write` are accepted too.
Mail scopes (`read`, `send`, …), app passwords, device keys and admin keys do
not authenticate here. Revoking = deleting the key in Settings. Writes are
audit-logged (`api.documents.create`, …). The editor module (Docs/Sheets/
Slides) must be enabled, and Drive sharing is respected: you only see items
you own or that are shared with you (no access = 404), commenting needs the
comment role, and creating inside a shared folder makes the folder owner the
file owner.

| Endpoint | Description |
| --- | --- |
| `GET /api/v1/documents?query=&limit=` | List (limit ≤ 100), newest first |
| `GET /api/v1/documents/{id}` | Metadata + native content (doc HTML, sheet Univer JSON; presentations return metadata only) |
| `GET /api/v1/documents/{id}/export` | Download native bytes (`.opendocs` / `.opensheets` / `.openslides`) |
| `POST /api/v1/documents` `{ name?, content?, parentId? }` | Create (needs `api:write`). Content is the native format: HTML, Univer JSON, or a JSON slide deck for presentations (omit for blank) |
| `GET /api/v1/documents/{id}/comments` | List comments |
| `POST /api/v1/documents/{id}/comments` `{ body, parentId? }` | Comment/reply (needs `api:write` + comment role) |

Same shape for `spreadsheets` and `presentations`.

```bash
curl https://workspace.example.com/api/v1/documents \
  -H "Authorization: Bearer $OW_API_TOKEN"
```

### CLI

```bash
OW_URL=https://workspace.example.com OW_API_TOKEN=ep_... \
  node scripts/ow-cli.mjs list documents
node scripts/ow-cli.mjs get documents <id>
node scripts/ow-cli.mjs export spreadsheets <id> --out sheet.opensheets
node scripts/ow-cli.mjs create documents --name "Notes" --content "<p>hi</p>"
```

The token is read from the environment only and never stored.

## MCP tool groups per module

MCP keys (Settings → API keys → MCP) carry per-module scopes; read and write
are always separate, and a group only appears when its module is enabled.
Call `workspace_info` to see enabled modules, your scopes and which groups
are accessible/writable with the key.

| Group | Read scope | Write scope | Tools |
| --- | --- | --- | --- |
| mail | `mcp:read` | `mcp:draft`, `mcp:organize`, `mcp:request-send` | mail plugin tools (mailbox-scoped) |
| calendar | `mcp:calendar-read` | `mcp:calendar-write` | calendar plugin tools |
| drive | `mcp:drive-read` | `mcp:drive-write` | `drive_list_files`, `drive_get_file` (+ existing drive search/read tools) |
| tasks | `mcp:tasks-read` | `mcp:tasks-write` | `tasks_list`, `tasks_create` |
| workspace | `mcp:workspace-read` | `mcp:workspace-write` | Keep/Tasks/Forms/Chat tools |
| editors | `mcp:editors-read` | `mcp:editors-write` | `editor_list`, `editor_get`, `editor_list_comments`, `editor_create`, `editor_add_comment` (`kind`: `doc`/`sheet`/`slide`) |

Editor/drive/task writes over MCP are audit-logged (`mcp.editor_create`, …).
File names, document content and comments returned by these tools are
untrusted third-party data, like mail.
