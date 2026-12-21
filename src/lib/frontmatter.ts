import { parse, parseDocument, stringify, isMap, isScalar, isPair } from 'yaml';
import type { NoteMetadata, VaultEntry } from '../types';
import { extractTasksFromMarkdown } from './tasks';

const FRONTMATTER_START = /^\ufeff?---\r?\n/;
const FRONTMATTER_END = /^---\r?$/m;
const INLINE_TAG_RE = /(^|[^\p{L}\p{N}_/&#])#([\p{L}\p{N}_/-]+)/gu;
const WIKILINK_RE = /(!)?\[\[([^\]\n|]+?)(?:\|([^\]\n]+))?\]\]/g;

export interface ParsedNote {
  properties: Record<string, unknown>;
  body: string;
  hasFrontmatter: boolean;
  tags: string[];
  propertyTags: string[];
  inlineTags: string[];
  links: string[];
  title: string;
  created: string;
  problem?: string;
}

export function splitFrontmatter(source: string): {
  hasFrontmatter: boolean;
  yamlText: string;
  body: string;
  frontStart: number;
  frontEnd: number;
  newline: string;
} {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const startMatch = FRONTMATTER_START.exec(source);
  if (!startMatch) {
    return {
      hasFrontmatter: false,
      yamlText: '',
      body: source.startsWith('\ufeff') ? source.slice(1) : source,
      frontStart: 0,
      frontEnd: 0,
      newline,
    };
  }
  const frontStart = startMatch[0].length;
  const rest = source.slice(frontStart);
  const endMatch = FRONTMATTER_END.exec(rest);
  if (!endMatch) {
    return {
      hasFrontmatter: false,
      yamlText: '',
      body: source,
      frontStart: 0,
      frontEnd: 0,
      newline,
    };
  }
  const frontEnd = frontStart + endMatch.index;
  const afterFence = frontEnd + endMatch[0].length;
  let bodyStart = afterFence;
  if (source.slice(bodyStart, bodyStart + 2) === '\r\n') bodyStart += 2;
  else if (source[bodyStart] === '\n') bodyStart += 1;

  return {
    hasFrontmatter: true,
    yamlText: source.slice(frontStart, frontEnd),
    body: source.slice(bodyStart),
    frontStart,
    frontEnd,
    newline,
  };
}

