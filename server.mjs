#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, 'dist');
const PKG_VERSION = '1.0.0';

function parseArgs(argv) {
  let vault = process.env.OBSIDIAN_VAULT || '';
  let port = Number(process.env.PORT || 5173);
  let host = process.env.HOST || '127.0.0.1';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--vault' || arg === '-v') && argv[i + 1]) {
      vault = argv[++i];
    } else if ((arg === '--port' || arg === '-p') && argv[i + 1]) {
      port = Number(argv[++i]);
    } else if ((arg === '--host' || arg === '-h') && argv[i + 1]) {
      host = argv[++i];
    }
  }
  return { vault: vault ? path.resolve(vault) : '', port, host };
}

const IGNORED_DIRS = new Set([
  '.git',
  '.obsidian',
  '.trash',
  'node_modules',
  '.playwright-cli',
  '.playwright-mcp',
  '.triage-backups',
  '.claude',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.md': 'text/markdown; charset=utf-8',
};

const FRONTMATTER_START = /^\ufeff?---\r?\n/;
const FRONTMATTER_END = /^---\r?$/m;
const INLINE_TAG_RE = /(^|[^\p{L}\p{N}_/&#])#([\p{L}\p{N}_/-]+)/gu;
const WIKILINK_RE = /(!)?\[\[([^\]\n|]+?)(?:\|([^\]\n]+))?\]\]/g;
const TASK_LINE_RE = /^([ \t]*(?:>[ \t]*)*)(?:[-*+]|\d+\.)\s+\[(.)\]\s+(.*)$/;
const HEADING_RE = /^(?:>[ \t]*)*#{1,6}\s+(.+)$/;

function extractTasks(filePath, source) {
  const lines = source.split(/\r?\n/);
  const tasks = [];
  let inFrontmatter = false;
  let inFence = false;
  let currentHeading = '';
  const stack = [];

  const measureIndent = (ws) => {
    let w = 0;
    for (const ch of ws) w += ch === '\t' ? 4 : 1;
    return w;
  };
  const emojiDate = (text, emoji) => {
    const m = new RegExp(`${emoji}\\s*(\\d{4}-\\d{2}-\\d{2})`).exec(text);
    return m ? m[1] : null;
  };
  const priorityOf = (text) =>
    text.includes('🔺')
      ? 0
      : text.includes('⏫')
        ? 1
        : text.includes('🔼')
          ? 2
          : text.includes('🔽')
            ? 4
            : text.includes('⏬')
              ? 5
              : 3;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (i === 0 && (trimmed === '---' || trimmed === '\ufeff---')) {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === '---') inFrontmatter = false;
      continue;
    }
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const hm = HEADING_RE.exec(trimmed);
    if (hm) {
      currentHeading = hm[1].trim();
      stack.length = 0;
      continue;
    }
    const m = TASK_LINE_RE.exec(rawLine);
    if (!m) {
      if (trimmed.length > 0 && measureIndent(rawLine.match(/^[ \t]*/)?.[0] ?? '') === 0) {
        stack.length = 0;
      }
      continue;
    }
    const rawPrefix = m[1];
    const inBlockquote = rawPrefix.includes('>');
    const indent = inBlockquote
      ? measureIndent(rawPrefix.replace(/^.*>[ \t]?/, ''))
      : measureIndent(rawPrefix);
    const symbol = m[2];
    const description = m[3];
    const statusType =
      symbol === ' '
        ? 'TODO'
        : symbol === 'x' || symbol === 'X'
          ? 'DONE'
          : symbol === '-'
            ? 'CANCELLED'
            : symbol === '/'
              ? 'IN_PROGRESS'
              : 'NON_TASK';
    if (inBlockquote && stack.length > 0 && indent === 0) stack.length = 0;
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop();
    const parentLine = stack.length > 0 ? stack[stack.length - 1].lineNumber : null;
    stack.push({ indent, lineNumber: i });

    const tags = [];
    const cleaned = description
      .replace(/`[^`\n]+`/g, '')
      .replace(/\]\([^)\n]+\)/g, ']()')
      .replace(/https?:\/\/[^\s)]+/g, '');
    INLINE_TAG_RE.lastIndex = 0;
    let tm;
    while ((tm = INLINE_TAG_RE.exec(cleaned)) !== null) {
      const tag = `#${tm[2]}`;
      if (!tags.some((t) => t.toLowerCase() === tag.toLowerCase())) tags.push(tag);
    }

    tasks.push({
      id: `${filePath}:${i}`,
      path: filePath,
      lineNumber: i,
      indent,
      parentLine,
      heading: currentHeading,
      statusSymbol: symbol,
      statusType,
      isDone: statusType === 'DONE' || statusType === 'CANCELLED' || statusType === 'NON_TASK',
      rawLine,
      description,
      tags,
      due: emojiDate(description, '📅'),
      scheduled: emojiDate(description, '⏳'),
      start: emojiDate(description, '🛫'),
      created: emojiDate(description, '➕'),
      done: emojiDate(description, '✅'),
      cancelled: emojiDate(description, '❌'),
      priority: priorityOf(description),
    });
  }
  return tasks;
}

