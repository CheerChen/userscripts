# Automated development in Ego + ScriptCat

This workflow lets an agent edit and test userscripts without asking the user
to copy code into an extension after each change. ScriptCat owns installation,
sandbox execution, real GM APIs, and iframe injection; Ego drives the user's
authenticated browser. Agent requirements live in [AGENTS.md](../AGENTS.md).

## Layout and setup

- `tools/scriptcat.mjs`: loopback bridge using ScriptCat's official VSCode protocol.
- `tests/browser/`: real browser regressions and synthetic fixtures.
- Root `package.json`: shared tooling dependency and commands.
- `tests/package.json`: existing Manebi smoke-test dependencies, kept separate.

Run commands from the repository root:

```sh
npm ci
node tools/scriptcat.mjs status
# Default: start on demand, keep this terminal open, stop with Ctrl-C afterward.
# Skip this when an existing bridge is already running.
npm run serve
```

In ScriptCat → Tools → Development Tool, set the VSCode address to
`ws://127.0.0.1:8642`, enable automatic connection, and click Connect once.
Allow user scripts in the browser's extension settings if necessary.
Only one ScriptCat instance can connect to this bridge at a time.

For browser work, read Ego's installed `ego-browser` skill and use its ownership
and task-space APIs. Reuse the authorized space; do not launch a separate
Playwright profile or assume that another space has the same login state.

