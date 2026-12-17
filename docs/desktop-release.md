# Desktop release pipeline

The desktop app (`desktop/`, Rust backend + HTML/CSS UI in the OS WebView via wry/tao) is built and published by
`.github/workflows/build-desktop.yml`. Windows is the primary platform;
macOS (arm64 `.dmg`, unsigned and unnotarized) and Linux (amd64 `.deb`)
builds are published alongside it. In-app self-update exists on Windows
only; macOS/Linux users update by downloading the new installer.

## Channels: stable and beta (manual assignment only)

The desktop app updates from one of two channels, chosen by the user in
Settings → **Aktualizace** (default **stable**; beta is opt-in and the
app warns before switching). Each channel is a rolling GitHub Release
that always carries the build most recently assigned to it:

| Channel | Rolling release | Manifest | Who gets it |
| --- | --- | --- | --- |
| stable | `desktop-stable` | `desktop-stable.json` | everyone (default); also the Settings → Desktop app download page |
| beta | `desktop-beta` (prerelease) | `desktop-beta.json` | only users who switched to beta in the app |

**A build reaches a channel only when the maintainer assigns it by
hand.** There is no automatic assignment and no automatic beta → stable
promotion. In particular, a push to `main` never changes either
channel: it publishes only the rolling `desktop-latest` build (useful
for trying the newest code manually), which the self-updater
deliberately does not read.

### Assigning a build to beta or stable

Option A — workflow dispatch (assign the current `main` build):

1. GitHub → **Actions** → **Build Desktop App** → **Run workflow**.
2. Branch: `main`.
3. **channel**: pick `beta` or `stable` (`none` = publish only
   `desktop-latest`, like a push). Optionally fill **changelog** with
   release notes; empty means notes are generated from the desktop
   commits since the previous version tag. The changelog lands in the
   channel manifest and is shown in the app.
4. Run it. All platforms build and test first; only then is the chosen
   channel's rolling release updated (installers, raw exe, manifest,
   `SHA256SUMS.txt`). The other channel and `desktop-latest` are not
   touched.

Option B — version tag (permanent release + channel assignment). The
tag version must match `version` in `desktop/Cargo.toml`; the workflow
fails before publishing if they differ, so bump `Cargo.toml` first,
commit, then tag:

```bash
# edit desktop/Cargo.toml: version = "0.2.0"
git commit -am "desktop: bump version to 0.2.0"
git push origin main
git tag desktop-beta-v0.2.0   # -> versioned prerelease + beta channel
git push origin desktop-beta-v0.2.0
# ... later, when the same version is ready for everyone:
git tag desktop-v0.2.0        # -> versioned release + stable channel
git push origin desktop-v0.2.0
```

Promoting beta to stable is therefore always a deliberate second step
(dispatch with `channel=stable` on the commit you want, or the
`desktop-vX.Y.Z` tag) — never a side effect of pushing code.

> **First publish matters:** until a channel release exists, apps on
> that channel report that the channel has no published version yet.
> Before shipping a desktop build that defaults to stable, assign a
> build to stable once (dispatch `channel=stable` or a
> `desktop-vX.Y.Z` tag), otherwise existing users updating from
> `desktop-latest` will find no stable manifest to check against.

Each platform job runs `cargo test --locked` before building, and the
publish job depends on **all** platform builds: if any platform fails,
nothing is published, so a release can never be half-populated. Before
publishing, the workflow verifies that every expected asset exists and
that the raw Windows exe really is a PE binary (`MZ` header). Only
`desktop-stable` carries GitHub's "Latest" badge.

Published assets (in every channel/versioned/`desktop-latest` release):

| Asset | Purpose |
| --- | --- |
| `OpenWorkspaceDesktop-Setup-x86_64.exe` | Windows installer (Inno Setup) |
| `OpenWorkspaceDesktop-x86_64.exe` | Raw Windows binary for in-app self-update |
| `OpenWorkspaceDesktop-arm64.dmg` | macOS disk image (unsigned) |
| `open-workspace-desktop_amd64.deb` | Debian/Ubuntu package |
| `desktop-stable.json` / `desktop-beta.json` / `desktop-latest.json` | Update manifest: channel, version, commit, changelog, exe URL/SHA-256/size, signing status |
| `SHA256SUMS.txt` | SHA-256 of every published asset |

