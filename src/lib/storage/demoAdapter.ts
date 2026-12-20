import type {
  DailyNotesConfig,
  FileReadResult,
  NoteMetadata,
  PropertyTypesMap,
  VaultAdapter,
  VaultEntry,
  WriteResult,
} from '../../types';
import { buildNoteMetadata } from '../frontmatter';
import { formatLocalDate } from '../tasks';

const DEMO_STORAGE_KEY = 'leaf-web:demo-vault:v2';

interface DemoFile {
  content: string;
  ctime: number;
  mtime: number;
}

const now = Date.now();
const day = 86400 * 1000;
const todayStr = formatLocalDate(new Date(now));
const yesterdayStr = formatLocalDate(new Date(now - day));
const twoDaysAgoStr = formatLocalDate(new Date(now - 2 * day));

const INITIAL_DEMO_FILES: Record<string, DemoFile> = {
  'Home.md': {
    ctime: now - 10 * day,
    mtime: now - 1 * day,
    content: `# Welcome to Leaf Web

[Today](obsidian://daily) · [[Areas/Tasks/tasks|All tasks]] · [[Areas/Tasks/Clippings.base|Clippings]] · [[Rated.base|Rated]]

A local-first web reader & editor for **Obsidian vaults**, **Clippings**, **Bases**, and **Obsidian Tasks** — inspired by [Browsidian](https://lamouche.fr/notebook/posts/browsidian-my-web-editor-for-obsidian/) and **Leaf Reader**.

> [!tip] Your data stays local
> Click **Switch Vault** in the sidebar to open your real Obsidian folder directly in Chrome/Edge/Brave via the File System Access API — zero files ever leave your computer. Cmd/Ctrl+click any link or sidebar item to open it in a new browser tab!

## Quick links
- [[Areas/Tasks/Clippings.base|Clippings Base]] — Unread, All (grouped by date), and Rated
- [[Rated.base|Rated Notes]] — Top-rated clippings & notes (\`rating 1-7 > 3\`)
- [[Projects.base|Projects Base]] — Filtered by filename rules
- [[Areas/Tasks/tasks|Tasks Dashboard]] — Live \`\`\`\`tasks\`\`\`\` queries across your vault
- [[Resources/Clippings/The Craft of Slow Reading|The Craft of Slow Reading]] — Sample unread clipping

## Features to try right now
- [x] Switch between **Clippings**, **Files**, **Bases**, and **Recent** in the left rail
- [x] Click **Today** or the **Calendar** button in the top bar to jump across the last 7 days
- [ ] Check off a live task inside [[Areas/Tasks/tasks|Tasks]] or Today's note #quick ⏳ ${todayStr}
- [ ] Click **Properties** on any clipping to edit \`rating 1-7\`, tags, or custom frontmatter safely 📅 ${todayStr}
`,
  },
  [`Areas/Journal/${todayStr}.md`]: {
    ctime: now,
    mtime: now,
    content: `---
type: daily
---
# ${todayStr}

## Committed
\`\`\`tasks
not done
scheduled before tomorrow
sort by scheduled
\`\`\`

## Quick items
\`\`\`tasks
not done
tags include #quick
hide tags
\`\`\`

## Notes
- [ ] Review unread clippings in [[Areas/Tasks/Clippings.base|Clippings]] ⏳ ${todayStr}
- [ ] Finish reading [[The Craft of Slow Reading]] #quick
`,
  },
  [`Areas/Journal/${yesterdayStr}.md`]: {
    ctime: now - day,
    mtime: now - day,
    content: `---
type: daily
---
# ${yesterdayStr}

## Highlights
- Read [[Designing Calm Interfaces]] and rated it 7/7.
- [x] Set up local-first reading workflow ✅ ${yesterdayStr}
`,
  },
  [`Areas/Journal/${twoDaysAgoStr}.md`]: {
    ctime: now - 2 * day,
    mtime: now - 2 * day,
    content: `---
type: daily
---
# ${twoDaysAgoStr}

## Notes
- Explored [[Local-First Software Principles]] and [[Project Reading Stack]].
`,
  },
  'Areas/Tasks/tasks.md': {
    ctime: now - 7 * day,
    mtime: now - 1 * day,
    content: `# Tasks

> Live queries over every \`- [ ]\` in the vault. Check off any task here to update its source file directly.

## Due today / overdue
\`\`\`tasks
not done
status.type is not CANCELLED
due before tomorrow
sort by due, priority
\`\`\`

## Scheduled
\`\`\`tasks
not done
status.type is not CANCELLED
scheduled before tomorrow
sort by scheduled
\`\`\`

## Quick items
\`\`\`tasks
not done
tags include #quick
hide tags
\`\`\`

## Recently completed
\`\`\`tasks
done
done after 14 days ago
sort by done reverse
\`\`\`
`,
  },
  'Areas/Tasks/Clippings.base': {
    ctime: now - 10 * day,
    mtime: now - 2 * day,
    content: `views:
  - type: table
    name: Unread
    filters:
      and:
        - file.hasTag("unread")
    order:
      - file.name
      - tags
      - file.ctime
    sort:
      - property: file.ctime
        direction: DESC
      - property: file.name
        direction: ASC
  - type: table
    name: All
    filters:
      and:
        - file.tags.contains("clippings")
    groupBy:
      property: created
      direction: DESC
`,
  },
  'Rated.base': {
    ctime: now - 10 * day,
    mtime: now - 2 * day,
    content: `views:
  - type: table
    name: Table
    filters:
      and:
        - file.hasProperty("rating 1-7")
        - note["rating 1-7"] > 3
    sort:
      - property: file.mtime
        direction: DESC
`,
  },
  'Projects.base': {
    ctime: now - 9 * day,
    mtime: now - 3 * day,
    content: `views:
  - type: table
    name: Active Projects
    filters:
      and:
        - file.name.startsWith("Project ")
        - '!file.name.contains(" -")'
    order:
      - file.name
      - status
      - updated
    sort:
      - property: file.mtime
        direction: DESC
`,
  },
  'Projects/Project Reading Stack.md': {
    ctime: now - 8 * day,
    mtime: now - 1 * day,
    content: `---
status: active
updated: 2026-12-18
tags:
  - project
---
# Project Reading Stack

Unifying reading across e-ink (Leaf Reader) and desktop browser (Leaf Web) using plain Markdown and Obsidian Bases as the shared source of truth.

## Principles
1. **Plain files first**: Frontmatter YAML stays clean and human-readable.
2. **Bases as views**: Unread, All, and Rated come directly from \`.base\` files.
3. **Surgical property edits**: Changing a tag or \`rating 1-7\` never rewrites untouched YAML or article prose.
`,
  },
  'Resources/Clippings/The Craft of Slow Reading.md': {
    ctime: now - 1 * day,
    mtime: now - 1 * day,
    content: `---
title: The Craft of Slow Reading
source: https://example.org/craft-of-slow-reading
author:
  - "[[Elena Vance]]"
published: 2026-12-10
created: 2026-12-19
description: Why reading fewer essays more attentively compounds understanding faster than skimming feeds.
tags:
  - clippings
  - unread
  - reading
rating 1-7:
---
## Why speed is the wrong metric

Most reading apps optimize for throughput: inbox zero, streaks, and rapid-fire summaries. Yet the essays that actually reshape how we think rarely yield their best ideas on a first skim.

> [!quote] Attention is a filter
> What you linger on becomes the scaffolding of your next ten years of thought.

### Practical habits for deeper reading

- Read in a calm typographic layout free of sidebars and notification badges.
- Tag passages worth revisiting, and give finished essays a quick \`1–7\` rating so the gems resurface later in [[Rated.base|Rated]].
- Let unread clippings sit peacefully until curiosity pulls you toward them.

When you finish this note, click the \`×\` next to \`#unread\` or open **Properties** to rate it!
`,
  },
  'Resources/Clippings/Local-First Software Principles.md': {
    ctime: now - 3 * day,
    mtime: now - 3 * day,
    content: `---
title: Local-First Software Principles
source: https://example.org/local-first-notes
author:
  - "[[Martin Kleppmann]]"
published: 2026-11-28
created: 2026-12-17
description: Seven ideals for software that lets you own your files forever while still enjoying modern web interfaces.
tags:
  - clippings
  - unread
  - software
rating 1-7: 6
---
## Own your files, keep the browser

Local-first tools keep plain files on your own disk while giving you fast, focused interfaces on any device.

| Property | Cloud SaaS | Local-First Markdown |
| --- | --- | --- |
| Offline access | Limited | Full |
| Long-term longevity | Depends on vendor | Plain text forever |
| Cross-tool workflows | Locked in | Works with Obsidian, Leaf Reader, Git, AI agents |

See also [[The Craft of Slow Reading]] and [[Projects/Project Reading Stack|Project Reading Stack]].
`,
  },
  'Resources/Clippings/Designing Calm Interfaces.md': {
    ctime: now - 6 * day,
    mtime: now - 4 * day,
    content: `---
title: Designing Calm Interfaces
source: https://example.org/calm-interfaces
author:
  - "[[Kenji Sato]]"
published: 2026-10-15
created: 2026-12-14
description: Borrowing typographic restraint from print books and e-ink readers for the modern web.
tags:
  - clippings
  - design
rating 1-7: 7
---
#comments Great reference for Paper theme spacing and quiet metadata rows.

## Typography carries the room

A reading interface succeeds when the chrome recedes. Generous margins, a 60–72 character measure, and warm paper contrast turn a browser tab into a quiet desk.

1. Keep metadata scannable on a single muted line.
2. Hide implied tags (like \`#clippings\`) inside clipping lists so meaningful tags stand out.
3. Make every write reversible and surgical.
`,
  },
  'Resources/Clippings/Notes on Attention & Stillness.md': {
    ctime: now - 9 * day,
    mtime: now - 5 * day,
    content: `---
title: Notes on Attention & Stillness
source: https://example.org/attention-stillness
author:
  - "[[Sora Lin]]"
published: 2026-09-20
created: 2026-12-11
description: Short reflections on noticing when curiosity turns into compulsion.
tags:
  - clippings
  - mindfulness
rating 1-7: 5
---
## Noticing the pull

Before opening another tab, pause for one breath and notice what you are actually looking for. Often the quietest question is the most useful one.
`,
  },
};

