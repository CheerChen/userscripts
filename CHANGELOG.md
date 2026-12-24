# Changelog

## Emby Stats

### v2.0.1 (2026-12-25)
- Show the toolbar button on Emby 4.10.3, which marks hidden pages with `page-hidden` instead of `hide`. The button now goes into the visible library toolbar, and page and tab switches are picked up from class changes.

### v2.0.0 (2026-12-24)
- Fix the Emby web app stopping on a blank first screen, mostly over slower connections. React, ReactDOM and ECharts registered themselves with Emby's module loader and broke its module resolution. The script no longer `@require`s any library.
- Replace the floating 📊 button with a bar chart button at the end of the movie library toolbar, styled like Emby's Filter button and using Emby's Material icon font. It appears only in movie libraries.
- Open the statistics in Emby's own dialog and spinner, and read items through Emby's API client. The analysis starts as soon as the dialog opens; the Start Analysis step is gone.
- Replace the monthly line chart with a year × month heatmap of release dates, styled like a contributions calendar. Empty years stay visible, each row ends with the year's total, and hovering a cell shows its count. Items without a release date are reported, not silently dropped.
- Keep the actor and series word clouds. wordcloud2.js still loads on first use, now run so that it cannot register with Emby's module loader. Hovering a word shows its count. If the library cannot be loaded, a weighted list is shown instead.

### v1.2.3 (2026-12-10)
- Add a Japanese name and description.

### v1.2.2 (2026-12-10)
- Pin React and ReactDOM to 18.3.1 in `@require` instead of the floating `@18` tag, so every install loads the same library code.

---

## PikPak Cleaner

### v0.5.1 (2026-12-15)
- Open a folder or a file’s containing folder from the row action in Disk usage. The dialog closes and PikPak navigates in the same tab.

### v0.5.0 (2026-12-15)
- Open Disk usage from the top-right gear menu, even when there is nothing to clean. Explore folders by size and share using the mouse or keyboard.

### v0.4.4 (2026-12-15)
- Check pending IDs against PikPak’s trash so the floating button stops counting emptied items even while the local index is stale.

### v0.4.3 (2026-12-15)
- Compare folders without ads or possible ads. Restore normal selection defaults and include all files in folder previews and totals.

### v0.4.2 (2026-12-15)
- Keep sibling folder copies that differ only by one small, repeated promotional image in the folder step. Flag the extra image and leave both folders unchecked.

### v0.4.1 (2026-12-15)
- Show an animated broom during submission and verification. Open PikPak’s trash instead of emptying it in the script. After undo, return to the first review step without a success banner.

### v0.4.0 (2026-12-15)
- Check all selected IDs against the trash while PikPak processes the batches. Show progress, retry incomplete checks, and celebrate only confirmed moves. Emptying the trash remains an optional, separately confirmed action.

### v0.3.2 (2026-12-15)
- Show the selected count and size for the current step, and the combined total on final review.

### v0.3.1 (2026-12-15)
- Prefer keeping folders without a trailing copy number such as (1) or （2）.

### v0.3.0 (2026-12-15)
- Review identical folders first. Expand each folder to compare its contents. Duplicate videos inside these folders no longer appear separately, and ads inside selected folders count only once.

### v0.2.3 (2026-12-15)
- Drag the floating button to reposition it. The preview opens toward the center of the window.

### v0.2.2 (2026-12-15)
- Select or deselect all possible ads without changing other selections.

### v0.2.1 (2026-12-15)
- Remove redundant action labels and byte counts, rename the ad step and align expanded paths with their headings.

### v0.2.0 (2026-12-15)
- Hover over the floating button to preview space, then review duplicates and ads before moving files to the trash. Expand the final list to check every path and exact byte count.
- Preselect small videos with spaced-out domain names or promotional slogans as ads, even without three matching folders.

---

## ChatGPT Chat Cleaner

Formerly ChatGPT Conversation Depth.

### v1.6.1 (2026-12-15)
- Renamed to ChatGPT Chat Cleaner (ChatGPT 会话清理助手, ChatGPT チャット整理): the script now exists to clear single exchanges out of the sidebar, and the badges serve that. Settings, cached results and the install URL are unchanged.