Version numbers in the installer, `.dmg` plist and `.deb` control file
all come from `desktop/Cargo.toml` at build time — there is one place to
bump. `desktop/Cargo.lock` is committed and CI builds with `--locked`,
so releases are reproducible.

## How self-update works (Windows)

1. The app periodically reads its channel's manifest
   (`desktop-stable.json` or `desktop-beta.json` from the matching
   rolling release; the manifest's `channel` field must match the
   chosen channel) and compares version (and build commit) with its
   own. A strictly newer version is offered, and so is a same-version
   build from a different commit, because channel builds are assigned
   by hand and `Cargo.toml` is not bumped for every build. The update
   banner and Settings show the channel, version and the manifest
   changelog.
2. **No silent downgrade.** An older channel build is never offered.
   The app records which channel a self-update installed
   (`installed_channel` in `config.json`); after switching back from
   beta to stable, the return is offered only once stable carries a
   higher version than the installed beta build — until then Settings
   explains that the user stays on the beta build. (A beta build
   installed manually from the installer has no recorded provenance;
   the older-version rule still applies, but a same-version stable
   build would be offered.)
3. On **Aktualizovat a restartovat** it downloads
   `OpenWorkspaceDesktop-x86_64.exe` next to the running executable as
   `<exe>.new`, streaming with a progress bar.
4. It verifies the download before touching the installation: PE (`MZ`)
   header, exact size and SHA-256 from the manifest (falling back to
   `SHA256SUMS.txt` next to the exe). Any mismatch deletes the download
   and leaves the installed version untouched.
5. It renames the running exe to `<exe>.old` (Windows allows renaming a
   running exe), moves `<exe>.new` into its place — rolling the old
   binary back if that rename fails — releases the single-instance
   mutex, starts the new version with `--after-update`, and exits.
6. The new version deletes `<exe>.old` on startup. Configuration
   (including the chosen channel) and accounts live in AppData and are
   not touched.

If the install folder is not writable (e.g. a Program Files install run
without admin rights), the app detects that **before** downloading,
stages the verified download in `%TEMP%`, and finishes the update
through an elevated copy of itself: Windows shows the UAC prompt, and
the helper (`--apply-update <staged-exe> --sha256 <hex>`, handled by
`updater::try_handle_apply_update_args()` at the very start of `main`,
before the single-instance check) re-verifies the SHA-256, swaps the
binary with the same rollback, and starts the new version. If the user
declines the UAC prompt, the app stays on the old version and explains
both ways out in Czech: retry and confirm UAC, or reinstall with the
per-user installer (no admin rights; accounts/settings in AppData are
kept). Note the bootstrap limit: an install old enough to predate the
UAC helper cannot update itself out of Program Files — it needs the
per-user installer once; every later update then works in place.

## Network drive (WebDAV) notes

- `net use` reports a WebDAV mapping in UNC form
  (`\\host@SSL\DavWWWRoot\webdav`, `@port` for non-default ports), not
  as the `https://…/webdav/` URL it was mounted with. The app therefore
  compares mappings by normalised host+path (case-insensitive): its own
  drive is taken over silently after a restart/update, a disconnected
  or stale (old port, plain http) own mapping is remapped with a fresh
  token, and a foreign mapping on the same letter is never deleted —
  the app reports it and asks for another letter.
- Explorer would label the drive with the last UNC segment ("webdav").
  After a successful mount the app writes the label **Open Workspace**
  to `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\MountPoints2\<UNC with \ replaced by #>`
  (`_LabelFromReg`, the same per-user value Explorer itself writes on
  rename), under every UNC shape Explorer may bookkeep (with/without
  `DavWWWRoot`, host case). No admin rights; a registry failure never
  fails the mount.
