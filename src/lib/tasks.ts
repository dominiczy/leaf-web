import type { TaskStatusType, VaultTask } from '../types';

const TASK_LINE_RE = /^([ \t]*(?:>[ \t]*)*)(?:[-*+]|\d+\.)\s+\[(.)\]\s+(.*)$/;
const HEADING_RE = /^(?:>[ \t]*)*#{1,6}\s+(.+)$/;
const TAG_RE = /(^|[^\p{L}\p{N}_/&#])#([\p{L}\p{N}_/-]+)/gu;

function statusTypeForSymbol(symbol: string): TaskStatusType {
  if (symbol === ' ') return 'TODO';
  if (symbol === 'x' || symbol === 'X') return 'DONE';
  if (symbol === '-') return 'CANCELLED';
  if (symbol === '/') return 'IN_PROGRESS';
  return 'NON_TASK';
}

function measureIndent(ws: string): number {
  // Ignore blockquote prefixes `>` when measuring list indentation
  const cleaned = ws.replace(/>/g, '');
  let width = 0;
  for (const ch of cleaned) width += ch === '\t' ? 4 : 1;
  return width;
}

function extractEmojiDate(text: string, emoji: string): string | null {
  const re = new RegExp(`${emoji}\\s*(\\d{4}-\\d{2}-\\d{2})`);
  const m = re.exec(text);
  return m ? m[1] : null;
}

function extractPriority(text: string): number {
  if (text.includes('🔺')) return 0;
  if (text.includes('⏫')) return 1;
  if (text.includes('🔼')) return 2;
  if (text.includes('🔽')) return 4;
  if (text.includes('⏬')) return 5;
  return 3;
}

export function extractTasksFromMarkdown(filePath: string, source: string): VaultTask[] {
  const lines = source.split(/\r?\n/);
  const tasks: VaultTask[] = [];
  let inFrontmatter = false;
  let inFence = false;
  let currentHeading = '';

  // Stack of { indent, lineNumber } to resolve parent tasks cleanly
  const stack: { indent: number; lineNumber: number }[] = [];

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

    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      currentHeading = headingMatch[1].trim();
      stack.length = 0;
      continue;
    }

    const match = TASK_LINE_RE.exec(rawLine);
    if (!match) {
      // Non-empty non-indented line resets task nesting
      if (trimmed.length > 0 && measureIndent(rawLine.match(/^[ \t]*/)?.[0] ?? '') === 0) {
        stack.length = 0;
      }
      continue;
    }

    const rawPrefix = match[1];
    const inBlockquote = rawPrefix.includes('>');
    const indent = inBlockquote
      ? measureIndent(rawPrefix.replace(/^.*>[ \t]?/, ''))
      : measureIndent(rawPrefix);
    const symbol = match[2];
    const description = match[3];
    const statusType = statusTypeForSymbol(symbol);

    if (inBlockquote && stack.length > 0 && indent === 0) stack.length = 0;
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }
    const parentLine = stack.length > 0 ? stack[stack.length - 1].lineNumber : null;
    stack.push({ indent, lineNumber: i });

    const tags: string[] = [];
    const cleanedForTags = description
      .replace(/`[^`\n]+`/g, '')
      .replace(/\]\([^)\n]+\)/g, ']()')
      .replace(/https?:\/\/[^\s)]+/g, '');
    TAG_RE.lastIndex = 0;
    let tm: RegExpExecArray | null;
    while ((tm = TAG_RE.exec(cleanedForTags)) !== null) {
      const tag = `#${tm[2]}`;
      if (!tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
        tags.push(tag);
      }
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
      isDone:
        statusType === 'DONE' || statusType === 'CANCELLED' || statusType === 'NON_TASK',
      rawLine,
      description,
      tags,
      due: extractEmojiDate(description, '📅'),
      scheduled: extractEmojiDate(description, '⏳'),
      start: extractEmojiDate(description, '🛫'),
      created: extractEmojiDate(description, '➕'),
      done: extractEmojiDate(description, '✅'),
      cancelled: extractEmojiDate(description, '❌'),
      priority: extractPriority(description),
    });
  }

  return tasks;
}

// --- Obsidian Tasks Query Engine ---

export interface TaskDisplayOptions {
  hideBacklinks: boolean;
  hideDueDate: boolean;
  hideDoneDate: boolean;
  hideScheduledDate: boolean;
  hideEditButton: boolean;
  hideTags: boolean;
  hideTaskCount: boolean;
}

