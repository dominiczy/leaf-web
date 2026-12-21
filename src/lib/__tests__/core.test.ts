import { describe, expect, it } from 'vitest';
import {
  buildNoteMetadata,
  parseMarkdownNote,
  patchFrontmatter,
} from '../frontmatter';
import {
  buildClippingsBaseDefinition,
  evaluateBaseView,
  parseBaseFile,
} from '../bases';
import {
  addTagToTaskDescription,
  cancelTaskAtLine,
  editTaskAtLine,
  executeTasksQuery,
  extractTagsFromTaskDescription,
  extractTasksFromMarkdown,
  removeTagFromTaskDescription,
  setScheduledDateInDescription,
  toggleTaskAtLine,
} from '../tasks';
import { appendLineToSection, renderObsidianMarkdown } from '../markdown';
import {
  applySuggestionToText,
  detectSuggestTrigger,
  rankNoteSuggestions,
  rankTagSuggestions,
} from '../editorSuggest';
import type { NoteMetadata, VaultEntry } from '../../types';

function makeNote(path: string, content: string, opts?: Partial<VaultEntry>): NoteMetadata {
  const parts = path.split('/');
  const name = parts[parts.length - 1];
  const folder = parts.slice(0, -1).join('/');
  const dot = name.lastIndexOf('.');
  const entry: VaultEntry = {
    path,
    name,
    basename: dot > 0 ? name.slice(0, dot) : name,
    folder,
    ext: dot > 0 ? name.slice(dot + 1) : '',
    isDir: false,
    ctime: opts?.ctime ?? Date.parse('2026-12-10T00:00:00Z'),
    mtime: opts?.mtime ?? Date.parse('2026-12-15T00:00:00Z'),
    size: content.length,
    ...opts,
  };
  return buildNoteMetadata(entry, content);
}

describe('frontmatter parsing & surgical patching', () => {
  it('extracts YAML + inline tags while ignoring code blocks, URLs, and %%comments%%', () => {
    const md = `---
title: Deep Note
tags:
  - clippings
  - unread
rating 1-7: 6
---
#comments Great essay about [[Mindfulness]]!

\`\`\`js
const fake = "#not-a-tag";
\`\`\`

Inline \`#also-not-a-tag\` and https://example.com/#fragment

%% #commented-out %%
`;
    const parsed = parseMarkdownNote(md);
    expect(parsed.propertyTags).toEqual(['clippings', 'unread']);
    expect(parsed.inlineTags).toEqual(['comments']);
    expect(parsed.tags).toEqual(['clippings', 'unread', 'comments']);
    expect(parsed.links).toContain('Mindfulness');
  });

  it('patches only changed YAML keys while preserving untouched keys and body byte-for-byte', () => {
    const body = `\n# Heading\n\nBody text with [[Links]] & special chars: — “quotes”\n`;
    const original = `---
title: "Keep My Exact Quoting"
author:
  - "[[Someone]]"
tags:
  - clippings
  - unread
"rating 1-7":
---${body}`;

    const patched = patchFrontmatter(original, {
      tags: ['clippings'],
      'rating 1-7': 6,
    });

    // Untouched title line and body stay verbatim
    expect(patched).toContain('title: "Keep My Exact Quoting"');
    expect(patched).toContain('  - "[[Someone]]"');
    expect(patched.endsWith(body)).toBe(true);

    const reparsed = parseMarkdownNote(patched);
    expect(reparsed.propertyTags).toEqual(['clippings']);
    expect(reparsed.properties['rating 1-7']).toBe(6);
  });

  it('adds frontmatter cleanly to a note that has none', () => {
    const original = `# Plain Note\n\nHello world.\n`;
    const patched = patchFrontmatter(original, { 'rating 1-7': 5, tags: ['favorite'] });
    expect(patched.startsWith('---\n')).toBe(true);
    expect(patched.endsWith(original)).toBe(true);
    const reparsed = parseMarkdownNote(patched);
    expect(reparsed.properties['rating 1-7']).toBe(5);
    expect(reparsed.propertyTags).toEqual(['favorite']);
  });
});

