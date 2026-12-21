import { Marked } from 'marked';
import type { HeadingItem, VaultEntry } from '../types';
import { splitFrontmatter } from './frontmatter';
import { resolveVaultTarget } from './vaultUtils';

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;
const CALLOUT_RE = /^\[!([A-Za-z0-9_-]+)\]([+-])?(?:[ \t]+([^\n]*))?/;

export interface RenderedMarkdown {
  html: string;
  headings: HeadingItem[];
  taskBlocks: string[];
  wordCount: number;
  readMinutes: number;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function slugifyHeading(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/<[^>]+>/g, '')
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .trim()
      .replace(/\s+/g, '-') || 'section'
  );
}

export function buildNoteHref(
  path: string,
  heading?: string | null,
  line?: number | null,
): string {
  const params = new URLSearchParams();
  params.set('note', path);
  if (heading) params.set('heading', heading);
  if (line && Number.isFinite(line) && line > 0) params.set('line', String(Math.floor(line)));
  return `?${params.toString()}`;
}

/**
 * Append one or more lines cleanly under a Markdown heading (e.g. `## Open loops`),
 * preserving blank-line spacing before the following heading, or create the section if absent.
 */
export function appendLineToSection(
  source: string,
  headingName: string,
  entryLines: string | string[],
): string {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const toInsert = (Array.isArray(entryLines) ? entryLines : entryLines.split(/\r?\n/))
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (toInsert.length === 0) return source;

  const lines = source.split(/\r?\n/);
  const wanted = headingName.trim().toLowerCase();
  const wantedSlug = slugifyHeading(headingName);

  let headingIdx = -1;
  let headingLevel = 2;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,6})\s+(.+?)\s*$/.exec(lines[i]);
    if (!m) continue;
    const text = m[2].replace(/\s+#+\s*$/, '').trim();
    if (text.toLowerCase() === wanted || slugifyHeading(text) === wantedSlug) {
      headingIdx = i;
      headingLevel = m[1].length;
      break;
    }
  }

  if (headingIdx === -1) {
    const trimmedEnd = source.replace(/(?:\r?\n)+$/, '');
    const sep = trimmedEnd.length > 0 ? `${newline}${newline}` : '';
    return `${trimmedEnd}${sep}## ${headingName}${newline}${toInsert.join(newline)}${newline}`;
  }

  // Find the end of this heading's section (next heading of same or higher level)
  let sectionEnd = lines.length;
  for (let i = headingIdx + 1; i < lines.length; i++) {
    const m = /^(#{1,6})\s+/.exec(lines[i]);
    if (m && m[1].length <= headingLevel) {
      sectionEnd = i;
      break;
    }
  }

  // Walk back over trailing blank lines before the next heading so spacing stays neat
  let insertAfter = sectionEnd - 1;
  while (insertAfter > headingIdx && lines[insertAfter].trim() === '') {
    insertAfter--;
  }

  lines.splice(insertAfter + 1, 0, ...toInsert);
  return lines.join(newline);
}

export function buildTargetHref(rawTarget: string, entries?: VaultEntry[], currentFolder = ''): string {
  if (entries && entries.length > 0) {
    const resolved = resolveVaultTarget(rawTarget, entries, currentFolder);
    if (resolved.path) return buildNoteHref(resolved.path, resolved.heading);
  }
  const params = new URLSearchParams();
  params.set('target', rawTarget);
  return `?${params.toString()}`;
}

