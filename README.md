# Userscripts

Personal userscripts for improving practical web workflows.

## Featured Script

**PikPak Aria2 Helper**

Push files and folders from PikPak to Aria2 for downloading.

Use PikPak's native right-click menu or selected-items toolbar—no second file
picker. Includes recursive folder sending, progress, cancellation, and retry,
plus one-click copying of a file's direct link.
See the [usage notes](docs/pikpak-aria2-helper.md).

- Source: [pikpak-aria2-helper.user.js](./pikpak-aria2-helper.user.js)
- Install: [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/pikpak-aria2-helper.user.js)

## Script Index

### Work

| Script | Description | Sites | Install |
| --- | --- | --- | --- |
| RecoRu Work Clock | Show scheduled end time, working/labor time, and an analog clock on RecoRu. Auto-select workplace when accessed from office IPs. | RecoRu | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/recoru-work-clock.user.js) |
| AWS - Default Page Redirector | Redirect AWS service dashboards to your preferred default page. | AWS Console | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/aws-default-page.user.js) |
| Confluence Jira Title Copy | Copy an issue or page as a rich-text link or as Markdown from the "…" menu, and issues selected in a Jira backlog as rich text. | Confluence / Jira | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/confluence-jira-title-copy.user.js) |
| Confluence Jira Frequent First | Epic pickers (backlog "+ Epic", issue breadcrumb) list the ten epics you use most first instead of the five newest; quick search keeps to the Confluence spaces you read most and your recent Jira projects, recent items and title matches first. | Confluence / Jira | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/jira-frequent-epics.user.js) |
| Manebi Learning Helper | Remove video playback restrictions and automatically browse unfinished PDF lessons on manebi-learning.com. | Manebi Learning | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/manebi-learning-helper.user.js) |
| Zoom Recording CC Extractor | Extract closed captions (VTT) from Zoom cloud recording playback pages. | Zoom Recording | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/zoom-recording-cc-extractor.user.js) |
| GitHub Repo Jump | Press `j` to fuzzy-search the current organization's or user's repositories and jump to one; frequently visited ones rank first. | GitHub | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/github-repo-jump.user.js) |
| Teams Transcript Extractor | Export full transcripts from the Teams recap list, the recap toolbar, or SharePoint Stream. | Teams / SharePoint Stream | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/teams-transcript-extractor.user.js) |

### Personal

| Script | Description | Sites | Install |
| --- | --- | --- | --- |
| PikPak Aria2 Helper | Push PikPak files and folders to Aria2 for downloading. | PikPak | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/pikpak-aria2-helper.user.js) |
| PikPak Cleaner | Explore disk usage from the gear menu. Review duplicate folders, videos and ads before moving them to the trash. | PikPak | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/pikpak-cleaner.user.js) |
| PikPak Batch Renamer Assistant | Batch rename video files and folders in PikPak. | PikPak | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/pikpak-batch-renamer.user.js) |
| Emby Show Fields Persistence Fix | Prevent Emby from resetting show fields when switching views. | Emby | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/emby-fields-persistence-fix.user.js) |
| ChatGPT Chat Cleaner | Mark single exchanges in the sidebar and archive or delete them in bulk. | ChatGPT | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/chatgpt-conversation-depth.user.js) |
| Line Sticker Downloader | Download stickers from LINE Store pages. | LINE Store | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/line-sticker-downloader.user.js) |
| JIS DC Trade Chart | Add price charts with buy/sell points to the JIS&T defined-contribution pension profit and loss page. | JIS&T DC pension | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/jis-dc-trade-chart.user.js) |
| Tokai Tokyo Trade Chart | Add price charts with buy/sell points to the Tokai Tokyo Securities Online holdings page. | Tokai Tokyo Securities Online | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/tokaitokyo-trade-chart.user.js) |
| Tripo3D Model Downloader (Lite) | Passively capture and download model (GLB/GLTF) URLs on Tripo3D Studio. | Tripo3D Studio | [Install](https://raw.githubusercontent.com/CheerChen/userscripts/master/tripo3d-model-downloader-lite.user.js) |

## Installation

Recommended userscript managers:

- ScriptCat
- Tampermonkey
- Violentmonkey

Install a whole group at once (ScriptCat only): open the
[work](https://raw.githubusercontent.com/CheerChen/userscripts/master/work.user.sub.js) or
[personal](https://raw.githubusercontent.com/CheerChen/userscripts/master/personal.user.sub.js) subscription and confirm it.
Subscribe to one per browser; scripts used in both groups are in both files.
ScriptCat then installs new scripts, updates changed ones, and removes dropped
ones on its own; remove any copy you installed by hand first, or it will run
twice. The groups are listed in [subscriptions.json](subscriptions.json).

Install one script:

1. Install a userscript manager extension.
2. Click any `Install` link in the table above.
3. Confirm installation in your userscript manager.

## Automated development in Ego + ScriptCat

Agents can edit, synchronize, and test userscripts in the authenticated browser
without repeatedly copying code into an extension. See the
[development manual](docs/userscript-development.md) for setup, tests, and
troubleshooting; [AGENTS.md](AGENTS.md) defines the required workflow and checks.

## Feedback and Support

- Issues: [GitHub Issues](https://github.com/CheerChen/userscripts/issues)

If these scripts are useful to you, consider starring the repository.