### v1.6.0 (2026-12-15)
- The cleanup dialog classifies chats ten at a time through `/conversations/batch` with full history, which also yields the first prompt; backfilling missing prompts uses the same read. Chats the response leaves out fall back to the per-chat read. Sidebar badges still use the light per-chat read. Checked against the per-chat read on 45 chats: identical kind and first prompt.
- Only the branch on screen decides the kind; edits and regenerations elsewhere no longer make a chat ? . A ? cached under the old rule is classified again once.
- Rate-limited batch reads wait and retry; three failures in a row pause the scan with the reason.
- Menu command “API 调试窗（开/关）” shows request counts, network time, throttle waits and response sizes per request type in the top-right corner. Off by default.

### v1.5.1 (2026-12-15)
- The two activity groups now say they hold single exchanges (单轮问答 · 7 天内活跃 / 7 天及以上未活跃); their counts read as all chats before. The broom tooltip says 清理单轮问答.

### v1.5.0 (2026-12-15)
- Archiving and deleting re-check chats ten at a time through one batch read plus a list refresh, instead of fetching each full conversation first. About half the requests, and none to the endpoint that rate-limits most.
- A rate limit (HTTP 429), server error or timeout now waits and retries the same chat. Previously the first failure ended the whole batch, which is why only part of a selection was archived. Three failures in a row stop the batch and show the reason.

### v1.4.0 (2026-12-15)
- Preselect single exchanges inactive for at least 7 days (was 72 hours); the groups split at 7 days.
- The broom is now Lucide's brush-cleaning icon, placed beside ChatGPT's own Recents actions with their button style, so it lines up with them.

### v1.3.0 (2026-12-15)
- Store the first-prompt excerpt (up to 160 characters) with each classification, so expanded groups show it after a reload without another request. Replies are never stored.
- Cache ? results that come from the conversation's structure until the chat changes; request errors are still not cached. Previously each reload fetched them again.

### v1.2.0 (2026-12-15)
- Show the first prompt below the title in expanded groups. Load one page (up to 100 chats) per batch.

### v1.1.0 (2026-12-15)
- Open cleanup from the broom beside Recents. Load five pages at a time and review two collapsed groups split at 72 hours; only the older group starts selected.

### v1.0.0 (2026-12-15)
- Replace exact depth with 0, 1, 2+ and ? badges. Reuse native responses and request only two turns by default.
- Scan history on demand, preselect single exchanges inactive for 72 hours, and review before archiving or permanently deleting.

### v0.7.0 (2026-12-09)
- Badges follow the conversation: a depth is cached against the conversation's update time from the conversation list (100 conversations per request) and refetched only when that changes. Previously a badge never changed after the first fetch.
- Only conversations scrolled into the sidebar's view are fetched, one at a time about a second apart (was every listed conversation, one per five seconds). A 429 waits for `Retry-After` or backs off up to a minute.
- Depth counts the branch you see: messages replaced by an edit or a regeneration no longer add to it.
- An outdated badge stays visible, dimmed, until its refetch lands. Depths cached by earlier versions are refetched once.

---

## Confluence Jira Frequent First (formerly Jira Frequent Epics)

### v0.4.0 (2026-12-22)
- The top bar search box has a faint blue background in Confluence and Jira, so you can see the script is working without opening it. No tint means the script has no spaces or projects to limit the search to. The list shown before you type is Atlassian's own and stays unmarked.
- The dropdown no longer shows suggested queries, recommended pages or recent searches, in Confluence and Jira. What you recently viewed stays. Your stored recent searches are not deleted, but new ones are not recorded while the script runs.

### v0.3.0 (2026-12-16)
- Jira's top bar quick search gets the same treatment for work items: limited to Jira's own recent projects, with items updated in the last 90 days and title matches first, other projects' items last and only when their title matches, and the same faint background on the rows the script supplied.
- Boards, filters and projects in that dropdown, and the work item search page opened with Enter, are left alone. `*` searches everything as before.

### v0.2.0 (2026-12-16)
- Renamed from Jira Frequent Epics: the script now also runs on Confluence. The file and install link are unchanged, so existing installs update in place.
- Confluence quick search (the top bar dropdown) keeps to the spaces you read most, inferred from your recently viewed pages (each with at least 5% of them, up to five). Common words no longer bring up other teams' template pages.
- Within those spaces, pages updated in the last 90 days come first, and pages whose title contains every word you typed come before pages that only mention it. Older pages are still found by their title; pages in other spaces appear last, and only when their title matches.
- The suggested space at the end of the list is shown only when it is one of those spaces or its name contains every word.
- Rows the script supplied have a faint blue background; hover to see why each is there. Rows without it ("Recent", recent queries, space suggestions) are Confluence's own.
- Pressing Enter opens the search page with Confluence's own "Confluence" and space filters already set to those spaces. "Clear filters" works as usual and stays cleared.
- Start the query with `*` to search the whole site as before, in the dropdown and on the search page. Jira's search is left alone.