function isValidTagName(tag) {
  if (!tag) return false;
  if (/^[0-9/_-]+$/.test(tag)) return false;
  if (/^(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(tag)) return false;
  if (/^\[object\b/i.test(tag)) return false;
  return true;
}

function normalizeTags(value) {
  const result = [];
  const items = Array.isArray(value)
    ? value
    : value == null
      ? []
      : String(value).split(/[,\s]+/);
  for (const item of items) {
    if (item == null || typeof item === 'object') continue;
    const tag = String(item).replace(/^#/, '').trim();
    if (!isValidTagName(tag)) continue;
    if (!result.some((t) => t.toLowerCase() === tag.toLowerCase())) result.push(tag);
  }
  return result;
}

function extractInlineTags(body) {
  let cleaned = body
    .replace(/%%[\s\S]*?%%/g, '')
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, '')
    .replace(/`[^`\n]+`/g, '')
    .replace(/\]\([^)\n]+\)/g, ']()')
    .replace(/https?:\/\/[^\s)]+/g, '');
  const tags = [];
  let m;
  INLINE_TAG_RE.lastIndex = 0;
  while ((m = INLINE_TAG_RE.exec(cleaned)) !== null) {
    const tag = m[2].replace(/^#/, '').trim();
    if (!isValidTagName(tag)) continue;
    if (!tags.some((t) => t.toLowerCase() === tag.toLowerCase())) tags.push(tag);
  }
  return tags;
}

function extractWikilinks(body, properties) {
  const links = [];
  const addLink = (raw) => {
    const target = raw.split('#')[0].trim();
    if (target && !links.includes(target)) links.push(target);
  };
  const cleaned = body
    .replace(/%%[\s\S]*?%%/g, '')
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, '')
    .replace(/`[^`\n]+`/g, '');
  let m;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(cleaned)) !== null) {
    if (!m[1]) addLink(m[2]);
  }
  if (properties) {
    const scan = (val) => {
      if (typeof val === 'string') {
        WIKILINK_RE.lastIndex = 0;
        let pm;
        while ((pm = WIKILINK_RE.exec(val)) !== null) {
          if (!pm[1]) addLink(pm[2]);
        }
      } else if (Array.isArray(val)) {
        for (const item of val) scan(item);
      }
    };
    for (const val of Object.values(properties)) scan(val);
  }
  return links;
}

function formatDate(val) {
  if (val == null) return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val.toISOString().slice(0, 10);
  const str = String(val).trim();
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(str);
  return iso ? iso[1] : str;
}

function parseMetadata(entry, source) {
  let properties = {};
  let body = source.startsWith('\ufeff') ? source.slice(1) : source;
  let problem;

  const startMatch = FRONTMATTER_START.exec(source);
  if (startMatch) {
    const rest = source.slice(startMatch[0].length);
    const endMatch = FRONTMATTER_END.exec(rest);
    if (endMatch) {
      const yamlText = rest.slice(0, endMatch.index);
      const after = endMatch.index + endMatch[0].length;
      body = rest.slice(after).replace(/^\r?\n/, '');
      if (yamlText.trim()) {
        try {
          const parsed = parseYaml(yamlText, { logLevel: 'silent' });
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            properties = parsed;
          } else if (parsed != null) {
            problem = 'Frontmatter is not a YAML mapping';
          }
        } catch {
          problem = 'Invalid YAML properties';
        }
      }
    }
  }

  const propertyTags = normalizeTags(properties.tags);
  const inlineTags = extractInlineTags(body);
  const tags = [...propertyTags];
  for (const t of inlineTags) {
    if (!tags.some((e) => e.toLowerCase() === t.toLowerCase())) tags.push(t);
  }
  const links = extractWikilinks(body, properties);
  const title =
    typeof properties.title === 'string' && properties.title.trim()
      ? properties.title.trim()
      : entry.basename;
  const created = formatDate(properties.created);

  return {
    ...entry,
    properties,
    tags,
    propertyTags,
    inlineTags,
    links,
    tasks: extractTasks(entry.path, source),
    title,
    created,
    problem,
  };
}

function safeVaultPath(vaultRoot, relPath) {
  const clean = String(relPath || '').replace(/^\/+/, '');
  const resolved = path.resolve(vaultRoot, clean);
  if (resolved !== vaultRoot && !resolved.startsWith(vaultRoot + path.sep)) {
    throw new Error('Path escapes vault root');
  }
  return resolved;
}