- The drive **icon** is a different story: Explorer does not read
  `DefaultIcon` from the MountPoints2 UNC key, so the label showed
  while the icon stayed generic. Explorer resolves drive icons by
  drive *letter* — documented location
  `HKLM\Software\Microsoft\Windows\CurrentVersion\Explorer\DriveIcons\<letter>\DefaultIcon`
  (admin rights), per-user equivalent
  `HKCU\Software\Classes\Applications\Explorer.exe\Drives\<letter>\DefaultIcon`.
  The app writes all relevant shapes (both letter keys, the HKCU
  `DriveIcons` and `MountPoints2\<letter>` variants some builds read,
  the MountPoints2 UNC variants, and best-effort HKLM, silently
  skipped unelevated), pointing at a standalone `drive-icon.ico` in
  the config directory (quoted path + `,0`; a stable file beats an
  icon resource inside an exe that self-update replaces). It then
  broadcasts `SHCNE_DRIVEADD`/`SHCNE_UPDATEDIR` for the root,
  `SHUpdateImage` for the icon and `SHCNE_ASSOCCHANGED` — plain
  `SHCNE_UPDATEDIR` does not invalidate the cached drive icon. On
  unmount the per-letter overrides are removed again (only if they
  still point at our icon), so a later unrelated drive on the same
  letter does not inherit it. Nothing is written to the drive root:
  `autorun.inf`/`desktop.ini` there would land on the user's server
  Drive, sync to every device, and `autorun.inf` is blocked/flagged
  on network drives anyway.
- The capacity bar in Explorer comes from the server, not the desktop
  app: the WebDAV `PROPFIND` response for the drive root (`/webdav/`)
  must carry the RFC 4331 quota properties in the `DAV:` namespace,
  `<D:quota-used-bytes>` and `<D:quota-available-bytes>` (integers,
  bytes; used = sum of the user's non-trashed Drive items, available =
  quota − used clamped at 0). Without them Windows cannot tell how much
  space is free and shows a misleading, near-full (red) bar. For
  unlimited accounts omit `quota-available-bytes` per RFC 4331 — but
  verify on Windows what the bar then shows before shipping that.

The download/verify/swap logic is covered by unit tests in
`desktop/src/updater.rs` (mock HTTP server, hash/size/header rejection,
swap and rollback) that run on every platform in CI. The actual restart
hand-off, tray behaviour and mutex interplay can only be verified on
Windows — see the checklist below.

## Native `.open*` file associations (Windows)

The desktop app registers the native Open Workspace extensions with
Windows, each with its own ProgId and per-type icon
(`desktop/assets/filetypes/*.ico`): `.opendocs`, `.opensheets`,
`.openslides`, `.openforms`, `.openkeep`, `.opentasks`, `.openchat`
and `.openautomate`, plus the pre-rename `.epdoc` / `.epsheet` /
`.epslides` for old downloads and mirror folders. `.pptx` is
deliberately not registered — it belongs to PowerPoint. Only
docs/sheets/slides are Drive files today; the other extensions are
reserved for export/import files and open their module.

Registration is per-user (HKCU, no admin rights): the installer
writes the associations and removes them on uninstall, and the app
refreshes them on startup so portable and self-updated installs keep
working. The app only claims an extension default that is unset or
already ours — a user's explicit "Open with" choice is left alone.
Double-clicking a file hands its path to the already-running app
(single instance), which resolves it and opens the editor in the
browser.

Resolution uses metadata the **server** embeds in native files
(instance base URL, Drive file id and the editor deep link; no
account — an e-mail would leak through sharing, and the deep link
already decides where the file opens):

| Format | Where the metadata lives |
| --- | --- |
| `.opendocs` (HTML) | `<meta name="openworkspace:instance" …>`, `openworkspace:file-id` and `openworkspace:url` tags at the top of the fragment |
| `.opensheets` (JSON) | `openWorkspace: { instance, fileId, url }` as the first top-level key |
| `.openslides` (ZIP) | stored `docProps/openworkspace.json` entry holding the same object |

