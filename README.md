# Leaf Web

A local-first web reader & editor for **Obsidian vaults**, **Clippings**, **Obsidian Bases (`.base`)**, **Daily Notes**, and **Obsidian Tasks (` ```tasks `)** — inspired by [Browsidian](https://lamouche.fr/notebook/posts/browsidian-my-web-editor-for-obsidian/) and **Leaf Reader**.

## Features

- **100% Local & Private**
  - **Browser Mode** (works directly on GitHub Pages in Chrome / Edge / Brave via the File System Access API — your files never leave your computer). Remembers your folder handle in IndexedDB for one-click reconnect and automatic restoration across browser tabs.
  - **Server Mode** (`node server.mjs --vault /path/to/your/vault`) for localhost access in any browser (including Safari & Firefox) with fast native filesystem indexing and atomic writes.
  - **Demo Mode** built in so you can explore Clippings, Bases, Tasks, and Daily Notes immediately.
- **Clippings Reader (Leaf Reader style)**
  - Reads `Areas/Tasks/Clippings.base` (or any `Clippings.base`) and `Rated.base` directly: **Unread**, **All** (grouped by `created`), and **Rated** (grouped by `rating 1-7`).
  - Inline removable property tag chips (`×`) with implied `#clippings` hidden on rows and inline body tags kept read-only.
  - Safe surgical **Properties Editor**: toggles `#unread`, sets `rating 1-7`, edits tags and typed frontmatter fields (respecting `.obsidian/types.json`), leaving untouched YAML and the Markdown body verbatim with mtime conflict checks.
  - Circular reading progress rings & remembered scroll positions per note.
- **Obsidian Bases (`.base`) Support**
  - Evaluates top-level and per-view `filters` (`and`, `or`, `not`, `file.hasTag`, `file.inFolder`, `file.hasProperty`, `note["..."]`, date math like `now() - "14d"`, etc.), `formulas` (including `if()`, `asFile()`, `filter()`, `map()`, `relative()`), `groupBy`, `sort`, `order`, `columnSize`, and both `table` and `cards` views.
- **Obsidian Tasks (` ```tasks `) Support**
  - Renders live ` ```tasks ` query blocks right inside any note (including `filter/group/sort by function`, due/scheduled/done date filters, tags, paths, and nested groups).
  - Checking off a task updates its original source file on disk (adding/removing `✅ YYYY-MM-DD`).
- **Daily Notes & Browser-Native Tab Navigation**
  - One-click **Today** button plus a **Past 7 Days & Monthly Calendar** popover (reads `.obsidian/daily-notes.json` and uses your Daily Note template when creating a new day).
  - **Cmd/Ctrl+Click** any note, clipping, Base, wikilink, daily date, or task backlink to open it in a real new browser tab with the document title in the browser tab title.
  - `Cmd/Ctrl+K` Quick Switcher, `Cmd/Ctrl+E` Edit toggle, `Cmd/Ctrl+S` Save, auto-save in edit mode, and Paper / Light / Dark reading themes.

## Home, Messages, and Calendar

In Server Mode on a Mac, Leaf Web also works as a browser home page:

- **Home** shows today's daily note beside a panel with your calendar and all your messages. Show or hide the panel on any note, Base, or clipping with the button at the top right or `Cmd/Ctrl+J`.
- **Messages** is an inbox for every account connected to [Beeper Desktop](https://www.beeper.com). Right-click a chat to mark it unread, pin, mute, archive, set a reminder, or move it to Low priority, and press Escape to close it. A chat opens at its first unread message. Point at Chinese text in a message to see the word's pinyin and meaning, character by character. The **Slack threads** tab keeps every thread, read or unread, with search and channel filters.

Setup:

- **Messages:** keep Beeper Desktop running with its API enabled, then click **Connect** in Leaf Web. The access token and Slack thread index are stored in `~/.beeper-inbox`, outside this repository.
- **Calendar:** sign in with the [`gws`](https://github.com/googleworkspace/cli) command. Leaf Web reads the primary calendar. For more than one Google account, sign in to each with its own `GOOGLE_WORKSPACE_CLI_CONFIG_DIR`, then list those folders in `GWS_CONFIG_DIRS`, separated by colons.
- **Chinese dictionary (optional):** put [CC-CEDICT](https://www.mdbg.net/chinese/dictionary?page=cc-cedict) in `~/.leaf-web/dictionary/cedict.txt`. `ids.txt` from [cjkvi-ids](https://github.com/cjkvi/cjkvi-ids) adds the parts of each character, and `default_readings.tsv` (character, tab, numbered pinyin) sets the usual reading of characters that have several.
- **Notion:** to get Notion notifications as a Slack chat, turn on Slack notifications in Notion under **Settings > Notifications**.

Needs Node 24 or later. Settings: `THREAD_DAYS` (90), `THREAD_WORKSPACE` (show Slack threads from one workspace only, by name), `BEEPER_URL`, `BEEPER_DATA_DIR`, `GWS_COMMAND`, `GWS_CONFIG_DIRS`, `DICTIONARY_DIR`.

## Run Locally

```bash
npm install
npm run build
node server.mjs --vault /path/to/your/obsidian/vault
```

Then open `http://127.0.0.1:5173`.

## Development & Tests

```bash
npm test
npm run dev
```
