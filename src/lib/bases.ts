import { parse } from 'yaml';
import type { NoteMetadata } from '../types';
import { getNumericValue, hasTag } from './frontmatter';

export interface BaseSortRule {
  property: string;
  direction: 'ASC' | 'DESC';
}

export interface BaseGroupRule {
  property: string;
  direction: 'ASC' | 'DESC';
}

export interface BaseViewDef {
  type: 'table' | 'cards' | string;
  name: string;
  filters?: unknown;
  order: string[];
  sort: BaseSortRule[];
  groupBy?: BaseGroupRule;
  columnSize: Record<string, number>;
}

export interface BaseDefinition {
  filters?: unknown;
  formulas: Record<string, string>;
  views: BaseViewDef[];
  error?: string;
}

export interface EvaluatedRow {
  note: NoteMetadata;
  formulas: Record<string, unknown>;
  groupLabel: string;
}

export interface EvaluatedView {
  view: BaseViewDef;
  rows: EvaluatedRow[];
  columns: string[];
  error?: string;
}

const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function compareNatural(a: string, b: string): number {
  return naturalCollator.compare(a, b);
}

// --- Safe Recursive-Descent Expression Parser & Evaluator (No eval / new Function) ---

type TokenType =
  | 'ident'
  | 'string'
  | 'number'
  | 'op'
  | 'punct'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i++;
      let str = '';
      while (i < input.length && input[i] !== quote) {
        if (input[i] === '\\' && i + 1 < input.length) {
          i++;
          const esc = input[i];
          str += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc;
        } else {
          str += input[i];
        }
        i++;
      }
      if (i >= input.length) throw new Error(`Unterminated string at position ${start}`);
      i++; // closing quote
      tokens.push({ type: 'string', value: str, pos: start });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < input.length && /[0-9.]/.test(input[i])) i++;
      tokens.push({ type: 'number', value: input.slice(start, i), pos: start });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < input.length && /[A-Za-z0-9_$-]/.test(input[i])) {
        // Don't swallow '-' as part of identifier if surrounded by spaces or followed by digit/quote
        if (input[i] === '-') {
          // Only keep '-' inside identifier if it's not subtraction (e.g. a-b vs a - b)
          // Actually in Bases, bare property names might be hyphenated? Wait: `now() - "14d"` has spaces,
          // while `decide_by` uses underscore. Stop at '-' so `a-b` parses as subtraction safely.
          break;
        }
        i++;
      }
      tokens.push({ type: 'ident', value: input.slice(start, i), pos: start });
      continue;
    }
    const two = input.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two, pos: i });
      i += 2;
      continue;
    }
    if (['!', '<', '>', '+', '-', '*', '/'].includes(ch)) {
      tokens.push({ type: 'op', value: ch, pos: i });
      i++;
      continue;
    }
    if (['(', ')', '[', ']', '.', ','].includes(ch)) {
      tokens.push({ type: 'punct', value: ch, pos: i });
      i++;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" at position ${i} in "${input}"`);
  }
  tokens.push({ type: 'eof', value: '', pos: input.length });
  return tokens;
}

type Expr =
  | { kind: 'literal'; value: unknown }
  | { kind: 'ident'; name: string }
  | { kind: 'unary'; op: string; arg: Expr }
  | { kind: 'binary'; op: string; left: Expr; right: Expr }
  | { kind: 'member'; object: Expr; property: string }
  | { kind: 'index'; object: Expr; index: Expr }
  | { kind: 'call'; callee: Expr; args: Expr[] };

class ExprParser {
  private tokens: Token[];
  private pos = 0;

  constructor(input: string) {
    this.tokens = tokenize(input);
  }

  private peek(): Token {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    return this.tokens[this.pos++];
  }

  private match(type: TokenType, value?: string): boolean {
    const t = this.peek();
    if (t.type !== type) return false;
    if (value !== undefined && t.value !== value) return false;
    this.pos++;
    return true;
  }

