# Repository instructions

## Userscript development

- Before changing userscript behavior or browser automation, read
  `docs/userscript-development.md`. Use Ego's authenticated browser and ScriptCat
  as the default execution path; do not ask the user to repeatedly paste code
  into their userscript manager.
- Inspect `node tools/scriptcat.mjs status` before starting a bridge. Reuse the
  running service when connected; do not start competing servers or install a
  duplicate copy of the same script.
- Iterate through local edit → ScriptCat sync → installed-source SHA-256 check
  (read through sctl; Ego blocks extension pages) → real document reload →
  browser interaction → result verification. WebSocket delivery is not an
  installation acknowledgement. Sync explicitly per change; the bridge does not
  watch files. A pull on master syncs and verifies through the post-merge /
  post-rewrite hook; if it reports a skip, run `node tools/scriptcat.mjs sync
  --all` yourself. Run `npm run verify` before relying on Ego's installed copy.
- Add or extend repeatable browser regression coverage for changed features.
  Test the real userscript-manager sandbox and GM APIs rather than injecting
  source into the page as a substitute for installation.
- Check target identity and complete results, not just button visibility. For
  export features, validate actual downloaded files and remove temporary data.
  Test cross-origin frames and SPA navigation when relevant to the change.
- Use only the authorized Ego task space. Read Ego's installed browser skill
  before operating it, follow its ownership rules, and hand back necessary
  result pages when done. Never hard-code a user's space ID or profile.
- If the browser, authentication, or extension is unavailable, report the exact
  blocker and which checks remain unrun. Do not claim browser verification from
  syntax checks or a successful sync alone.

## Publishing

- A push to master publishes: every installed copy updates from the raw file,
  and only when `@version` rises. Bump `@version` with every change to a
  `*.user.js`, including metadata-only changes.
- A new script goes into a group in `subscriptions.json` (work, personal, or
  both). After adding, removing, or regrouping a script, or changing its
  `@connect`, run `npm run build:subscription` and commit the `*.user.sub.js` files.
- `npm run check` must pass before pushing. Run `npm run hooks:install` once per
  clone; its pre-push hook runs the same check and blocks the push otherwise.