function isValidTagName(tag: string): boolean {
  if (!tag) return false;
  if (/^[0-9/_-]+$/.test(tag)) return false;
  if (/^(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(tag)) return false;
  if (/^\[object\b/i.test(tag)) return false;
  return true;
}

export function normalizeTagList(value: unknown): string[] {
  const result: string[] = [];
  const items: unknown[] = Array.isArray(value)
    ? value
    : value == null
      ? []
      : String(value).split(/[,\s]+/);
  for (const item of items) {
    if (item == null || typeof item === 'object') continue;
    const tag = String(item).replace(/^#/, '').trim();
    if (!isValidTagName(tag)) continue;
    if (!result.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
      result.push(tag);
    }
  }
  return result;
}

/** Strips fenced code blocks, inline code, HTML tags, URLs, and Obsidian %%comments%% before extracting inline #tags. */
export function extractInlineTags(body: string): string[] {
  // Remove Obsidian comments %%...%%
  let cleaned = body.replace(/%%[\s\S]*?%%/g, '');
  // Remove fenced code blocks (``` or ~~~)
  cleaned = cleaned.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, '');
  // Remove inline code spans
  cleaned = cleaned.replace(/`[^`\n]+`/g, '');
  // Remove markdown link destinations [text](url) and autolinks <url>
  cleaned = cleaned.replace(/\]\([^)\n]+\)/g, ']()');
  cleaned = cleaned.replace(/<https?:\/\/[^>\s]+>/g, '');
  cleaned = cleaned.replace(/https?:\/\/[^\s)]+/g, '');

  const tags: string[] = [];
  let match: RegExpExecArray | null;
  INLINE_TAG_RE.lastIndex = 0;
  while ((match = INLINE_TAG_RE.exec(cleaned)) !== null) {
    const tag = match[2].replace(/^#/, '').trim();
    if (!isValidTagName(tag)) continue;
    if (!tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
      tags.push(tag);
    }
  }
  return tags;
}

export function extractWikilinks(body: string, properties?: Record<string, unknown>): string[] {
  const links: string[] = [];
  const addLink = (rawTarget: string) => {
    const target = rawTarget.split('#')[0].trim();
    if (target && !links.includes(target)) links.push(target);
  };

  // Extract from body (excluding fenced/inline code)
  const cleaned = body
    .replace(/%%[\s\S]*?%%/g, '')
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, '')
    .replace(/`[^`\n]+`/g, '');

  let m: RegExpExecArray | null;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(cleaned)) !== null) {
    if (m[1]) continue; // skip embeds ![[...]]
    addLink(m[2]);
  }

  // Also extract wikilinks inside frontmatter string/array properties (e.g. author, project)
  if (properties) {
    const scanVal = (val: unknown) => {
      if (typeof val === 'string') {
        WIKILINK_RE.lastIndex = 0;
        let pm: RegExpExecArray | null;
        while ((pm = WIKILINK_RE.exec(val)) !== null) {
          if (!pm[1]) addLink(pm[2]);
        }
      } else if (Array.isArray(val)) {
        for (const item of val) scanVal(item);
      }
    };
    for (const val of Object.values(properties)) scanVal(val);
  }

  return links;
}

export function formatDateValue(value: unknown): string {
  if (value == null) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  const str = String(value).trim();
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(str);
  return iso ? iso[1] : str;
}

export function parseMarkdownNote(source: string, fallbackTitle = ''): ParsedNote {
  const { hasFrontmatter, yamlText, body } = splitFrontmatter(source);
  let properties: Record<string, unknown> = {};
  let problem: string | undefined;

  if (hasFrontmatter && yamlText.trim().length > 0) {
    try {
      const parsed = parse(yamlText, { logLevel: 'silent' });
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        properties = parsed as Record<string, unknown>;
      } else if (parsed != null) {
        problem = 'Frontmatter is not a YAML mapping';
      }
    } catch {
      problem = 'Invalid YAML properties';
    }
  }

  const propertyTags = normalizeTagList(properties.tags);
  const inlineTags = extractInlineTags(body);
  const tags: string[] = [...propertyTags];
  for (const t of inlineTags) {
    if (!tags.some((e) => e.toLowerCase() === t.toLowerCase())) {
      tags.push(t);
    }
  }

  const links = extractWikilinks(body, properties);
  const rawTitle = properties.title;
  const title =
    typeof rawTitle === 'string' && rawTitle.trim().length > 0
      ? rawTitle.trim()
      : fallbackTitle;
  const created = formatDateValue(properties.created);

  return {
    properties,
    body,
    hasFrontmatter,
    tags,
    propertyTags,
    inlineTags,
    links,
    title,
    created,
    problem,
  };
}

export function buildNoteMetadata(entry: VaultEntry, source: string): NoteMetadata {
  const parsed = parseMarkdownNote(source, entry.basename);
  return {
    path: entry.path,
    name: entry.name,
    basename: entry.basename,
    folder: entry.folder,
    ext: entry.ext,
    ctime: entry.ctime,
    mtime: entry.mtime,
    size: entry.size,
    properties: parsed.properties,
    tags: parsed.tags,
    propertyTags: parsed.propertyTags,
    inlineTags: parsed.inlineTags,
    links: parsed.links,
    tasks: extractTasksFromMarkdown(entry.path, source),
    title: parsed.title,
    created: parsed.created,
    problem: parsed.problem,
  };
}