  parse(): Expr {
    const expr = this.parseOr();
    if (this.peek().type !== 'eof') {
      throw new Error(`Unexpected token "${this.peek().value}"`);
    }
    return expr;
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.match('op', '||')) {
      left = { kind: 'binary', op: '||', left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseEquality();
    while (this.match('op', '&&')) {
      left = { kind: 'binary', op: '&&', left, right: this.parseEquality() };
    }
    return left;
  }

  private parseEquality(): Expr {
    let left = this.parseComparison();
    while (this.peek().type === 'op' && (this.peek().value === '==' || this.peek().value === '!=')) {
      const op = this.consume().value;
      left = { kind: 'binary', op, left, right: this.parseComparison() };
    }
    return left;
  }

  private parseComparison(): Expr {
    let left = this.parseAdditive();
    while (
      this.peek().type === 'op' &&
      ['<', '<=', '>', '>='].includes(this.peek().value)
    ) {
      const op = this.consume().value;
      left = { kind: 'binary', op, left, right: this.parseAdditive() };
    }
    return left;
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiplicative();
    while (this.peek().type === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.consume().value;
      left = { kind: 'binary', op, left, right: this.parseMultiplicative() };
    }
    return left;
  }

  private parseMultiplicative(): Expr {
    let left = this.parseUnary();
    while (this.peek().type === 'op' && (this.peek().value === '*' || this.peek().value === '/')) {
      const op = this.consume().value;
      left = { kind: 'binary', op, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): Expr {
    if (this.peek().type === 'op' && (this.peek().value === '!' || this.peek().value === '-')) {
      const op = this.consume().value;
      return { kind: 'unary', op, arg: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let expr = this.parsePrimary();
    while (true) {
      if (this.match('punct', '.')) {
        const prop = this.consume();
        if (prop.type !== 'ident') throw new Error(`Expected property name after '.'`);
        expr = { kind: 'member', object: expr, property: prop.value };
      } else if (this.match('punct', '[')) {
        const index = this.parseOr();
        if (!this.match('punct', ']')) throw new Error(`Expected ']'`);
        expr = { kind: 'index', object: expr, index };
      } else if (this.match('punct', '(')) {
        const args: Expr[] = [];
        if (!this.match('punct', ')')) {
          do {
            args.push(this.parseOr());
          } while (this.match('punct', ','));
          if (!this.match('punct', ')')) throw new Error(`Expected ')'`);
        }
        expr = { kind: 'call', callee: expr, args };
      } else {
        break;
      }
    }
    return expr;
  }

  private parsePrimary(): Expr {
    const t = this.peek();
    if (t.type === 'string') {
      this.consume();
      return { kind: 'literal', value: t.value };
    }
    if (t.type === 'number') {
      this.consume();
      return { kind: 'literal', value: Number(t.value) };
    }
    if (t.type === 'ident') {
      this.consume();
      if (t.value === 'true') return { kind: 'literal', value: true };
      if (t.value === 'false') return { kind: 'literal', value: false };
      if (t.value === 'null') return { kind: 'literal', value: null };
      return { kind: 'ident', name: t.value };
    }
    if (this.match('punct', '(')) {
      const inner = this.parseOr();
      if (!this.match('punct', ')')) throw new Error(`Expected ')'`);
      return inner;
    }
    throw new Error(`Unexpected token "${t.value || t.type}"`);
  }
}

const exprCache = new Map<string, Expr>();
function compileExpr(source: string): Expr {
  let cached = exprCache.get(source);
  if (!cached) {
    cached = new ExprParser(source).parse();
    exprCache.set(source, cached);
  }
  return cached;
}

class BaseDate {
  readonly ms: number;
  constructor(ms: number) {
    this.ms = ms;
  }
  valueOf() {
    return this.ms;
  }
  toString() {
    return new Date(this.ms).toISOString().slice(0, 10);
  }
}

function parseDurationMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w|M|y)$/.exec(value.trim());
  if (!m) return null;
  const amount = Number(m[1]);
  const unit = m[2];
  const factors: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 3600 * 1000,
    d: 86400 * 1000,
    w: 7 * 86400 * 1000,
    M: 30 * 86400 * 1000,
    y: 365 * 86400 * 1000,
  };
  return amount * factors[unit];
}

function formatRelativeTime(ms: number, nowMs: number): string {
  const diff = nowMs - ms;
  const abs = Math.abs(diff);
  const future = diff < 0;
  const mins = Math.round(abs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return future ? `in ${mins}m` : `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return future ? `in ${hours}h` : `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return future ? `in ${days}d` : `${days}d ago`;
  const months = Math.round(days / 30);
  if (months < 12) return future ? `in ${months}mo` : `${months}mo ago`;
  const years = Math.round(days / 365);
  return future ? `in ${years}y` : `${years}y ago`;
}

function toComparable(val: unknown): unknown {
  if (val instanceof BaseDate) return val.ms;
  if (val instanceof Date) return val.getTime();
  return val;
}

function toTimestamp(val: unknown): number | null {
  if (val instanceof BaseDate) return val.ms;
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'number') return val;
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val.trim())) {
    const parsed = Date.parse(val.trim());
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

class FileProxy {
  readonly note: NoteMetadata;
  constructor(note: NoteMetadata) {
    this.note = note;
  }
}

interface EvalContext {
  note: NoteMetadata;
  formulas: Record<string, unknown>;
  allNotesByLookup: Map<string, NoteMetadata>;
  nowMs: number;
  localValue?: unknown;
}

function resolveLinkToNote(
  linkStr: string,
  lookup: Map<string, NoteMetadata>,
): NoteMetadata | null {
  const clean = linkStr
    .replace(/^\[\[/, '')
    .replace(/\]\]$/, '')
    .split('|')[0]
    .split('#')[0]
    .trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  return (
    lookup.get(lower) ??
    lookup.get(`${lower}.md`) ??
    lookup.get(lower.split('/').pop() ?? '') ??
    null
  );
}

function getFileProperty(note: NoteMetadata, prop: string): unknown {
  switch (prop) {
    case 'name':
      return note.name;
    case 'basename':
      return note.basename;
    case 'path':
      return note.path;
    case 'folder':
      return note.folder;
    case 'ext':
      return note.ext;
    case 'size':
      return note.size;
    case 'ctime':
      return new BaseDate(note.ctime || note.mtime);
    case 'mtime':
      return new BaseDate(note.mtime);
    case 'tags':
      return note.tags;
    case 'links':
      return note.links;
    case 'properties':
      return note.properties;
    default:
      return undefined;
  }
}

function evalExpr(expr: Expr, ctx: EvalContext): unknown {
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'ident': {
      if (expr.name === 'file') return new FileProxy(ctx.note);
      if (expr.name === 'note') return ctx.note.properties;
      if (expr.name === 'formula') return ctx.formulas;
      if (expr.name === 'value') return ctx.localValue;
      // Bare frontmatter property name (Obsidian Bases shorthand)
      if (expr.name in ctx.note.properties) return ctx.note.properties[expr.name];
      return undefined;
    }
    case 'unary': {
      const val = evalExpr(expr.arg, ctx);
      if (expr.op === '!') return !val;
      if (expr.op === '-') return -(Number(val) || 0);
      throw new Error(`Unsupported unary operator: ${expr.op}`);
    }
    case 'binary': {
      if (expr.op === '&&') return Boolean(evalExpr(expr.left, ctx)) && Boolean(evalExpr(expr.right, ctx));
      if (expr.op === '||') return Boolean(evalExpr(expr.left, ctx)) || Boolean(evalExpr(expr.right, ctx));
      const left = evalExpr(expr.left, ctx);
      const right = evalExpr(expr.right, ctx);
      if (expr.op === '==') return toComparable(left) === toComparable(right);
      if (expr.op === '!=') return toComparable(left) !== toComparable(right);
      if (expr.op === '-' || expr.op === '+') {
        const leftTs = left instanceof BaseDate ? left.ms : null;
        const dur = parseDurationMs(right);
        if (leftTs !== null && dur !== null) {
          return new BaseDate(expr.op === '-' ? leftTs - dur : leftTs + dur);
        }
        if (expr.op === '+' && (typeof left === 'string' || typeof right === 'string')) {
          return `${left ?? ''}${right ?? ''}`;
        }
        const ln = getNumericValue(left);
        const rn = getNumericValue(right);
        if (ln !== null && rn !== null) return expr.op === '+' ? ln + rn : ln - rn;
        return NaN;
      }
      if (expr.op === '*' || expr.op === '/') {
        const ln = getNumericValue(left);
        const rn = getNumericValue(right);
        if (ln === null || rn === null) return NaN;
        return expr.op === '*' ? ln * rn : rn === 0 ? NaN : ln / rn;
      }
      // Comparisons: <, <=, >, >=
      const lt = toTimestamp(left);
      const rt = toTimestamp(right);
      if (lt !== null && rt !== null && (left instanceof BaseDate || right instanceof BaseDate)) {
        if (expr.op === '<') return lt < rt;
        if (expr.op === '<=') return lt <= rt;
        if (expr.op === '>') return lt > rt;
        if (expr.op === '>=') return lt >= rt;
      }
      const ln = getNumericValue(left);
      const rn = getNumericValue(right);
      if (typeof left === 'number' || typeof right === 'number') {
        if (ln === null || rn === null) return false;
        if (expr.op === '<') return ln < rn;
        if (expr.op === '<=') return ln <= rn;
        if (expr.op === '>') return ln > rn;
        if (expr.op === '>=') return ln >= rn;
      }
      if (ln !== null && rn !== null) {
        if (expr.op === '<') return ln < rn;
        if (expr.op === '<=') return ln <= rn;
        if (expr.op === '>') return ln > rn;
        if (expr.op === '>=') return ln >= rn;
      }
      if (left == null || right == null) return false;
      const ls = String(left);
      const rs = String(right);
      if (expr.op === '<') return ls < rs;
      if (expr.op === '<=') return ls <= rs;
      if (expr.op === '>') return ls > rs;
      if (expr.op === '>=') return ls >= rs;
      return false;
    }
    case 'member': {
      const target = evalExpr(expr.object, ctx);
      if (target == null) return undefined;
      if (target instanceof FileProxy) return getFileProperty(target.note, expr.property);
      if (Array.isArray(target) && expr.property === 'length') return target.length;
      if (typeof target === 'object') {
        return (target as Record<string, unknown>)[expr.property];
      }
      return undefined;
    }
    case 'index': {
      const target = evalExpr(expr.object, ctx);
      const idx = evalExpr(expr.index, ctx);
      if (target == null) return undefined;
      if (Array.isArray(target) && typeof idx === 'number') return target[idx];
      if (typeof target === 'object') {
        return (target as Record<string, unknown>)[String(idx)];
      }
      return undefined;
    }
    case 'call': {
      // Global functions: now(), today(), if(cond, a, b), number(x), date(x)
      if (expr.callee.kind === 'ident') {
        const fn = expr.callee.name;
        if (fn === 'now') return new BaseDate(ctx.nowMs);
        if (fn === 'today') {
          const d = new Date(ctx.nowMs);
          d.setHours(0, 0, 0, 0);
          return new BaseDate(d.getTime());
        }
        if (fn === 'if') {
          const cond = evalExpr(expr.args[0], ctx);
          return cond ? evalExpr(expr.args[1], ctx) : evalExpr(expr.args[2], ctx);
        }
        if (fn === 'number') return getNumericValue(evalExpr(expr.args[0], ctx));
        if (fn === 'date') {
          const ts = toTimestamp(evalExpr(expr.args[0], ctx));
          return ts !== null ? new BaseDate(ts) : null;
        }
        throw new Error(`Unsupported Base function: ${fn}()`);
      }

      // Method calls: obj.method(args...)
      if (expr.callee.kind === 'member') {
        const obj = evalExpr(expr.callee.object, ctx);
        const method = expr.callee.property;

        // Higher-order array methods (filter, map) evaluate argument per element with `value` bound
        if (Array.isArray(obj) && (method === 'filter' || method === 'map')) {
          if (expr.args.length < 1) throw new Error(`Array.${method}() requires an expression`);
          if (method === 'filter') {
            return obj.filter((item) => Boolean(evalExpr(expr.args[0], { ...ctx, localValue: item })));
          }
          return obj.map((item) => evalExpr(expr.args[0], { ...ctx, localValue: item }));
        }

        const evalArgs = expr.args.map((a) => evalExpr(a, ctx));

        // FileProxy methods
        if (obj instanceof FileProxy) {
          const note = obj.note;
          if (method === 'hasTag') {
            return evalArgs.some((arg) => hasTag(note.tags, String(arg)));
          }
          if (method === 'hasProperty') {
            return evalArgs.some((arg) => String(arg) in note.properties);
          }
          if (method === 'inFolder') {
            const folderArg = String(evalArgs[0] ?? '').replace(/^\/+|\/+$/g, '');
            if (!folderArg) return true;
            return note.folder === folderArg || note.folder.startsWith(`${folderArg}/`);
          }
          if (method === 'hasLink') {
            const target = String(evalArgs[0] ?? '').toLowerCase();
            return note.links.some((l) => l.toLowerCase() === target);
          }
          throw new Error(`Unsupported file method: file.${method}()`);
        }

        // BaseDate methods
        if (obj instanceof BaseDate) {
          if (method === 'relative') return formatRelativeTime(obj.ms, ctx.nowMs);
          if (method === 'format') return obj.toString();
          throw new Error(`Unsupported date method: .${method}()`);
        }

        // Array methods
        if (Array.isArray(obj)) {
          if (method === 'contains') {
            const needle = evalArgs[0];
            return obj.some((item) =>
              typeof item === 'string' && typeof needle === 'string'
                ? item.toLowerCase() === needle.toLowerCase()
                : item === needle,
            );
          }
          if (method === 'containsAny') {
            return evalArgs.some((needle) =>
              obj.some((item) => String(item).toLowerCase() === String(needle).toLowerCase()),
            );
          }
          if (method === 'unique') {
            return Array.from(new Set(obj));
          }
          if (method === 'slice') {
            return obj.slice(Number(evalArgs[0] ?? 0), evalArgs[1] !== undefined ? Number(evalArgs[1]) : undefined);
          }
          if (method === 'join') {
            return obj.filter((v) => v != null && v !== '').join(String(evalArgs[0] ?? ', '));
          }
          if (method === 'isEmpty') return obj.length === 0;
          throw new Error(`Unsupported list method: .${method}()`);
        }

        // String / Link methods
        if (typeof obj === 'string') {
          if (method === 'startsWith') return obj.startsWith(String(evalArgs[0] ?? ''));
          if (method === 'endsWith') return obj.endsWith(String(evalArgs[0] ?? ''));
          if (method === 'contains') return obj.includes(String(evalArgs[0] ?? ''));
          if (method === 'lower') return obj.toLowerCase();
          if (method === 'upper') return obj.toUpperCase();
          if (method === 'trim') return obj.trim();
          if (method === 'isEmpty') return obj.trim().length === 0;
          if (method === 'asFile') {
            const target = resolveLinkToNote(obj, ctx.allNotesByLookup);
            return target ? new FileProxy(target) : null;
          }
          throw new Error(`Unsupported string method: .${method}()`);
        }

        if (obj == null) {
          if (method === 'isEmpty') return true;
          return null;
        }

        throw new Error(`Unsupported method call: .${method}()`);
      }

      throw new Error('Unsupported function call expression');
    }
  }
}

function evalFilterNode(filter: unknown, ctx: EvalContext): boolean {
  if (filter == null) return true;
  if (typeof filter === 'string') {
    const expr = compileExpr(filter.trim());
    return Boolean(evalExpr(expr, ctx));
  }
  if (typeof filter === 'object' && !Array.isArray(filter)) {
    const obj = filter as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length !== 1) throw new Error('Unsupported filter block structure');
    const op = keys[0];
    const nested = obj[op];
    const items = Array.isArray(nested) ? nested : [nested];
    if (op === 'and') return items.every((item) => evalFilterNode(item, ctx));
    if (op === 'or') return items.some((item) => evalFilterNode(item, ctx));
    if (op === 'not') return !items.some((item) => evalFilterNode(item, ctx));
    throw new Error(`Unsupported filter combinator: ${op}`);
  }
  throw new Error(`Unsupported filter entry: ${String(filter)}`);
}

