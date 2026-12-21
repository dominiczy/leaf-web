import type { VaultEntry } from '../types';

export type SuggestKind = 'wikilink' | 'tag';

export interface SuggestTrigger {
  kind: SuggestKind;
  query: string;
  /** 0-based start offset of the trigger (`[[` or `#`) within the given string. */
  start: number;
  /** 0-based cursor offset within the given string. */
  end: number;
  /** True when `]]` already sits right after the cursor (avoid duplicating `]]]]`). */
  hasClosingBrackets: boolean;
}

export interface SuggestItem {
  id: string;
  kind: SuggestKind;
  label: string;
  detail?: string;
  insertText: string;
  isCreate?: boolean;
}

/**
 * Detect whether the cursor at `cursorOffset` in `text` is inside an active
 * `[[note` wikilink query or `#tag` query on the current line.
 */
export function detectSuggestTrigger(text: string, cursorOffset: number): SuggestTrigger | null {
  if (cursorOffset < 0 || cursorOffset > text.length) return null;

  // Only inspect the current line up to the cursor
  const lineStart = text.lastIndexOf('\n', cursorOffset - 1) + 1;
  const before = text.slice(lineStart, cursorOffset);

  // Skip if cursor is inside an inline backtick code span on this line
  const backtickCount = (before.match(/`/g) ?? []).length;
  if (backtickCount % 2 === 1) return null;

  // 1. Wikilink trigger: `[[query` (not closed by `]]`, not yet in `#heading` or `|alias`)
  const wikiMatch = /\[\[([^\]|\n#]*)$/.exec(before);
  if (wikiMatch) {
    const start = lineStart + wikiMatch.index;
    const hasClosingBrackets = text.slice(cursorOffset, cursorOffset + 2) === ']]';
    return {
      kind: 'wikilink',
      query: wikiMatch[1],
      start,
      end: cursorOffset,
      hasClosingBrackets,
    };
  }

  // 2. Tag trigger: `#query` preceded by whitespace, `(`, or start-of-line
  //    At column 0, require at least 1 typed char after `#` so `# Heading` doesn't flicker a popup.
  const tagMatch = /(^|[\s(])#([\p{L}\p{N}_/-]*)$/u.exec(before);
  if (tagMatch) {
    const hashCol = tagMatch.index + tagMatch[1].length;
    const query = tagMatch[2];
    if (hashCol === 0 && query.length === 0) return null;
    // Ignore pure numeric or hex-color strings
    if (query.length > 0 && /^[0-9/_-]+$/.test(query)) return null;
    return {
      kind: 'tag',
      query,
      start: lineStart + hashCol,
      end: cursorOffset,
      hasClosingBrackets: false,
    };
  }

  return null;
}

function fuzzyScore(query: string, candidate: string): number {
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  if (!q) return 10;
  if (c === q) return 1000;
  if (c.startsWith(q)) return 800 - (c.length - q.length) * 0.2;
  const wordIdx = c.search(new RegExp(`(?:^|[\\s/\\-_])${escapeRe(q)}`));
  if (wordIdx >= 0) return 650 - wordIdx;
  const subIdx = c.indexOf(q);
  if (subIdx >= 0) return 500 - subIdx;

  // Ordered subsequence fuzzy match
  let qi = 0;
  let gapPenalty = 0;
  let lastMatch = -1;
  for (let ci = 0; ci < c.length && qi < q.length; ci++) {
    if (c[ci] === q[qi]) {
      if (lastMatch >= 0) gapPenalty += ci - lastMatch - 1;
      lastMatch = ci;
      qi++;
    }
  }
  if (qi < q.length) return -1;
  return Math.max(1, 250 - gapPenalty * 2 - c.length * 0.2);
}

function escapeRe(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Rank vault notes (and `.base` files) for `[[` wikilink autocomplete.
 * Uses shortest unambiguous Obsidian target (basename if unique, else path without `.md`).
 */
export function rankNoteSuggestions(
  query: string,
  entries: VaultEntry[],
  limit = 12,
): SuggestItem[] {
  const files = entries.filter(
    (e) => !e.isDir && (e.ext === 'md' || e.ext === 'base'),
  );

  // Count basename collisions so we only include folder path when needed
  const basenameCounts = new Map<string, number>();
  for (const f of files) {
    const key = f.basename.toLowerCase();
    basenameCounts.set(key, (basenameCounts.get(key) ?? 0) + 1);
  }

  const trimmed = query.trim();
  const scored: { entry: VaultEntry; score: number }[] = [];

  for (const entry of files) {
    if (!trimmed) {
      scored.push({ entry, score: entry.mtime || 1 });
      continue;
    }
    const baseScore = fuzzyScore(trimmed, entry.basename);
    const pathNoExt = entry.path.replace(/\.md$/i, '');
    const pathScore = fuzzyScore(trimmed, pathNoExt) * 0.72;
    const best = Math.max(baseScore, pathScore);
    if (best > 0) {
      scored.push({ entry, score: best });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.entry.mtime || 0) - (a.entry.mtime || 0) || a.entry.basename.length - b.entry.basename.length;
  });

  const results: SuggestItem[] = scored.slice(0, limit).map(({ entry }) => {
    const unique = (basenameCounts.get(entry.basename.toLowerCase()) ?? 0) <= 1;
    const pathNoExt = entry.path.replace(/\.md$/i, '');
    const insertText = entry.ext === 'base' ? entry.path : unique ? entry.basename : pathNoExt;
    return {
      id: `note:${entry.path}`,
      kind: 'wikilink',
      label: entry.basename,
      detail: entry.folder || undefined,
      insertText,
    };
  });

  // If typed query doesn't match an exact existing note, offer quick creation link at bottom
  if (
    trimmed &&
    !results.some((r) => r.label.toLowerCase() === trimmed.toLowerCase())
  ) {
    results.push({
      id: `create-note:${trimmed}`,
      kind: 'wikilink',
      label: trimmed,
      detail: 'Link new note',
      insertText: trimmed,
      isCreate: true,
    });
  }

  return results;
}

/**
 * Rank vault tags for `#` tag autocomplete.
 */
export function rankTagSuggestions(
  query: string,
  tags: string[],
  limit = 12,
): SuggestItem[] {
  const trimmed = query.replace(/^#/, '').trim();
  const seen = new Set<string>();
  const uniqueTags: string[] = [];
  for (const raw of tags) {
    const clean = raw.replace(/^#/, '').trim();
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    uniqueTags.push(clean);
  }

  const scored: { tag: string; score: number; idx: number }[] = [];
  for (let i = 0; i < uniqueTags.length; i++) {
    const tag = uniqueTags[i];
    if (!trimmed) {
      // Preserve incoming frequency ranking
      scored.push({ tag, score: 1000 - i, idx: i });
      continue;
    }
    const s = fuzzyScore(trimmed, tag);
    if (s > 0) {
      // Slight tie-breaker favoring more frequent tags
      scored.push({ tag, score: s + Math.max(0, 20 - i * 0.1), idx: i });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const results: SuggestItem[] = scored.slice(0, limit).map(({ tag }) => ({
    id: `tag:${tag}`,
    kind: 'tag',
    label: `#${tag}`,
    insertText: tag,
  }));

  if (
    trimmed &&
    !results.some((r) => r.insertText.toLowerCase() === trimmed.toLowerCase())
  ) {
    results.push({
      id: `create-tag:${trimmed}`,
      kind: 'tag',
      label: `#${trimmed}`,
      detail: 'New tag',
      insertText: trimmed,
      isCreate: true,
    });
  }

  return results;
}

/**
 * Apply a chosen wikilink or tag suggestion into `text` and return updated text + next caret offset.
 */
export function applySuggestionToText(
  text: string,
  trigger: SuggestTrigger,
  item: SuggestItem,
): { nextText: string; nextCursor: number; replaceFrom: number; replaceTo: number; insert: string } {
  if (trigger.kind === 'wikilink') {
    const replaceFrom = trigger.start;
    const replaceTo = trigger.hasClosingBrackets ? trigger.end + 2 : trigger.end;
    const insert = `[[${item.insertText}]]`;
    const nextText = text.slice(0, replaceFrom) + insert + text.slice(replaceTo);
    return {
      nextText,
      nextCursor: replaceFrom + insert.length,
      replaceFrom,
      replaceTo,
      insert,
    };
  }

  const replaceFrom = trigger.start;
  const replaceTo = trigger.end;
  const nextChar = text[replaceTo] ?? '';
  const needsSpace = nextChar !== ' ' && nextChar !== '\t' && nextChar !== '\n';
  const insert = `#${item.insertText}${needsSpace ? ' ' : ''}`;
  const nextText = text.slice(0, replaceFrom) + insert + text.slice(replaceTo);
  return {
    nextText,
    nextCursor: replaceFrom + insert.length,
    replaceFrom,
    replaceTo,
    insert,
  };
}