function preprocessObsidianSyntax(
  body: string,
  entries?: VaultEntry[],
  currentFolder = '',
): { markdown: string; taskBlocks: string[] } {
  // Remove Obsidian %%comments%%
  let out = body.replace(/%%[\s\S]*?%%/g, '');

  const taskBlocks: string[] = [];

  // Extract ```tasks ... ``` blocks (even if indented under list items or prefixed with `>`)
  out = out.replace(
    /^([ \t]*(?:>[ \t]*)?)(?:```|~~~)tasks[ \t]*\r?\n([\s\S]*?)^\1(?:```|~~~)[ \t]*$/gm,
    (_m, prefix: string, content: string) => {
      const idx = taskBlocks.push(content) - 1;
      // Preserve blockquote prefix if inside a callout, otherwise emit clean HTML block
      const bq = prefix.includes('>') ? prefix : '';
      return `${bq}<div class="tasks-block-slot" data-tasks-block="${idx}"></div>`;
    },
  );

  // Protect other fenced code blocks & inline code from wikilink/tag rewriting
  const codePlaceholders: string[] = [];
  out = out.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, (match) => {
    const id = codePlaceholders.push(match) - 1;
    return `\u0000CODEBLOCK_${id}\u0000`;
  });
  out = out.replace(/`[^`\n]+`/g, (match) => {
    const id = codePlaceholders.push(match) - 1;
    return `\u0000INLINECODE_${id}\u0000`;
  });

  // Obsidian embeds ![[target]] or ![[target|width_or_alias]]
  out = out.replace(
    /!\[\[([^\]\n|]+?)(?:\|([^\]\n]+))?\]\]/g,
    (_m, rawTarget: string, rawParam?: string) => {
      const target = rawTarget.trim();
      const param = rawParam?.trim() ?? '';
      if (IMAGE_EXT_RE.test(target)) {
        const widthMatch = /^(\d+)(?:x(\d+))?$/.exec(param);
        const widthAttr = widthMatch ? ` style="max-width:${widthMatch[1]}px"` : '';
        const alt = widthMatch ? target : param || target;
        return `<figure class="vault-image-figure"><img class="vault-image" data-vault-asset="${escapeHtml(target)}" alt="${escapeHtml(alt)}"${widthAttr} loading="lazy" /></figure>`;
      }
      const label = param || target;
      const href = buildTargetHref(target, entries, currentFolder);
      return `<a class="wikilink wikilink-embed" href="${escapeHtml(href)}" data-wikilink="${escapeHtml(target)}">↗ ${escapeHtml(label)}</a>`;
    },
  );

  // Obsidian wikilinks [[target|alias]] or [[target#heading]]
  out = out.replace(
    /\[\[([^\]\n|]+?)(?:\|([^\]\n]+))?\]\]/g,
    (_m, rawTarget: string, rawAlias?: string) => {
      const target = rawTarget.trim();
      const label = rawAlias?.trim() || target.replace(/#/, ' › ');
      const href = buildTargetHref(target, entries, currentFolder);
      return `<a class="wikilink" href="${escapeHtml(href)}" data-wikilink="${escapeHtml(target)}">${escapeHtml(label)}</a>`;
    },
  );

  // Highlight syntax ==highlighted text==
  out = out.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');

  // Inline #tags (outside URLs/HTML attributes)
  out = out.replace(/(^|[\s(])#([\p{L}\p{N}_/-]+)/gu, (match, prefix: string, tag: string) => {
    if (/^[0-9/]+$/.test(tag)) return match;
    return `${prefix}<span class="inline-tag" data-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</span>`;
  });

  // Restore code blocks
  out = out.replace(
    /\u0000(CODEBLOCK|INLINECODE)_(\d+)\u0000/g,
    (_m, _k, idx) => codePlaceholders[Number(idx)],
  );
  return { markdown: out, taskBlocks };
}

function sanitizeHtml(html: string): string {
  return html
    .replace(/<(script|iframe|object|embed|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|object|embed)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
}

export function renderObsidianMarkdown(
  source: string,
  entries?: VaultEntry[],
  currentFolder = '',
): RenderedMarkdown {
  const { body } = splitFrontmatter(source);
  const plainWords = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*_`>\[\]()!-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  const readMinutes = Math.max(1, Math.round(plainWords / 230));

  const headings: HeadingItem[] = [];
  const usedIds = new Map<string, number>();
  let checkboxIndex = 0;

  const marked = new Marked({ gfm: true, breaks: false });
  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const plain = inner.replace(/<[^>]+>/g, '').trim();
        const base = slugifyHeading(plain);
        const count = usedIds.get(base) ?? 0;
        usedIds.set(base, count + 1);
        const id = count === 0 ? base : `${base}-${count}`;
        headings.push({ level: depth, text: plain, id });
        return `<h${depth} id="${escapeHtml(id)}">${inner}</h${depth}>\n`;
      },
      blockquote({ tokens }) {
        const inner = this.parser.parse(tokens);
        const stripped = inner.replace(/^<p>/, '');
        const match = CALLOUT_RE.exec(stripped);
        if (match) {
          const kind = match[1].toLowerCase();
          const title = (match[3] || kind.charAt(0).toUpperCase() + kind.slice(1)).trim();
          const rest = stripped.slice(match[0].length).replace(/^(<br\s*\/?>|\n)+/, '');
          const bodyHtml = rest.startsWith('</p>') ? rest.slice(4) : `<p>${rest}`;
          return `<div class="callout callout-${escapeHtml(kind)}"><div class="callout-title">${escapeHtml(title)}</div><div class="callout-body">${bodyHtml}</div></div>\n`;
        }
        return `<blockquote>${inner}</blockquote>\n`;
      },
      listitem(item) {
        let bodyHtml = this.parser.parse(item.tokens);
        if (item.task) {
          const idx = checkboxIndex++;
          const checked = item.checked ? ' checked' : '';
          bodyHtml = bodyHtml.replace(
            /<input[^>]*type="checkbox"[^>]*>/,
            `<input type="checkbox" class="task-checkbox" data-checkbox-index="${idx}"${checked} />`,
          );
          return `<li class="task-list-item">${bodyHtml}</li>\n`;
        }
        return `<li>${bodyHtml}</li>\n`;
      },
      image({ href, title, text }) {
        const isRemote = /^https?:\/\/|^data:/i.test(href);
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
        if (isRemote) {
          return `<img class="md-image" src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${titleAttr} loading="lazy" />`;
        }
        return `<img class="vault-image md-image" data-vault-asset="${escapeHtml(decodeURIComponent(href))}" alt="${escapeHtml(text)}"${titleAttr} loading="lazy" />`;
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
        if (/^obsidian:\/\/daily/i.test(href)) {
          return `<a href="?daily=today" class="wikilink" data-daily="today"${titleAttr}>${inner}</a>`;
        }
        if (/^https?:\/\//i.test(href)) {
          return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${inner}</a>`;
        }
        if (/^obsidian:\/\//i.test(href)) {
          return `<a href="${escapeHtml(href)}" class="obsidian-uri"${titleAttr}>${inner}</a>`;
        }
        return `<a href="${escapeHtml(href)}"${titleAttr}>${inner}</a>`;
      },
    },
  });

  const { markdown: preprocessed, taskBlocks } = preprocessObsidianSyntax(
    body,
    entries,
    currentFolder,
  );
  const rawHtml = marked.parse(preprocessed) as string;
  const html = sanitizeHtml(rawHtml);

  return {
    html,
    headings,
    taskBlocks,
    wordCount: plainWords,
    readMinutes,
  };
}

/** Toggles the Nth GFM task checkbox (`- [ ]` / `- [x]`) in the Markdown body without touching frontmatter. */
export function toggleMarkdownCheckbox(source: string, checkboxIndex: number): string {
  const { hasFrontmatter, frontEnd } = splitFrontmatter(source);
  const searchStart = hasFrontmatter ? frontEnd : 0;
  const prefix = source.slice(0, searchStart);
  const body = source.slice(searchStart);

  let current = 0;
  let inFence = false;
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(```|~~~)/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\]\s)/.exec(line);
    if (m) {
      if (current === checkboxIndex) {
        const next = m[2] === ' ' ? 'x' : ' ';
        lines[i] = `${m[1]}${next}${m[3]}${line.slice(m[0].length)}`;
        return prefix + lines.join('\n');
      }
      current++;
    }
  }
  return source;
}