// Validate filter AST syntax up-front so errors surface even if 0 notes exist
function validateFilterTree(filter: unknown): void {
  if (filter == null) return;
  if (typeof filter === 'string') {
    compileExpr(filter.trim());
    return;
  }
  if (typeof filter === 'object' && !Array.isArray(filter)) {
    const obj = filter as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length !== 1) throw new Error('Unsupported filter block structure');
    const op = keys[0];
    if (!['and', 'or', 'not'].includes(op)) {
      throw new Error(`Unsupported filter combinator: ${op}`);
    }
    const nested = obj[op];
    const items = Array.isArray(nested) ? nested : [nested];
    for (const item of items) validateFilterTree(item);
    return;
  }
  throw new Error(`Unsupported filter entry: ${String(filter)}`);
}

export function parseBaseFile(source: string): BaseDefinition {
  try {
    const parsed = parse(source) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { formulas: {}, views: [], error: 'Base file is empty or invalid YAML.' };
    }
    const formulas: Record<string, string> = {};
    if (parsed.formulas && typeof parsed.formulas === 'object') {
      for (const [k, v] of Object.entries(parsed.formulas as Record<string, unknown>)) {
        if (typeof v === 'string') formulas[k] = v;
      }
    }
    const rawViews = Array.isArray(parsed.views) ? parsed.views : [];
    const views: BaseViewDef[] = rawViews.map((raw, idx) => {
      const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const sort: BaseSortRule[] = Array.isArray(v.sort)
        ? v.sort
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
            .map((s) => ({
              property: String(s.property ?? ''),
              direction: String(s.direction ?? 'ASC').toUpperCase() === 'DESC' ? 'DESC' : 'ASC',
            }))
        : [];
      let groupBy: BaseGroupRule | undefined;
      if (v.groupBy && typeof v.groupBy === 'object') {
        const gb = v.groupBy as Record<string, unknown>;
        if (gb.property) {
          groupBy = {
            property: String(gb.property),
            direction: String(gb.direction ?? 'ASC').toUpperCase() === 'DESC' ? 'DESC' : 'ASC',
          };
        }
      }
      const columnSize: Record<string, number> = {};
      if (v.columnSize && typeof v.columnSize === 'object') {
        for (const [ck, cv] of Object.entries(v.columnSize as Record<string, unknown>)) {
          const n = Number(cv);
          if (Number.isFinite(n)) columnSize[ck] = n;
        }
      }
      return {
        type: String(v.type ?? 'table'),
        name: String(v.name ?? `View ${idx + 1}`),
        filters: v.filters,
        order: Array.isArray(v.order) ? v.order.map(String) : [],
        sort,
        groupBy,
        columnSize,
      };
    });

    if (views.length === 0) {
      views.push({
        type: 'table',
        name: 'Table',
        order: ['file.name'],
        sort: [],
        columnSize: {},
      });
    }

    return {
      filters: parsed.filters,
      formulas,
      views,
    };
  } catch (err) {
    return {
      formulas: {},
      views: [],
      error: err instanceof Error ? err.message : 'Failed to parse .base file.',
    };
  }
}

