Send PikPak files and folders to aria2 from PikPak's own right-click menu and selected-items toolbar, and copy direct links.

## Features

- Send to aria2 from the native right-click menu or the selected-items toolbar; no second file picker.
- Folders are scanned fully, including pagination, and keep their nested paths.
- A progress panel with Stop and Retry unsent items; tasks whose submission could not be confirmed are never resent automatically.
- Copy direct link: copies a file's original-quality link (or its download link for non-video files), one line per file.
- Sending only works after a successful connection test of the saved RPC URL and token.

## Usage

1. Open **aria2 settings** from the top-right gear menu, enter the RPC URL and token (plus an optional download directory on the aria2 machine), test the connection, and save.
2. Select files or folders in PikPak, then choose **Send to aria2** in the right-click menu or the paper-plane icon in the toolbar.
3. To copy links, select files only and choose **Copy direct link**. Links expire after about 24 hours.