export interface TaskGroupNode {
  name: string;
  tasks: VaultTask[];
  subgroups: TaskGroupNode[];
}

export interface TasksQueryResult {
  tasks: VaultTask[];
  groups: TaskGroupNode[];
  display: TaskDisplayOptions;
  error?: string;
}

export function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(base: Date, delta: number): string {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + delta);
  return formatLocalDate(d);
}

function resolveDatePhrase(phrase: string, now: Date): string | null {
  const p = phrase.trim().toLowerCase();
  if (p === 'today') return formatLocalDate(now);
  if (p === 'tomorrow') return addDays(now, 1);
  if (p === 'yesterday') return addDays(now, -1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(p)) return p;
  const ago = /^(\d+)\s+days?\s+ago$/.exec(p);
  if (ago) return addDays(now, -Number(ago[1]));
  const weeksAgo = /^(\d+)\s+weeks?\s+ago$/.exec(p);
  if (weeksAgo) return addDays(now, -Number(weeksAgo[1]) * 7);
  const inDays = /^in\s+(\d+)\s+days?$/.exec(p);
  if (inDays) return addDays(now, Number(inDays[1]));
  return null;
}

function makeMomentLikeDate(dateStr: string | null) {
  return {
    moment: dateStr
      ? {
          format: () => dateStr,
          valueOf: () => Date.parse(dateStr),
        }
      : null,
    format: () => dateStr ?? '',
    formatAsDate: () => dateStr ?? '',
    toString: () => dateStr ?? '',
  };
}

interface ScriptTaskObject {
  description: string;
  descriptionWithoutTags: string;
  status: { type: TaskStatusType; symbol: string };
  isDone: boolean;
  tags: string[];
  heading: string | null;
  file: {
    path: string;
    folder: string;
    filename: string;
    filenameWithoutExtension: string;
  };
  due: ReturnType<typeof makeMomentLikeDate>;
  scheduled: ReturnType<typeof makeMomentLikeDate>;
  start: ReturnType<typeof makeMomentLikeDate>;
  done: ReturnType<typeof makeMomentLikeDate>;
  created: ReturnType<typeof makeMomentLikeDate>;
  priorityNumber: number;
  parent: ScriptTaskObject | null;
}

