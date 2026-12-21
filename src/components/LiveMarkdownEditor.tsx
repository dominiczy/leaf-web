import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import {
  EditorSelection,
  EditorState,
  Prec,
  RangeSetBuilder,
  StateEffect,
  StateField,
  Transaction,
  type ChangeSpec,
  type Range,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
  keymap,
  placeholder,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
} from '@codemirror/commands';
import {
  codeFolding,
  foldEffect,
  foldKeymap,
  foldService,
  foldable,
  foldedRanges,
  indentUnit,
  unfoldEffect,
} from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import type { VaultAdapter, VaultEntry, VaultTask } from '../types';
import { buildNoteHref, buildTargetHref, slugifyHeading } from '../lib/markdown';
import {
  applySuggestionToText,
  detectSuggestTrigger,
  rankNoteSuggestions,
  rankTagSuggestions,
  type SuggestItem,
  type SuggestTrigger,
} from '../lib/editorSuggest';
import { formatLocalDate } from '../lib/tasks';
import { isModifiedClick, resolveVaultTarget } from '../lib/vaultUtils';
import { EditorSuggestMenu } from './EditorSuggestMenu';
import { TasksBlockView } from './TasksBlockView';

interface LiveCallbacks {
  adapter: VaultAdapter;
  currentFolder: string;
  entries: VaultEntry[];
  allTasks: VaultTask[];
  tasksIndexing: boolean;
  suggestedNoteTags?: string[];
  suggestedTaskTags?: string[];
  onChange: (nextBody: string, immediate?: boolean) => void;
  onNavigateWikilink: (target: string) => void;
  onNavigatePath: (path: string, heading?: string | null, line?: number | null) => void;
  onOpenDailyDate: (dateStr: string) => void;
  onToggleVaultTask: (task: VaultTask) => Promise<void>;
  onEditVaultTask?: (task: VaultTask, nextDescription: string) => Promise<void>;
  onCancelVaultTask?: (task: VaultTask) => Promise<void>;
  onScanTasks?: () => void;
}

export interface LiveScrollTarget {
  line?: number | null;
  heading?: string | null;
  nonce: number;
}

interface LiveMarkdownEditorProps extends LiveCallbacks {
  notePath: string;
  body: string;
  fontClass: string;
  fontSize: number;
  lineWidth: number;
  scrollTarget?: LiveScrollTarget | null;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;
const LIST_LINE_RE = /^([ \t]*)(?:([-*+])|(\d+)\.)(\s+)(.*)$/;
const TASK_LINE_RE = /^([ \t]*(?:>[ \t]*)*)(?:[-*+]|\d+\.)\s+\[(.)\](\s+)(.*)$/;

const refreshWidgetsEffect = StateEffect.define<number>();
const editTasksBlockEffect = StateEffect.define<number | null>();
const highlightLineEffect = StateEffect.define<number | null>();

const highlightLineField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = tr.docChanged ? decos.map(tr.changes) : decos;
    for (const eff of tr.effects) {
      if (eff.is(highlightLineEffect)) {
        if (eff.value == null || eff.value < 0 || eff.value > tr.state.doc.length) {
          next = Decoration.none;
        } else {
          const line = tr.state.doc.lineAt(eff.value);
          next = Decoration.set([
            Decoration.line({ class: 'cm-obs-target-flash' }).range(line.from),
          ]);
        }
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

function selectionTouches(state: EditorState, from: number, to: number): boolean {
  for (const r of state.selection.ranges) {
    if (r.from <= to && r.to >= from) return true;
  }
  return false;
}

function selectionOnLine(state: EditorState, lineFrom: number, lineTo: number): boolean {
  for (const r of state.selection.ranges) {
    if (r.from <= lineTo && r.to >= lineFrom) return true;
  }
  return false;
}

function measureIndentWidth(lineText: string): number {
  let width = 0;
  for (let i = 0; i < lineText.length; i++) {
    const ch = lineText[i];
    if (ch === '\t') width += 4;
    else if (ch === ' ') width += 1;
    else break;
  }
  return width;
}

// --- Obsidian-Style Folding for Bullet Blocks AND Headings ---

const markdownFoldService = foldService.of((state, lineStart, lineEnd) => {
  const doc = state.doc;
  const startLine = doc.lineAt(lineStart);
  const text = startLine.text;

  // 1. Heading fold (# .. ######)
  const headingMatch = /^(#{1,6})\s+/.exec(text);
  if (headingMatch) {
    const level = headingMatch[1].length;
    let lastNonEmpty = startLine.number;
    for (let ln = startLine.number + 1; ln <= doc.lines; ln++) {
      const curText = doc.line(ln).text;
      const nextH = /^(#{1,6})\s+/.exec(curText);
      if (nextH && nextH[1].length <= level) break;
      if (curText.trim().length > 0) lastNonEmpty = ln;
    }
    if (lastNonEmpty > startLine.number) {
      return { from: lineEnd, to: doc.line(lastNonEmpty).to };
    }
    return null;
  }

  // 2. Bullet / numbered / checkbox list item fold (all deeper-indented children)
  if (/^[ \t]*(?:[-*+]|\d+\.)\s+/.test(text)) {
    const baseIndent = measureIndentWidth(text);
    let lastChildLine = startLine.number;
    for (let ln = startLine.number + 1; ln <= doc.lines; ln++) {
      const curText = doc.line(ln).text;
      if (curText.trim().length === 0) continue;
      const curIndent = measureIndentWidth(curText);
      if (curIndent > baseIndent) {
        lastChildLine = ln;
      } else {
        break;
      }
    }
    if (lastChildLine > startLine.number) {
      return { from: lineEnd, to: doc.line(lastChildLine).to };
    }
  }

  return null;
});

// --- Obsidian Keyboard Shortcuts ---

/** Cmd/Ctrl+L: Cycle plain line -> `- [ ] ` -> `- [x]  ✅ YYYY-MM-DD` -> `- [ ] ` and keep cursor after the checkbox. */
function toggleCheckboxCommand(view: EditorView): boolean {
  const { state } = view;
  const today = formatLocalDate(new Date());
  const seenLines = new Set<number>();
  const lineEdits = new Map<
    number,
    { from: number; to: number; insert: string; oldPrefixLen: number; newPrefixLen: number }
  >();

  for (const range of state.selection.ranges) {
    const fromLine = state.doc.lineAt(range.from).number;
    const toLine = state.doc.lineAt(range.to).number;
    for (let ln = fromLine; ln <= toLine; ln++) {
      if (seenLines.has(ln)) continue;
      seenLines.add(ln);
      const line = state.doc.line(ln);
      const text = line.text;

      const taskMatch = TASK_LINE_RE.exec(text);
      if (taskMatch) {
        const isDone = taskMatch[2] === 'x' || taskMatch[2] === 'X';
        const rest = taskMatch[4];
        const prefix = text.slice(0, taskMatch[1].length);
        const bulletAndBracket = text.slice(
          taskMatch[1].length,
          taskMatch[1].length + text.slice(taskMatch[1].length).indexOf('[') + 1,
        );
        const newHead = `${prefix}${bulletAndBracket}${isDone ? ' ' : 'x'}]${taskMatch[3]}`;
        const oldPrefixLen = text.length - rest.length;
        const cleaned = rest.replace(/\s*✅\s*\d{4}-\d{2}-\d{2}/g, '');
        const insert = isDone ? `${newHead}${cleaned}` : `${newHead}${cleaned} ✅ ${today}`;
        lineEdits.set(ln, {
          from: line.from,
          to: line.to,
          insert,
          oldPrefixLen,
          newPrefixLen: newHead.length,
        });
        continue;
      }

      const listMatch = LIST_LINE_RE.exec(text);
      if (listMatch) {
        const marker = listMatch[2] ? listMatch[2] : `${listMatch[3]}.`;
        const newHead = `${listMatch[1]}${marker} [ ] `;
        const oldPrefixLen = text.length - listMatch[5].length;
        lineEdits.set(ln, {
          from: line.from,
          to: line.to,
          insert: `${newHead}${listMatch[5]}`,
          oldPrefixLen,
          newPrefixLen: newHead.length,
        });
        continue;
      }

      const leadingWs = text.match(/^[ \t]*/)?.[0] ?? '';
      const rest = text.slice(leadingWs.length);
      const newHead = `${leadingWs}- [ ] `;
      lineEdits.set(ln, {
        from: line.from,
        to: line.to,
        insert: `${newHead}${rest}`,
        oldPrefixLen: leadingWs.length,
        newPrefixLen: newHead.length,
      });
    }
  }

  if (lineEdits.size === 0) return false;

  const sortedEdits = Array.from(lineEdits.entries()).sort((a, b) => a[0] - b[0]);
  const changes: ChangeSpec[] = sortedEdits.map(([, e]) => ({
    from: e.from,
    to: e.to,
    insert: e.insert,
  }));

  const changeSet = state.changes(changes);
  const mapPosAfterCheckbox = (oldPos: number): number => {
    const line = state.doc.lineAt(oldPos);
    const edit = lineEdits.get(line.number);
    if (!edit) return changeSet.mapPos(oldPos, 1);
    const newLineFrom = changeSet.mapPos(line.from, -1);
    const colInOld = oldPos - line.from;
    const offsetInRest = Math.max(0, colInOld - edit.oldPrefixLen);
    const targetCol = Math.min(edit.insert.length, edit.newPrefixLen + offsetInRest);
    return newLineFrom + targetCol;
  };

  const nextRanges = state.selection.ranges.map((r) =>
    r.empty
      ? EditorSelection.cursor(mapPosAfterCheckbox(r.head))
      : EditorSelection.range(mapPosAfterCheckbox(r.anchor), mapPosAfterCheckbox(r.head)),
  );

  view.dispatch({
    changes: changeSet,
    selection: EditorSelection.create(nextRanges, state.selection.mainIndex),
  });
  return true;
}

/** Wrap or unwrap selection with inline Markdown delimiters (e.g. `**` or `*`). */
function toggleInlineWrap(view: EditorView, marker: string): boolean {
  const { state } = view;
  const len = marker.length;
  const tr = state.changeByRange((range) => {
    const selected = state.doc.sliceString(range.from, range.to);
    const before = state.doc.sliceString(Math.max(0, range.from - len), range.from);
    const after = state.doc.sliceString(range.to, Math.min(state.doc.length, range.to + len));

    if (before === marker && after === marker) {
      return {
        changes: [
          { from: range.from - len, to: range.from, insert: '' },
          { from: range.to, to: range.to + len, insert: '' },
        ],
        range: EditorSelection.range(range.from - len, range.to - len),
      };
    }

    if (selected.startsWith(marker) && selected.endsWith(marker) && selected.length >= len * 2) {
      const unwrapped = selected.slice(len, selected.length - len);
      return {
        changes: { from: range.from, to: range.to, insert: unwrapped },
        range: EditorSelection.range(range.from, range.from + unwrapped.length),
      };
    }

    return {
      changes: { from: range.from, to: range.to, insert: `${marker}${selected}${marker}` },
      range: EditorSelection.range(range.from + len, range.to + len),
    };
  });
  view.dispatch(tr);
  return true;
}

/** Smart Enter continuation for `- `, `- [ ] `, and `1. ` lists (Obsidian behavior). */
function continueListOnEnter(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  // Only handle Enter when cursor is at or after the marker
  const text = line.text;

  // Task line: `- [ ] ...` or `- [x] ...`
  const taskM = /^([ \t]*(?:>[ \t]*)*)([-*+]|\d+\.)\s+\[.\]\s+(.*)$/.exec(text);
  if (taskM) {
    const prefixLen = text.length - taskM[3].length;
    if (sel.head < line.from + prefixLen) return false;
    // Pressing Enter on an empty task item clears the checkbox prefix
    if (taskM[3].trim() === '' && sel.head === line.to) {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: EditorSelection.cursor(line.from),
      });
      return true;
    }
    const nextBullet = /^\d+\.$/.test(taskM[2]) ? `${Number(taskM[2]) + 1}.` : taskM[2];
    const insert = `\n${taskM[1]}${nextBullet} [ ] `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert },
      selection: EditorSelection.cursor(sel.head + insert.length),
    });
    return true;
  }

