Puts what you use first: your most-used epics in Jira's epic pickers, and your own spaces and projects in Confluence and Jira quick search.

## Features

- Jira's backlog "+ Epic" dropdown and the issue breadcrumb's parent switcher list the ten epics you use most instead of the five newest. Jira still renders the options and sets the parent itself.
- Confluence quick search keeps to the spaces you read most, inferred from your recently viewed pages, so common words no longer bring up other teams' template pages.
- Within those spaces, pages updated in the last 90 days and pages whose title contains every word come first. Older pages are still found by their title, and other spaces' pages appear last when their title matches. Rows the script supplied have a faint blue background; hover for the reason. The search box itself has the same background while the script is working.
- Jira quick search does the same for work items, limited to Jira's own recent projects; other projects' items appear last when their title matches.
- The search dropdown leaves out suggested queries, recommended pages and recent searches; what you recently viewed stays.
- Usage, spaces and projects are counted once a day with your session and cached in the browser.

## Usage

In Jira, open the "+ Epic" dropdown on a backlog card, or the parent switcher in an issue's breadcrumb. In Confluence, type in the top bar search; press Enter for the search page, which opens with the space filter already set. In Jira, the top bar search works the same way. Start the query with `*` to search everything.