function buildScriptTaskMap(allTasks: VaultTask[]): Map<string, ScriptTaskObject> {
  const byFileLine = new Map<string, VaultTask>();
  for (const t of allTasks) byFileLine.set(`${t.path}:${t.lineNumber}`, t);

  const built = new Map<string, ScriptTaskObject>();
  const buildOne = (t: VaultTask): ScriptTaskObject => {
    const key = `${t.path}:${t.lineNumber}`;
    const existing = built.get(key);
    if (existing) return existing;

    const idx = t.path.lastIndexOf('/');
    const folder = idx >= 0 ? t.path.slice(0, idx) : '';
    const filename = idx >= 0 ? t.path.slice(idx + 1) : t.path;
    const filenameWithoutExtension = filename.replace(/\.md$/i, '');

    const obj: ScriptTaskObject = {
      description: t.description,
      descriptionWithoutTags: t.description.replace(/(^|\s)#[\p{L}\p{N}_/-]+/gu, '').trim(),
      status: { type: t.statusType, symbol: t.statusSymbol },
      isDone: t.isDone,
      tags: t.tags,
      heading: t.heading || null,
      file: { path: t.path, folder, filename, filenameWithoutExtension },
      due: makeMomentLikeDate(t.due),
      scheduled: makeMomentLikeDate(t.scheduled),
      start: makeMomentLikeDate(t.start),
      done: makeMomentLikeDate(t.done),
      created: makeMomentLikeDate(t.created),
      priorityNumber: t.priority,
      parent: null,
    };
    built.set(key, obj);
    if (t.parentLine !== null) {
      const parentRaw = byFileLine.get(`${t.path}:${t.parentLine}`);
      if (parentRaw) obj.parent = buildOne(parentRaw);
    }
    return obj;
  };

  for (const t of allTasks) buildOne(t);
  return built;
}

function compileTaskScript(body: string): (task: ScriptTaskObject) => unknown {
  const trimmed = body.trim();
  const hasReturn = /\breturn\b/.test(trimmed);
  const code = hasReturn ? trimmed : `return (${trimmed});`;
  return new Function('task', code) as (task: ScriptTaskObject) => unknown;
}

type TaskPredicate = (task: VaultTask, scriptTask: ScriptTaskObject) => boolean;

function buildSingleFilter(line: string, now: Date): TaskPredicate | null {
  const raw = line.trim();
  const lower = raw.toLowerCase();

  // Boolean OR / AND of parenthesized filters: (path includes A) OR (path includes B)
  if (/^\(.+\)\s+(OR|AND)\s+\(.+\)$/i.test(raw)) {
    const orParts = raw.split(/\)\s+OR\s+\(/i);
    if (orParts.length > 1) {
      const preds = orParts.map((part) => {
        const clean = part.replace(/^\(/, '').replace(/\)$/, '').trim();
        const p = buildSingleFilter(clean, now);
        if (!p) throw new Error(`Unsupported task filter: ${clean}`);
        return p;
      });
      return (t, st) => preds.some((p) => p(t, st));
    }
    const andParts = raw.split(/\)\s+AND\s+\(/i);
    if (andParts.length > 1) {
      const preds = andParts.map((part) => {
        const clean = part.replace(/^\(/, '').replace(/\)$/, '').trim();
        const p = buildSingleFilter(clean, now);
        if (!p) throw new Error(`Unsupported task filter: ${clean}`);
        return p;
      });
      return (t, st) => preds.every((p) => p(t, st));
    }
  }

  // Match Obsidian Tasks plugin exactly: `done` => task.isDone, `not done` => !task.isDone
  if (lower === 'not done') return (t) => !t.isDone;
  if (lower === 'done') return (t) => t.isDone;

  const statusIs = /^status\.type\s+is\s+(not\s+)?(todo|done|in_progress|cancelled|non_task)$/i.exec(raw);
  if (statusIs) {
    const negated = Boolean(statusIs[1]);
    const target = statusIs[2].toUpperCase();
    return (t) => (negated ? t.statusType !== target : t.statusType === target);
  }

  // Date field filters: due / scheduled / start / done / created
  const noDate = /^no\s+(due|scheduled|start|done|created)\s+date$/i.exec(raw);
  if (noDate) {
    const field = noDate[1].toLowerCase() as 'due' | 'scheduled' | 'start' | 'done' | 'created';
    return (t) => !t[field];
  }
  const hasDate = /^has\s+(due|scheduled|start|done|created)\s+date$/i.exec(raw);
  if (hasDate) {
    const field = hasDate[1].toLowerCase() as 'due' | 'scheduled' | 'start' | 'done' | 'created';
    return (t) => Boolean(t[field]);
  }

  const dateCmp =
    /^(due|scheduled|start|done|created)\s+(on or before|on or after|before|after|on)?\s*(.+)$/i.exec(
      raw,
    );
  if (dateCmp) {
    const field = dateCmp[1].toLowerCase() as 'due' | 'scheduled' | 'start' | 'done' | 'created';
    const op = (dateCmp[2] || 'on').toLowerCase();
    const target = resolveDatePhrase(dateCmp[3], now);
    if (target) {
      return (t) => {
        const val = t[field];
        if (!val) return false;
        if (op === 'before') return val < target;
        if (op === 'after') return val > target;
        if (op === 'on or before') return val <= target;
        if (op === 'on or after') return val >= target;
        return val === target;
      };
    }
  }

  // Tag filters
  const tagsInc = /^tags\s+(do not\s+)?include\s+(.+)$/i.exec(raw);
  if (tagsInc) {
    const negated = Boolean(tagsInc[1]);
    const needle = tagsInc[2].trim().replace(/^#/, '').toLowerCase();
    return (t) => {
      const matched = t.tags.some((tag) => {
        const clean = tag.replace(/^#/, '').toLowerCase();
        return clean === needle || clean.startsWith(`${needle}/`);
      });
      return negated ? !matched : matched;
    };
  }
  if (lower === 'no tags') return (t) => t.tags.length === 0;
  if (lower === 'has tags') return (t) => t.tags.length > 0;

  // Path / folder / filename / description / heading filters
  const textMatch =
    /^(path|folder|filename|description|heading)\s+(does not\s+include|includes)\s+(.+)$/i.exec(
      raw,
    );
  if (textMatch) {
    const field = textMatch[1].toLowerCase();
    const negated = textMatch[2].toLowerCase().startsWith('does not');
    const needle = textMatch[3].trim().toLowerCase();
    return (t, st) => {
      const hay =
        field === 'path'
          ? t.path
          : field === 'folder'
            ? st.file.folder
            : field === 'filename'
              ? st.file.filename
              : field === 'heading'
                ? t.heading
                : t.description;
      const found = hay.toLowerCase().includes(needle);
      return negated ? !found : found;
    };
  }

  // Custom filter by function
  if (/^filter\s+by\s+function\s+/i.test(raw)) {
    const fnBody = raw.replace(/^filter\s+by\s+function\s+/i, '');
    const fn = compileTaskScript(fnBody);
    return (_t, st) => {
      try {
        return Boolean(fn(st));
      } catch {
        return false;
      }
    };
  }

  return null;
}

type TaskComparator = (
  a: VaultTask,
  b: VaultTask,
  sa: ScriptTaskObject,
  sb: ScriptTaskObject,
) => number;

function compareNullableDate(a: string | null, b: string | null): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a.localeCompare(b);
}

function buildSortComparators(line: string): TaskComparator[] {
  const raw = line.trim();
  if (/^sort\s+by\s+function\s+/i.test(raw)) {
    const rest = raw.replace(/^sort\s+by\s+function\s+/i, '');
    const reverse = /\s+reverse$/i.test(rest);
    const fnBody = rest.replace(/\s+reverse$/i, '');
    const fn = compileTaskScript(fnBody);
    return [
      (_a, _b, sa, sb) => {
        let va: unknown;
        let vb: unknown;
        try {
          va = fn(sa);
        } catch {
          va = '';
        }
        try {
          vb = fn(sb);
        } catch {
          vb = '';
        }
        let cmp = 0;
        if (typeof va === 'number' && typeof vb === 'number') cmp = va - vb;
        else cmp = String(va ?? '').localeCompare(String(vb ?? ''));
        return reverse ? -cmp : cmp;
      },
    ];
  }

  const spec = raw.replace(/^sort\s+by\s+/i, '');
  const parts = spec.split(',').map((p) => p.trim()).filter(Boolean);
  return parts.map((part): TaskComparator => {
    const reverse = /\breverse\b/i.test(part);
    const field = part.replace(/\breverse\b/gi, '').trim().toLowerCase();
    return (a, b) => {
      let cmp = 0;
      if (field === 'due') cmp = compareNullableDate(a.due, b.due);
      else if (field === 'scheduled') cmp = compareNullableDate(a.scheduled, b.scheduled);
      else if (field === 'start') cmp = compareNullableDate(a.start, b.start);
      else if (field === 'done') cmp = compareNullableDate(a.done, b.done);
      else if (field === 'created') cmp = compareNullableDate(a.created, b.created);
      else if (field === 'priority') cmp = a.priority - b.priority;
      else if (field === 'path') cmp = a.path.localeCompare(b.path);
      else if (field === 'description') cmp = a.description.localeCompare(b.description);
      else if (field === 'status') cmp = a.statusType.localeCompare(b.statusType);
      return reverse ? -cmp : cmp;
    };
  });
}

type GroupKeyFn = (task: VaultTask, scriptTask: ScriptTaskObject) => string[];

function buildGrouper(line: string): GroupKeyFn {
  const raw = line.trim();
  if (/^group\s+by\s+function\s+/i.test(raw)) {
    const fnBody = raw.replace(/^group\s+by\s+function\s+/i, '');
    const fn = compileTaskScript(fnBody);
    return (_t, st) => {
      try {
        const res = fn(st);
        if (Array.isArray(res)) return res.map((v) => String(v ?? ''));
        return [String(res ?? '')];
      } catch {
        return ['Other'];
      }
    };
  }
  const field = raw.replace(/^group\s+by\s+/i, '').trim().toLowerCase();
  return (t, st) => {
    if (field === 'path' || field === 'filename') return [st.file.filenameWithoutExtension];
    if (field === 'folder') return [st.file.folder || '/'];
    if (field === 'heading') return [t.heading || '(no heading)'];
    if (field === 'due') return [t.due || 'No due date'];
    if (field === 'scheduled') return [t.scheduled || 'No scheduled date'];
    if (field === 'done') return [t.done || 'No done date'];
    if (field === 'tags') return t.tags.length ? t.tags : ['(no tags)'];
    if (field === 'status' || field === 'status.type') return [t.statusType];
    return [''];
  };
}

function groupRecursively(
  tasks: VaultTask[],
  groupers: GroupKeyFn[],
  depth: number,
  scriptMap: Map<string, ScriptTaskObject>,
): TaskGroupNode[] {
  if (depth >= groupers.length) return [];
  const fn = groupers[depth];
  const buckets = new Map<string, VaultTask[]>();
  for (const t of tasks) {
    const st = scriptMap.get(`${t.path}:${t.lineNumber}`)!;
    const keys = fn(t, st);
    for (const k of keys) {
      const label = k || '(none)';
      let list = buckets.get(label);
      if (!list) {
        list = [];
        buckets.set(label, list);
      }
      list.push(t);
    }
  }
  const sortedKeys = Array.from(buckets.keys()).sort((a, b) => a.localeCompare(b));
  return sortedKeys.map((name) => {
    const bucketTasks = buckets.get(name)!;
    if (depth + 1 < groupers.length) {
      return {
        name,
        tasks: [],
        subgroups: groupRecursively(bucketTasks, groupers, depth + 1, scriptMap),
      };
    }
    return { name, tasks: bucketTasks, subgroups: [] };
  });
}

export function executeTasksQuery(
  querySource: string,
  allTasks: VaultTask[],
  now = new Date(),
): TasksQueryResult {
  const display: TaskDisplayOptions = {
    hideBacklinks: false,
    hideDueDate: false,
    hideDoneDate: false,
    hideScheduledDate: false,
    hideEditButton: false,
    hideTags: false,
    hideTaskCount: false,
  };

  const filters: TaskPredicate[] = [];
  const sorters: TaskComparator[] = [];
  const groupers: GroupKeyFn[] = [];
  let limit: number | null = null;

  try {
    const rawLines = querySource.split(/\r?\n/);
    for (const rawLine of rawLines) {
      // Strip optional blockquote prefix `>` inside callouts
      const line = rawLine.replace(/^\s*>\s*/, '').trim();
      if (!line || line.startsWith('#')) continue;
      const lower = line.toLowerCase();

      if (lower === 'hide backlinks' || lower === 'hide backlink') {
        display.hideBacklinks = true;
        continue;
      }
      if (lower === 'hide due date') {
        display.hideDueDate = true;
        continue;
      }
      if (lower === 'hide done date') {
        display.hideDoneDate = true;
        continue;
      }
      if (lower === 'hide scheduled date') {
        display.hideScheduledDate = true;
        continue;
      }
      if (lower === 'hide edit button') {
        display.hideEditButton = true;
        continue;
      }
      if (lower === 'hide tags') {
        display.hideTags = true;
        continue;
      }
      if (lower === 'hide task count') {
        display.hideTaskCount = true;
        continue;
      }
      if (lower === 'short mode' || lower === 'short' || lower.startsWith('show ') || lower.startsWith('hide ')) {
        continue;
      }
      const limitMatch = /^limit\s+(?:to\s+)?(\d+)/i.exec(line);
      if (limitMatch) {
        limit = Number(limitMatch[1]);
        continue;
      }
      if (/^sort\s+by\s+/i.test(line)) {
        sorters.push(...buildSortComparators(line));
        continue;
      }
      if (/^group\s+by\s+/i.test(line)) {
        groupers.push(buildGrouper(line));
        continue;
      }

      const pred = buildSingleFilter(line, now);
      if (pred) {
        filters.push(pred);
      } else {
        throw new Error(`Unsupported tasks directive: "${line}"`);
      }
    }
  } catch (err) {
    return {
      tasks: [],
      groups: [],
      display,
      error: err instanceof Error ? err.message : 'Failed to parse tasks query',
    };
  }

  const scriptMap = buildScriptTaskMap(allTasks);
  let matched = allTasks.filter((t) => {
    const st = scriptMap.get(`${t.path}:${t.lineNumber}`)!;
    return filters.every((f) => f(t, st));
  });

  if (sorters.length > 0) {
    matched = [...matched].sort((a, b) => {
      const sa = scriptMap.get(`${a.path}:${a.lineNumber}`)!;
      const sb = scriptMap.get(`${b.path}:${b.lineNumber}`)!;
      for (const cmp of sorters) {
        const res = cmp(a, b, sa, sb);
        if (res !== 0) return res;
      }
      return a.description.localeCompare(b.description);
    });
  }

  if (limit !== null) {
    matched = matched.slice(0, limit);
  }

  const groups =
    groupers.length > 0
      ? groupRecursively(matched, groupers, 0, scriptMap)
      : [{ name: '', tasks: matched, subgroups: [] }];

  return { tasks: matched, groups, display };
}

/** Toggles a specific task line between `- [ ]` and `- [x]`, adding/removing `✅ YYYY-MM-DD`. */
export function toggleTaskAtLine(
  source: string,
  lineNumber: number,
  todayStr = formatLocalDate(new Date()),
): string {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  if (lineNumber < 0 || lineNumber >= lines.length) return source;
  const line = lines[lineNumber];
  const m = /^([ \t]*(?:>[ \t]*)*(?:[-*+]|\d+\.)\s+\[)(.)(\]\s+)(.*)$/.exec(line);
  if (!m) return source;

  const isCurrentlyDone = m[2] === 'x' || m[2] === 'X';
  if (isCurrentlyDone) {
    const cleaned = m[4].replace(/\s*✅\s*\d{4}-\d{2}-\d{2}/g, '');
    lines[lineNumber] = `${m[1]} ${m[3]}${cleaned}`;
  } else {
    const withoutOldDone = m[4].replace(/\s*✅\s*\d{4}-\d{2}-\d{2}/g, '');
    lines[lineNumber] = `${m[1]}x${m[3]}${withoutOldDone} ✅ ${todayStr}`;
  }
  return lines.join(newline);
}

/** Updates a task's description (and optionally its checkbox symbol) at an exact line number while preserving indentation/blockquote prefix. */
export function editTaskAtLine(
  source: string,
  lineNumber: number,
  nextDescription: string,
  nextSymbol?: string,
): string {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  if (lineNumber < 0 || lineNumber >= lines.length) return source;
  const line = lines[lineNumber];
  const m = /^([ \t]*(?:>[ \t]*)*(?:[-*+]|\d+\.)\s+\[)(.)(\]\s+)(.*)$/.exec(line);
  if (!m) return source;
  const cleanDesc = nextDescription.replace(/\r?\n/g, ' ').trim();
  if (!cleanDesc) return source;
  const sym = nextSymbol ?? m[2];
  lines[lineNumber] = `${m[1]}${sym}${m[3]}${cleanDesc}`;
  return lines.join(newline);
}

/** Cancels a task line (`[-]`) and appends `❌ YYYY-MM-DD` (matching Obsidian Tasks `setCancelledDate`). */
export function cancelTaskAtLine(
  source: string,
  lineNumber: number,
  todayStr = formatLocalDate(new Date()),
): string {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  if (lineNumber < 0 || lineNumber >= lines.length) return source;
  const line = lines[lineNumber];
  const m = /^([ \t]*(?:>[ \t]*)*(?:[-*+]|\d+\.)\s+\[)(.)(\]\s+)(.*)$/.exec(line);
  if (!m) return source;
  const withoutOld = m[4].replace(/\s*❌\s*\d{4}-\d{2}-\d{2}/g, '');
  lines[lineNumber] = `${m[1]}-${m[3]}${withoutOld} ❌ ${todayStr}`;
  return lines.join(newline);
}

/** Adds, updates, or clears the `⏳ YYYY-MM-DD` scheduled date inside a task description string. */
export function setScheduledDateInDescription(
  description: string,
  dateStr: string | null,
): string {
  const stripped = description.replace(/\s*⏳\s*\d{4}-\d{2}-\d{2}/g, '').trim();
  if (!dateStr) return stripped;
  return `${stripped} ⏳ ${dateStr}`;
}

/** Extracts tag names (without leading `#`) from a task description string. */
export function extractTagsFromTaskDescription(description: string): string[] {
  const cleaned = description
    .replace(/`[^`\n]+`/g, '')
    .replace(/\]\([^)\n]+\)/g, ']()')
    .replace(/https?:\/\/[^\s)]+/g, '');
  const tags: string[] = [];
  TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG_RE.exec(cleaned)) !== null) {
    const t = m[2].trim();
    if (t && !tags.some((e) => e.toLowerCase() === t.toLowerCase())) tags.push(t);
  }
  return tags;
}

/** Adds `#tag` to a task description if not already present. */
export function addTagToTaskDescription(description: string, rawTag: string): string {
  const tag = rawTag.replace(/^#/, '').trim();
  if (!tag) return description;
  const existing = extractTagsFromTaskDescription(description);
  if (existing.some((t) => t.toLowerCase() === tag.toLowerCase())) return description;
  return `${description.trim()} #${tag}`.trim();
}

/** Removes `#tag` from a task description without leaving stray double spaces. */
export function removeTagFromTaskDescription(description: string, rawTag: string): string {
  const tag = rawTag.replace(/^#/, '').trim();
  if (!tag) return description;
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[\\s(])#${escaped}(?![\\p{L}\\p{N}_/-])`, 'giu');
  return description
    .replace(re, (_m, prefix: string) => (prefix === '(' ? '(' : ''))
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