  // Regular bullet or numbered list line
  const listM = /^([ \t]*(?:>[ \t]*)*)(?:([-*+])|(\d+)\.)\s+(.*)$/.exec(text);
  if (listM) {
    const prefixLen = text.length - listM[4].length;
    if (sel.head < line.from + prefixLen) return false;
    if (listM[4].trim() === '' && sel.head === line.to) {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: EditorSelection.cursor(line.from),
      });
      return true;
    }
    const nextBullet = listM[3] ? `${Number(listM[3]) + 1}.` : listM[2];
    const insert = `\n${listM[1]}${nextBullet} `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert },
      selection: EditorSelection.cursor(sel.head + insert.length),
    });
    return true;
  }

  return false;
}

// --- CodeMirror Widgets ---

function isLineFolded(state: EditorState, lineEnd: number): boolean {
  let found = false;
  foldedRanges(state).between(lineEnd, lineEnd + 1, (from) => {
    if (from === lineEnd) found = true;
  });
  return found;
}

function makeChevronSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('fill', 'none');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M3.25 4.5L6 7.25L8.75 4.5');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.35');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

function attachFoldToggleHandler(
  btn: HTMLElement,
  view: EditorView,
  lineStart: number,
  lineEnd: number,
) {
  btn.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const range = foldable(view.state, lineStart, lineEnd);
    if (!range) return;
    const currentlyFolded = isLineFolded(view.state, lineEnd);
    view.dispatch({
      effects: currentlyFolded ? unfoldEffect.of(range) : foldEffect.of(range),
    });
  });
}

/** Obsidian-style bullet point (`•`) with a subtle hover-only fold chevron right beside it when foldable. */
class BulletWidget extends WidgetType {
  constructor(
    readonly canFold: boolean,
    readonly folded: boolean,
    readonly lineStart: number,
    readonly lineEnd: number,
  ) {
    super();
  }