### v0.1.0 (2026-12-08)
- Initial release: the backlog "+ Epic" dropdown and the issue breadcrumb parent switcher list the epics you use most first, and show ten of them instead of five. Jira's own "Recent" list is the project's five newest open epics, unrelated to what you use.
- Order: how many of your issues (assignee or reporter, created in the last 365 days) sit under each epic; then, for ties and epics you never used, how many of the project's issues from the last 90 days do; then Jira's order. Counted once a day with your session and cached in the browser.
- Only the order and the length change: Jira still renders the options and sets the parent itself. The "show all" search is left alone.

---

## GitHub Repo Jump

### v0.2.1 (2026-12-06)
- Deleted repositories no longer linger for up to 24 hours. Each open shows the cached list and checks the account's repository count with one request; a changed count refetches the list.
- Opening a repository that turns out to be gone (404) removes it from the cached list and from visit history.

### v0.2.0 (2026-12-06)
- User accounts work too: on a user's profile or repository page, `j` lists that user's repositories (read from the profile's repositories tab with the signed-in session, so your own private repositories are included). Previously such pages said "Open a page of an organization first".
- Pages without an owner fall back to the last organization or user.

### v0.1.0 (2026-12-04)
- Initial release: press `j` on any GitHub page (outside text fields and the network graph) to open a repository switcher scoped to the current organization; pages without an organization use the last one.
- Loads the organization's full repository list through its repositories page with the signed-in session (private repositories included, no token), caches it for 24 hours and refreshes it in the background; ↻ refreshes on demand.
- Fuzzy matching on names (substring, word-start acronyms such as `dsr`, one or two typos) and on descriptions and topics.
- Ranks repositories you visit often and recently first; an empty query lists them.
- ↑ / ↓ to select, Enter to open, ⌘ / Ctrl + Enter to open in a new tab, Esc to close.

---

## Tokai Tokyo Trade Chart

### v0.1.0 (2026-12-02)
- Initial release: a chart for each held domestic investment trust on the holdings page (other asset classes are not charted yet).
- Daily NAV from the Investment Trusts Association's fund library CSV. Each fund is linked once: the script searches the library by the site's fund name and highlights the candidate whose NAV equals the site's reference price; the user confirms with a click. The ISIN and association fund code can also be entered directly. Links are kept in the userscript manager, and a Change button reopens the picker.
- B/S markers from the trade history (two years, read through its CSV export in the background); reinvested distributions appear in the tooltip only. Executed trades are kept locally beyond the two-year window.
- Acquisition cost line, tooltip, and zoom in / out / reset buttons; a warning when the linked fund's NAV differs from the site's reference price.

---

## JIS DC Trade Chart

### v0.1.1 (2026-12-02)
- Add the userscript icon. The service domain (jis-t.ne.jp) has no favicon, so the icon comes from the JIS&T corporate site (jis-t.co.jp).

### v0.1.0 (2026-12-02)
- Initial release: charts below the per-product table on the profit and loss page.
- One chart per held fund: daily NAV from the Investment Trusts Association's fund library CSV, B/S markers from the trade history, and the average cost line.
- Built-in table of JIS&T product codes to ISIN and association fund code (27 funds); unlisted funds show a notice instead of a chart.
- Zoom in / zoom out / reset buttons alongside drag and wheel zoom.
- Reads trade history in the background without leaving the page; keeps settled trades beyond the site's one-year window.

---

## Confluence Jira Title Copy

### v0.11.0 (2026-12-15)
- The "…" menu entries are now "Copy as rich text" and "Copy as Markdown". Rich text puts a link on the clipboard (the issue key, or the page title) that Slack, Confluence and other rich editors paste as a link; plain-text fields get `KEY title`, or the page title. Markdown is `[KEY](URL) title` for an issue (was `[title](URL)`) and `[title](URL)` for a page. "Copy as filename" is removed.
- Jira backlog multi-select toolbar: "Copy as rich text" copies one line per selected issue, in the same format. Jira's own toolbar buttons become icon-only to make room; each keeps its name as a tooltip and accessible name, and all still work. Buttons are recognised by structure, not text, so every UI language behaves the same.
- When some selected issues are not on the page (a collapsed sprint), nothing is copied and the toast says how many are missing.
- This brings back one page-wide observer, throttled to one check per frame and active only on pages with backlog cards.

### v0.10.0 (2026-12-08)
- The copy actions moved from buttons under the title to the top of the page's own "…" menu: the Jira issue menu (full page, side panel) and the Confluence page menu. They are tinted blue to stand apart from Jira's own items and labelled in the page language (Japanese, Chinese, English).
- Nothing is mounted until that menu opens, so page re-renders no longer leave the entry missing or misplaced. The whole-page observer and URL polling are gone.
- A toast confirms the copy. Titles inside iframes are no longer handled.

### v0.9.0 (2026-10-01)
- Resolve the current visible title and canonical page/issue URL at copy time; escape Markdown brackets and preserve the filename shortcut.
- Remount after SPA title/header replacement, handle readable same-origin/srcdoc frames, and keep matched cross-origin Atlassian frames independent.
- Keep entry buttons outside Jira's inline title editor; use a floating entry when the title lives in a readable frame or no inline anchor is available.
- Remove title/link console logging and add real ScriptCat/Ego clipboard, navigation, and synthetic iframe regression tests.

---

## Teams Transcript Extractor

### v1.2.0 (2026-10-01)
- Export directly from each Teams meeting recap list item, without opening the recording.
- Add an export button beside Share / Watch in browser in the Teams recap toolbar.
- Pin requests to the selected meeting's transcript ID; use authenticated GM requests across SharePoint origins and DOM-created SVG for Teams Trusted Types.
- Add real ScriptCat/Ego regression tests for both entry points and selection isolation.

### v1.1.2 (2026-09-29)
- Trigger button now clones the native primary ("Share") button item and is repainted Fluent orange `#d83b01` with white text — more visible next to the purple Share button

### v1.1.1 (2026-09-29)
- Trigger button clones a native `ms-OverflowSet-item` instead of hand-styling, inheriting the generated Fluent classes (font, height, hover) — fixes the button looking off
- Result UI rebuilt as a Fluent-style centered dialog (overlay + white card + Segoe UI) instead of the dark right-anchored panel

### v1.1.0 (2026-09-29)
- Trigger moved into the SharePoint command bar, injected before the Teams/Share button group; zh/ja/en label
- Floating-button fallback when no command bar exists (e.g. inside the recap OOPIF)

### v1.0.2 (2026-09-29)
- Fix: also match `_layouts/15` under site-collection path prefixes — OneDrive recording pages live at `<tenant>-my.sharepoint.com/personal/<user>/_layouts/15/stream.aspx`
- Add `streamembed.aspx` (the recap player OOPIF) to the matches

### v1.0.1 (2026-09-29)
- Match `/_layouts/15/` path on any host instead of `*.sharepoint.com` — the recap iframe may load from `teams.cloud.microsoft`; the Teams top page itself cannot be used (iframe src unset, contentWindow cross-origin)

### v1.0.0 (2026-09-29)
- Initial release — userscript port of the `teams-transcript-extract` agent skill
- Pull the full transcript from the page's own OneDrive v2.1 transcript API (two same-origin fetches, exact offsets, speaker ids, room attribution, system events); works even when the recording download button is blocked
- Fallback: scroll-harvest the virtualized transcript list when the API fails (ja/zh/en aria-label time parsing)
- Floating result panel: Copy TXT / Download TXT / Download JSON (JSON includes identityHints for mapping anonymized speakers)
- 6-locale UserScript metadata

---

## Tripo3D Model Downloader (Lite)

### v1.0.0 (2026-08-30)
- Initial release
- Passively capture model (GLB/GLTF) download URLs on Tripo3D Studio via fetch hook + PerformanceObserver
- Prefer PBR model URL when available; fall back to plain GLB / base model
- One-click download button with Shadow DOM UI, multi-URL dropdown when several models are captured
- 4-locale UserScript metadata (en/ja/zh-CN)

---

## Emby Show Fields Persistence Fix

### v2.0.0 (2026-12-24)
- Keep Show Fields separately for each view type (Poster, Thumb, List, Table, …). Emby shares one value across view types and its settings dialog saves only the visible fields, so switching to List wrote "None" and switching to Table wrote the table's defaults; coming back then showed those. When a fields write follows a view type change, the fields saved for the new view type are put back. 1.x only blocked resets to the default fields, missed these writes, and could keep "None" so that posters showed no text at all.
- Copy a library's fields for every view type it has. Targets keep their view type and the view types the source has no fields for; the current view's fields apply at once.
- Breaking: 1.x backups are not read and are removed on first load; set the fields once more.

### v1.3.1 (2026-12-02)
- Add @updateURL so installed copies follow updates from this repository.

### v1.3.0 (2026-04-03)
- Add cross-library field config copy feature with modal UI panel
- Inject copy button (content_copy icon) next to the view settings button on library pages
- Source list shows libraries with saved config; target list shows all existing libraries
- Support "Apply to All" shortcut to select all target libraries at once
- Fetch library names from Emby API (VirtualFolders), compatible with both `ItemId` and `Id` fields
- Filter out deleted libraries (stale localStorage entries) from source list
- Bilingual UI (Chinese/English), auto-switches based on browser language

### v1.0.0 (2026-04-03)
- Initial release
- Intercept localStorage setItem to prevent Emby from resetting Show Fields to defaults
- Backup and restore field settings automatically on page load
- 10-locale UserScript metadata

---

## PikPak Batch Renamer Assistant

### v0.1.4 (2026-06-23)
- Rename the script to PikPak Batch Renamer Assistant and drop the genre term from most localized names and descriptions (ru/de names and de description unchanged)
- Move the Scan Codes button from the toolbar to the footer, between Cancel and Next, restyled as an outline button with a fixed label

### v0.1.3 (2026-04-20)
- Add floating action button entry for batch renaming
- Support draggable button position for better placement on different layouts

### v0.1.2 (2026-04-07)
- Add debug logging for troubleshooting rename workflow issues

### v0.1.1 (2026-04-03)
- Add bilingual UI (Chinese/English), auto-switches based on browser language
- Persist sort settings across sessions
- Replace gear icon with text button for settings
- Fix folder size displaying NaN

### v0.1.0 (2026-04-03)
- Full rewrite: React replaced with Preact + htm, dependency size reduced from 140KB to 5KB
- Rewrite JAV code parser, ported from bangou/parser (Go), adding heyzo, mgstage, site prefix, part, and tag support
- Remove DMM API related code and config UI
- Remove build pipeline (build.js/Makefile/template), switch to single-file maintenance
- Remove MIME type mapping table and test environment proxy logic
- Codebase reduced from 1275 lines to 519 lines

### v0.0.35 (2026-04-02)
- Add 10-locale UserScript metadata (name/description)
- Add DMM API query support and config panel

### v0.0.32 (2026-01-22)
- Add mypikpak.net and pikpak.me match patterns

### v0.0.21 (2025-09-14)
- Fix config dialog and sorting issues
- Add folder analysis tool

### v0.0.20 (2025-09-14)
- Initial release using React 18
- Integrate core JAV code recognition logic and build pipeline
- Add config panel (date prefix, extension fix)
- Add batch scanning with AV-wiki direct access + search fallback

---

## PikPak Aria2 Helper

### v0.4.1 (2026-12-09)
- Add a Copy direct link icon (a link) to the selected-items toolbar, right after the paper plane, with the same file-only rule as the menu entry.

### v0.4.0 (2026-12-08)
- Add **Copy direct link** to the right-click menu: one click copies the original-quality link that PikPak's external-player dialog gives (falling back to the download link for non-video files). Shown only when every selected item is a file; several files copy one link per line, and nothing is copied if any link fails.
- PikPak request failures now show PikPak's error code next to the HTTP status (for example `HTTP 400 (captcha_invalid)`).

### v0.3.2 (2026-12-02)
- Add @updateURL so installed copies follow updates from this repository.

### v0.3.1 (2026-10-12)
- Restore the ko/ru/es/pt-BR/fr/de `@description` entries dropped in v0.3.0; ScriptCat refused the update because those localized descriptions were empty.

### v0.3.0 (2026-10-02)
- Send from PikPak's native right-click menu or selected-items toolbar (send entry first in both); no separate file browser. The menu closes after sending and the selection is kept.
- Folders are scanned fully (with pagination) before submitting, keeping nested paths; overlapping selections are deduplicated, and a failed scan submits nothing.
- Sending two or more items asks for confirmation first.
- Progress panel with Stop and Retry unsent items; results show success, warning, or error icons. Timed-out or unconfirmed submissions are not retried automatically.
- Settings moved to the top-right gear menu in a modal matching PikPak's settings dialog. Sending requires a successful connection test of the saved RPC URL/token, rechecked before every batch; a refusal shows a notice that opens settings on request.
- Removed the Preact/HTM dependencies. Added a real ScriptCat/Ego regression test against a loopback mock RPC (never downloads).

### v0.1.0 (2026-04-03)
- Full rewrite: React replaced with Preact + htm, dependency size reduced from 140KB to 5KB
- Add bilingual UI (Chinese/English), auto-switches based on browser language
- Consolidate duplicated connection test logic, simplify config form code
- Remove fetch fallback, use GM_xmlhttpRequest exclusively
- Fix folder size displaying NaN
- Codebase reduced from 948 lines to 480 lines

### v0.0.4 (2026-04-03)
- Persist sort settings across sessions

### v0.0.3 (2026-04-02)
- Add 10-locale UserScript metadata

### v0.0.2 (2026-01-22)
- Add mypikpak.net and pikpak.me match patterns

### v0.0.1 (2025-12-14)
- Initial release using React 18
- Support pushing files and folders recursively to Aria2
- Aria2 RPC connection testing
- Configurable RPC URL, token, download path, and custom parameters
- Integrated into PikPak native toolbar

---

## Manebi Learning Helper

### v1.1.8 (2026-12-02)
- Add @updateURL so installed copies follow updates from this repository.

### v1.1.7 (2026-07-24)
- Rename the script and file from Manebi Learning Unblocker to Manebi Learning Helper
- Update localized names, UserScript metadata, console log prefixes, and README entry
- Add one-click automatic browsing for unfinished PDF lessons
- Skip completed lessons, browse every PDF page, wait for the completion mark, and continue to the next unfinished PDF
- Resume PDF automation after full-page lesson navigation
- Replace PDF Stop with Pause, preserve progress in session storage, and resume from the next unvisited page
- Start video playback automatically when Skip to End is used on a paused video
- Detect PDF and video content during SPA navigation, keep both controllers mutually exclusive, and rebind replaced video nodes
- Support course URLs without `lessonId`, paused Video.js players, and delayed video content in accessible same-origin iframes
- Match PDF Auto styling and drag behavior to Speed Control
- Localize controller labels, PDF progress, and error messages in Chinese, Japanese, and English; use English for other browser languages
- Remove unused commented-out anti-reset implementations

### v1.0.0 (2026-03-24)
- Initial release
- Prevent background-tab and page-focus detection
- Enable native video controls, playback speed adjustment, and seek shortcuts
- Handle videos loaded dynamically

---

## Zoom Recording CC Extractor

### v1.0.1 (2026-12-02)
- Add @updateURL so installed copies follow updates from this repository.

### v1.0 (2026-06-09)
- Initial release
- Extract closed captions (VTT) from Zoom cloud recording playback pages
- Intercept both XMLHttpRequest and fetch requests for CC resources
- Provide in-page UI for previewing captured subtitles
- Support downloading subtitles as VTT or plain text
- Support copying extracted plain text to clipboard
- Add manual extraction button as fallback when auto-capture misses the request

---

## RecoRu Work Clock

### v1.0.0 (2026-07-07)
- Initial release: a panel on the RecoRu home page with the scheduled end time, working time, labor time, and the surplus or shortfall, plus an analog clock of the day (break and late-night overtime after 22:00 included).
- Labor time assumes a one-hour break after six hours of work.
- Optional automatic office workplace selection when accessing from IP addresses you list in the panel's settings; no addresses are built in.

---

## Line Sticker Downloader

### v0.2.1 (2025-08-29)
- First version kept in this repository; Greasy Fork syncs it from here.
- A Download Stickers button next to the purchase buttons downloads every sticker of the set, grouped into a folder named after the sticker ID prefix; animated stickers are saved as APNG.

---

## AWS - Default Page Redirector

### v3.0.1 (2025-08-29)
- First version kept in this repository; Greasy Fork syncs it from here.
- Redirects a service's home or dashboard page to a preset page (EC2 instances, RDS databases, Lambda functions, and more), including the console's single-page navigation; the service-to-page table is at the top of the script.

---

## PikPak JAV Renamer Assistant (Deprecated)

> This script has been fully superseded by PikPak Batch Renamer Assistant v0.1.0 and is no longer maintained.

### v0.8.1 (2026-01-22)
- Add mypikpak.net and pikpak.me match patterns

### v0.7.1 (2025-08-29)
- Initial release
- Monitor PikPak rename dialog, inject smart rename button
- Extract JAV codes from filenames, query AV-wiki and auto-fill
- Preserve file extensions
