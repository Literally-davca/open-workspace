# Desktop release pipeline

The desktop app (`desktop/`, Rust + egui) is built and published by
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

If the install folder is not writable (e.g. Program Files without admin
rights), the update fails with an explanation and the installer from the
release page is the fallback.

The download/verify/swap logic is covered by unit tests in
`desktop/src/updater.rs` (mock HTTP server, hash/size/header rejection,
swap and rollback) that run on every platform in CI. The actual restart
hand-off, tray behaviour and mutex interplay can only be verified on
Windows — see the checklist below.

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
- [ ] Mirror mode: files download to the local folder, local edit
      creates a conflict copy instead of being overwritten.
- [ ] Notifications arrive for mail/chat/calendar with the window
      hidden in the tray; Do Not Disturb suppresses them.
- [ ] Autostart: reboot or re-login starts the app in the tray without
      opening Explorer windows.