  eq(other: BulletWidget): boolean {
    return (
      this.canFold === other.canFold &&
      this.folded === other.folded &&
      this.lineStart === other.lineStart &&
      this.lineEnd === other.lineEnd
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span');
    wrap.className = `cm-obs-bullet-wrap ${this.canFold ? 'foldable' : ''} ${this.folded ? 'folded' : ''}`;

    if (this.canFold) {
      const toggle = document.createElement('span');
      toggle.className = `cm-obs-fold-toggle ${this.folded ? 'folded' : ''}`;
      toggle.title = this.folded ? 'Expand' : 'Collapse';
      toggle.appendChild(makeChevronSvg());
      attachFoldToggleHandler(toggle, view, this.lineStart, this.lineEnd);
      wrap.appendChild(toggle);
    }

    const dot = document.createElement('span');
    dot.className = 'cm-obs-bullet-dot';
    wrap.appendChild(dot);

    return wrap;
  }

  ignoreEvent(event: Event): boolean {
    const target = event.target as HTMLElement | null;
    return Boolean(target?.closest('.cm-obs-fold-toggle'));
  }
}

/** Subtle hover-only fold chevron positioned right beside a foldable heading or task parent. */
class LineFoldWidget extends WidgetType {
  constructor(
    readonly folded: boolean,
    readonly lineStart: number,
    readonly lineEnd: number,
  ) {
    super();
  }

  eq(other: LineFoldWidget): boolean {
    return (
      this.folded === other.folded &&
      this.lineStart === other.lineStart &&
      this.lineEnd === other.lineEnd
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const anchor = document.createElement('span');
    anchor.className = `cm-obs-fold-anchor ${this.folded ? 'folded' : ''}`;
    const toggle = document.createElement('span');
    toggle.className = `cm-obs-fold-toggle ${this.folded ? 'folded' : ''}`;
    toggle.title = this.folded ? 'Expand' : 'Collapse';
    toggle.appendChild(makeChevronSvg());
    attachFoldToggleHandler(toggle, view, this.lineStart, this.lineEnd);
    anchor.appendChild(toggle);
    return anchor;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly symbol: string,
    readonly bracketFrom: number,
    readonly cbRef: React.MutableRefObject<LiveCallbacks>,
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return (
      this.checked === other.checked &&
      this.symbol === other.symbol &&
      this.bracketFrom === other.bracketFrom
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'cm-live-checkbox';
    input.checked = this.checked;
    if (this.symbol === '-') input.dataset.status = 'cancelled';
    else if (this.symbol === '/') input.dataset.status = 'in-progress';

    input.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    input.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const line = view.state.doc.lineAt(this.bracketFrom);
      const lineText = line.text;
      const m = /^([ \t]*(?:>[ \t]*)*(?:[-*+]|\d+\.)\s+\[)(.)(\]\s+)(.*)$/.exec(lineText);
      if (!m) return;
      const isDone = m[2] === 'x' || m[2] === 'X';
      const today = formatLocalDate(new Date());
      let nextLine: string;
      if (isDone) {
        const cleaned = m[4].replace(/\s*✅\s*\d{4}-\d{2}-\d{2}/g, '');
        nextLine = `${m[1]} ${m[3]}${cleaned}`;
      } else {
        const withoutOld = m[4].replace(/\s*✅\s*\d{4}-\d{2}-\d{2}/g, '');
        nextLine = `${m[1]}x${m[3]}${withoutOld} ✅ ${today}`;
      }
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: nextLine },
      });
      this.cbRef.current.onChange(view.state.doc.toString(), true);
    });
    return input;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class LinkWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly href: string,
    readonly kind: 'wikilink' | 'daily' | 'external' | 'embed',
    readonly target: string,
    readonly cbRef: React.MutableRefObject<LiveCallbacks>,
  ) {
    super();
  }

  eq(other: LinkWidget): boolean {
    return (
      this.label === other.label &&
      this.href === other.href &&
      this.kind === other.kind &&
      this.target === other.target
    );
  }

  toDOM(): HTMLElement {
    const a = document.createElement('a');
    a.href = this.href;
    a.textContent = this.kind === 'embed' ? `↗ ${this.label}` : this.label;
    a.className =
      this.kind === 'external'
        ? 'cm-live-extlink'
        : this.kind === 'embed'
          ? 'wikilink wikilink-embed'
          : 'wikilink';
    if (this.kind === 'external') {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    a.addEventListener('mousedown', (e) => {
      if (isModifiedClick(e)) return;
      e.stopPropagation();
    });
    a.addEventListener('click', (e) => {
      if (isModifiedClick(e)) return;
      if (this.kind === 'external') return;
      e.preventDefault();
      e.stopPropagation();
      if (this.kind === 'daily') {
        this.cbRef.current.onOpenDailyDate('today');
      } else {
        this.cbRef.current.onNavigateWikilink(this.target);
      }
    });
    return a;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class ImagePreviewWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly isLocal: boolean,
    readonly maxWidth: string | null,
    readonly cbRef: React.MutableRefObject<LiveCallbacks>,
  ) {
    super();
  }

  eq(other: ImagePreviewWidget): boolean {
    return (
      this.src === other.src &&
      this.alt === other.alt &&
      this.isLocal === other.isLocal &&
      this.maxWidth === other.maxWidth
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-image-wrap';
    const img = document.createElement('img');
    img.className = 'cm-live-image';
    img.alt = this.alt;
    img.loading = 'lazy';
    if (this.maxWidth) img.style.maxWidth = `${this.maxWidth}px`;
    img.addEventListener('load', () => view.requestMeasure());
    wrap.appendChild(img);

    if (!this.isLocal) {
      img.src = this.src;
    } else {
      const { adapter, entries, currentFolder } = this.cbRef.current;
      const resolved = resolveVaultTarget(this.src, entries, currentFolder);
      if (resolved.path) {
        void adapter.getAssetUrl(resolved.path).then((url) => {
          if (url) img.src = url;
        });
      } else {
        img.alt = `[Image not found: ${this.src}]`;
      }
    }
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class TasksBlockWidget extends WidgetType {
  private root: Root | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private unregister: (() => void) | null = null;

  constructor(
    readonly query: string,
    readonly blockIndex: number,
    readonly cbRef: React.MutableRefObject<LiveCallbacks>,
    readonly registryRef: React.MutableRefObject<Set<() => void>>,
  ) {
    super();
  }

  eq(other: TasksBlockWidget): boolean {
    return this.query === other.query && this.blockIndex === other.blockIndex;
  }

  toDOM(view: EditorView): HTMLElement {
    const host = document.createElement('div');
    host.className = 'cm-live-tasks-host';

    const editOverlayBtn = document.createElement('button');
    editOverlayBtn.type = 'button';
    editOverlayBtn.className = 'cm-live-tasks-edit-btn';
    editOverlayBtn.textContent = 'Edit block';
    editOverlayBtn.title = 'Edit raw ```tasks query block';
    editOverlayBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const livePos = view.posAtDOM(host);
      view.dispatch({
        effects: editTasksBlockEffect.of(livePos),
        selection: EditorSelection.cursor(Math.min(livePos + 1, view.state.doc.length)),
        scrollIntoView: true,
      });
      view.focus();
    });

    const mount = document.createElement('div');
    host.appendChild(mount);
    host.appendChild(editOverlayBtn);

    // Keep CodeMirror's height map accurate AND preserve scroll position if a tasks widget above the viewport grows/shrinks
    let lastHeight = 0;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        const nextHeight = host.getBoundingClientRect().height;
        const delta = nextHeight - lastHeight;
        if (lastHeight > 0 && Math.abs(delta) >= 1) {
          const scrollContainer = host.closest('.reader-scroll') as HTMLElement | null;
          if (scrollContainer && scrollContainer.scrollTop > 0) {
            const containerTop = scrollContainer.getBoundingClientRect().top;
            const hostBottom = host.getBoundingClientRect().bottom;
            if (hostBottom < containerTop + 120) {
              scrollContainer.scrollTop = Math.max(0, scrollContainer.scrollTop + delta);
            }
          }
        }
        if (Math.abs(delta) >= 1) {
          lastHeight = nextHeight;
          view.requestMeasure();
        }
      });
      this.resizeObserver.observe(host);
    }

    this.root = createRoot(mount);
    const renderInPlace = () => {
      if (!this.root) return;
      const cb = this.cbRef.current;
      this.root.render(
        <TasksBlockView
          query={this.query}
          allTasks={cb.allTasks}
          indexing={cb.tasksIndexing}
          entries={cb.entries}
          suggestedTaskTags={cb.suggestedTaskTags}
          suggestedNoteTags={cb.suggestedNoteTags}
          onScanTasks={cb.onScanTasks}
          onToggleTask={cb.onToggleVaultTask}
          onEditTask={cb.onEditVaultTask}
          onCancelTask={cb.onCancelVaultTask}
          onNavigatePath={cb.onNavigatePath}
          onNavigateWikilink={cb.onNavigateWikilink}
        />,
      );
    };

    renderInPlace();
    this.registryRef.current.add(renderInPlace);
    this.unregister = () => {
      this.registryRef.current.delete(renderInPlace);
    };

    return host;
  }

  destroy(): void {
    this.unregister?.();
    this.unregister = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    const r = this.root;
    this.root = null;
    if (r) {
      queueMicrotask(() => r.unmount());
    }
  }

  ignoreEvent(): boolean {
    return true;
  }
}