export function buildNoteLookup(notes: NoteMetadata[]): Map<string, NoteMetadata> {
  const map = new Map<string, NoteMetadata>();
  for (const n of notes) {
    map.set(n.path.toLowerCase(), n);
    if (!map.has(n.name.toLowerCase())) map.set(n.name.toLowerCase(), n);
    if (!map.has(n.basename.toLowerCase())) map.set(n.basename.toLowerCase(), n);
  }
  return map;
}

export function getRowPropertyValue(
  row: { note: NoteMetadata; formulas: Record<string, unknown> },
  property: string,
): unknown {
  if (property.startsWith('formula.')) {
    return row.formulas[property.slice('formula.'.length)];
  }
  if (property.startsWith('note.')) {
    return row.note.properties[property.slice('note.'.length)];
  }
  if (property.startsWith('file.')) {
    const key = property.slice('file.'.length);
    if (key === 'ctime') {
      // Mirror Leaf Reader: when filesystem birth time equals/lags created date, prefer created if ctime unavailable
      return row.note.ctime || row.note.mtime;
    }
    const val = getFileProperty(row.note, key);
    return val instanceof BaseDate ? val.ms : val;
  }
  return row.note.properties[property];
}

function isRatingProperty(prop: string): boolean {
  const clean = prop.replace(/^note\./, '');
  return clean === 'rating 1-7' || clean === 'rating';
}

