import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  ExternalLink,
  Star,
} from 'lucide-react';
import type {
  NoteMetadata,
  ReaderSettings,
  VaultAdapter,
  VaultEntry,
  VaultTask,
} from '../types';
import {
  getNumericValue,
  getRatingKey,
  hasTag,
  parseMarkdownNote,
  splitFrontmatter,
} from '../lib/frontmatter';
import {
  renderObsidianMarkdown,
  slugifyHeading,
  toggleMarkdownCheckbox,
} from '../lib/markdown';
import {
  extractDomain,
  isModifiedClick,
  resolveVaultTarget,
  stripWikilinkBrackets,
} from '../lib/vaultUtils';
import { LiveMarkdownEditor } from './LiveMarkdownEditor';
import { TagPickerButton } from './TagPickerButton';
import { TasksBlockView } from './TasksBlockView';

export type EditorMode = 'live' | 'read' | 'source';

interface NoteReaderProps {
  adapter: VaultAdapter;
  notePath: string;
  content: string;
  entries: VaultEntry[];
  allTasks: VaultTask[];
  tasksIndexing: boolean;
  suggestedNoteTags: string[];
  suggestedTaskTags: string[];
  settings: ReaderSettings;
  mode: EditorMode;
  showToc: boolean;
  initialScrollTop?: number;
  targetHeading?: string | null;
  targetLine?: number | null;
  navNonce?: number;
  saveError: string | null;
  onChangeMode: (mode: EditorMode) => void;
  onChangeContent: (next: string, immediate?: boolean) => void;
  onToggleUnread: (note: NoteMetadata) => void;
  onQuickRate: (rating: number | null) => void;
  onAddTag: (tag: string) => void;
  onRemoveTag: (tag: string) => void;
  onNavigateWikilink: (target: string) => void;
  onNavigatePath: (path: string, heading?: string | null, line?: number | null) => void;
  onOpenDailyDate: (dateStr: string) => void;
  onToggleVaultTask: (task: VaultTask) => Promise<void>;
  onEditVaultTask?: (task: VaultTask, nextDescription: string) => Promise<void>;
  onCancelVaultTask?: (task: VaultTask) => Promise<void>;
  onScanTasks?: () => void;
  onScrollProgress: (percent: number, scrollTop: number) => void;
}