// --- Block Decorations StateField (Tasks Blocks + Inline Image Previews) ---

function createBlockField(
  cbRef: React.MutableRefObject<LiveCallbacks>,
  registryRef: React.MutableRefObject<Set<() => void>>,
) {
  interface BlockFieldState {
    decorations: DecorationSet;
    editingBlockFrom: number | null;
  }

  const computeDecorations = (
    state: EditorState,
    editingBlockFrom: number | null,
  ): { decorations: DecorationSet; editingBlockFrom: number | null } => {
    const decos: Range<Decoration>[] = [];
    const doc = state.doc;
    const totalLines = doc.lines;
    let i = 1;
    let tasksBlockIndex = 0;
    let nextEditingBlockFrom = editingBlockFrom;

    while (i <= totalLines) {
      const line = doc.line(i);
      const tasksStart = /^([ \t]*(?:>[ \t]*)?)(?:```|~~~)tasks[ \t]*$/.exec(line.text);
      if (tasksStart) {
        const prefix = tasksStart[1];
        const queryLines: string[] = [];
        let endLineNum = -1;
        for (let j = i + 1; j <= totalLines; j++) {
          const cur = doc.line(j);
          const stripped =
            prefix && cur.text.startsWith(prefix)
              ? cur.text.slice(prefix.length)
              : cur.text.trim();
          if (/^(?:```|~~~)[ \t]*$/.test(stripped)) {
            endLineNum = j;
            break;
          }
          queryLines.push(cur.text);
        }
        if (endLineNum > 0) {
          const curBlockIndex = tasksBlockIndex++;
          const blockFrom = line.from;
          const blockTo = doc.line(endLineNum).to;
          const isExplicitlyEditing =
            nextEditingBlockFrom !== null &&
            nextEditingBlockFrom >= blockFrom &&
            nextEditingBlockFrom <= blockTo;

          if (isExplicitlyEditing && !selectionTouches(state, blockFrom, blockTo)) {
            // Cursor moved out of the tasks block — re-render the live widget!
            nextEditingBlockFrom = null;
          }

          const shouldUnwrap =
            nextEditingBlockFrom !== null &&
            nextEditingBlockFrom >= blockFrom &&
            nextEditingBlockFrom <= blockTo;

          if (!shouldUnwrap) {
            decos.push(
              Decoration.replace({
                widget: new TasksBlockWidget(
                  queryLines.join('\n'),
                  curBlockIndex,
                  cbRef,
                  registryRef,
                ),
                block: true,
              }).range(blockFrom, blockTo),
            );
          }
          i = endLineNum + 1;
          continue;
        }
      }

      // Skip inside non-tasks fenced code blocks
      if (/^[ \t]*(?:>[ \t]*)?(?:```|~~~)/.test(line.text)) {
        i++;
        while (
          i <= totalLines &&
          !/^[ \t]*(?:>[ \t]*)?(?:```|~~~)[ \t]*$/.test(doc.line(i).text)
        ) {
          i++;
        }
        i++;
        continue;
      }

      // Check for Obsidian image embeds ![[file.png|400]] or Markdown images ![alt](url)
      const obsImgRe = /!\[\[([^\]\n|]+?)(?:\|([^\]\n]+))?\]\]/g;
      let im: RegExpExecArray | null;
      while ((im = obsImgRe.exec(line.text)) !== null) {
        const target = im[1].trim();
        if (!IMAGE_EXT_RE.test(target)) continue;
        const param = im[2]?.trim() ?? '';
        const widthMatch = /^(\d+)/.exec(param);
        decos.push(
          Decoration.widget({
            widget: new ImagePreviewWidget(
              target,
              widthMatch ? target : param || target,
              true,
              widthMatch ? widthMatch[1] : null,
              cbRef,
            ),
            block: true,
            side: 1,
          }).range(line.to),
        );
      }

      const mdImgRe = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
      while ((im = mdImgRe.exec(line.text)) !== null) {
        const alt = im[1];
        const href = im[2];
        const isRemote = /^https?:\/\/|^data:/i.test(href);
        decos.push(
          Decoration.widget({
            widget: new ImagePreviewWidget(
              isRemote ? href : decodeURIComponent(href),
              alt,
              !isRemote,
              null,
              cbRef,
            ),
            block: true,
            side: 1,
          }).range(line.to),
        );
      }

      i++;
    }

    decos.sort((a, b) => a.from - b.from || a.to - b.to);
    return {
      decorations: Decoration.set(decos, true),
      editingBlockFrom: nextEditingBlockFrom,
    };
  };

  return StateField.define<BlockFieldState>({
    create(state) {
      const { decorations } = computeDecorations(state, null);
      return { decorations, editingBlockFrom: null };
    },
    update(prev, tr) {
      let editingBlockFrom = prev.editingBlockFrom;
      let force = false;

      if (tr.docChanged && editingBlockFrom !== null) {
        editingBlockFrom = tr.changes.mapPos(editingBlockFrom);
      }
      for (const eff of tr.effects) {
        if (eff.is(editTasksBlockEffect)) {
          editingBlockFrom = eff.value;
          force = true;
        }
      }

      // Only re-compute on selection change if we are currently editing a tasks block (to detect cursor exit)
      const needsRecompute =
        force || tr.docChanged || (tr.selection !== null && editingBlockFrom !== null);

      if (!needsRecompute) {
        return prev;
      }

      const next = computeDecorations(tr.state, editingBlockFrom);
      return {
        decorations: next.decorations,
        editingBlockFrom: next.editingBlockFrom,
      };
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
  });
}