function compareRowProperty(
  a: EvaluatedRow,
  b: EvaluatedRow,
  property: string,
  direction: 'ASC' | 'DESC',
): number {
  const clean = property.replace(/^note\./, '');
  let cmp = 0;

  if (isRatingProperty(clean)) {
    const an = getNumericValue(a.note.properties[clean]);
    const bn = getNumericValue(b.note.properties[clean]);
    // Missing ratings stay last in either direction (matching Leaf Reader)
    if (an === null) return bn === null ? 0 : 1;
    if (bn === null) return -1;
    cmp = an - bn;
  } else if (property === 'file.ctime') {
    const ac = a.note.created || new Date(a.note.ctime || a.note.mtime).toISOString().slice(0, 10);
    const bc = b.note.created || new Date(b.note.ctime || b.note.mtime).toISOString().slice(0, 10);
    cmp = ac.localeCompare(bc);
    if (cmp === 0) cmp = (a.note.ctime || a.note.mtime) - (b.note.ctime || b.note.mtime);
  } else if (property === 'file.mtime') {
    cmp = a.note.mtime - b.note.mtime;
  } else if (property === 'file.name' || property === 'file.basename') {
    cmp = compareNatural(a.note.basename, b.note.basename);
  } else {
    const av = getRowPropertyValue(a, property);
    const bv = getRowPropertyValue(b, property);
    if (av == null || av === '') return bv == null || bv === '' ? 0 : 1;
    if (bv == null || bv === '') return -1;
    const an = getNumericValue(av);
    const bn = getNumericValue(bv);
    if (an !== null && bn !== null) {
      cmp = an - bn;
    } else {
      cmp = compareNatural(String(av), String(bv));
    }
  }

  return direction === 'DESC' ? -cmp : cmp;
}