function splitPath(filePath: string) {
  const clean = filePath.replace(/^\/+|\/+$/g, '');
  const idx = clean.lastIndexOf('/');
  const folder = idx >= 0 ? clean.slice(0, idx) : '';
  const name = idx >= 0 ? clean.slice(idx + 1) : clean;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const basename = dot > 0 ? name.slice(0, dot) : name;
  return { folder, name, basename, ext };
}

export class DemoAdapter implements VaultAdapter {
  readonly mode = 'demo' as const;
  readonly vaultName = 'Demo Vault';
  readonly vaultId = 'demo:default';
  readonly canWrite = true;

  private files: Record<string, DemoFile>;

  constructor() {
    this.files = this.load();
  }

  private load(): Record<string, DemoFile> {
    try {
      const raw = localStorage.getItem(DEMO_STORAGE_KEY);
      if (raw) return JSON.parse(raw) as Record<string, DemoFile>;
    } catch {
      // ignore
    }
    return structuredClone(INITIAL_DEMO_FILES);
  }

  private persist(): void {
    try {
      localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(this.files));
    } catch {
      // ignore
    }
  }

  async listEntries(): Promise<VaultEntry[]> {
    const entries: VaultEntry[] = [];
    const seenDirs = new Set<string>();

    const addDir = (dirPath: string) => {
      if (!dirPath || seenDirs.has(dirPath)) return;
      const parts = dirPath.split('/');
      let built = '';
      for (const p of parts) {
        const parent = built;
        built = built ? `${built}/${p}` : p;
        if (!seenDirs.has(built)) {
          seenDirs.add(built);
          entries.push({
            path: built,
            name: p,
            basename: p,
            folder: parent,
            ext: '',
            isDir: true,
            ctime: 0,
            mtime: 0,
            size: 0,
          });
        }
      }
    };

    for (const [path, file] of Object.entries(this.files)) {
      const { folder, name, basename, ext } = splitPath(path);
      if (folder) addDir(folder);
      entries.push({
        path,
        name,
        basename,
        folder,
        ext,
        isDir: false,
        ctime: file.ctime,
        mtime: file.mtime,
        size: file.content.length,
      });
    }
    return entries;
  }

  async readFile(path: string): Promise<FileReadResult> {
    const file = this.files[path];
    if (!file) throw new Error(`File not found: ${path}`);
    return {
      path,
      content: file.content,
      ctime: file.ctime,
      mtime: file.mtime,
      size: file.content.length,
    };
  }

  async writeFile(path: string, content: string): Promise<WriteResult> {
    const existing = this.files[path];
    const mtime = Date.now();
    this.files[path] = {
      content,
      ctime: existing?.ctime ?? mtime,
      mtime,
    };
    this.persist();
    return { mtime, size: content.length };
  }

  async createFile(path: string, content = ''): Promise<WriteResult> {
    return this.writeFile(path, content);
  }

  async createFolder(path: string): Promise<void> {
    const clean = path.replace(/^\/+|\/+$/g, '');
    if (!clean) return;
    // Keep a placeholder note if needed or rely on next file creation
    const placeholder = `${clean}/Untitled.md`;
    if (!this.files[placeholder]) {
      await this.createFile(placeholder, `# ${clean.split('/').pop()}\n`);
    }
  }

  async moveFile(fromPath: string, toPath: string): Promise<void> {
    const file = this.files[fromPath];
    if (!file) return;
    this.files[toPath] = { ...file, mtime: Date.now() };
    delete this.files[fromPath];
    this.persist();
  }

  async deleteFile(path: string): Promise<void> {
    delete this.files[path];
    this.persist();
  }

  async getAssetUrl(): Promise<string | null> {
    return null;
  }

  async readPropertyTypes(): Promise<PropertyTypesMap> {
    return {
      tags: 'tags',
      'rating 1-7': 'number',
      created: 'date',
      published: 'date',
    };
  }

  async readDailyNotesConfig(): Promise<DailyNotesConfig> {
    return {
      folder: 'Areas/Journal',
      template: '',
      format: 'YYYY-MM-DD',
    };
  }

  async indexNotes(
    entries: VaultEntry[],
    options?: {
      folderPrefix?: string;
      onProgress?: (indexed: number, total: number, partial: NoteMetadata[]) => void;
    },
  ): Promise<NoteMetadata[]> {
    const prefix = options?.folderPrefix?.replace(/^\/+|\/+$/g, '') ?? '';
    const targets = entries.filter((e) => {
      if (e.isDir || e.ext !== 'md') return false;
      if (!prefix) return true;
      return e.folder === prefix || e.folder.startsWith(`${prefix}/`);
    });
    const notes = targets.map((e) =>
      buildNoteMetadata(e, this.files[e.path]?.content ?? ''),
    );
    options?.onProgress?.(notes.length, notes.length, notes);
    return notes;
  }
}