// --- Inline Live Preview ViewPlugin ---

function createLivePreviewPlugin(cbRef: React.MutableRefObject<LiveCallbacks>) {
  const buildDecorations = (view: EditorView): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    const items: Range<Decoration>[] = [];
    const { state } = view;
    const { doc } = state;

    const fencedLines = new Set<number>();
    const listDepths = new Map<number, number>();
    const indentStack: { cols: number; depth: number }[] = [];
    let inFence = false;
    for (let ln = 1; ln <= doc.lines; ln++) {
      const txt = doc.line(ln).text;
      if (/^[ \t]*(?:>[ \t]*)?(?:```|~~~)/.test(txt)) {
        fencedLines.add(ln);
        inFence = !inFence;
        if (measureIndentWidth(txt) === 0) {
          indentStack.length = 0;
        }
      } else if (inFence) {
        fencedLines.add(ln);
      } else {
        const listHit = /^([ \t]*)(?:[-*+]|\d+\.)\s+/.exec(txt);
        if (listHit) {
          const cols = measureIndentWidth(listHit[1]);
          if (cols === 0) {
            indentStack.length = 0;
            indentStack.push({ cols: 0, depth: 0 });
            listDepths.set(ln, 0);
          } else {
            while (indentStack.length > 0 && indentStack[indentStack.length - 1].cols >= cols) {
              indentStack.pop();
            }
            const parentDepth =
              indentStack.length > 0
                ? indentStack[indentStack.length - 1].depth
                : Math.max(0, Math.round(cols / 4) - 1);
            const depth = parentDepth + 1;
            indentStack.push({ cols, depth });
            listDepths.set(ln, depth);
          }
        } else if (txt.trim() !== '' && measureIndentWidth(txt) === 0) {
          indentStack.length = 0;
        }
      }
    }

    for (const { from, to } of view.visibleRanges) {
      let pos = from;
      while (pos <= to) {
        const line = doc.lineAt(pos);
        const text = line.text;
        const activeLine = selectionOnLine(state, line.from, line.to);

        if (fencedLines.has(line.number)) {
          items.push(Decoration.line({ class: 'cm-md-codeblock' }).range(line.from));
          pos = line.to + 1;
          continue;
        }

        // Horizontal rules
        if (/^[ \t]*(?:[-*_][ \t]*){3,}$/.test(text)) {
          items.push(
            Decoration.line({ class: activeLine ? 'cm-md-hr-active' : 'cm-md-hr' }).range(
              line.from,
            ),
          );
          pos = line.to + 1;
          continue;
        }

        // Headings (# .. ######) + subtle hover-only fold chevron
        const hMatch = /^(#{1,6})(\s+)(.*)$/.exec(text);
        if (hMatch) {
          const level = hMatch[1].length;
          items.push(Decoration.line({ class: `cm-md-h cm-md-h${level}` }).range(line.from));
          const canFoldHeading = Boolean(foldable(state, line.from, line.to));
          if (canFoldHeading) {
            const folded = isLineFolded(state, line.to);
            items.push(
              Decoration.widget({
                widget: new LineFoldWidget(folded, line.from, line.to),
                side: -1,
              }).range(line.from),
            );
          }
          if (!activeLine) {
            items.push(
              Decoration.replace({}).range(
                line.from,
                line.from + hMatch[1].length + hMatch[2].length,
              ),
            );
          } else {
            items.push(
              Decoration.mark({ class: 'cm-md-syntax' }).range(
                line.from,
                line.from + hMatch[1].length,
              ),
            );
          }
        }

        // Blockquotes & Callouts
        if (/^[ \t]*>/.test(text)) {
          const isCallout = /^[ \t]*>\s*\[![A-Za-z0-9_-]+\]/.test(text);
          items.push(
            Decoration.line({
              class: isCallout ? 'cm-md-blockquote cm-md-callout-head' : 'cm-md-blockquote',
            }).range(line.from),
          );
        }

        // Uniform Obsidian-style list indentation + subtle vertical guide lines
        const listDepth = listDepths.get(line.number);
        const leadingWsLen =
          listDepth !== undefined ? (text.match(/^[ \t]*/)?.[0].length ?? 0) : 0;
        if (listDepth !== undefined) {
          items.push(
            Decoration.line({
              class: listDepth > 0 ? 'cm-obs-list-line cm-obs-list-nested' : 'cm-obs-list-line',
              attributes: { style: `--list-depth: ${listDepth}` },
            }).range(line.from),
          );
          if (leadingWsLen > 0) {
            items.push(Decoration.replace({}).range(line.from, line.from + leadingWsLen));
          }
        }

        // Task checkboxes (- [ ], - [x], - [-], - [/]) rendered Obsidian-style (hiding the `- ` bullet) + hover fold chevron
        const taskMatch = /^([ \t]*(?:>[ \t]*)*)((?:[-*+]|\d+\.)\s+)(\[(.)\])(\s+)/.exec(text);
        if (taskMatch) {
          const markerFrom = line.from + taskMatch[1].length;
          const bracketFrom = markerFrom + taskMatch[2].length;
          const bracketTo = bracketFrom + taskMatch[3].length;
          const symbol = taskMatch[4];
          const isDone = symbol === 'x' || symbol === 'X';
          const isCancelled = symbol === '-';
          if (isDone || isCancelled) {
            items.push(Decoration.line({ class: 'cm-md-task-done' }).range(line.from));
          }
          if (foldable(state, line.from, line.to)) {
            const folded = isLineFolded(state, line.to);
            const anchorPos =
              listDepth !== undefined
                ? line.from
                : line.from + (text.match(/^[ \t]*/)?.[0].length ?? 0);
            items.push(
              Decoration.widget({
                widget: new LineFoldWidget(folded, line.from, line.to),
                side: -1,
              }).range(anchorPos),
            );
          }
          if (!selectionTouches(state, markerFrom, bracketTo)) {
            items.push(
              Decoration.replace({
                widget: new CheckboxWidget(isDone, symbol, bracketFrom, cbRef),
              }).range(markerFrom, bracketTo),
            );
          }
        } else {
          // Regular unordered bullet (- / * / +) rendered as clean Obsidian bullet dot + hover fold chevron
          const bulletMatch = /^([ \t]*)([-*+])(\s+)/.exec(text);
          if (bulletMatch) {
            const bulletFrom = line.from + bulletMatch[1].length;
            const bulletTo = bulletFrom + 1;
            const canFold = Boolean(foldable(state, line.from, line.to));
            const folded = canFold && isLineFolded(state, line.to);
            if (!selectionTouches(state, bulletFrom, bulletTo)) {
              items.push(
                Decoration.replace({
                  widget: new BulletWidget(canFold, folded, line.from, line.to),
                }).range(bulletFrom, bulletTo),
              );
            } else if (canFold) {
              items.push(
                Decoration.widget({
                  widget: new LineFoldWidget(folded, line.from, line.to),
                  side: -1,
                }).range(line.from),
              );
            }
          } else {
            // Ordered list items (1. / 2. / ...) with nested children
            const orderedMatch = /^([ \t]*)\d+\.(\s+)/.exec(text);
            if (orderedMatch && foldable(state, line.from, line.to)) {
              const folded = isLineFolded(state, line.to);
              items.push(
                Decoration.widget({
                  widget: new LineFoldWidget(folded, line.from, line.to),
                  side: -1,
                }).range(line.from),
              );
            }
          }
        }

        // Track protected spans (inline code)
        const codeRanges: [number, number][] = [];
        const inlineCodeRe = /`([^`\n]+)`/g;
        let m: RegExpExecArray | null;
        while ((m = inlineCodeRe.exec(text)) !== null) {
          const s = line.from + m.index;
          const e = s + m[0].length;
          codeRanges.push([s, e]);
          const touched = selectionTouches(state, s, e);
          items.push(Decoration.mark({ class: 'cm-md-inline-code' }).range(s, e));
          if (!touched) {
            items.push(Decoration.replace({}).range(s, s + 1));
            items.push(Decoration.replace({}).range(e - 1, e));
          }
        }

        const inCode = (s: number, e: number) =>
          codeRanges.some(([cs, ce]) => s < ce && e > cs);

        // Obsidian wikilinks & non-image embeds: [[Target|Alias]]
        const wikiRe = /(!)?\[\[([^\]\n|]+?)(?:\|([^\]\n]+))?\]\]/g;
        while ((m = wikiRe.exec(text)) !== null) {
          const s = line.from + m.index;
          const e = s + m[0].length;
          if (inCode(s, e)) continue;
          const isEmbed = Boolean(m[1]);
          const target = m[2].trim();
          const alias = m[3]?.trim();
          if (isEmbed && IMAGE_EXT_RE.test(target)) {
            if (!activeLine) {
              items.push(Decoration.replace({}).range(s, e));
            }
            continue;
          }
          if (!selectionTouches(state, s, e)) {
            const label = alias || target.replace(/#/, ' › ');
            const href = buildTargetHref(
              target,
              cbRef.current.entries,
              cbRef.current.currentFolder,
            );
            items.push(
              Decoration.replace({
                widget: new LinkWidget(
                  label,
                  href,
                  isEmbed ? 'embed' : 'wikilink',
                  target,
                  cbRef,
                ),
              }).range(s, e),
            );
          } else {
            items.push(Decoration.mark({ class: 'cm-md-link-raw' }).range(s, e));
          }
        }

        // Standard Markdown links [label](url)
        const mdLinkRe = /(?<!!)\[([^\]\n]+)\]\(([^)\n]+)\)/g;
        while ((m = mdLinkRe.exec(text)) !== null) {
          const s = line.from + m.index;
          const e = s + m[0].length;
          if (inCode(s, e)) continue;
          const label = m[1].replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1');
          const rawHref = m[2].trim();
          if (!selectionTouches(state, s, e)) {
            if (/^obsidian:\/\/daily/i.test(rawHref)) {
              items.push(
                Decoration.replace({
                  widget: new LinkWidget(label, '?daily=today', 'daily', 'today', cbRef),
                }).range(s, e),
              );
            } else if (/^https?:\/\//i.test(rawHref)) {
              items.push(
                Decoration.replace({
                  widget: new LinkWidget(label, rawHref, 'external', rawHref, cbRef),
                }).range(s, e),
              );
            }
          }
        }

        // Bold **text** (skip backslash-escaped \*\*)
        const boldRe = /(?<!\\)\*\*([^*\n]+(?<!\\))\*\*/g;
        while ((m = boldRe.exec(text)) !== null) {
          const s = line.from + m.index;
          const e = s + m[0].length;
          if (inCode(s, e)) continue;
          items.push(Decoration.mark({ class: 'cm-md-strong' }).range(s, e));
          if (!selectionTouches(state, s, e)) {
            items.push(Decoration.replace({}).range(s, s + 2));
            items.push(Decoration.replace({}).range(e - 2, e));
          }
        }

        // Italic *text* (skip backslash-escaped \*)
        const emRe = /(?<![*\\])\*([^*\n]+(?<!\\))\*(?!\*)/g;
        while ((m = emRe.exec(text)) !== null) {
          const s = line.from + m.index;
          const e = s + m[0].length;
          if (inCode(s, e)) continue;
          items.push(Decoration.mark({ class: 'cm-md-em' }).range(s, e));
          if (!selectionTouches(state, s, e)) {
            items.push(Decoration.replace({}).range(s, s + 1));
            items.push(Decoration.replace({}).range(e - 1, e));
          }
        }

        // Strikethrough ~~text~~
        const strikeRe = /(?<!\\)~~([^~\n]+(?<!\\))~~/g;
        while ((m = strikeRe.exec(text)) !== null) {
          const s = line.from + m.index;
          const e = s + m[0].length;
          if (inCode(s, e)) continue;
          items.push(Decoration.mark({ class: 'cm-md-strike' }).range(s, e));
          if (!selectionTouches(state, s, e)) {
            items.push(Decoration.replace({}).range(s, s + 2));
            items.push(Decoration.replace({}).range(e - 2, e));
          }
        }

        // Highlight ==text==
        const markRe = /(?<!\\)==([^=\n]+(?<!\\))==/g;
        while ((m = markRe.exec(text)) !== null) {
          const s = line.from + m.index;
          const e = s + m[0].length;
          if (inCode(s, e)) continue;
          items.push(Decoration.mark({ class: 'cm-md-mark' }).range(s, e));
          if (!selectionTouches(state, s, e)) {
            items.push(Decoration.replace({}).range(s, s + 2));
            items.push(Decoration.replace({}).range(e - 2, e));
          }
        }

        // CommonMark backslash escapes (\. \- \* \[ \] etc.) — hidden in Live Preview unless cursor touches
        const escapeRe = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;
        while ((m = escapeRe.exec(text)) !== null) {
          const s = line.from + m.index;
          if (inCode(s, s + 2)) continue;
          if (!selectionTouches(state, s, s + 2)) {
            items.push(Decoration.replace({}).range(s, s + 1));
          }
        }

        // Inline #tags
        const tagRe = /(^|[\s(])(#[\p{L}\p{N}_/-]+)/gu;
        while ((m = tagRe.exec(text)) !== null) {
          const tagStr = m[2];
          if (/^#[0-9/_-]+$/.test(tagStr)) continue;
          const s = line.from + m.index + m[1].length;
          const e = s + tagStr.length;
          if (inCode(s, e)) continue;
          items.push(Decoration.mark({ class: 'cm-md-tag' }).range(s, e));
        }

        pos = line.to + 1;
      }
    }

    items.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide || a.to - b.to);

    const replaceRanges: [number, number][] = [];
    for (const r of items) {
      const isReplace =
        (r.value.spec as { widget?: unknown }).widget !== undefined ||
        (r.from < r.to && !(r.value.spec as { class?: string }).class);
      if (isReplace && r.from < r.to) {
        if (replaceRanges.some(([rf, rt]) => r.from < rt && r.to > rf)) continue;
        replaceRanges.push([r.from, r.to]);
      }
      builder.add(r.from, r.to, r.value);
    }

    return builder.finish();
  };

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildDecorations(view);
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.transactions.some((tr) =>
            tr.effects.some(
              (e) =>
                e.is(refreshWidgetsEffect) ||
                e.is(foldEffect) ||
                e.is(unfoldEffect),
            ),
          )
        ) {
          this.decorations = buildDecorations(update.view);
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
}

interface LiveSuggestPopupState {
  trigger: SuggestTrigger;
  lineFrom: number;
  lineText: string;
  items: SuggestItem[];
  activeIndex: number;
  left: number;
  top: number;
  placeAbove: boolean;
}

function isLineInsideFence(state: EditorState, lineNumber: number): boolean {
  let inFence = false;
  for (let ln = 1; ln <= lineNumber; ln++) {
    const txt = state.doc.line(ln).text;
    if (/^[ \t]*(?:>[ \t]*)?(?:```|~~~)/.test(txt)) {
      if (ln === lineNumber) return true;
      inFence = !inFence;
    }
  }
  return inFence;
}

export function LiveMarkdownEditor(props: LiveMarkdownEditorProps) {
  const {
    notePath,
    body,
    fontClass,
    fontSize,
    lineWidth,
    allTasks,
    tasksIndexing,
    entries,
    scrollTarget,
  } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const taskWidgetsRef = useRef<Set<() => void>>(new Set());
  const lastTasksSigRef = useRef('');
  const lastHandledNavKeyRef = useRef('');
  const cbRef = useRef<LiveCallbacks>(props);
  cbRef.current = props;

  const [suggest, setSuggest] = useState<LiveSuggestPopupState | null>(null);
  const suggestRef = useRef<LiveSuggestPopupState | null>(null);
  suggestRef.current = suggest;
  const dismissedTriggerRef = useRef<string | null>(null);

  const applyLiveSuggestion = (item: SuggestItem) => {
    const view = viewRef.current;
    const cur = suggestRef.current;
    if (!view || !cur) return;
    const { replaceFrom, replaceTo, insert, nextCursor } = applySuggestionToText(
      cur.lineText,
      cur.trigger,
      item,
    );
    const from = cur.lineFrom + replaceFrom;
    const to = cur.lineFrom + replaceTo;
    if (from < 0 || to > view.state.doc.length) return;
    view.dispatch({
      changes: { from, to, insert },
      selection: EditorSelection.cursor(cur.lineFrom + nextCursor),
    });
    dismissedTriggerRef.current = null;
    setSuggest(null);
    view.focus();
  };

  const applyLiveSuggestionRef = useRef(applyLiveSuggestion);
  applyLiveSuggestionRef.current = applyLiveSuggestion;

  // Mount fresh CodeMirror 6 instance only when switching notes
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    setSuggest(null);
    dismissedTriggerRef.current = null;

    const blockField = createBlockField(cbRef, taskWidgetsRef);
    const livePlugin = createLivePreviewPlugin(cbRef);

    const evaluateSuggest = (view: EditorView) => {
      if (!view.hasFocus) {
        setSuggest(null);
        return;
      }
      const sel = view.state.selection.main;
      if (!sel.empty) {
        setSuggest(null);
        return;
      }
      const line = view.state.doc.lineAt(sel.head);
      if (isLineInsideFence(view.state, line.number)) {
        setSuggest(null);
        return;
      }
      const col = sel.head - line.from;
      const trigger = detectSuggestTrigger(line.text, col);
      if (!trigger) {
        dismissedTriggerRef.current = null;
        setSuggest(null);
        return;
      }
      const key = `${trigger.kind}:${line.from + trigger.start}`;
      if (dismissedTriggerRef.current === key) {
        setSuggest(null);
        return;
      }

      const cb = cbRef.current;
      const allTags = [...(cb.suggestedNoteTags ?? []), ...(cb.suggestedTaskTags ?? [])];
      const items =
        trigger.kind === 'wikilink'
          ? rankNoteSuggestions(trigger.query, cb.entries, 12)
          : rankTagSuggestions(trigger.query, allTags, 12);
      if (items.length === 0) {
        setSuggest(null);
        return;
      }

      const coords = view.coordsAtPos(sel.head);
      if (!coords) {
        setSuggest(null);
        return;
      }
      const menuWidth = 310;
      const left = Math.max(12, Math.min(coords.left, window.innerWidth - menuWidth - 12));
      const spaceBelow = window.innerHeight - coords.bottom;
      const placeAbove = spaceBelow < 240 && coords.top > 240;
      const top = placeAbove ? coords.top - 6 : coords.bottom + 6;

      setSuggest((prev) => ({
        trigger,
        lineFrom: line.from,
        lineText: line.text,
        items,
        activeIndex:
          prev && prev.trigger.kind === trigger.kind
            ? Math.min(prev.activeIndex, items.length - 1)
            : 0,
        left,
        top,
        placeAbove,
      }));
    };

    const state = EditorState.create({
      doc: body,
      extensions: [
        EditorState.tabSize.of(4),
        indentUnit.of('\t'),
        history(),
        markdownFoldService,
        codeFolding({
          placeholderText: '…',
        }),
        highlightLineField,
        Prec.highest(
          keymap.of([
            {
              key: 'ArrowDown',
              run: () => {
                const cur = suggestRef.current;
                if (!cur || cur.items.length === 0) return false;
                setSuggest((prev) =>
                  prev
                    ? { ...prev, activeIndex: (prev.activeIndex + 1) % prev.items.length }
                    : null,
                );
                return true;
              },
            },
            {
              key: 'ArrowUp',
              run: () => {
                const cur = suggestRef.current;
                if (!cur || cur.items.length === 0) return false;
                setSuggest((prev) =>
                  prev
                    ? {
                        ...prev,
                        activeIndex:
                          (prev.activeIndex - 1 + prev.items.length) % prev.items.length,
                      }
                    : null,
                );
                return true;
              },
            },
            {
              key: 'Enter',
              run: () => {
                const cur = suggestRef.current;
                if (!cur || cur.items.length === 0) return false;
                const chosen = cur.items[cur.activeIndex];
                if (!chosen) return false;
                applyLiveSuggestionRef.current(chosen);
                return true;
              },
            },
            {
              key: 'Tab',
              run: () => {
                const cur = suggestRef.current;
                if (!cur || cur.items.length === 0) return false;
                const chosen = cur.items[cur.activeIndex];
                if (!chosen) return false;
                applyLiveSuggestionRef.current(chosen);
                return true;
              },
            },
            {
              key: 'Escape',
              run: () => {
                const cur = suggestRef.current;
                if (!cur) return false;
                dismissedTriggerRef.current = `${cur.trigger.kind}:${cur.lineFrom + cur.trigger.start}`;
                setSuggest(null);
                return true;
              },
            },
          ]),
        ),
        keymap.of([
          {
            key: 'Mod-s',
            run: (v) => {
              cbRef.current.onChange(v.state.doc.toString(), true);
              return true;
            },
          },
          {
            key: 'Mod-l',
            run: toggleCheckboxCommand,
          },
          {
            key: 'Mod-b',
            run: (v) => toggleInlineWrap(v, '**'),
          },
          {
            key: 'Mod-i',
            run: (v) => toggleInlineWrap(v, '*'),
          },
          {
            key: 'Enter',
            run: continueListOnEnter,
          },
          {
            key: 'Tab',
            run: indentMore,
          },
          {
            key: 'Shift-Tab',
            run: indentLess,
          },
          ...foldKeymap,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        markdown({ base: markdownLanguage }),
        EditorView.lineWrapping,
        placeholder('Start writing…'),
        blockField,
        livePlugin,
        EditorView.domEventHandlers({
          blur: () => {
            setSuggest(null);
            return false;
          },
        }),
        EditorView.updateListener.of((update) => {
          if (
            update.docChanged &&
            !update.transactions.every((tr) => tr.annotation(Transaction.remote))
          ) {
            cbRef.current.onChange(update.state.doc.toString(), false);
          }
          if (update.docChanged || update.selectionSet || update.focusChanged) {
            evaluateSuggest(update.view);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notePath]);

  // Sync external body changes (e.g., edits from Obsidian, Quick Capture, or TasksBlockView)
  // via minimal diff + remote annotation so cursor, scroll, and saveStatus stay untouched!
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === body) return;

    let prefix = 0;
    const minLen = Math.min(current.length, body.length);
    while (prefix < minLen && current.charCodeAt(prefix) === body.charCodeAt(prefix)) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < minLen - prefix &&
      current.charCodeAt(current.length - 1 - suffix) === body.charCodeAt(body.length - 1 - suffix)
    ) {
      suffix++;
    }

    view.dispatch({
      changes: {
        from: prefix,
        to: current.length - suffix,
        insert: body.slice(prefix, body.length - suffix),
      },
      annotations: Transaction.remote.of(true),
    });
  }, [body]);

  // Re-render mounted Tasks widgets IN PLACE (never destroying/recreating CodeMirror DOM -> zero jump!)
  useEffect(() => {
    let hash = 2166136261;
    for (let i = 0; i < allTasks.length; i++) {
      const t = allTasks[i];
      const s = `${t.id}|${t.statusSymbol}|${t.description}`;
      for (let j = 0; j < s.length; j++) {
        hash ^= s.charCodeAt(j);
        hash = Math.imul(hash, 16777619);
      }
    }
    const sig = `${tasksIndexing}:${allTasks.length}:${hash >>> 0}`;
    if (sig === lastTasksSigRef.current) return;
    lastTasksSigRef.current = sig;
    for (const rerender of taskWidgetsRef.current) {
      rerender();
    }
  }, [allTasks, tasksIndexing, entries]);

  // Jump directly to a specific line or heading ONCE per navigation (never re-fires while editing)
  useEffect(() => {
    if (!scrollTarget || (!scrollTarget.line && !scrollTarget.heading)) return;
    const navKey = `${notePath}:${scrollTarget.nonce}:${scrollTarget.line ?? ''}:${scrollTarget.heading ?? ''}`;
    if (lastHandledNavKeyRef.current === navKey) return;
    const view = viewRef.current;
    if (!view) return;
    lastHandledNavKeyRef.current = navKey;

    const doc = view.state.doc;
    let targetLineNum: number | null = null;

    if (scrollTarget.line && scrollTarget.line >= 1) {
      targetLineNum = Math.min(scrollTarget.line, doc.lines);
    }

    if (targetLineNum === null && scrollTarget.heading) {
      const wanted = scrollTarget.heading.trim().toLowerCase();
      const wantedSlug = slugifyHeading(scrollTarget.heading);
      for (let ln = 1; ln <= doc.lines; ln++) {
        const m = /^(#{1,6})\s+(.+?)\s*$/.exec(doc.line(ln).text);
        if (!m) continue;
        const hText = m[2].replace(/\s+#+\s*$/, '').trim();
        if (hText.toLowerCase() === wanted || slugifyHeading(hText) === wantedSlug) {
          targetLineNum = ln;
          break;
        }
      }
    }

    if (targetLineNum === null) return;
    const lineObj = doc.line(targetLineNum);

    // Unfold any collapsed blocks that enclose the target line
    const unfoldEffects: StateEffect<unknown>[] = [];
    foldedRanges(view.state).between(0, lineObj.to, (from, to) => {
      if (from <= lineObj.from && to >= lineObj.from) {
        unfoldEffects.push(unfoldEffect.of({ from, to }));
      }
    });

    const leadWs = lineObj.text.match(/^[ \t]*/)?.[0].length ?? 0;
    const caretPos = Math.min(lineObj.from + leadWs, lineObj.to);

    view.dispatch({
      selection: EditorSelection.cursor(caretPos),
      effects: [...unfoldEffects, highlightLineEffect.of(lineObj.from)],
    });

    const scrollToLine = (behavior: ScrollBehavior) => {
      const v = viewRef.current;
      if (!v || targetLineNum === null || targetLineNum > v.state.doc.lines) return;
      const target = v.state.doc.line(targetLineNum);
      const scrollContainer = v.dom.closest('.reader-scroll') as HTMLElement | null;
      if (!scrollContainer) {
        v.dispatch({ effects: EditorView.scrollIntoView(target.from, { y: 'center' }) });
        return;
      }

      const containerRect = scrollContainer.getBoundingClientRect();
      const domInfo = v.domAtPos(target.from);
      const domEl = (
        domInfo.node.nodeType === 1
          ? (domInfo.node as HTMLElement)
          : domInfo.node.parentElement
      )?.closest('.cm-line') as HTMLElement | null;

      if (domEl && domEl.getBoundingClientRect().height > 0) {
        const lineRect = domEl.getBoundingClientRect();
        const desiredTop =
          scrollContainer.scrollTop +
          (lineRect.top - containerRect.top) -
          scrollContainer.clientHeight * 0.35;
        scrollContainer.scrollTo({ top: Math.max(0, desiredTop), behavior });
      } else {
        const block = v.lineBlockAt(target.from);
        const contentRect = v.contentDOM.getBoundingClientRect();
        const contentTopInScroll =
          scrollContainer.scrollTop + (contentRect.top - containerRect.top);
        const desiredTop =
          contentTopInScroll + block.top - scrollContainer.clientHeight * 0.35;
        scrollContainer.scrollTo({ top: Math.max(0, desiredTop), behavior });
      }
    };

    const raf = window.requestAnimationFrame(() => scrollToLine('smooth'));
    const settleTimer = window.setTimeout(() => scrollToLine('auto'), 240);
    const clearHighlightTimer = window.setTimeout(() => {
      const v = viewRef.current;
      if (v) v.dispatch({ effects: highlightLineEffect.of(null) });
    }, 2300);

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(settleTimer);
      window.clearTimeout(clearHighlightTimer);
    };
  }, [notePath, scrollTarget?.nonce, scrollTarget?.line, scrollTarget?.heading]);

  return (
    <>
      <div
        ref={hostRef}
        className={`live-editor-host ${fontClass}`}
        style={{
          maxWidth: lineWidth,
          fontSize: `${fontSize}px`,
        }}
      />
      {suggest &&
        createPortal(
          <EditorSuggestMenu
            kind={suggest.trigger.kind}
            items={suggest.items}
            activeIndex={suggest.activeIndex}
            style={{
              position: 'fixed',
              left: suggest.left,
              top: suggest.top,
              transform: suggest.placeAbove ? 'translateY(-100%)' : undefined,
            }}
            onHoverIndex={(idx) =>
              setSuggest((prev) => (prev ? { ...prev, activeIndex: idx } : null))
            }
            onSelect={applyLiveSuggestion}
          />,
          document.body,
        )}
    </>
  );
}

export { buildNoteHref };