export function formatGroupLabel(row: EvaluatedRow, property: string): string {
  const clean = property.replace(/^note\./, '');
  if (clean === 'created') {
    return row.note.created || 'No creation date';
  }
  if (isRatingProperty(clean)) {
    const num = getNumericValue(row.note.properties[clean]);
    if (num === null) return 'No rating';
    return `Rating ${num}${clean === 'rating 1-7' ? '/7' : ''}`;
  }
  const val = getRowPropertyValue(row, property);
  if (val == null || val === '') return `No ${clean}`;
  return String(val);
}

export function evaluateBaseView(
  base: BaseDefinition,
  viewIndex: number,
  notes: NoteMetadata[],
  allNotesLookup?: Map<string, NoteMetadata>,
  nowMs = Date.now(),
): EvaluatedView {
  const view = base.views[viewIndex] ?? base.views[0];
  if (!view) {
    return {
      view: { type: 'table', name: 'Empty', order: ['file.name'], sort: [], columnSize: {} },
      rows: [],
      columns: ['file.name'],
      error: base.error ?? 'No views defined in this Base.',
    };
  }
  if (base.error) {
    return { view, rows: [], columns: view.order.length ? view.order : ['file.name'], error: base.error };
  }

  try {
    validateFilterTree(base.filters);
    validateFilterTree(view.filters);
    for (const fExpr of Object.values(base.formulas)) {
      compileExpr(fExpr.trim());
    }
  } catch (err) {
    return {
      view,
      rows: [],
      columns: view.order.length ? view.order : ['file.name'],
      error: err instanceof Error ? err.message : 'Unsupported Base expression',
    };
  }

  const lookup = allNotesLookup ?? buildNoteLookup(notes);
  const rows: EvaluatedRow[] = [];

  try {
    for (const note of notes) {
      if (note.problem) continue;
      const formulas: Record<string, unknown> = {};
      const ctx: EvalContext = { note, formulas, allNotesByLookup: lookup, nowMs };

      if (!evalFilterNode(base.filters, ctx)) continue;
      if (!evalFilterNode(view.filters, ctx)) continue;

      for (const [fKey, fSrc] of Object.entries(base.formulas)) {
        formulas[fKey] = evalExpr(compileExpr(fSrc.trim()), ctx);
      }

      const row: EvaluatedRow = { note, formulas, groupLabel: '' };
      if (view.groupBy) {
        row.groupLabel = formatGroupLabel(row, view.groupBy.property);
      }
      rows.push(row);
    }
  } catch (err) {
    return {
      view,
      rows: [],
      columns: view.order.length ? view.order : ['file.name'],
      error: err instanceof Error ? err.message : 'Error evaluating Base filter',
    };
  }

  rows.sort((a, b) => {
    if (view.groupBy) {
      const g = compareRowProperty(a, b, view.groupBy.property, view.groupBy.direction);
      if (g !== 0) return g;
    }
    for (const rule of view.sort) {
      const s = compareRowProperty(a, b, rule.property, rule.direction);
      if (s !== 0) return s;
    }
    return compareNatural(a.note.basename, b.note.basename);
  });

  const columns =
    view.order.length > 0
      ? view.order
      : ['file.name', 'tags', 'rating 1-7', 'created'];

  return { view, rows, columns };
}