describe('Obsidian Bases engine', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const day = 86400 * 1000;

  const notes: NoteMetadata[] = [
    makeNote(
      'Resources/Clippings/Alpha.md',
      `---
title: Alpha Essay
created: 2026-12-19
tags: [clippings, unread]
rating 1-7: 7
---
Body`,
      { ctime: now - day, mtime: now - day },
    ),
    makeNote(
      'Resources/Clippings/Beta.md',
      `---
title: Beta Essay
created: 2026-12-18
tags: [clippings]
rating 1-7: 5
---
Body`,
      { ctime: now - 2 * day, mtime: now - 2 * day },
    ),
    makeNote(
      'Resources/Clippings/Low.md',
      `---
title: Low Rated
created: 2026-12-17
tags: [clippings]
rating 1-7: 2
---
Body`,
      { ctime: now - 3 * day, mtime: now - 3 * day },
    ),
    makeNote(
      'Projects/Project Alpha.md',
      `---
status: active
---
Links to [[Person One]]`,
      { mtime: now - 2 * day },
    ),
    makeNote(
      'Projects/Project Alpha - Notes.md',
      `---
status: draft
---
Subnote`,
      { mtime: now - 2 * day },
    ),
    makeNote(
      'Projects/Project Alpha/Person One.md',
      `---
tags: [agenda]
---
- [ ] Follow up #agenda`,
      { mtime: now - day },
    ),
    makeNote(
      'Events/Retreat.md',
      `---
status: maybe
date: 2027-01-15
decide_by: 2026-12-28
---
Event`,
      { mtime: now - day },
    ),
    makeNote(
      'Areas/Journal/2026-12-19.md',
      `---
type: daily
micropractice: breathe
---
Meeting with [[Person One]] #quick`,
      { mtime: now - day },
    ),
  ];

  it('evaluates Clippings.base + Rated.base (Unread, All grouped by created, Rated grouped by rating 1-7)', () => {
    const def = buildClippingsBaseDefinition();
    expect(def.views.map((v) => v.name)).toEqual(['Unread', 'All', 'Rated']);

    const clipNotes = notes.filter((n) => n.folder === 'Resources/Clippings');
    const unread = evaluateBaseView(def, 0, clipNotes, undefined, now);
    expect(unread.error).toBeUndefined();
    expect(unread.rows.map((r) => r.note.basename)).toEqual(['Alpha']);

    const all = evaluateBaseView(def, 1, clipNotes, undefined, now);
    expect(all.rows.map((r) => r.note.basename)).toEqual(['Alpha', 'Beta', 'Low']);
    expect(all.rows[0].groupLabel).toBe('2026-12-19');

    const rated = evaluateBaseView(def, 2, clipNotes, undefined, now);
    expect(rated.rows.map((r) => r.note.basename)).toEqual(['Alpha', 'Beta']);
    expect(rated.rows[0].groupLabel).toBe('Rating 7/7');
    expect(rated.rows[1].groupLabel).toBe('Rating 5/7');
  });

  it('evaluates Projects.base negation and Events.base top-level + view filters', () => {
    const projectsBase = parseBaseFile(`views:
  - type: table
    name: Table
    filters:
      and:
        - file.name.startsWith("Project ")
        - '!file.name.contains(" -")'
`);
    const res = evaluateBaseView(projectsBase, 0, notes, undefined, now);
    expect(res.rows.map((r) => r.note.basename)).toEqual(['Project Alpha']);

    const eventsBase = parseBaseFile(`filters:
  and:
    - file.folder == "Events"
views:
  - type: table
    name: Upcoming maybes
    filters:
      and:
        - status == "maybe"
`);
    const ev = evaluateBaseView(eventsBase, 0, notes, undefined, now);
    expect(ev.rows.map((r) => r.note.basename)).toEqual(['Retreat']);
  });

  it('evaluates formulas, date math (now() - "14d"), asFile(), and cards view', () => {
    const base = parseBaseFile(`filters:
  and:
    - file.ext == "md"
    - file.mtime > now() - "14d"
formulas:
  needs_you: if(file.hasTag("agenda", "loop"), "agenda/loop", if(file.hasTag("quick"), "quick", ""))
  people: file.links.filter(value.asFile() && value.asFile().inFolder("Projects/Project Alpha")).map(value.asFile().basename).unique().slice(0, 6).join(", ")
  edited: file.mtime.relative()
views:
  - type: cards
    name: Needs you
    filters:
      and:
        - file.hasTag("agenda", "quick")
    order:
      - file.name
      - formula.needs_you
      - formula.people
      - formula.edited
`);
    const res = evaluateBaseView(base, 0, notes, undefined, now);
    expect(res.error).toBeUndefined();
    expect(res.view.type).toBe('cards');
    const dailyRow = res.rows.find((r) => r.note.basename === '2026-12-19');
    expect(dailyRow).toBeDefined();
    expect(dailyRow?.formulas.needs_you).toBe('quick');
    expect(dailyRow?.formulas.people).toBe('Person One');
    expect(dailyRow?.formulas.edited).toBe('1d ago');
  });

  it('surfaces an explicit error for unsupported Base filter expressions instead of ignoring them', () => {
    const badBase = parseBaseFile(`views:
  - type: table
    name: Broken
    filters:
      and:
        - file.unknownMagicMethod("x")
`);
    const res = evaluateBaseView(badBase, 0, notes, undefined, now);
    expect(res.error).toContain('Unsupported file method');
  });
});