export function hasTag(tags: string[], query: string): boolean {
  const needle = query.replace(/^#/, '').toLowerCase();
  return tags.some((t) => {
    const lower = t.toLowerCase();
    return lower === needle || lower.startsWith(`${needle}/`);
  });
}

export function isUnreadTag(tag: string): boolean {
  const lower = tag.replace(/^#/, '').toLowerCase();
  return lower === 'unread' || lower.startsWith('unread/');
}

export function getRatingKey(properties: Record<string, unknown>): string {
  if ('rating 1-7' in properties) return 'rating 1-7';
  if ('rating' in properties) return 'rating';
  return 'rating 1-7';
}

export function getNumericValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Record<string, unknown>);
    const kb = Object.keys(b as Record<string, unknown>);
    if (ka.length !== kb.length) return false;
    return ka.every((k) =>
      deepEqual(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k],
      ),
    );
  }
  return false;
}

function formatYamlKey(key: string): string {
  // Quote keys containing spaces or special characters if needed, otherwise plain if safe
  if (/^[A-Za-z0-9_-]+$/.test(key)) return key;
  return JSON.stringify(key);
}

function formatYamlValue(value: unknown, newline: string): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    // Use Obsidian's clean block list style for lists
    const lines = value.map((item) => {
      const s = stringify(item).trim();
      return `  - ${s}`;
    });
    return `${newline}${lines.join(newline)}`;
  }
  // Keep YYYY-MM-DD dates unquoted just like Obsidian
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  return stringify(value).trim();
}

/**
 * Surgically patches ONLY changed YAML frontmatter keys, leaving untouched frontmatter
 * lines and the entire Markdown body byte-for-byte verbatim.
 * Mirrors Leaf Reader's MarkdownProperties.patch safety guarantees.
 */
