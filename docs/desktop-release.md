# Desktop release pipeline

The desktop app (`desktop/`, Rust backend + HTML/CSS UI in the OS WebView via wry/tao) is built and published by
`.github/workflows/build-desktop.yml`. Windows is the primary platform;
macOS (arm64 `.dmg`, unsigned and unnotarized) and Linux (amd64 `.deb`)
builds are published alongside it. In-app self-update exists on Windows
only; macOS/Linux users update by downloading the new installer.

## How a release happens

Two channels, both produced by the same workflow:

- **Rolling `desktop-latest`** — every push to `main` that touches
  `desktop/**` (or a manual workflow dispatch) rebuilds all platforms and
  updates the `desktop-latest` GitHub Release. This is the channel the
  in-app self-updater and the in-app download page
  (Settings → Desktop app) point at.
- **Versioned `desktop-vX.Y.Z`** — pushing a tag publishes a permanent
  release for that version. The tag version must match `version` in
  `desktop/Cargo.toml`; the workflow fails before publishing if they
  differ, so bump `Cargo.toml` first, commit, then tag:

  ```bash
  # edit desktop/Cargo.toml: version = "0.2.0"
  git commit -am "desktop: bump version to 0.2.0"
  git tag desktop-v0.2.0
  git push origin main desktop-v0.2.0
  ```

Each platform job runs `cargo test --locked` before building, and the
publish job depends on **all** platform builds: if any platform fails,
nothing is published, so a release can never be half-populated. Before
publishing, the workflow verifies that every expected asset exists and
that the raw Windows exe really is a PE binary (`MZ` header).

Published assets:

| Asset | Purpose |
| --- | --- |
| `OpenWorkspaceDesktop-Setup-x86_64.exe` | Windows installer (Inno Setup) |
| `OpenWorkspaceDesktop-x86_64.exe` | Raw Windows binary for in-app self-update |
| `OpenWorkspaceDesktop-arm64.dmg` | macOS disk image (unsigned) |
| `open-workspace-desktop_amd64.deb` | Debian/Ubuntu package |
| `desktop-latest.json` | Update manifest: version, commit, exe URL/SHA-256/size, signing status |
| `SHA256SUMS.txt` | SHA-256 of every published asset |

Release notes are generated from the desktop commits since the previous
`desktop-v*` tag (or the last 20 desktop commits for the rolling
release) and state plainly whether the Windows binaries are signed.

Version numbers in the installer, `.dmg` plist and `.deb` control file
all come from `desktop/Cargo.toml` at build time — there is one place to
bump. `desktop/Cargo.lock` is committed and CI builds with `--locked`,
so releases are reproducible.

## How self-update works (Windows)

1. The app periodically reads `desktop-latest.json` from the
   `desktop-latest` release and compares version (and build commit) with
   its own.
2. On **Aktualizovat a restartovat** it downloads
   `OpenWorkspaceDesktop-x86_64.exe` next to the running executable as
   `<exe>.new`, streaming with a progress bar.
3. It verifies the download before touching the installation: PE (`MZ`)
   header, exact size and SHA-256 from the manifest (falling back to
   `SHA256SUMS.txt`). Any mismatch deletes the download and leaves the
   installed version untouched.
4. It renames the running exe to `<exe>.old` (Windows allows renaming a
   running exe), moves `<exe>.new` into its place — rolling the old
   binary back if that rename fails — releases the single-instance
   mutex, starts the new version with `--after-update`, and exits.
5. The new version deletes `<exe>.old` on startup. Configuration and
   accounts live in AppData and are not touched.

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

## User theme (theme.css)

