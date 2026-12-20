import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Clock,
  Edit3,
  ExternalLink,
  List,
  Save,
  SlidersHorizontal,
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
import { TasksBlockView } from './TasksBlockView';

interface NoteReaderProps {
  adapter: VaultAdapter;
  notePath: string;
  content: string;
  entries: VaultEntry[];
  allTasks: VaultTask[];
  tasksIndexing: boolean;
  settings: ReaderSettings;
  initialScrollTop?: number;
  targetHeading?: string | null;
  saveStatus: 'saved' | 'saving' | 'dirty' | 'error';
  saveError: string | null;
  onChangeContent: (next: string, immediate?: boolean) => void;
  onOpenProperties: () => void;
  onToggleUnread: (note: NoteMetadata) => void;
  onQuickRate: (rating: number | null) => void;
  onRemoveTag: (tag: string) => void;
  onNavigateWikilink: (target: string) => void;
  onNavigatePath: (path: string, heading?: string | null) => void;
  onOpenDailyDate: (dateStr: string) => void;
  onToggleVaultTask: (task: VaultTask) => Promise<void>;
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
  settings,
  initialScrollTop,
  targetHeading,
  saveStatus,
  saveError,
  onChangeContent,
  onOpenProperties,
  onToggleUnread,
  onQuickRate,
  onRemoveTag,
  onNavigateWikilink,
  onNavigatePath,
  onOpenDailyDate,
  onToggleVaultTask,
  onScanTasks,
  onScrollProgress,
}: NoteReaderProps) {
  const [editing, setEditing] = useState(false);
  const [showToc, setShowToc] = useState(false);
  const [showRatePopover, setShowRatePopover] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const restoredForPath = useRef<string | null>(null);

  const currentFolder = useMemo(() => {
    const idx = notePath.lastIndexOf('/');
    return idx >= 0 ? notePath.slice(0, idx) : '';
  }, [notePath]);

  const fileName = notePath.split('/').pop() ?? notePath;
  const basename = fileName.replace(/\.md$/i, '');

  const parsed = useMemo(() => parseMarkdownNote(content, basename), [content, basename]);
  const rendered = useMemo(
    () => renderObsidianMarkdown(content, entries, currentFolder),
    [content, entries, currentFolder],
  );

  // Split rendered HTML cleanly around ```tasks slots so TasksBlockView mounts as native React children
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

  // Switch back to reading mode when changing notes
  useEffect(() => {
    setEditing(false);
    setShowRatePopover(false);
    restoredForPath.current = null;
  }, [notePath]);

  // Cmd/Ctrl+S shortcut & Cmd/Ctrl+E toggle edit
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        onChangeContent(content, true);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setEditing((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [content, onChangeContent]);

  // Focus textarea when entering edit mode
  useEffect(() => {
    if (editing) editorRef.current?.focus();
  }, [editing]);

  // Resolve vault images (`![[image.png]]`) asynchronously
  useEffect(() => {
    if (editing || !articleRef.current) return;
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
  }, [rendered.html, editing, adapter, entries, currentFolder]);

  // Scroll to target heading or restore previous reading position
  useEffect(() => {
    if (editing || !scrollRef.current) return;
    if (targetHeading && articleRef.current) {
      const slug = slugifyHeading(targetHeading);
      const headingEl = articleRef.current.querySelector(`[id="${CSS.escape(slug)}"]`);
      if (headingEl) {
        headingEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        restoredForPath.current = notePath;
        return;
      }
    }
    if (restoredForPath.current !== notePath) {
      restoredForPath.current = notePath;
      scrollRef.current.scrollTop = initialScrollTop ?? 0;
    }
  }, [notePath, targetHeading, initialScrollTop, editing, rendered.html]);

  // Track scroll reading progress
  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || editing) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    const percent = maxScroll <= 20 ? 100 : (el.scrollTop / maxScroll) * 100;
    onScrollProgress(percent, el.scrollTop);
  };

  // Delegate clicks on rendered Markdown (wikilinks, daily links, checkboxes)
  const handleArticleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;

    // Task checkboxes inside normal Markdown lists (not inside TasksBlockView widgets)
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

    // Allow browser Cmd/Ctrl/Middle click to open in a new tab natively!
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
  const isClipping = hasTag(parsed.tags, 'clippings') || notePath.toLowerCase().includes('/clippings/');
  const author = stripWikilinkBrackets(parsed.properties.author);
  const sourceUrl =
    typeof parsed.properties.source === 'string' ? parsed.properties.source.trim() : '';
  const sourceDomain = extractDomain(sourceUrl);
  const published = parsed.properties.published ? String(parsed.properties.published).slice(0, 10) : '';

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
      {/* Note Action Sub-bar */}
      <div className="note-subbar">
        <div className="note-breadcrumb" title={notePath}>
          {currentFolder && <span className="breadcrumb-folder">{currentFolder} / </span>}
          <span className="breadcrumb-name">{basename}</span>
        </div>

        <div className="note-actions">
          {saveStatus === 'saving' && <span className="save-pill">Saving…</span>}
          {saveStatus === 'dirty' && <span className="save-pill muted">Unsaved</span>}
          {saveStatus === 'error' && (
            <span className="save-pill error" title={saveError ?? ''}>
              Save failed
            </span>
          )}

          {(isClipping || isUnread) && (
            <button
              type="button"
              className={`btn btn-sm ${isUnread ? 'btn-accent-soft' : 'btn-ghost'}`}
              onClick={() => onToggleUnread(noteMetaStub)}
              title={isUnread ? 'Mark as read (removes #unread)' : 'Mark as unread'}
            >
              <Check size={14} />
              <span>{isUnread ? 'Mark read' : 'Read'}</span>
            </button>
          )}

          {/* Quick 1–7 Rating popover */}
          <div className="popover-anchor">
            <button
              type="button"
              className={`btn btn-sm ${rating !== null ? 'btn-rating-active' : 'btn-ghost'}`}
              onClick={() => setShowRatePopover((v) => !v)}
              title="Rate note (1–7)"
            >
              <Star size={14} fill={rating !== null ? 'currentColor' : 'none'} />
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

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onOpenProperties}
            title="Edit YAML Properties"
          >
            <SlidersHorizontal size={14} />
            <span className="hide-xs">Properties</span>
          </button>

          {!editing && rendered.headings.length > 1 && (
            <button
              type="button"
              className={`icon-btn ${showToc ? 'active' : ''}`}
              onClick={() => setShowToc((v) => !v)}
              title="Table of Contents"
              aria-label="Toggle Table of Contents"
            >
              <List size={15} />
            </button>
          )}

          {editing ? (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => onChangeContent(content, true)}
                title="Save now (Cmd/Ctrl+S)"
              >
                <Save size={14} />
                <span>Save</span>
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  onChangeContent(content, true);
                  setEditing(false);
                }}
              >
                <BookOpen size={14} />
                <span>Read</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setEditing(true)}
              title="Edit Markdown (Cmd/Ctrl+E)"
            >
              <Edit3 size={14} />
              <span>Edit</span>
            </button>
          )}
        </div>
      </div>

      {saveError && <div className="alert-error banner">{saveError}</div>}

      <div className="reader-body-layout">
        {editing ? (
          <div className="editor-container">
            <textarea
              ref={editorRef}
              className="markdown-editor"
              style={{ maxWidth: settings.lineWidth + 140 }}
              value={content}
              onChange={(e) => onChangeContent(e.target.value, false)}
              spellCheck={false}
              aria-label="Markdown editor"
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
                </div>

                {parsed.tags.length > 0 && (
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
                  </div>
                )}
              </header>

              {/* Rendered Markdown + inline interactive Obsidian Tasks query widgets */}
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
                      onScanTasks={onScanTasks}
                      onToggleTask={onToggleVaultTask}
                      onNavigatePath={onNavigatePath}
                      onNavigateWikilink={onNavigateWikilink}
                    />
                  ),
                )}
              </div>
            </article>
          </div>
        )}

        {/* Collapsible Outline / TOC drawer */}
        {!editing && showToc && rendered.headings.length > 0 && (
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
                    const target = articleRef.current?.querySelector(
                      `[id="${CSS.escape(h.id)}"]`,
                    );
                    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
