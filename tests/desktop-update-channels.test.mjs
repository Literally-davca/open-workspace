import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"

// Desktop stable/beta channels are assigned BY HAND only. These checks
// pin the invariants across the workflow, the Rust updater/config, the
// desktop UI and the docs so a later edit cannot quietly reintroduce
// automatic channel assignment (e.g. a push to main feeding stable).

const read = (path) => readFile(path, "utf8")

test("workflow: channels change only via dispatch choice or version tag", async () => {
	const wf = await read(".github/workflows/build-desktop.yml")
	// Manual dispatch offers the channel choice, defaulting to none.
	assert.match(wf, /workflow_dispatch:/)
	assert.match(wf, /options: \[none, stable, beta\]/)
	assert.match(wf, /default: none/)
	// Tag convention: desktop-vX.Y.Z -> stable, desktop-beta-vX.Y.Z -> beta.
	assert.match(wf, /tags: \["desktop-v\*", "desktop-beta-v\*"\]/)
	assert.match(wf, /TARGETS="desktop-beta-v\$\{VERSION\} desktop-beta"/)
	assert.match(wf, /TARGETS="desktop-v\$\{VERSION\} desktop-stable"/)
	assert.match(wf, /TARGETS="desktop-stable"/)
	assert.match(wf, /TARGETS="desktop-beta"/)
	// Plain push / dispatch none: only the rolling desktop-latest build.
	assert.match(wf, /CHANNEL="latest"\s*\n\s*TARGETS="desktop-latest"/)
	// Per-channel rolling releases + manifests, beta is a prerelease,
	// only stable gets GitHub's Latest badge.
	assert.match(wf, /desktop-stable\.json/)
	assert.match(wf, /desktop-beta\.json/)
	assert.match(wf, /--prerelease/)
	assert.match(wf, /\[\[ "\$TAG" == "desktop-stable" \]\][\s\S]{0,120}--latest/)
	// Manifest carries channel + changelog for the app UI.
	assert.match(wf, /"channel": channel/)
	assert.match(wf, /"changelog":/)
})

test("desktop app: stable is the default channel, beta is opt-in", async () => {
	const config = await read("desktop/src/config.rs")
	assert.match(config, /pub enum UpdateChannel \{\s*\n\s*#\[default\]\s*\n\s*Stable,/)
	assert.match(config, /pub update_channel: UpdateChannel/)
	assert.match(config, /installed_channel/)

	const updater = await read("desktop/src/updater.rs")
	assert.match(updater, /"desktop-stable"/)
	assert.match(updater, /"desktop-beta"/)
	assert.match(updater, /desktop-stable\.json/)
	assert.match(updater, /desktop-beta\.json/)
	// Self-update never reads the rolling main build.
	assert.doesNotMatch(updater, /releases\/download\/desktop-latest/)
	// No silent beta -> stable downgrade.
	assert.match(updater, /Downgrade se nenabízí/)
	assert.match(updater, /fn evaluate_update/)
})

test("desktop UI: channel choice, beta warning, changelog, notice", async () => {
	const ui = await read("desktop/ui.html")
	assert.match(ui, /name="uchannel" value="stable"/)
	assert.match(ui, /name="uchannel" value="beta"/)
	assert.match(ui, /Přepnout na beta kanál\?/)
	assert.match(ui, /confirmBeta/)
	assert.match(ui, /S\.update\.changelog/)
	assert.match(ui, /S\.update\.notice/)
	assert.match(ui, /updateChannel/)
})

test("web download page and docs point at the stable channel", async () => {
	const page = await read("src/components/settings/desktop-app-settings.tsx")
	assert.match(page, /releases\/download\/desktop-stable/)
	assert.doesNotMatch(page, /releases\/download\/desktop-latest/)

	const docs = await read("docs/desktop-release.md")
	assert.match(docs, /manual assignment only/i)
	assert.match(docs, /no automatic beta/i)
	assert.match(docs, /channel=stable/)
	assert.match(docs, /desktop-beta-v/)
})