Ego does not let automation operate extension pages, so tests read the
installed source through ScriptCat's external access instead
([sctl](https://docs.scriptcat.org/docs/use/sctl/), ScriptCat 1.5+). Set it up
once per machine:

```sh
curl -fsSL https://raw.githubusercontent.com/scriptscat/sctl/main/scripts/install.sh | sh
sctl serve            # keep running, or: sctl service install
sctl connect          # enter the one-time code under Tools › External Access
sctl status           # extension connected: true
```

In the External Access card, set **Source reading** to "Allow directly" so
tests run unattended; keep **Write operations** on manual approval, since
installs go through the VSCode bridge above.

## Iteration and verification

```sh
# Push the current file once; repeat after every edit you want installed.
node tools/scriptcat.mjs sync teams-transcript-extractor.user.js
# Or every root script, so the browser matches the working tree.
node tools/scriptcat.mjs sync --all
node tools/scriptcat.mjs status
# Every root script against the copy ScriptCat runs (via sctl); exit 1 on any mismatch.
npm run verify

# Synthetic end-to-end regression: install v1, verify source, test top document
# and cross-site iframe, then sync v2 and verify the same installation updated.
npm run test:ego -- <ego-space-id>

# Teams list-item export without navigation, another meeting's selection,
# export beside Share / Watch in browser, and actual TXT/JSON downloads.
npm run test:teams:entries -- <ego-space-id>

# Legacy SharePoint transcript iframe in the current Teams recap.
npm run test:teams -- <ego-space-id>

# Title copy from the "…" menu on real Jira and Confluence pages (clipboard).
npm run test:atlassian -- <ego-space-id>

# PikPak native selection, context menu and Copy direct link; mock RPC only,
# never real downloads. Clipboard is guarded and restored (macOS).
npm run test:pikpak -- <ego-space-id>

# PikPak Cleaner: identical folder trees containing duplicate videos are reviewed
# first, then standalone duplicate videos and ads. The outer folder names may
# differ. Compare relative paths, hashes, sizes and subfolders after excluding
# ads and possible ads. Previews and totals still include all folder contents.
# Selected folders move as units. Only the local mirror is rechecked before submission.
node --test tests/pikpak-cleaner.test.mjs
# Gear → Disk usage: reads the current account's synced file index. Review
# recursive sizes and shares, largest first. Enter/Right opens a folder;
# Left/Backspace goes up. The row action closes the dialog and navigates in
# the same tab to a folder or a file's parent. Run on All Files with one synced account, nested
# folders and no pending index changes. Also checks the retired toolbar entry.
node tests/browser/pikpak-usage-test.mjs "<ego-space-name>" <tab-label>
# Read-only browser test requires all categories. Pass a tab label if multiple
# drive tabs are open. Checks contents, keeper protection and final selection.
node tests/browser/pikpak-cleaner-test.mjs "<ego-space-name>" [tab-label]
# After native emptying with no remaining cleanup suggestions, check the idle badge.
node tests/browser/pikpak-cleaner-test.mjs "<ego-space-name>" <tab-label> --idle
# Outcome regression: temporarily replaces this same installation with a
# [TEST] build using in-memory trash and preferences. No drive writes.
# Requires an idle bridge and a drive tab with ads. Restores production in
# finally; after an interrupted test, explicitly sync pikpak-cleaner.user.js.
node tests/browser/pikpak-cleaner-outcome.mjs "<ego-space-name>" <tab-label>

# JIS&T DC charts on the real 評価損益照会 page (read-only).
npm run test:jis -- <ego-space-id>

# Tokai Tokyo お預り資産 charts and fund picker on the real page (read-only).
npm run test:tokaitokyo -- <ego-space-id>

# GitHub repo jump; optional organization and user (defaults: small public ones).
npm run test:github -- <ego-space-id> [organization] [user]

# Jira epic pickers ranked by your usage (read-only; picks nothing).
npm run test:jira-epics -- <ego-space-id>

# Confluence and Jira quick search scoped to your spaces / recent projects.
npm run test:quick-search -- <ego-space-id>

# ChatGPT: mock-only mutation guards and classification boundaries.
node --test tests/chatgpt-depth.test.mjs
# Real sidebar, two collapsed groups, first prompt, one-page scan and warm cache (no writes).
# Needs >200 listed chats and a single exchange inactive for at least 7 days near the top.
npm run test:chatgpt-depth -- <ego-space-id>
# The test turns on the API debug window (localStorage chatgpt-depth-debug=1),
# checks that the dialog scan classifies through /conversations/batch, and
# removes the flag afterwards.

# Emby Stats on a signed-in Emby server (read-only). The first screen must render
# with the script on, with no react.js or library-CDN request. The toolbar button
# appears once, last, Emby-styled, only in movie libraries. The largest movie
# library up to max-items (default 1500) is analyzed and checked against an
# independent count: it opens without a Start button; every heatmap cell against
# an independent count by release month, every year newest first, year totals,
# colour levels and hover text; both word clouds (input size, largest word = most
# frequent, hover count); close.
npm run test:emby-stats -- <ego-space-id> <emby-origin> [max-items]

# Emby Show Fields per view type on two movie libraries (changes only this
# browser's view settings for them and restores them afterwards): poster fields
# survive List and Table and back, Table keeps its own, a reload keeps them, and
# copying to the second library brings every view type while it keeps its view
# type and its Thumb fields.
npm run test:emby-fields -- <ego-space-id> <emby-origin>
```

Use local edit → sync → installed-source verification → document reload →
interaction → result checks. Repair failures and repeat the relevant test.
WebSocket delivery is not an installation acknowledgement. Tests compare the
installed source's SHA-256 with the repository source and then validate behavior.
The bridge deliberately has no file watcher: a local edit reaches the browser
only through an explicit sync, so half-finished files and other branches never
install themselves. Each test syncs its script once, waits until the installed
source hash matches, and removes any generated fixture from ScriptCat afterward.

The fixture checks `unsafeWindow`, real GM storage and `GM_xmlhttpRequest`,
cross-site iframe injection, and the export modal for both source revisions.
Generated scripts live in ignored `tests/browser/.generated/`. ScriptCat uses
a stable ID derived from the local file URI: keep the production userscript's
path stable and avoid installing a second copy separately.

When migrating from the former `dev/` layout, the generated fixture's file URI
changes. Remove any old Watched E2E Fixture copy from ScriptCat before running
the new fixture test; otherwise both copies inject into the fixture page. The
production userscript paths are unchanged, so their installed IDs stay stable.
If the optional login service is configured, update its script path as below.

Teams tests require an authenticated Teams page in the agent-controlled
space. The entry test expects the Chinese recap UI,
at least two accessible transcripts, and one meeting with a recording. It
selects meetings dynamically, checks exact titles and complete API results,
verifies the downloaded TXT/JSON, and removes private temporary files in a
`finally` block. It leaves the recording detail page open. Run the iframe test
after the entry test, or open a recording recap first. Results report counts
and status, not meeting content. Tests do not finish the task space themselves;
the calling agent must hand it back according to Ego's skill when done.

The Atlassian regression installs and hashes the actual title-copy userscript,
then copies through the "…" menu on one of your Jira issues (both formats), on
an issue opened in the backlog side panel, and on a recently modified
Confluence page. Expected titles come from the REST APIs, not from the page. It
also checks that the entry is the menu's first group, tinted, labelled in the
page language, and confirmed by a toast. It restores the original URL afterward
and never edits business content.

The PikPak regression reuses the bridge, Ego runner, installed-source hash check,
and guarded fixture removal. It sends from the real context menu and native
multi-selection toolbar to a temporary loopback mock RPC; real signed download
URLs remain in memory and are never downloaded or logged. Public fixture data
checks pagination, nested Linux/Windows paths, overlapping selections, offscreen
IDs, selection changes during submission, retry, cancellation, scan failures,
adapter failures, and toolbar remounts. The fixture is installed through ScriptCat
with only its name, match rules, and API origin changed. Cleanup restores settings
and navigation, closes the temporary page/server, and removes the exact fixture
from ScriptCat. Keep real aria2 acceptance and download verification separate
and obtain authorization before creating tasks.

The PikPak test also checks real menu grouping/hover equality, leading menu and
toolbar entries, menu closing after send with the selection kept, multi-item
confirmation (cancel submits nothing), success/warning/error result icons,
icon-only toolbar, gear-menu settings, modal focus/style structure and centering
under PikPak's own dialog CSS, and refusal when the RPC is offline or settings
changed after testing: a notice appears first, and settings open only from its
action. Cleanup first dismisses any open notice, confirmation, or menu, then
restores RPC field values without contacting the user's real endpoint. Re-test
the restored settings before live sending; successful test-and-save validation
is intentionally not forged.

Clipboard tests currently require macOS. `clipboard-guard.mjs` snapshots each
native pasteboard item's typed data in memory using
[NSPasteboardItem](https://developer.apple.com/documentation/appkit/nspasteboarditem),
and restores it when the child test succeeds or fails. A fresh sentinel prevents
stale clipboard content from passing. The target page must be brought to the
foreground before activating Copy: the Clipboard API requires the target
document to have focus. No clipboard contents or internal page identities are printed or saved.

Existing Manebi smoke tests can be run separately:

```sh
npm --prefix tests ci
npm run test:smoke
```

When adding another script or feature, extend or add a browser test under
`tests/browser/` and a root npm command. A passing Teams or synthetic fixture
test does not establish another script's behavior. Include selection isolation,
SPA transitions, permissions, frames, and download checks where relevant.

## Publishing and sync

Development and publishing are separate layers:

- **Development**: unpushed edits reach only the ScriptCat connected to the
  bridge. `node tools/scriptcat.mjs sync --all` sends every root `*.user.js`
  there, so that browser runs exactly the working tree. Do not subscribe in
  that browser: a subscribed copy and a bridge copy are different scripts and
  would both run.
- **Publishing**: a push to master publishes. Other browsers subscribe in
  ScriptCat to one group's file, [`work.user.sub.js`](../work.user.sub.js) or
  [`personal.user.sub.js`](../personal.user.sub.js). ScriptCat installs new
  scripts, updates changed ones, and removes dropped ones at its update
  interval, with a notification instead of a confirmation page. Remove copies
  installed by hand before subscribing, and never subscribe to both groups in
  one browser: a script listed in both would be installed twice.

[`subscriptions.json`](../subscriptions.json) owns the grouping: each group's
file, name, description, and scripts. A script used in both lists in both.
`npm run build:subscription` generates every group's file from it. ScriptCat
applies a subscription's `@connect` list to every script it installed, so each
file carries the union of its own scripts' `@connect` only; that is why work
and personal scripts are split. A file's `@version` rises whenever its
generated content changes.

### Greasy Fork

Every root script except `fanclub-stamp-geo-helper.user.js` (kept off on
purpose) is also published on Greasy Fork, synced automatically from its raw
file on master (Greasy Fork polls; there is no webhook). A synced version has
no changelog. After the sync, post that version's entry from
[`CHANGELOG.md`](../CHANGELOG.md) as its Greasy Fork changelog: submit the
script's Update form with the code unchanged and the entry as the changelog
(markdown). Greasy Fork records it as another entry of the same version,
listed under "Show all versions" on the History tab, and installed copies are
not updated again.

Each published script's description page ("additional info") is synced from
`greasyfork/<script>/<locale>.md`: `en.md` is the default, plus `zh-CN.md`
and `ja.md`. Each file has a one-line summary, a Features list (3–5 items),
and a Usage section; version history stays in the changelog, not there. Quote
UI labels the way the script shows them in that language. A new published
script needs all three files, the import on Greasy Fork (sync URL
`https://raw.githubusercontent.com/CheerChen/userscripts/master/<script>.user.js`),
and the three additional-info sync URLs on its admin page.

`npm run check` (`tools/userscripts.mjs check`) reads git revisions, not the
working tree, and fails when:

- a script changed since `origin/master` without a higher `@version`
  (managers ignore such a change), or a subscription changed without one;
- `@updateURL` / `@downloadURL` do not point to the script's own raw file;
- a localized `@name` has no localized `@description` (ScriptCat then rejects
  updates);
- a root script is in no group, a group lists a missing script, or a
  `*.user.sub.js` file belongs to no group;
- a group's subscription file is missing or out of date.

`npm run hooks:install` links `.git/hooks/pre-push` to `tools/hooks/pre-push`,
which fetches `origin/master` and runs the check for each pushed ref against
its merge base with master. Feature branches are checked too, because PR
merges happen on GitHub and never run local hooks. If `core.hooksPath` points
to a global hooks directory, that directory's pre-push must hand its stdin to
`.git/hooks/pre-push`, or the repository hook never runs.

It also links `post-merge` and `post-rewrite` to `tools/hooks/sync-scriptcat`.
After a pull on master (a merge, or a rebase), that hook runs `sync --all` and
then `verify`, so the browser's ScriptCat runs what master has; it prints one
line and never fails the pull. It skips with a note when `*.user.js` files have
uncommitted changes or the bridge is not connected, and stays silent on
machines without the bridge's control token. Under a global `core.hooksPath`,
that directory needs forwarders for these two hooks as well.

## Integration details and troubleshooting

- **Disconnected:** inspect bridge status, then ScriptCat's Development Tool
  connection and extension permissions. Do not start a second bridge when the
  existing port is occupied. The bridge pings the socket every 10 seconds and
  drops one that stops answering (sleep/wake, network change), so a reconnect
  is accepted within about 20 seconds. Check the optional service logs on macOS.
- **Sync succeeded but behavior is stale:** compare installed source first,
  then reload the actual document that owns the script, including the iframe.
  For same-URL reloads, wait for `performance.timeOrigin` to change before
  accepting selectors that could still belong to the old document.
- **Source verification fails:** `sctl status` must show the extension
  connected. A rejected pairing (`hmac_mismatch` in sctl's log) means sctl is
  older than the extension; reinstall sctl and pair again. "Not installed"
  means ScriptCat holds a different `@version`: sync the script first.
  Fixture removal (`test:ego`, `test:pikpak`) still uses the options page,
  which Ego currently blocks.
- **Cross-origin iframe:** Teams iframe `src` can be unset. The iframe test
  discovers the actual target through CDP and uses a bounded child session,
  detaching it in `finally`. Reload the child through its own runtime;
  top-level Page reload commands cannot reload an out-of-process child target.
- **Teams top-page entry points:** current React props provide the meeting's
  transcript identity. Requests pin that ID and use authenticated ScriptCat
  `GM_xmlhttpRequest` across SharePoint origins. A changed internal Teams prop
  shape may require an integration update; never fall back to another meeting.
- **Trusted Types:** create DOM/SVG nodes instead of assigning HTML strings.
- **Missing browser/login/extension:** report the blocker and unrun checks;
  do not treat syntax checks or source delivery as full verification.

## Privacy and local state

The bridge listens only on loopback and accepts stable/Beta ScriptCat extension
origins. HTTP control requires a token in the private
`~/.local/state/userscripts-scriptcat/` directory. No source or token is
logged; browser-test failures redact page URLs and titles from Ego diagnostics.
This channel is for a trusted local machine, not remote access.

Do not commit tokens, browser state, real transcript downloads, tenant links,
employee identifiers, or hard-coded internal meeting names. Keep tests generic
and clean temporary exports on success and failure. Review staged changes
before a commit even if automated privacy checks pass.

## Optional macOS login service

A LaunchAgent is a macOS per-user login service. It is not required for testing:
the default is to run `npm run serve` on demand and stop it when finished. A
resident bridge only accepts the ScriptCat connection and explicit sync
requests; it does not watch files or run browser tests in the background. Use
the optional service only to avoid reconnecting ScriptCat each session.

A local LaunchAgent can keep the bridge running without an open terminal. Its
`ProgramArguments` must use the absolute Node executable and the repository's
`tools/scriptcat.mjs` path, followed by `serve`; use the repository as its
working directory. Keep the machine-specific plist and paths out of Git.

The existing local service is `com.cheerchen.userscripts-scriptcat`, configured
at `~/Library/LaunchAgents/com.cheerchen.userscripts-scriptcat.plist`. Logs are
`service.log` and `service-error.log` in the private state directory. After
changing the script path, reload the service:

```sh
launchctl bootout gui/$(id -u)/com.cheerchen.userscripts-scriptcat
launchctl bootstrap gui/$(id -u) "$HOME/Library/LaunchAgents/com.cheerchen.userscripts-scriptcat.plist"
node tools/scriptcat.mjs status
```

On machines without this service, use `npm run serve` in a dedicated terminal.
To switch an existing machine back to on-demand operation, boot out the
service and move its plist outside `~/Library/LaunchAgents/` so it will not
start at the next login. Change that startup preference only when requested.

## Official references

- [ScriptCat development workflow](https://docs.scriptcat.org/docs/use/vscode/)
- [VSCode connection E2E test](https://github.com/scriptscat/scriptcat/blob/v1.4.0/e2e/vscode-connect.spec.ts)
- [Protocol receiver](https://github.com/scriptscat/scriptcat/blob/v1.4.0/src/app/service/offscreen/vscode-connect.ts)
- [ScriptCat external access (sctl)](https://docs.scriptcat.org/docs/use/external-access/):
  used read-only for installed-source checks.