- Greasy Fork syncs from master; post each new version's CHANGELOG entry
  there, and description pages come from `greasyfork/<script>/`. See
  [Greasy Fork](docs/userscript-development.md#greasy-fork).
- Details: [publishing and sync](docs/userscript-development.md#publishing-and-sync).

## Commands and layout

- `npm ci`: install the bridge dependency at the repository root.
- `npm run test:ego -- <space-id>`: bridge, in-place update, source hash, real
  GM APIs, cross-site iframe, and modal fixture regression.
- `npm run test:teams:entries -- <space-id>`: Teams recap list, meeting selection,
  detail toolbar, and actual TXT/JSON downloads (Chinese Teams UI).
- `npm run test:teams -- <space-id>`: existing Teams recap transcript iframe.
- `npm run test:atlassian -- <space-id>`: title copy from the "…" menu on a
  real Jira issue page and a Confluence page (rich text with its HTML link, and
  Markdown) and the backlog side panel, against titles from the REST APIs;
  entry position, page-language labels, and feedback. Also the backlog
  multi-select toolbar: icon-only native buttons and "copy as rich text" for
  three Cmd-clicked cards (selection cleared after). Requires macOS; restores
  native clipboard formats in memory.
- `npm run test:chatgpt-depth -- <space-id>`: ChatGPT Chat Cleaner. Sidebar
  badges in view against an independent count of the visible branch, the
  cleanup dialog's groups, first prompts and batch scan, and a warm reload that
  sends no conversation-detail request. Read-only (never archives or deletes);
  needs a logged-in chatgpt.com page in the space.
- `npm run test:emby-stats -- <space-id> <emby-origin> [max-items]`: Emby Stats.
  The first screen renders with the script on and loads no react.js or library
  CDN; the toolbar button appears only in movie libraries, once, styled like
  Emby's own; the dialog analyzes on open; the release heatmap and both word clouds match an independent
  count of the largest movie library up to max-items. Read-only; needs a
  signed-in Emby web page in the space.
- `npm run test:emby-fields -- <space-id> <emby-origin>`: Emby Show Fields per
  view type: List and Table round trips, reload, and copying to a second library
  (all view types copied; target keeps its view type and own view types).
  Changes only this browser's view settings for two movie libraries and
  restores them; needs a signed-in Emby web page in the space.
- `npm --prefix tests ci` then `npm run test:smoke`: existing Manebi smoke tests.
  These do not replace browser tests for other scripts.
- `npm run test:pikpak -- <space-id>`: native PikPak context menu and selection
  toolbar against a temporary loopback mock RPC, plus public-data pagination,
  nested paths, snapshot isolation, retry/cancel, and adapter failure checks,
  plus Copy direct link (real link matched by fid, order, folder hiding,
  all-or-nothing). Requires macOS for the clipboard guard. It restores RPC
  settings, never starts real downloads, and uninstalls its fixture.
- `npm run test:jis -- <space-id>`: JIS&T DC 評価損益照会 charts. Checks every
  mapped plan fund's NAV CSV against the site's latest NAV, charts against
  independently fetched trades, tooltip, zoom buttons, and session
  use after background requests. Read-only; needs a logged-in page in the space.
- `npm run test:tokaitokyo -- <space-id>`: Tokai Tokyo お預り資産 charts against an
  independently fetched trade CSV and 参考時価, the fund picker (links an
  unlinked fund through the single matching candidate and leaves it saved),
  tooltip, and zoom buttons. Read-only towards the site; needs a logged-in page.
- `npm run test:github -- <space-id> [organization] [user]`: GitHub repo jump
  against a public organization by default (or one the session can see
  privately): full list against an independent fetch, exact/typo/acronym
  ranking, visit ranking, text-field guard, new-tab and same-tab jumps, other
  page types, and a public user's list against the REST API.
- `npm run test:jira-epics -- <space-id>`: Jira frequent epics. Backlog
  "+ Epic" dropdown and issue breadcrumb parent switcher top ten against an
  independently computed usage ranking, hook and cache checks, and the
  show-all modal's search. Read-only (closes every picker without choosing);
  needs a logged-in Jira page in the space, plus a backlog card without an
  epic for the backlog step (otherwise reported as skipped).
- `npm run test:quick-search -- <space-id>`: Confluence and Jira quick search
  of the same script. Inferred spaces against an independent count of your
  recently viewed pages, and the dropdown's results for queries taken from
  your history (inside the spaces, outside them, and the "*" escape) against
  an independent merge of the same three searches, plus the background marks
  on exactly the rows the script supplied, the search box
  tinted before and after typing, only recently viewed items in the empty
  dropdown, and the suggested space against
  the filter rule; then the search page opened with Enter (filters set once,
  "Clear filters" sticking across a reload, "*" stripped). Then the same tab
  in Jira: cached projects against Jira's recent projects, and the work item
  results checked by membership and tier order (Jira's own ranking varies
  between identical requests). Read-only; needs a logged-in Confluence page in
  the space.
- Keep runnable bridge utilities in `tools/`, browser tests and fixtures in
  `tests/browser/`, and detailed instructions in `docs/`. Root README should
  link to the manual rather than duplicate it.

## Privacy and delivery

- Never commit credentials, cookies, control tokens, internal tenant URLs,
  meeting titles/text, employee identifiers, or browser dumps. Choose test
  meetings dynamically, without company-specific title fragments.
- Keep generated fixture scripts in ignored `tests/browser/.generated/`.
  Validate real exports only in private temporary directories and clean them
  up even on test failure. Test output should contain status/counts, not content.
- Before committing, inspect the exact staged files and diff for confidential
  identifiers and secret patterns; keep generated files and local service
  configuration out of the commit. Preserve unrelated user changes.
- Update relevant documentation and version/changelog for user-visible changes.
  Commit or push only when requested; report tests performed and remaining gaps.