The server is the source of truth: it (re)writes this metadata on
every editor save, file creation, download (single, bulk ZIP, old
version, public link) and upload/import path (Drive upload, WebDAV
PUT, edit-link upload, copy, backup restore, save-from-mail, WOPI),
replacing whatever a file arrived with — a file from another
instance cannot claim to belong there, and a copy names itself, not
the original. Embedding is deterministic and idempotent, so mirror
sync does not churn bytes; editors never see the metadata (the file
API strips it on load and re-embeds on save). Files over 32 MiB are
left untouched (the editor and the desktop parser share that cap).
Set `APP_URL` so the embedded instance is always the canonical
public address. WebDAV GET serves the stored bytes as they are, so
mirror/mounted-drive files carry the metadata from their last save
or upload; a native file without usable metadata (created before
embedding, stripped by another tool) falls back to a Drive search
for its name on the account it belongs to by location, with an
explanatory banner in the app. Only `https` editor URLs (or `http`
on localhost) are ever opened, so a crafted file cannot turn a
double-click into an arbitrary-URL launcher.

## Colour mode and user theme (theme.css)

Settings → **Vzhled** offers a colour mode — **Automaticky (dle
systému)** (default; follows the OS light/dark setting and reacts
to changes while running, keeping dark when the system preference
is unknown), **Světlý** and **Tmavý** — stored as `theme_mode` in
`config.json`. Both built-in palettes are the web UI's design
tokens: light is `:root` in `src/app/globals.css`, dark is `.dark`
there (plus `src/design-system/tokens/theme.css`).

