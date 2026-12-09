Show each conversation's depth (number of round trips) as a badge in the ChatGPT sidebar.

## Features

- A badge next to each conversation in the sidebar shows how many round trips it has.
- Counts only the branch you see; edited or regenerated messages do not add to it.
- Depths are cached and refetched only when a conversation changes; outdated badges stay visible, dimmed, until refreshed.
- Only conversations scrolled into view are fetched, about one per second, backing off on HTTP 429.
- Uses ChatGPT's internal API with your session. Use at your own risk.

## Usage

Sign in to chatgpt.com and open the sidebar. Badges appear as conversations scroll into view.