export const DEFAULT_CLIPPINGS_BASE = `views:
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
`;

export const DEFAULT_RATED_BASE = `views:
  - type: table
    name: Rated
    filters:
      and:
        - file.hasProperty("rating 1-7")
        - note["rating 1-7"] > 3
    groupBy:
      property: rating 1-7
      direction: DESC
    sort:
      - property: file.mtime
        direction: DESC
`;

/** Extracts folder scopes from a Base definition (e.g. `file.inFolder("Resources/Books")`, `file.folder == "Events"`) so Browser Mode only scans the needed folders. */
export function extractBaseFolders(base: BaseDefinition): string[] {
  const folders = new Set<string>();
  const scan = (node: unknown) => {
    if (!node) return;
    if (typeof node === 'string') {
      const inFolderRe = /file\.inFolder\(\s*["']([^"']+)["']\s*\)/g;
      let m: RegExpExecArray | null;
      while ((m = inFolderRe.exec(node)) !== null) folders.add(m[1].replace(/^\/+|\/+$/g, ''));
      const eqFolderRe = /file\.folder\s*==\s*["']([^"']+)["']/g;
      while ((m = eqFolderRe.exec(node)) !== null) folders.add(m[1].replace(/^\/+|\/+$/g, ''));
    } else if (Array.isArray(node)) {
      for (const item of node) scan(item);
    } else if (typeof node === 'object') {
      for (const val of Object.values(node as Record<string, unknown>)) scan(val);
    }
  };
  scan(base.filters);
  for (const v of base.views) scan(v.filters);
  return Array.from(folders);
}

/** Builds the combined Clippings views (Unread, All, Rated) just like Leaf Reader. */
export function buildClippingsBaseDefinition(
  clippingsBaseSource?: string | null,
  ratedBaseSource?: string | null,
): BaseDefinition {
  const base = parseBaseFile(clippingsBaseSource || DEFAULT_CLIPPINGS_BASE);
  if (base.error) return base;

  const hasRated = base.views.some((v) => v.name.toLowerCase() === 'rated');
  if (!hasRated) {
    const ratedParsed = parseBaseFile(ratedBaseSource || DEFAULT_RATED_BASE);
    if (!ratedParsed.error && ratedParsed.views.length > 0) {
      const ratedView: BaseViewDef = {
        ...ratedParsed.views[0],
        name: 'Rated',
        groupBy: ratedParsed.views[0].groupBy ?? { property: 'rating 1-7', direction: 'DESC' },
      };
      base.views.push(ratedView);
    }
  }
  return base;
}
