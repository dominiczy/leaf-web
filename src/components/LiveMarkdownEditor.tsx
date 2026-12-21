import { useEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  EditorSelection,
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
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
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import type { VaultAdapter, VaultEntry, VaultTask } from '../types';
import { buildNoteHref, buildTargetHref } from '../lib/markdown';
import { formatLocalDate } from '../lib/tasks';
import { isModifiedClick, resolveVaultTarget } from '../lib/vaultUtils';
import { TasksBlockView } from './TasksBlockView';

interface LiveCallbacks {
  adapter: VaultAdapter;
  currentFolder: string;
  entries: VaultEntry[];
  allTasks: VaultTask[];
  tasksIndexing: boolean;
  suggestedTaskTags?: string[];
  onChange: (nextBody: string, immediate?: boolean) => void;
  onNavigateWikilink: (target: string) => void;
  onNavigatePath: (path: string, heading?: string | null) => void;
  onOpenDailyDate: (dateStr: string) => void;
  onToggleVaultTask: (task: VaultTask) => Promise<void>;
  onEditVaultTask?: (task: VaultTask, nextDescription: string) => Promise<void>;
  onCancelVaultTask?: (task: VaultTask) => Promise<void>;
  onScanTasks?: () => void;
}

interface LiveMarkdownEditorProps extends LiveCallbacks {
  notePath: string;
  body: string;
  fontClass: string;
  fontSize: number;
  lineWidth: number;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;

const refreshWidgetsEffect = StateEffect.define<number>();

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

// --- CodeMirror Widgets ---

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly symbol: string,
    readonly bracketFrom: number,
    readonly lineTo: number,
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
      // Let browser handle Cmd/Ctrl/Middle-click natively for new tab!
      if (isModifiedClick(e)) return;
      // Plain click navigates (unless Alt-clicking to edit raw syntax)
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

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-image-wrap';
    const img = document.createElement('img');
    img.className = 'cm-live-image';
    img.alt = this.alt;
    img.loading = 'lazy';
    if (this.maxWidth) img.style.maxWidth = `${this.maxWidth}px`;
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

  constructor(
    readonly query: string,
    readonly blockFrom: number,
    readonly version: number,
    readonly cbRef: React.MutableRefObject<LiveCallbacks>,
  ) {
    super();
  }

  eq(other: TasksBlockWidget): boolean {
    return (
      this.query === other.query &&
      this.blockFrom === other.blockFrom &&
      this.version === other.version
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const host = document.createElement('div');
    host.className = 'cm-live-tasks-host';

    const editOverlayBtn = document.createElement('button');
    editOverlayBtn.type = 'button';
    editOverlayBtn.className = 'cm-live-tasks-edit-btn';
    editOverlayBtn.textContent = 'Edit block';
    editOverlayBtn.title = 'Place cursor inside ```tasks block to edit query';
    editOverlayBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      view.dispatch({
        selection: EditorSelection.cursor(this.blockFrom + 1),
        scrollIntoView: true,
      });
      view.focus();
    });

    const mount = document.createElement('div');
    host.appendChild(mount);
    host.appendChild(editOverlayBtn);

    const cb = this.cbRef.current;
    this.root = createRoot(mount);
    this.root.render(
      <TasksBlockView
        query={this.query}
        allTasks={cb.allTasks}
        indexing={cb.tasksIndexing}
        entries={cb.entries}
        suggestedTaskTags={cb.suggestedTaskTags}
        onScanTasks={cb.onScanTasks}
        onToggleTask={cb.onToggleVaultTask}
        onEditTask={cb.onEditVaultTask}
        onCancelTask={cb.onCancelVaultTask}
        onNavigatePath={cb.onNavigatePath}
        onNavigateWikilink={cb.onNavigateWikilink}
      />,
    );
    return host;
  }

  destroy(): void {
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

function createBlockField(cbRef: React.MutableRefObject<LiveCallbacks>) {
  let latestVersion = 0;

  const computeDecorations = (state: EditorState, version: number): DecorationSet => {
    const decos: Range<Decoration>[] = [];
    const doc = state.doc;
    const totalLines = doc.lines;
    let i = 1;

    while (i <= totalLines) {
      const line = doc.line(i);
      const tasksStart = /^([ \t]*(?:>[ \t]*)?)(?:```|~~~)tasks[ \t]*$/.exec(line.text);
      if (tasksStart) {
        const prefix = tasksStart[1];
        const queryLines: string[] = [];
        let endLineNum = -1;
        for (let j = i + 1; j <= totalLines; j++) {
          const cur = doc.line(j);
          const stripped = prefix && cur.text.startsWith(prefix) ? cur.text.slice(prefix.length) : cur.text.trim();
          if (/^(?:```|~~~)[ \t]*$/.test(stripped)) {
            endLineNum = j;
            break;
          }
          queryLines.push(cur.text);
        }
        if (endLineNum > 0) {
          const blockFrom = line.from;
          const blockTo = doc.line(endLineNum).to;
          if (!selectionTouches(state, blockFrom, blockTo)) {
            decos.push(
              Decoration.replace({
                widget: new TasksBlockWidget(
                  queryLines.join('\n'),
                  blockFrom,
                  version,
                  cbRef,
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
        while (i <= totalLines && !/^[ \t]*(?:>[ \t]*)?(?:```|~~~)[ \t]*$/.test(doc.line(i).text)) {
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
    return Decoration.set(decos, true);
  };

  return StateField.define<DecorationSet>({
    create(state) {
      return computeDecorations(state, latestVersion);
    },
    update(prev, tr) {
      let force = false;
      for (const eff of tr.effects) {
        if (eff.is(refreshWidgetsEffect)) {
          latestVersion = eff.value;
          force = true;
        }
      }
      if (force || tr.docChanged || tr.selection) {
        return computeDecorations(tr.state, latestVersion);
      }
      return prev;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
}

// --- Inline Live Preview ViewPlugin ---

function createLivePreviewPlugin(cbRef: React.MutableRefObject<LiveCallbacks>) {
  const buildDecorations = (view: EditorView): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    const items: Range<Decoration>[] = [];
    const { state } = view;
    const { doc } = state;

    // Pre-scan fence state so we know which visible lines are inside fenced code blocks
    const fencedLines = new Set<number>();
    let inFence = false;
    for (let ln = 1; ln <= doc.lines; ln++) {
      const txt = doc.line(ln).text;
      if (/^[ \t]*(?:>[ \t]*)?(?:```|~~~)/.test(txt)) {
        fencedLines.add(ln);
        inFence = !inFence;
      } else if (inFence) {
        fencedLines.add(ln);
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

        // Headings (# .. ######)
        const hMatch = /^(#{1,6})(\s+)(.*)$/.exec(text);
        if (hMatch) {
          const level = hMatch[1].length;
          items.push(Decoration.line({ class: `cm-md-h cm-md-h${level}` }).range(line.from));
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

        // Task checkboxes (- [ ], - [x], - [-], - [/])
        const taskMatch = /^([ \t]*(?:>[ \t]*)*(?:[-*+]|\d+\.)\s+)(\[(.)\])(\s+)/.exec(text);
        if (taskMatch) {
          const bracketFrom = line.from + taskMatch[1].length;
          const bracketTo = bracketFrom + taskMatch[2].length;
          const symbol = taskMatch[3];
          const isDone = symbol === 'x' || symbol === 'X';
          const isCancelled = symbol === '-';
          if (isDone || isCancelled) {
            items.push(Decoration.line({ class: 'cm-md-task-done' }).range(line.from));
          }
          if (!selectionTouches(state, bracketFrom, bracketTo)) {
            items.push(
              Decoration.replace({
                widget: new CheckboxWidget(isDone, symbol, bracketFrom, line.to, cbRef),
              }).range(bracketFrom, bracketTo),
            );
          }
        }

        // Track protected spans (inline code) so we don't format inside `...`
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
            const href = buildTargetHref(target, cbRef.current.entries, cbRef.current.currentFolder);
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

        // Standard Markdown links [label](url) (excluding images ![...](...))
        const mdLinkRe = /(?<!!)\[([^\]\n]+)\]\(([^)\n]+)\)/g;
        while ((m = mdLinkRe.exec(text)) !== null) {
          const s = line.from + m.index;
          const e = s + m[0].length;
          if (inCode(s, e)) continue;
          const label = m[1];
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

        // Bold **text**
        const boldRe = /\*\*([^*\n]+)\*\*/g;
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

        // Italic *text* (avoid matching **bold**)
        const emRe = /(?<!\*)\*([^*\n]+)\*(?!\*)/g;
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
        const strikeRe = /~~([^~\n]+)~~/g;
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
        const markRe = /==([^=\n]+)==/g;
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

        // Inline #tags (outside URLs/code)
        const tagRe = /(^|[\s(])(#[\p{L}\p{N}_/-]+)/gu;
        while ((m = tagRe.exec(text)) !== null) {
          const tagStr = m[2];
          if (/^#[0-9/]+$/.test(tagStr)) continue;
          const s = line.from + m.index + m[1].length;
          const e = s + tagStr.length;
          if (inCode(s, e)) continue;
          items.push(Decoration.mark({ class: 'cm-md-tag' }).range(s, e));
        }

        pos = line.to + 1;
      }
    }

    // Sort ranges strictly by (from, startSide, to) for RangeSetBuilder
    items.sort((a, b) => a.from - b.from || a.to - b.to);

    // Filter out overlapping replace decorations (keep first) so CM6 never throws on nested replacements
    const replaceRanges: [number, number][] = [];
    for (const r of items) {
      const isReplace = (r.value.spec as { widget?: unknown; inclusive?: boolean }).widget !== undefined ||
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
          update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshWidgetsEffect)))
        ) {
          this.decorations = buildDecorations(update.view);
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
}

export function LiveMarkdownEditor(props: LiveMarkdownEditorProps) {
  const { notePath, body, fontClass, fontSize, lineWidth, allTasks, tasksIndexing, entries } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const versionRef = useRef(0);
  const cbRef = useRef<LiveCallbacks>(props);
  cbRef.current = props;

  // Mount a fresh CodeMirror 6 instance whenever switching notes
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const blockField = createBlockField(cbRef);
    const livePlugin = createLivePreviewPlugin(cbRef);

    const state = EditorState.create({
      doc: body,
      extensions: [
        history(),
        keymap.of([
          {
            key: 'Mod-s',
            run: (v) => {
              cbRef.current.onChange(v.state.doc.toString(), true);
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        markdown({ base: markdownLanguage }),
        EditorView.lineWrapping,
        placeholder('Start writing…'),
        blockField,
        livePlugin,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            cbRef.current.onChange(update.state.doc.toString(), false);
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
    // Re-initialize only when switching to a different notePath
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notePath]);

  // Sync external body changes (e.g. toggling a task inside TasksBlockView or reloading)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== body) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: body },
      });
    }
  }, [body]);

  // Refresh Tasks widgets & wikilink hrefs whenever vault tasks or entries update
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    versionRef.current += 1;
    view.dispatch({
      effects: refreshWidgetsEffect.of(versionRef.current),
    });
  }, [allTasks, tasksIndexing, entries]);

  return (
    <div
      ref={hostRef}
      className={`live-editor-host ${fontClass}`}
      style={{
        maxWidth: lineWidth,
        fontSize: `${fontSize}px`,
      }}
    />
  );
}

// Re-export helper so callers know wikilink hrefs stay consistent
export { buildNoteHref };
