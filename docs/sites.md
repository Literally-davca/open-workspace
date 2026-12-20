# OpenSites

OpenSites is a block-built website/intranet module. It is **off by default**
(only Drive is on); an admin enables it in Admin → Plugins / Modules
(`sites`). The editor lives at `/sites`, published sites at `/s/<slug>` on
the workspace host and, optionally, on a verified custom domain.

## Model

- A site has pages; a page is a list of typed blocks (heading, text, image
  from Drive, button/link, OpenForms form, document from Drive, upcoming
  calendar events, divider). There is no raw-HTML block: block content is
  normalised on save and escaped on render, and published pages ship no
  JavaScript (`script-src 'none'` CSP).
- Image/document/form blocks may only reference the site owner's own Drive
  files and forms. Publishing re-checks this and drops references that are
  no longer the owner's; calendar blocks copy the owner's upcoming events
  (title, time, place) into the snapshot at publish time.
- Publishing stores an immutable snapshot version; visitors only ever see
  snapshots, never drafts. Older versions can be made live again or copied
  back to the draft. Unpublishing (owner only) takes the site offline.
- Visibility: `internal` (default) serves any signed-in workspace account;
  `public` serves anyone with the link. Unpublished sites serve nobody.
- Roles: owner (everything, incl. slug/visibility/members/domains/delete),
  editor (edit + publish), viewer (read the draft). Collaborators are
  workspace accounts added by email.

## Custom domains

1. In the site editor, add the domain (owner only). One domain belongs to
   exactly one site workspace-wide; the workspace's own host (from
   `APP_URL`), localhost and IP addresses cannot be claimed.
2. Point the domain at this server: an `A`/`AAAA` record to the server, or
   a `CNAME` to the workspace host. Terminate TLS for the domain at your
   reverse proxy / platform as usual — the app itself serves plain HTTP
   behind it.
3. Prove ownership with the TXT record shown in the editor:
   `_openworkspace-verify.<domain>` =
   `openworkspace-site-verify=<token>`, then press "Check DNS". The check
   resolves over DNS-over-HTTPS.
4. Once verified, the published site is served on the domain. Every path
   on that host rewrites to the site; the signed-in application, login and
   APIs are not reachable there, and only `GET`/`HEAD` are accepted.

Set `APP_URL` in production: it is how the server tells its own host apart
from site domains. With `APP_URL` set, any other unknown host gets a plain
404 instead of the application. Without it, verified domains still route,
but unknown hosts fall through to the app.

Internal sites on a custom domain: the session cookie is host-only, so
visitors are not signed in on the domain and internal sites answer 404
there. Use public visibility for custom-domain sites, or the `/s/<slug>`
address on the workspace host for intranet pages.

Embedded forms are framed from the workspace origin; the public form page
allows framing only from verified site domains (plus same-origin).