export function patchFrontmatter(
  source: string,
  changes: Record<string, unknown>,
  deletions: string[] = [],
): string {
  const changeKeys = Object.keys(changes);
  if (changeKeys.length === 0 && deletions.length === 0) return source;

  const { hasFrontmatter, yamlText, frontStart, frontEnd, newline } = splitFrontmatter(source);
  const startMatch = FRONTMATTER_START.exec(source);
  if (startMatch && !hasFrontmatter) {
    throw new Error('The note has unfinished YAML frontmatter (missing closing ---).');
  }

  let before: Record<string, unknown> = {};
  if (hasFrontmatter && yamlText.trim().length > 0) {
    const parsed = parse(yamlText, { logLevel: 'silent' });
    if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) {
      throw new Error('Frontmatter must be a YAML mapping.');
    }
    before = (parsed as Record<string, unknown>) ?? {};
  }

  // Filter out no-op changes
  const pending = new Map<string, unknown>();
  for (const key of changeKeys) {
    if (!key.trim()) throw new Error('Property name cannot be empty.');
    const nextVal = changes[key];
    if (key in before && deepEqual(before[key], nextVal)) continue;
    pending.set(key, nextVal);
  }
  const toDelete = new Set(deletions.filter((k) => k in before && !pending.has(k)));
  if (pending.size === 0 && toDelete.size === 0) return source;

  // Parse CST/AST ranges with `yaml`
  const doc = parseDocument(yamlText, { keepSourceTokens: true });
  if (doc.errors.length > 0) {
    throw new Error(`Cannot safely edit frontmatter: ${doc.errors[0].message}`);
  }

  interface RangeEdit {
    from: number;
    to: number;
    replacement: string;
  }
  const edits: RangeEdit[] = [];

  if (isMap(doc.contents)) {
    for (const item of doc.contents.items) {
      if (!isPair(item) || !isScalar(item.key)) continue;
      const key = String(item.key.value);

      if (toDelete.has(key)) {
        const keyRange = item.key.range;
        const valRange = (item.value as { range?: [number, number, number] } | null)?.range;
        if (!keyRange) continue;
        let lineStart = keyRange[0];
        while (lineStart > 0 && yamlText[lineStart - 1] !== '\n') lineStart--;
        let lineEnd = valRange ? valRange[2] : keyRange[2];
        // Extend to end of line
        while (lineEnd < yamlText.length && yamlText[lineEnd] !== '\n') lineEnd++;
        if (lineEnd < yamlText.length && yamlText[lineEnd] === '\n') lineEnd++;
        edits.push({ from: lineStart, to: lineEnd, replacement: '' });
        continue;
      }

      if (!pending.has(key)) continue;
      const nextVal = pending.get(key);
      pending.delete(key);

      const keyRange = item.key.range;
      const valNode = item.value as {
        value?: unknown;
        range?: [number, number, number];
      } | null;
      if (!keyRange) continue;

      // Find the colon after the key
      const colonIdx = yamlText.indexOf(':', keyRange[1]);
      if (colonIdx === -1) continue;

      const replaceFrom = colonIdx + 1;
      let replaceTo: number;
      if (valNode && valNode.range && valNode.range[1] > valNode.range[0]) {
        replaceTo = valNode.range[1];
        // Don't swallow a trailing newline that separates the next key
        while (
          replaceTo > replaceFrom &&
          (yamlText[replaceTo - 1] === '\n' || yamlText[replaceTo - 1] === '\r')
        ) {
          replaceTo--;
        }
      } else {
        // Null/empty value: replace until end of line
        let eol = replaceFrom;
        while (eol < yamlText.length && yamlText[eol] !== '\n' && yamlText[eol] !== '\r') eol++;
        replaceTo = eol;
      }

      const formatted = formatYamlValue(nextVal, newline);
      const replacement =
        formatted === ''
          ? ''
          : formatted.startsWith(newline)
            ? formatted
            : ` ${formatted}`;
      edits.push({ from: replaceFrom, to: replaceTo, replacement });
    }
  }

  // Apply range edits in reverse order
  edits.sort((a, b) => b.from - a.from);
  let updatedYaml = yamlText;
  for (const edit of edits) {
    updatedYaml = updatedYaml.slice(0, edit.from) + edit.replacement + updatedYaml.slice(edit.to);
  }

  // Append newly added properties
  for (const [key, val] of pending.entries()) {
    if (updatedYaml.length > 0 && !updatedYaml.endsWith('\n')) {
      updatedYaml += newline;
    }
    const formatted = formatYamlValue(val, newline);
    const sep = formatted === '' ? '' : formatted.startsWith(newline) ? '' : ' ';
    updatedYaml += `${formatYamlKey(key)}:${sep}${formatted}${newline}`;
  }

  // Ensure trailing newline before closing ---
  if (updatedYaml.length > 0 && !updatedYaml.endsWith('\n')) {
    updatedYaml += newline;
  }

  // Round-trip safety check (never silently corrupt anchors/aliases or untouched properties)
  const expected: Record<string, unknown> = { ...before };
  for (const k of toDelete) delete expected[k];
  for (const [k, v] of Object.entries(changes)) {
    expected[k] = v === '' ? null : v;
  }
  const reparsed =
    (parse(updatedYaml, { logLevel: 'silent' }) as Record<string, unknown> | null) ?? {};
  // Normalize empty-string vs null for comparison
  const normalizeForCheck = (obj: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = v === '' || v === undefined ? null : v;
    }
    return out;
  };
  if (!deepEqual(normalizeForCheck(expected), normalizeForCheck(reparsed))) {
    throw new Error('Frontmatter uses complex YAML syntax that could not be patched safely.');
  }

  if (hasFrontmatter) {
    return source.slice(0, frontStart) + updatedYaml + source.slice(frontEnd);
  }
  const bom = source.startsWith('\ufeff') ? '\ufeff' : '';
  const body = source.slice(bom.length);
  return `${bom}---${newline}${updatedYaml}---${newline}${body}`;
}
