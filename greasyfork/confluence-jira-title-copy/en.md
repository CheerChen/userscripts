Copy a Jira issue or Confluence page as a rich-text link or as Markdown from the page's "…" menu, and the issues selected in a Jira backlog as rich text.

## Features

- Two entries at the top of the page's own "…" menu: "Copy as rich text" and "Copy as Markdown".
- Rich text: Slack, Confluence, Jira and other rich editors paste a link (the issue key, or the page title). Plain-text fields get `KEY title`, or the page title.
- Markdown: `[KEY](URL) title` for a Jira issue, `[title](URL)` for a Confluence page. Use it when you need the URL as text.
- In a Jira backlog, the multi-select toolbar gets "Copy as rich text": one line per selected issue. To make room, Jira's own toolbar buttons show only their icon; hover one for its name, and they all still work.
- Works on Jira issue pages, the Jira issue side panel, Jira backlogs and Confluence pages. Labels follow the page language (English, Japanese, Chinese); a toast confirms the copy.

## Usage

1. Open the "…" menu on a Jira issue or Confluence page, choose a copy entry (tinted blue, at the top of the menu) and paste.
2. In a backlog, Cmd/Ctrl-click or tick issues, then choose "Copy as rich text" in the toolbar.