The desktop UI colours, corner radii and base font size can be
customised with a CSS file: `theme.css` in the app config directory
(next to `config.json`; on Windows
`%APPDATA%\emptypockets\OpenWorkspaceDesktop\config\`). A commented
sample is created on first launch — it never overwrites an existing
file — and Settings → **Vzhled** offers **Otevřít složku tématu** and
**Znovu načíst téma** (reload applies live, no restart; the palette is re-emitted as CSS variables into the WebView; the parser reads
the palette every frame).

**Variable names and defaults are the web UI's design tokens** (the
`.dark` theme in `src/app/globals.css` plus
`src/design-system/tokens/theme.css`; the desktop is dark-only, so
the dark values are the defaults), so desktop and web look like one
service and a theme can be carried between them: custom properties
inside `:root { … }` or `.dark { … }` are read, hex / `oklch()` /
`rgb()` colours and `var(--…)` references (including `--ep-hue`) are
resolved, and a whole `.dark { … }` block copied from the web works
as-is. Web tokens the desktop does not use are ignored silently;
invalid values and unknown `--ow-*` names are reported in Czech in
Settings and the built-in default stays in effect for them.
Deleting a line restores that default on the next reload; deleting
the file and reloading returns to the full default theme (the sample
is recreated on the next launch).

| Variable (web token) | Meaning | Default (web `.dark`) |
| --- | --- | --- |
| `--background` (`--ep-bg-shell`) | window background | `#1b1b1b` |
| `--card` (`--ep-bg-canvas`) | recessed surfaces | `#131314` |
| `--muted` (`--ep-surface-1`) | inputs / muted surfaces | `#202124` |
| `--ep-surface-2` | cards | `#282a2c` |
| `--color-surface-strong` | hover / raised elements | `#333537` |
| `--border` | borders and dividers | solid equivalent `#444746` of the web `oklch(0.98 0.005 252 / 0.12)`; setting the oklch value keeps its alpha |
| `--foreground` (`--ep-ink`) | primary text | `#e3e3e3` |
| `--color-fg-muted` | secondary text | `#a8aeb4` |
| `--ep-ink-muted` | faintest text/icons | `#9aa0a6` |
| `--primary` (`--ep-accent`) | links, accents, filled-button background | `#a8c7fa` |
| `--primary-foreground` | text on `--primary` | `#062e6f` |
| `--color-primary` (`--ds-primary`) | solid primary fills | `oklch(54.6% 0.245 262.881)` = `#155dfc` |
| `--ep-accent-soft` | active navigation background | `#004a77` |
| `--color-blue-900` | active navigation text | `#c2e7ff` |
| `--color-success` / `--color-success-accent` | success / update button | `#7bf1a8` / `#05df72` (green-700/600 dark) |
| `--color-warning` | warnings | `#ffd230` (amber-700 dark) |
| `--color-danger` / `--color-danger-strong` | errors / destructive buttons | `#ff6467` / `#ffa2a2` (red-600/700 dark) |
| `--color-violet-600`, `--color-sky-600` | service icon accents | `#a684ff`, `#00bcff` |
| `--ep-radius-canvas` / `--ep-radius-card` / `--ep-radius-ctl` | corner radii (large surfaces / cards / controls), 0–40px | `16px` / `10px` / `6px` |
| `--ow-font-size` | base font size, 10–20px (desktop-only; other sizes scale) | `13.5px` |
| `--ow-font-family` | `sans` or `monospace` (desktop-only; mapped to a system font stack in the WebView) | `sans` |

Every mapped variable also accepts an `--ow-*` alias (`--ow-bg`,
`--ow-text`, `--ow-radius`, …) for convenience. The parser and the
sample file are unit-tested in `desktop/src/theme.rs`; the sample
must always parse to exactly the built-in defaults, so changing a
web token default means updating the desktop default and the sample
in the same commit.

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
   `desktop-latest.json` gains `"windows_signed": true` and the release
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
- [ ] Self-update: with an older build installed, publish a newer
      `desktop-latest`, use **Aktualizovat a restartovat**; progress
      shows, app restarts on the new version, accounts/settings intact,
      no `.old`/`.new` files left next to the exe afterwards.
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
- [ ] User theme: first launch creates `theme.css` next to
      `config.json`; editing `--background`/`--primary` and using
      Settings → Vzhled → **Znovu načíst téma** recolours the running
      app without restart; an invalid value is reported and ignored,
      and deleting the file + reloading restores the defaults.