The colours, corner radii and base font size can be customised
further with a CSS file: `theme.css` in the app config directory
(next to `config.json`; on Windows
`%APPDATA%\emptypockets\OpenWorkspaceDesktop\config\`). A commented
sample (light values in `:root`, dark in `.dark`, like the web) is
created on first launch — it never overwrites an existing file,
except that the pre-colour-mode dark-only sample is transparently
replaced so it cannot pin the light mode dark — and Settings →
**Vzhled** offers **Otevřít složku tématu** and **Znovu načíst
téma** (reload applies live, no restart; the palette is re-emitted
as CSS variables into the WebView; the parser reads the palette
every frame).

**Variable names and defaults are the web UI's design tokens**, so
desktop and web look like one service and a theme can be carried
between them: custom properties inside `:root { … }` (both modes)
and `.dark { … }` / `.light { … }` (that mode only, applied over
`:root`) are read, hex / `oklch()` / `rgb()` colours and
`var(--…)` references (including `--ep-hue`) are resolved, and
whole `:root` / `.dark` blocks copied from the web work as-is. Web
tokens the desktop does not use are ignored silently; invalid
values and unknown `--ow-*` names are reported in Czech in Settings
and the built-in palette for the resolved mode stays in effect for
them. Deleting a line restores that default on the next reload;
deleting the file and reloading returns to the full default theme
(the sample is recreated on the next launch).

| Variable (web token) | Meaning | Default dark (web `.dark`) | Default light (web `:root`) |
| --- | --- | --- | --- |
| `--background` (`--ep-bg-shell`) | window background | `#1b1b1b` | `#f1f5fa` |
| `--card` (`--ep-bg-canvas`) | recessed surfaces | `#131314` | `#fdfeff` |
| `--muted` (`--ep-surface-1`) | inputs / muted surfaces | `#202124` | `#f4f7fb` |
| `--ep-surface-2` | cards | `#282a2c` | `#e8edf4` |
| `--color-surface-strong` | hover / raised elements | `#333537` | `#e5e5e5` |
| `--border` | borders and dividers | solid equivalent `#444746` of the web `oklch(0.98 0.005 252 / 0.12)`; setting the oklch value keeps its alpha | `#d4d4d4` |
| `--foreground` (`--ep-ink`) | primary text | `#e3e3e3` | `#11171d` |
| `--color-fg-muted` | secondary text | `#a8aeb4` | `#555c63` |
| `--ep-ink-muted` | faintest text/icons | `#9aa0a6` | `#a3a3a3` |
| `--primary` (`--ep-accent`) | links, accents, filled-button background | `#a8c7fa` | `#006dd8` |
| `--primary-foreground` | text on `--primary` | `#062e6f` | `#fafcfe` |
| `--color-primary` (`--ds-primary`) | solid primary fills | `oklch(54.6% 0.245 262.881)` = `#155dfc` | `#155dfc` |
| `--ep-accent-soft` | active navigation background | `#004a77` | `#d5eaff` |
| `--color-blue-900` | active navigation text | `#c2e7ff` | `#1c398e` |
| `--color-success` / `--color-success-accent` | success / update button | `#7bf1a8` / `#05df72` (green-700/600 dark) | `#008236` / `#00a63e` |
| `--color-warning` | warnings | `#ffd230` (amber-700 dark) | `#bb4d00` |
| `--color-danger` / `--color-danger-strong` | errors / destructive buttons | `#ff6467` / `#ffa2a2` (red-600/700 dark) | `#e7000b` / `#c10007` |
| `--color-violet-600`, `--color-sky-600` | service icon accents | `#a684ff`, `#00bcff` | `#7f22fe`, `#0084d1` |
| `--ep-radius-canvas` / `--ep-radius-card` / `--ep-radius-ctl` | corner radii (large surfaces / cards / controls), 0–40px | `16px` / `10px` / `6px` | same |
| `--ow-font-size` | base font size, 10–20px (desktop-only; other sizes scale) | `13.5px` | same |
| `--ow-font-family` | `sans` or `monospace` (desktop-only; mapped to a system font stack in the WebView) | `sans` | same |

Every mapped variable also accepts an `--ow-*` alias (`--ow-bg`,
`--ow-text`, `--ow-radius`, …) for convenience. The parser and the
sample file are unit-tested in `desktop/src/theme.rs`; the sample
must always parse to exactly the built-in defaults in both modes,
so changing a web token default means updating the desktop default
and the sample in the same commit.

## Code signing (Windows)

Signing is optional and secret-driven. Without secrets the workflow
builds unsigned binaries and the release notes say so; nothing breaks.

To enable it:

1. Get an Authenticode code-signing certificate. Options, cheapest
   first:
   - **Azure Trusted Signing** (Microsoft's cloud service, roughly
     $10/month, identity validation required; certificates are
     short-lived and signing happens through Azure, which needs a
     different workflow step than the PFX flow below).
   - **OV certificate** from a reseller (roughly $200–400/year). Since
     June 2023 OV keys must live on a hardware token or cloud HSM, which
     complicates CI export to PFX — check that your provider offers a
     cloud-signing or exportable option before buying.
   - **EV certificate** (roughly $300–600/year, hardware token) — the
     only option that historically granted immediate SmartScreen
     reputation; with a token it cannot be used from GitHub-hosted
     runners without a cloud signing service in between.
   - **SignPath.io** offers free signing for qualifying open-source
     projects, with its own GitHub integration.
2. Export the certificate as a password-protected `.pfx` (where the
   provider allows it), base64-encode it, and store two repository
   secrets (Settings → Secrets and variables → Actions):
   - `WINDOWS_CERT_PFX` — base64 of the `.pfx` file
     (`base64 -w0 cert.pfx` on Linux, `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx"))` in PowerShell)
   - `WINDOWS_CERT_PASSWORD` — the PFX password
3. The workflow then signs the raw exe **before** packaging (so the
   self-update asset and the copy inside the installer are the signed
   binary) and signs the installer afterwards, with an RFC 3161
   timestamp so signatures stay valid after the certificate expires.
   the channel manifest gains `"windows_signed": true` and the release
   notes stop warning about SmartScreen.

SmartScreen reality: even a signed binary from a new publisher can warn
until it builds download reputation; EV/Azure Trusted Signing shorten
that period, OV builds it over time and downloads. Unsigned builds warn
for every user on first run. Never commit a certificate or password to
the repository — secrets only.

macOS signing/notarization is not set up; the `.dmg` is unsigned, so
Gatekeeper requires right-click → Open on first launch.

## Manual Windows verification checklist

Run through this on a real Windows machine after a release that touches
the desktop app (CI cannot cover these):

- [ ] Fresh install from `OpenWorkspaceDesktop-Setup-x86_64.exe`;
      SmartScreen behaviour matches the release notes (signed/unsigned).
- [ ] First launch: enter the server URL, sign in via browser
      (password/passkey/SSO), account appears, token survives restart.
- [ ] Tray: close window → app hides to tray; left-click and
      double-click tray icon restore and focus the window; right-click
      menu items (open, pause, do not disturb, quit) all work.
- [ ] Single instance: launching the app again (Start menu, desktop
      shortcut) activates the running window instead of a second copy;
      Task Manager shows one process.
- [ ] Self-update: with an older build installed, assign a newer build
      to its channel (dispatch `channel=stable`/`beta` or a version
      tag), use **Aktualizovat a restartovat**; progress shows, app
      restarts on the new version, accounts/settings intact, no
      `.old`/`.new` files left next to the exe afterwards.
- [ ] Channels: a push to `main` updates only `desktop-latest` and
      offers no in-app update; switching to beta in Settings warns
      first, then offers the beta build with its changelog; switching
      back to stable while stable is older/equal shows the no-downgrade
      notice instead of installing the stable build.
- [ ] Self-update failure: block the download (e.g. disconnect network
      mid-update) — error is understandable and the old version still
      runs.
- [ ] Network drive mode: mount a drive letter, open/save a file in
      Explorer; with the WebClient service stopped, the error message
      explains the fix (and Czech diacritics render correctly).
- [ ] Network drive after restart/update: with the drive still mapped
      (`net use` shows `\\host@SSL\DavWWWRoot\webdav`), starting the app
      / clicking mount again takes the drive over silently — no
      "letter already used by another connection" conflict. A foreign
      mapping on the same letter is reported, not deleted. Explorer
      shows the label "Open Workspace" with the app icon (not the
      generic network-drive icon), and the capacity bar matches the
      account quota (server quota properties). After unmounting, map
      an unrelated share to the same letter and confirm it does not
      keep the Open Workspace icon.
- [ ] Self-update from Program Files: install into Program Files
      (admin), run unelevated, update — the UAC prompt appears, the new
      version starts, accounts intact. Declining the UAC prompt leaves
      the old version running with the Czech explanation (retry + UAC,
      or per-user reinstall).
- [ ] Mirror mode: files download to the local folder, local edit
      creates a conflict copy instead of being overwritten.
- [ ] Notifications arrive for mail/chat/calendar with the window
      hidden in the tray; Do Not Disturb suppresses them.
- [ ] Autostart: reboot or re-login starts the app in the tray without
      opening Explorer windows.
- [ ] Colour mode: Settings → Vzhled switches Automaticky / Světlý /
      Tmavý live; Automaticky follows the Windows light/dark app mode
      (toggle it in Windows Settings while the app runs) and the choice
      survives restart.
- [ ] User theme: first launch creates `theme.css` next to
      `config.json`; editing `--background`/`--primary` (in `:root`,
      `.dark` and `.light`) and using Settings → Vzhled → **Znovu
      načíst téma** recolours the running app without restart; an
      invalid value is reported and ignored, and deleting the file +
      reloading restores the defaults in both modes.
- [ ] File associations: Explorer shows the per-format icon and type
      label for `.opendocs` / `.opensheets` / `.openslides` (and the
      legacy `.epdoc` / `.epsheet` / `.epslides`); `.pptx` still
      belongs to PowerPoint. Double-clicking a downloaded native file,
      one on the mounted drive and one in the mirror folder opens the
      right editor on the right instance in the browser (also while
      the app is hidden in the tray — no second process). A native
      file without metadata (e.g. renamed text file) opens a Drive
      search with the explanatory banner instead. Setting another
      app as the default for `.opendocs` in Windows is respected on
      the next launch (we stay in "Open with").
