Mark each chat in the ChatGPT sidebar as a single exchange or a longer conversation, gather the single exchanges, and archive or delete them in bulk, so the sidebar keeps only the chats you still use.

## Features

- Sidebar badges: 0 for a failed reply, 1 for a single exchange, 2+ for several exchanges, ? when unknown (click to retry).
- The broom beside Recents opens the cleanup dialog (会话清理). Single exchanges are split at 7 days of inactivity and only the older group starts selected; expanding a group shows each chat's first prompt.
- Before archiving or permanently deleting, every chat is checked again and skipped if it changed or was pinned, starred or moved into a project. Rate limits wait and retry.
- Scans one page (100 chats) at a time, with one request per ten chats. Stores only classifications and the first 160 characters of each first prompt locally; replies are never stored. Uses ChatGPT's internal APIs at your own risk.

## Usage

1. Open chatgpt.com; badges appear next to the chats in the sidebar.
2. Hover Recents and click the broom on the right. Review the selection, then choose 归档 (archive) or 删除 (delete). Deletion cannot be undone.
3. To watch the requests, choose "API 调试窗（开/关）" in the userscript manager menu.

The dialog is in Chinese.