async function walkVault(vaultRoot) {
  const entries = [];
  async function walk(absDir, relPrefix) {
    const dirents = await fs.readdir(absDir, { withFileTypes: true });
    for (const d of dirents) {
      if (d.name.startsWith('.') || IGNORED_DIRS.has(d.name)) continue;
      const rel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
      const abs = path.join(absDir, d.name);
      if (d.isDirectory()) {
        entries.push({
          path: rel,
          name: d.name,
          basename: d.name,
          folder: relPrefix,
          ext: '',
          isDir: true,
          ctime: 0,
          mtime: 0,
          size: 0,
        });
        await walk(abs, rel);
      } else if (d.isFile()) {
        const dot = d.name.lastIndexOf('.');
        const ext = dot > 0 ? d.name.slice(dot + 1).toLowerCase() : '';
        const basename = dot > 0 ? d.name.slice(0, dot) : d.name;
        let ctime = 0;
        let mtime = 0;
        let size = 0;
        if (ext === 'md' || ext === 'base') {
          try {
            const st = await fs.stat(abs);
            ctime = Math.round(st.birthtimeMs || st.ctimeMs || st.mtimeMs);
            mtime = Math.round(st.mtimeMs);
            size = st.size;
          } catch {
            // ignore
          }
        }
        entries.push({
          path: rel,
          name: d.name,
          basename,
          folder: relPrefix,
          ext,
          isDir: false,
          ctime,
          mtime,
          size,
        });
      }
    }
  }
  await walk(vaultRoot, '');
  return entries;
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 20 * 1024 * 1024) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createLeafServer({ vault, beeper, calendar, dictionary }) {
  const vaultName = vault ? path.basename(vault) : '';
  const metadataCache = new Map();

  async function indexNotes(folderFilter = '') {
    const entries = await walkVault(vault);
    const prefix = folderFilter.replace(/^\/+|\/+$/g, '');
    const mdEntries = entries.filter((e) => {
      if (e.isDir || e.ext !== 'md') return false;
      if (!prefix) return true;
      return e.folder === prefix || e.folder.startsWith(`${prefix}/`);
    });

    const notes = [];
    const CONCURRENCY = 32;
    for (let i = 0; i < mdEntries.length; i += CONCURRENCY) {
      const slice = mdEntries.slice(i, i + CONCURRENCY);
      const batch = await Promise.all(
        slice.map(async (entry) => {
          const cached = metadataCache.get(entry.path);
          if (cached && cached.mtime === entry.mtime && cached.size === entry.size) {
            return cached;
          }
          try {
            const abs = safeVaultPath(vault, entry.path);
            const content = await fs.readFile(abs, 'utf8');
            const meta = parseMetadata(entry, content);
            metadataCache.set(entry.path, meta);
            return meta;
          } catch {
            return {
              ...entry,
              properties: {},
              tags: [],
              propertyTags: [],
              inlineTags: [],
              links: [],
              tasks: [],
              title: entry.basename,
              created: '',
              problem: 'Cannot read file',
            };
          }
        }),
      );
      notes.push(...batch);
    }
    return notes;
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      if (pathname === '/api/config') {
        return sendJson(res, 200, {
          mode: vault ? 'server' : 'browser',
          vaultName,
          version: PKG_VERSION,
          dashboard: Boolean(vault && beeper),
        });
      }

      if (pathname.startsWith('/api/beeper/') && beeper) {
        return await beeper.handle(req, res, url);
      }

      if (pathname === '/api/calendar' && calendar) {
        return sendJson(res, 200, await calendar.read());
      }

      if (pathname === '/api/dictionary' && dictionary) {
        return sendJson(res, 200, { words: await dictionary.words(url.searchParams.get('text') || '') });
      }

      if (pathname.startsWith('/api/')) {
        if (!vault) {
          return sendJson(res, 400, { error: 'Server started without --vault' });
        }

        if (pathname === '/api/tree' && req.method === 'GET') {
          const entries = await walkVault(vault);
          return sendJson(res, 200, { entries });
        }

        if (pathname === '/api/index' && req.method === 'GET') {
          const folder = url.searchParams.get('folder') || '';
          const notes = await indexNotes(folder);
          return sendJson(res, 200, { notes });
        }

        if (pathname === '/api/types' && req.method === 'GET') {
          try {
            const raw = await fs.readFile(path.join(vault, '.obsidian', 'types.json'), 'utf8');
            return sendJson(res, 200, JSON.parse(raw));
          } catch {
            return sendJson(res, 200, { types: {} });
          }
        }

        if (pathname === '/api/daily-config' && req.method === 'GET') {
          try {
            const raw = await fs.readFile(
              path.join(vault, '.obsidian', 'daily-notes.json'),
              'utf8',
            );
            return sendJson(res, 200, JSON.parse(raw));
          } catch {
            return sendJson(res, 200, { folder: '', template: '', format: 'YYYY-MM-DD' });
          }
        }

        if (pathname === '/api/file' && req.method === 'GET') {
          const rel = url.searchParams.get('path') || '';
          const abs = safeVaultPath(vault, rel);
          const [content, st] = await Promise.all([fs.readFile(abs, 'utf8'), fs.stat(abs)]);
          return sendJson(res, 200, {
            path: rel,
            content,
            ctime: Math.round(st.birthtimeMs || st.ctimeMs || st.mtimeMs),
            mtime: Math.round(st.mtimeMs),
            size: st.size,
          });
        }

        if (pathname === '/api/file' && req.method === 'PUT') {
          const rel = url.searchParams.get('path') || '';
          const abs = safeVaultPath(vault, rel);
          const body = await readJsonBody(req);
          if (typeof body.content !== 'string') {
            return sendJson(res, 400, { error: 'Missing content string' });
          }
          if (typeof body.expectedMtime === 'number') {
            const st = await fs.stat(abs);
            if (Math.abs(Math.round(st.mtimeMs) - body.expectedMtime) > 1000) {
              return sendJson(res, 409, {
                error:
                  'This note was modified outside Leaf Web since you opened it. Reload before saving.',
              });
            }
          }
          const tmp = `${abs}.leaf-web-tmp-${Date.now()}`;
          await fs.writeFile(tmp, body.content, 'utf8');
          await fs.rename(tmp, abs);
          const st = await fs.stat(abs);
          metadataCache.delete(rel);
          return sendJson(res, 200, { mtime: Math.round(st.mtimeMs), size: st.size });
        }

        if (pathname === '/api/file' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const abs = safeVaultPath(vault, body.path);
          await fs.mkdir(path.dirname(abs), { recursive: true });
          await fs.writeFile(abs, String(body.content ?? ''), 'utf8');
          const st = await fs.stat(abs);
          metadataCache.delete(body.path);
          return sendJson(res, 201, { mtime: Math.round(st.mtimeMs), size: st.size });
        }

        if (pathname === '/api/file' && req.method === 'DELETE') {
          const rel = url.searchParams.get('path') || '';
          const abs = safeVaultPath(vault, rel);
          await fs.unlink(abs);
          metadataCache.delete(rel);
          return sendJson(res, 200, { ok: true });
        }

        if (pathname === '/api/mkdir' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const abs = safeVaultPath(vault, body.path);
          await fs.mkdir(abs, { recursive: true });
          return sendJson(res, 201, { ok: true });
        }

        if (pathname === '/api/move' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const fromAbs = safeVaultPath(vault, body.from);
          const toAbs = safeVaultPath(vault, body.to);
          await fs.mkdir(path.dirname(toAbs), { recursive: true });
          await fs.rename(fromAbs, toAbs);
          metadataCache.delete(body.from);
          metadataCache.delete(body.to);
          return sendJson(res, 200, { ok: true });
        }

        if (pathname === '/api/asset' && req.method === 'GET') {
          const rel = url.searchParams.get('path') || '';
          const abs = safeVaultPath(vault, rel);
          const ext = path.extname(abs).toLowerCase();
          const buf = await fs.readFile(abs);
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'private, max-age=300',
          });
          res.end(buf);
          return;
        }

        return sendJson(res, 404, { error: 'Not found' });
      }

      // Serve static built frontend from dist/
      const cleanPath = pathname === '/' ? '/index.html' : pathname;
      let filePath = path.resolve(DIST_DIR, '.' + cleanPath);
      if (!filePath.startsWith(DIST_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      try {
        const st = await fs.stat(filePath);
        if (st.isDirectory()) filePath = path.join(filePath, 'index.html');
      } catch {
        filePath = path.join(DIST_DIR, 'index.html');
      }
      try {
        const data = await fs.readFile(filePath);
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Build not found. Run `npm run build` first, or use `npm run dev` for development.');
      }
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal error' });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { vault, port, host } = parseArgs(process.argv.slice(2));
  let beeper;
  let calendar;
  let dictionary;
  if (vault) {
    const [{ createBeeper }, { createCalendar }, { createDictionary }] = await Promise.all([
      import('./server/beeper.mjs'),
      import('./server/calendar.mjs'),
      import('./server/dictionary.mjs'),
    ]);
    beeper = createBeeper({ port });
    calendar = createCalendar();
    dictionary = createDictionary();
  }
  const server = createLeafServer({ vault, beeper, calendar, dictionary });
  server.listen(port, host, () => {
    console.log(`Leaf Web running at http://${host}:${port}`);
    if (vault) {
      console.log(`Vault: ${vault}`);
    } else {
      console.log('Mode: Browser / Demo (pass --vault /path/to/vault for local server mode)');
    }
  });
}