describe('Obsidian Tasks plugin query engine & markdown slots', () => {
  const sampleDaily = `---
type: daily
---
## Meetings
- [ ] Parent item with [[Alex]] 📅 2026-12-20
\t- [ ] Subtask follow-up #quick ⏳ 2026-12-20
> - [ ] Quoted callout task #quick
- [x] Done task #quick ✅ 2026-12-19
- [-] Cancelled task #quick 📅 2026-12-18

\`\`\`tasks
not done
scheduled before tomorrow
sort by scheduled
\`\`\`
`;

  it('extracts tasks including blockquoted tasks with parent linkage, dates, status, and tags', () => {
    const tasks = extractTasksFromMarkdown('Areas/Journal/2026-12-20.md', sampleDaily);
    expect(tasks).toHaveLength(5);
    expect(tasks[0].due).toBe('2026-12-20');
    expect(tasks[1].parentLine).toBe(tasks[0].lineNumber);
    expect(tasks[1].scheduled).toBe('2026-12-20');
    expect(tasks[2].description).toContain('Quoted callout task');
    expect(tasks[3].statusType).toBe('DONE');
    expect(tasks[4].statusType).toBe('CANCELLED');
    expect(tasks[4].isDone).toBe(true);
  });

  it('matches Obsidian Tasks not done (excludes DONE and CANCELLED) and custom function filters', () => {
    const tasks = extractTasksFromMarkdown('Areas/Journal/2026-12-20.md', sampleDaily);
    const now = new Date(2026, 11, 20, 12, 0, 0);

    const quick = executeTasksQuery('not done\ntags include #quick\nno scheduled date', tasks, now);
    expect(quick.error).toBeUndefined();
    expect(quick.tasks.map((t) => t.description)).toEqual(['Quoted callout task #quick']);

    const res = executeTasksQuery(
      `not done
status.type is not CANCELLED
filter by function let t = task; while (t) { if (/\\[\\[Alex(?:\\||\\]\\])/.test(t.description)) return true; t = t.parent; } return false
group by function return task.parent ? 'Subtask' : 'Top'
sort by function task.parent ? 1 : 0`,
      tasks,
      now,
    );

    expect(res.error).toBeUndefined();
    expect(res.tasks).toHaveLength(2);
    expect(res.groups.map((g) => g.name)).toEqual(['Subtask', 'Top']);
  });

  it('toggles, edits inline, schedules, and cancels a task line cleanly', () => {
    const tasks = extractTasksFromMarkdown('Areas/Journal/2026-12-20.md', sampleDaily);
    const toggled = toggleTaskAtLine(sampleDaily, tasks[0].lineNumber, '2026-12-20');
    expect(toggled).toContain('- [x] Parent item with [[Alex]] 📅 2026-12-20 ✅ 2026-12-20');
    const untoggled = toggleTaskAtLine(toggled, tasks[0].lineNumber, '2026-12-20');
    expect(untoggled).toContain('- [ ] Parent item with [[Alex]] 📅 2026-12-20');
    expect(untoggled).not.toContain('✅ 2026-12-20');

    // Inline edit + schedule date helper
    const scheduledDesc = setScheduledDateInDescription(tasks[2].description, '2026-12-21');
    const edited = editTaskAtLine(sampleDaily, tasks[2].lineNumber, scheduledDesc);
    expect(edited).toContain('> - [ ] Quoted callout task #quick ⏳ 2026-12-21');

    // Cancel task preserves prefix and adds ❌ date
    const cancelled = cancelTaskAtLine(sampleDaily, tasks[2].lineNumber, '2026-12-21');
    expect(cancelled).toContain('> - [-] Quoted callout task #quick ❌ 2026-12-21');

    // Add & remove tags cleanly on task description
    const withTag = addTagToTaskDescription('Follow up #quick', 'agenda');
    expect(withTag).toBe('Follow up #quick #agenda');
    expect(extractTagsFromTaskDescription(withTag)).toEqual(['quick', 'agenda']);
    expect(removeTagFromTaskDescription(withTag, 'quick')).toBe('Follow up #agenda');
  });

  it('renders ```tasks slots and real hrefs for wikilinks and obsidian://daily', () => {
    const rendered = renderObsidianMarkdown(
      `[Today](obsidian://daily) and [[Home|Start]]\n\n\`\`\`tasks\nnot done\n\`\`\``,
    );
    expect(rendered.taskBlocks).toHaveLength(1);
    expect(rendered.html).toContain('data-tasks-block="0"');
    expect(rendered.html).toContain('href="?daily=today"');
    expect(rendered.html).toContain('data-wikilink="Home"');
  });
});