export function NoteReader({
  adapter,
  notePath,
  content,
  entries,
  allTasks,
  tasksIndexing,
  suggestedNoteTags,
  suggestedTaskTags,
  settings,
  mode,
  showToc,
  initialScrollTop,
  targetHeading,
  targetLine,
  navNonce,
  saveError,
  onChangeMode,
  onChangeContent,
  onToggleUnread,
  onQuickRate,
  onAddTag,
  onRemoveTag,
  onNavigateWikilink,
  onNavigatePath,
  onOpenDailyDate,
  onToggleVaultTask,
  onEditVaultTask,
  onCancelVaultTask,
  onScanTasks,
  onScrollProgress,
}: NoteReaderProps) {
  const [showRatePopover, setShowRatePopover] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const restoredForPath = useRef<string | null>(null);
  const handledSourceNavKey = useRef<string>('');

  const currentFolder = useMemo(() => {
    const idx = notePath.lastIndexOf('/');
    return idx >= 0 ? notePath.slice(0, idx) : '';
  }, [notePath]);

  const fileName = notePath.split('/').pop() ?? notePath;
  const basename = fileName.replace(/\.md$/i, '');

  const split = useMemo(() => splitFrontmatter(content), [content]);
  const frontmatterPrefix = useMemo(() => {
    if (!split.hasFrontmatter) {
      return content.startsWith('\ufeff') ? '\ufeff' : '';
    }
    const bodyStart = content.length - split.body.length;
    return content.slice(0, bodyStart);
  }, [content, split]);

  const frontmatterLineOffset = useMemo(
    () => (frontmatterPrefix ? frontmatterPrefix.split('\n').length - 1 : 0),
    [frontmatterPrefix],
  );

  const scrollTarget = useMemo(() => {
    if (!targetLine && !targetHeading) return null;
    const bodyLine = targetLine ? Math.max(1, targetLine - frontmatterLineOffset) : null;
    return {
      line: bodyLine,
      heading: targetHeading ?? null,
      nonce: navNonce ?? 0,
    };
  }, [targetLine, targetHeading, frontmatterLineOffset, navNonce]);

  const parsed = useMemo(() => parseMarkdownNote(content, basename), [content, basename]);
  const rendered = useMemo(
    () => renderObsidianMarkdown(content, entries, currentFolder),
    [content, entries, currentFolder],
  );

  // Split rendered HTML cleanly around ```tasks slots for Read mode
  const contentSegments = useMemo(() => {
    const segments: ({ kind: 'html'; html: string } | { kind: 'tasks'; index: number })[] = [];
    const slotRe = /<div class="tasks-block-slot" data-tasks-block="(\d+)"><\/div>/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = slotRe.exec(rendered.html)) !== null) {
      if (m.index > last) {
        segments.push({ kind: 'html', html: rendered.html.slice(last, m.index) });
      }
      segments.push({ kind: 'tasks', index: Number(m[1]) });
      last = m.index + m[0].length;
    }
    if (last < rendered.html.length) {
      segments.push({ kind: 'html', html: rendered.html.slice(last) });
    }
    return segments;
  }, [rendered.html]);

  // Reset per-note UI state when switching notes
  useEffect(() => {
    setShowRatePopover(false);
    restoredForPath.current = null;
  }, [notePath]);

  // Cmd/Ctrl+S immediate save & Cmd/Ctrl+E cycle Live <-> Source (never intercept Shift/Alt combos like Cmd+Shift+E)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.shiftKey || e.altKey) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        onChangeContent(content, true);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        onChangeMode(mode === 'source' ? 'live' : 'source');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [content, mode, onChangeContent, onChangeMode]);

  useEffect(() => {
    if (mode === 'source') editorRef.current?.focus();
  }, [mode]);

  // Resolve vault images (`![[image.png]]`) asynchronously in Read mode
  useEffect(() => {
    if (mode !== 'read' || !articleRef.current) return;
    const container = articleRef.current;

    let cancelled = false;
    const imgs = Array.from(
      container.querySelectorAll<HTMLImageElement>('img[data-vault-asset]'),
    );
    for (const img of imgs) {
      const target = img.getAttribute('data-vault-asset');
      if (!target) continue;
      const resolved = resolveVaultTarget(target, entries, currentFolder);
      if (!resolved.path) {
        img.classList.add('asset-missing');
        continue;
      }
      void adapter.getAssetUrl(resolved.path).then((url) => {
        if (!cancelled && url) {
          img.src = url;
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [rendered.html, mode, adapter, entries, currentFolder]);

  // Scroll to target heading/line or restore previous reading position (runs once per navigation)
  useEffect(() => {
    const navKey = `${notePath}:${navNonce ?? 0}:${targetLine ?? ''}:${targetHeading ?? ''}:${mode}`;
    if (mode === 'source') {
      if (targetLine && editorRef.current && handledSourceNavKey.current !== navKey) {
        handledSourceNavKey.current = navKey;
        const lines = content.split(/\r?\n/);
        const clamped = Math.max(1, Math.min(targetLine, lines.length));
        let offset = 0;
        for (let i = 0; i < clamped - 1; i++) offset += lines[i].length + 1;
        editorRef.current.focus();
        editorRef.current.setSelectionRange(offset, offset + (lines[clamped - 1]?.length ?? 0));
      }
      return;
    }
    if (!scrollRef.current) return;
    if (targetLine || targetHeading) {
      if (
        mode === 'read' &&
        articleRef.current &&
        targetHeading &&
        handledSourceNavKey.current !== navKey
      ) {
        handledSourceNavKey.current = navKey;
        const slug = slugifyHeading(targetHeading);
        const headingEl = articleRef.current.querySelector(`[id="${CSS.escape(slug)}"]`);
        if (headingEl) {
          headingEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
      // In Live mode, LiveMarkdownEditor handles exact line/heading scrolling & flash highlight
      restoredForPath.current = notePath;
      return;
    }
    if (restoredForPath.current !== notePath) {
      restoredForPath.current = notePath;
      scrollRef.current.scrollTop = initialScrollTop ?? 0;
    }
  }, [notePath, targetHeading, targetLine, navNonce, initialScrollTop, mode]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || mode === 'source') return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    const percent = maxScroll <= 20 ? 100 : (el.scrollTop / maxScroll) * 100;
    onScrollProgress(percent, el.scrollTop);
  };

  const handleArticleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;

    if (
      target instanceof HTMLInputElement &&
      target.type === 'checkbox' &&
      target.hasAttribute('data-checkbox-index')
    ) {
      const idx = Number(target.getAttribute('data-checkbox-index'));
      if (Number.isFinite(idx)) {
        const updated = toggleMarkdownCheckbox(content, idx);
        onChangeContent(updated, true);
      }
      return;
    }

    const anchor = target.closest('a');
    if (!anchor) return;
    if (isModifiedClick(e)) return;

    const daily = anchor.getAttribute('data-daily');
    if (daily) {
      e.preventDefault();
      onOpenDailyDate(daily);
      return;
    }

    const wl = anchor.getAttribute('data-wikilink');
    if (wl) {
      e.preventDefault();
      onNavigateWikilink(wl);
    }
  };

  const ratingKey = getRatingKey(parsed.properties);
  const rating = getNumericValue(parsed.properties[ratingKey]);
  const isUnread = hasTag(parsed.tags, 'unread');
  const isClipping =
    hasTag(parsed.tags, 'clippings') || notePath.toLowerCase().includes('/clippings/');
  const author = stripWikilinkBrackets(parsed.properties.author);
  const sourceUrl =
    typeof parsed.properties.source === 'string' ? parsed.properties.source.trim() : '';
  const sourceDomain = extractDomain(sourceUrl);
  const published = parsed.properties.published
    ? String(parsed.properties.published).slice(0, 10)
    : '';

  const noteMetaStub: NoteMetadata = {
    path: notePath,
    name: fileName,
    basename,
    folder: currentFolder,
    ext: 'md',
    ctime: 0,
    mtime: 0,
    size: content.length,
    properties: parsed.properties,
    tags: parsed.tags,
    propertyTags: parsed.propertyTags,
    inlineTags: parsed.inlineTags,
    links: parsed.links,
    tasks: [],
    title: parsed.title,
    created: parsed.created,
  };

  const fontClass =
    settings.font === 'serif'
      ? 'font-serif'
      : settings.font === 'mono'
        ? 'font-mono'
        : 'font-sans';

  return (
    <div className="reader-shell">
      {saveError && <div className="alert-error banner">{saveError}</div>}

      <div className="reader-body-layout">
        {mode === 'source' ? (
          <div className="editor-container">
            <textarea
              ref={editorRef}
              className="markdown-editor"
              style={{ maxWidth: settings.lineWidth + 140 }}
              value={content}
              onChange={(e) => onChangeContent(e.target.value, false)}
              spellCheck={false}
              aria-label="Markdown source editor"
            />
          </div>
        ) : (
          <div className="reader-scroll" ref={scrollRef} onScroll={handleScroll}>
            <article
              className={`article-container ${fontClass}`}
              style={{
                maxWidth: settings.lineWidth,
                fontSize: `${settings.fontSize}px`,
              }}
            >
              {/* Clean article header from frontmatter (hidden raw YAML!) */}
              <header className="article-header">
                {currentFolder && (
                  <div className="article-folder-crumb" title={notePath}>
                    {currentFolder.split('/').join(' / ')}
                  </div>
                )}
                <h1 className="article-title">{parsed.title || basename}</h1>
                <div className="article-meta">
                  {author && <span className="article-author">{author}</span>}
                  {(published || parsed.created) && (
                    <span>{published || parsed.created}</span>
                  )}
                  <span className="article-readtime">
                    <Clock size={12} /> {rendered.readMinutes} min read
                  </span>
                  {sourceUrl && (
                    <a
                      href={sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="article-source-link"
                    >
                      <ExternalLink size={12} /> {sourceDomain || 'Source'}
                    </a>
                  )}
                  {(isClipping || isUnread) && (
                    <button
                      type="button"
                      className={`btn btn-xs ${isUnread ? 'btn-accent-soft' : 'btn-ghost'}`}
                      onClick={() => onToggleUnread(noteMetaStub)}
                      title={isUnread ? 'Mark as read (removes #unread)' : 'Mark as unread'}
                    >
                      <Check size={12} />
                      <span>{isUnread ? 'Mark read' : 'Read'}</span>
                    </button>
                  )}
                  {(isClipping || rating !== null) && (
                    <div className="popover-anchor">
                      <button
                        type="button"
                        className={`btn btn-xs ${rating !== null ? 'btn-rating-active' : 'btn-ghost'}`}
                        onClick={() => setShowRatePopover((v) => !v)}
                        title="Rate note (1–7)"
                      >
                        <Star size={12} fill={rating !== null ? 'currentColor' : 'none'} />
                        <span>{rating !== null ? `${rating}/7` : 'Rate'}</span>
                      </button>
                      {showRatePopover && (
                        <div className="popover-card rate-popover">
                          <div className="rate-popover-label">{ratingKey}</div>
                          <div className="rating-picker compact">
                            {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                              <button
                                key={n}
                                type="button"
                                className={`rating-pill ${rating === n ? 'active' : ''}`}
                                onClick={() => {
                                  setShowRatePopover(false);
                                  onQuickRate(rating === n ? null : n);
                                }}
                              >
                                {n}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="article-tags">
                  {parsed.tags.map((tag) => {
                    const isPropTag = parsed.propertyTags.some(
                      (pt) => pt.toLowerCase() === tag.toLowerCase(),
                    );
                    return (
                      <span
                        key={tag}
                        className={`tag-chip ${isPropTag ? 'editable' : 'readonly'} ${tag.toLowerCase() === 'unread' ? 'tag-unread' : ''}`}
                      >
                        #{tag}
                        {isPropTag && (
                          <button
                            type="button"
                            className="tag-chip-remove"
                            onClick={() => onRemoveTag(tag)}
                            aria-label={`Remove #${tag}`}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    );
                  })}
                  <TagPickerButton
                    activeTags={parsed.propertyTags}
                    suggestedTags={suggestedNoteTags}
                    label="Tag"
                    onAddTag={onAddTag}
                    onRemoveTag={onRemoveTag}
                  />
                </div>
              </header>

              {mode === 'live' ? (
                <LiveMarkdownEditor
                  adapter={adapter}
                  notePath={notePath}
                  body={split.body}
                  currentFolder={currentFolder}
                  entries={entries}
                  allTasks={allTasks}
                  tasksIndexing={tasksIndexing}
                  suggestedNoteTags={suggestedNoteTags}
                  suggestedTaskTags={suggestedTaskTags}
                  fontClass={fontClass}
                  fontSize={settings.fontSize}
                  lineWidth={settings.lineWidth}
                  scrollTarget={scrollTarget}
                  onChange={(nextBody, immediate) =>
                    onChangeContent(frontmatterPrefix + nextBody, immediate)
                  }
                  onNavigateWikilink={onNavigateWikilink}
                  onNavigatePath={onNavigatePath}
                  onOpenDailyDate={onOpenDailyDate}
                  onToggleVaultTask={onToggleVaultTask}
                  onEditVaultTask={onEditVaultTask}
                  onCancelVaultTask={onCancelVaultTask}
                  onScanTasks={onScanTasks}
                />
              ) : (
                <div
                  ref={articleRef}
                  className="markdown-prose"
                  onClick={handleArticleClick}
                >
                  {contentSegments.map((seg, i) =>
                    seg.kind === 'html' ? (
                      <div
                        key={`md-${i}`}
                        dangerouslySetInnerHTML={{ __html: seg.html }}
                      />
                    ) : (
                      <TasksBlockView
                        key={`tasks-${seg.index}`}
                        query={rendered.taskBlocks[seg.index] ?? ''}
                        allTasks={allTasks}
                        indexing={tasksIndexing}
                        entries={entries}
                        suggestedTaskTags={suggestedTaskTags}
                        suggestedNoteTags={suggestedNoteTags}
                        onScanTasks={onScanTasks}
                        onToggleTask={onToggleVaultTask}
                        onEditTask={onEditVaultTask}
                        onCancelTask={onCancelVaultTask}
                        onNavigatePath={onNavigatePath}
                        onNavigateWikilink={onNavigateWikilink}
                      />
                    ),
                  )}
                </div>
              )}
            </article>
          </div>
        )}

        {/* Collapsible Outline / TOC drawer */}
        {mode !== 'source' && showToc && rendered.headings.length > 0 && (
          <aside className="toc-drawer">
            <div className="toc-title">Contents</div>
            <nav className="toc-list">
              {rendered.headings.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  className="toc-item"
                  style={{ paddingLeft: (h.level - 1) * 12 + 8 }}
                  onClick={() => {
                    if (mode === 'read' && articleRef.current) {
                      const target = articleRef.current.querySelector(
                        `[id="${CSS.escape(h.id)}"]`,
                      );
                      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    } else if (scrollRef.current) {
                      // In Live mode, find heading line containing heading text
                      const lines = scrollRef.current.querySelectorAll('.cm-md-h');
                      for (const el of Array.from(lines)) {
                        if (el.textContent?.includes(h.text)) {
                          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                          break;
                        }
                      }
                    }
                  }}
                >
                  {h.text}
                </button>
              ))}
            </nav>
          </aside>
        )}
      </div>
    </div>
  );
}