describe('editor [[ wikilink and # tag autocomplete', () => {
  const sampleEntries: VaultEntry[] = [
    { path: 'Projects/Alpha Launch.md', name: 'Alpha Launch.md', basename: 'Alpha Launch', folder: 'Projects', ext: 'md', isDir: false, ctime: 0, mtime: 200, size: 100 },
    { path: 'Areas/Notes/Meeting.md', name: 'Meeting.md', basename: 'Meeting', folder: 'Areas/Notes', ext: 'md', isDir: false, ctime: 0, mtime: 100, size: 100 },
    { path: 'Archive/Meeting.md', name: 'Meeting.md', basename: 'Meeting', folder: 'Archive', ext: 'md', isDir: false, ctime: 0, mtime: 50, size: 100 },
    { path: 'Resources/Clippings/Focus.md', name: 'Focus.md', basename: 'Focus', folder: 'Resources/Clippings', ext: 'md', isDir: false, ctime: 0, mtime: 300, size: 100 },
  ];

  it('detects [[ wikilink and # tag triggers while ignoring headings and inline code', () => {
    const wiki = detectSuggestTrigger('Check [[alp', 11);
    expect(wiki).toMatchObject({ kind: 'wikilink', query: 'alp', start: 6, end: 11, hasClosingBrackets: false });

    const wikiClosed = detectSuggestTrigger('Check [[alp]]', 11);
    expect(wikiClosed?.hasClosingBrackets).toBe(true);

    expect(detectSuggestTrigger('#', 1)).toBeNull();
    expect(detectSuggestTrigger('`[[code`', 7)).toBeNull();

    const tag = detectSuggestTrigger('Follow up #ag', 13);
    expect(tag).toMatchObject({ kind: 'tag', query: 'ag', start: 10, end: 13 });
  });

  it('ranks notes with shortest unique target and disambiguates duplicate basenames', () => {
    const alpha = rankNoteSuggestions('alp', sampleEntries);
    expect(alpha[0].insertText).toBe('Alpha Launch');

    const dups = rankNoteSuggestions('Meeting', sampleEntries);
    expect(dups[0].insertText).toBe('Areas/Notes/Meeting');
    expect(dups[1].insertText).toBe('Archive/Meeting');

    const trigger = detectSuggestTrigger('See [[alp]] later', 9)!;
    const applied = applySuggestionToText('See [[alp]] later', trigger, alpha[0]);
    expect(applied.nextText).toBe('See [[Alpha Launch]] later');
  });

  it('ranks tags by relevance and inserts #tag cleanly with trailing space', () => {
    const ranked = rankTagSuggestions('ag', ['quick', 'agenda', 'reading/articles']);
    expect(ranked[0].insertText).toBe('agenda');

    const trigger = detectSuggestTrigger('Call team #ag', 13)!;
    const applied = applySuggestionToText('Call team #ag', trigger, ranked[0]);
    expect(applied.nextText).toBe('Call team #agenda ');
  });

  it('appends quick captures cleanly under ## Open loops without disturbing following sections', () => {
    const doc = [
      '## Quick items',
      '```tasks',
      'not done',
      '```',
      '',
      '## Open loops',
      '',
      '## Voice notes',
      '',
    ].join('\n');

    const after1 = appendLineToSection(doc, 'Open loops', '- [ ] Check metrics #quick');
    expect(after1).toBe(
      [
        '## Quick items',
        '```tasks',
        'not done',
        '```',
        '',
        '## Open loops',
        '- [ ] Check metrics #quick',
        '',
        '## Voice notes',
        '',
      ].join('\n'),
    );

    const after2 = appendLineToSection(after1, 'Open loops', '- [ ] Email [[Alice]]');
    expect(after2).toContain('- [ ] Check metrics #quick\n- [ ] Email [[Alice]]\n\n## Voice notes');

    // Falls back to creating ## Open loops when missing
    const noSection = appendLineToSection('# Today\n\nHello', 'Open loops', '- [ ] New item');
    expect(noSection).toBe('# Today\n\nHello\n\n## Open loops\n- [ ] New item\n');
  });
});
