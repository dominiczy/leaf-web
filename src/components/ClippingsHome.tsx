import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookMarked,
  Check,
  ExternalLink,
  Search,
  SlidersHorizontal,
  Star,
  X,
} from 'lucide-react';
import type { NoteMetadata, ReadingProgress } from '../types';
import {
  buildClippingsBaseDefinition,
  evaluateBaseView,
  type EvaluatedRow,
} from '../lib/bases';
import { getNumericValue, getRatingKey, hasTag } from '../lib/frontmatter';
import { buildNoteHref } from '../lib/markdown';
import {
  extractDomain,
  isModifiedClick,
  stripWikilinkBrackets,
} from '../lib/vaultUtils';
import { ProgressRing } from './ProgressRing';
import { TagPickerButton } from './TagPickerButton';

interface ClippingsHomeProps {
  clippingsNotes: NoteMetadata[];
  clippingsBaseSource: string | null;
  ratedBaseSource: string | null;
  suggestedTags: string[];
  progressMap: Record<string, ReadingProgress>;
  indexing: { active: boolean; done: number; total: number };
  savingPaths: Set<string>;
  onSelectNote: (path: string) => void;
  onAddTag: (note: NoteMetadata, tag: string) => void;
  onRemoveTag: (note: NoteMetadata, tag: string) => void;
  onToggleUnread: (note: NoteMetadata) => void;
  onRateNote: (note: NoteMetadata, rating: number | null) => void;
  onOpenProperties: (note: NoteMetadata) => void;
}

export function ClippingsHome({
  clippingsNotes,
  clippingsBaseSource,
  ratedBaseSource,
  suggestedTags,
  progressMap,
  indexing,
  savingPaths,
  onSelectNote,
  onAddTag,
  onRemoveTag,
  onToggleUnread,
  onRateNote,
  onOpenProperties,
}: ClippingsHomeProps) {
  const [selectedViewName, setSelectedViewName] = useState<string>(() => {
    try {
      return localStorage.getItem('leaf-web:clippings-view') || 'Unread';
    } catch {
      return 'Unread';
    }
  });
  const [query, setQuery] = useState('');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [ratingOpenPath, setRatingOpenPath] = useState<string | null>(null);

  const baseDef = useMemo(
    () => buildClippingsBaseDefinition(clippingsBaseSource, ratedBaseSource),
    [clippingsBaseSource, ratedBaseSource],
  );

  // Pre-evaluate counts for each view tab (Unread / All / Rated)
  const evaluatedViews = useMemo(
    () => baseDef.views.map((_, idx) => evaluateBaseView(baseDef, idx, clippingsNotes)),
    [baseDef, clippingsNotes],
  );

  const viewIdx = useMemo(() => {
    const idx = baseDef.views.findIndex(
      (v) => v.name.toLowerCase() === selectedViewName.toLowerCase(),
    );
    return idx >= 0 ? idx : 0;
  }, [baseDef, selectedViewName]);

  const evaluated = evaluatedViews[viewIdx] ?? evaluatedViews[0];

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (evaluated?.rows ?? []).filter((row) => {
      const n = row.note;
      if (tagFilter && !hasTag(n.tags, tagFilter)) return false;
      if (!q) return true;
      if (n.title.toLowerCase().includes(q) || n.basename.toLowerCase().includes(q)) return true;
      if (n.tags.some((t) => t.toLowerCase().includes(q))) return true;
      const author = stripWikilinkBrackets(n.properties.author).toLowerCase();
      if (author.includes(q)) return true;
      const domain = extractDomain(n.properties.source).toLowerCase();
      if (domain.includes(q)) return true;
      const desc = typeof n.properties.description === 'string' ? n.properties.description.toLowerCase() : '';
      if (desc.includes(q)) return true;
      return false;
    });
  }, [evaluated, query, tagFilter]);

  const problems = useMemo(
    () => clippingsNotes.filter((n) => n.problem),
    [clippingsNotes],
  );

  const handleSelectView = (name: string) => {
    setSelectedViewName(name);
    setTagFilter(null);
    setRatingOpenPath(null);
    try {
      localStorage.setItem('leaf-web:clippings-view', name);
    } catch {
      // ignore
    }
  };

  const groupedItems = useMemo(() => {
    const items: ({ kind: 'header'; label: string } | { kind: 'row'; row: EvaluatedRow })[] = [];
    let currentGroup = '';
    for (const row of filteredRows) {
      if (row.groupLabel && row.groupLabel !== currentGroup) {
        currentGroup = row.groupLabel;
        items.push({ kind: 'header', label: currentGroup });
      }
      items.push({ kind: 'row', row });
    }
    return items;
  }, [filteredRows]);

  return (
    <div className="clippings-home-scroll" onClick={() => setRatingOpenPath(null)}>
      <div className="clippings-home-container">
        {/* Header */}
        <header className="clippings-home-header">
          <div className="clippings-home-title-row">
            <div className="clippings-home-heading">
              <BookMarked size={22} className="base-icon" />
              <h1>Clippings</h1>
            </div>
            <span className="clippings-home-hint">
              Click to read · <kbd>⌘</kbd>+click to open in a new tab
            </span>
          </div>

          <div className="clippings-home-controls">
            {/* View Tabs: Unread / All / Rated with live counts */}
            <div className="clippings-home-tabs">
              {baseDef.views.map((v, idx) => {
                const count = evaluatedViews[idx]?.rows.length ?? 0;
                return (
                  <button
                    key={v.name}
                    type="button"
                    className={`clippings-home-tab ${idx === viewIdx ? 'active' : ''}`}
                    onClick={() => handleSelectView(v.name)}
                  >
                    <span>{v.name}</span>
                    <span className="tab-count">{count}</span>
                  </button>
                );
              })}
            </div>

            {/* Search filter */}
            <div className="search-input-wrap clippings-home-search">
              <Search size={14} className="muted-icon" />
              <input
                type="text"
                placeholder="Filter by title, author, tag, or domain…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="icon-btn-xs"
                  onClick={() => setQuery('')}
                  aria-label="Clear filter"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>

          {(tagFilter || indexing.active) && (
            <div className="clippings-home-status-row">
              {tagFilter && (
                <span className="tag-chip tag-unread">
                  Filtering: #{tagFilter}
                  <button
                    type="button"
                    className="tag-chip-remove"
                    onClick={() => setTagFilter(null)}
                    aria-label="Clear tag filter"
                  >
                    ×
                  </button>
                </span>
              )}
              {indexing.active && (
                <span className="muted" style={{ fontSize: 12.5 }}>
                  Indexing clippings… {indexing.done}/{indexing.total || '…'}
                </span>
              )}
            </div>
          )}
        </header>

        {evaluated?.error && (
          <div className="alert-error" style={{ marginBottom: 14 }}>
            <AlertTriangle size={15} />
            <span>{evaluated.error}</span>
          </div>
        )}

        {problems.length > 0 && (
          <div
            className="alert-warn compact"
            style={{ marginBottom: 14 }}
            title={problems.map((p) => `${p.name}: ${p.problem}`).join('\n')}
          >
            <AlertTriangle size={14} />
            <span>
              {problems.length} clipping{problems.length > 1 ? 's' : ''} had invalid YAML properties
              (skipped without blocking other notes)
            </span>
          </div>
        )}

        {/* Full-screen Clippings List */}
        <div className="clippings-home-list">
          {!indexing.active && groupedItems.length === 0 && !evaluated?.error && (
            <div className="empty-canvas" style={{ padding: '48px 16px' }}>
              <p className="muted">
                {query || tagFilter
                  ? 'No clippings match your filter.'
                  : 'No clippings in this view.'}
              </p>
            </div>
          )}

          {groupedItems.map((item, idx) => {
            if (item.kind === 'header') {
              return (
                <div key={`hgrp-${idx}-${item.label}`} className="clippings-home-group">
                  {item.label}
                </div>
              );
            }

            const note = item.row.note;
            const isSaving = savingPaths.has(note.path);
            const ratingKey = getRatingKey(note.properties);
            const rating = getNumericValue(note.properties[ratingKey]);
            const isUnread = hasTag(note.tags, 'unread');
            const author = stripWikilinkBrackets(note.properties.author);
            const sourceUrl =
              typeof note.properties.source === 'string' ? note.properties.source.trim() : '';
            const domain = extractDomain(sourceUrl);
            const description =
              typeof note.properties.description === 'string'
                ? note.properties.description.trim()
                : '';
            const progress = progressMap[note.path];

            // Match Leaf Reader: hide implied #clippings tag, sort remaining tags alphabetically
            const visibleTags = [...note.tags]
              .filter((t) => t.toLowerCase() !== 'clippings')
              .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

            const href = buildNoteHref(note.path);
            const ratingPopoverVisible = ratingOpenPath === note.path;

            return (
              <div key={note.path} className="clippings-home-row">
                <div className="clippings-home-row-main">
                  <a
                    href={href}
                    className="clippings-home-row-title"
                    onClick={(e) => {
                      if (isModifiedClick(e)) return;
                      e.preventDefault();
                      onSelectNote(note.path);
                    }}
                  >
                    {note.title || note.basename}
                  </a>

                  {description && (
                    <p className="clippings-home-row-desc">{description}</p>
                  )}

                  <div className="clippings-home-row-meta">
                    <div className="clipping-tags">
                      {visibleTags.map((tag) => {
                        const isPropTag = note.propertyTags.some(
                          (pt) => pt.toLowerCase() === tag.toLowerCase(),
                        );
                        return (
                          <span
                            key={tag}
                            className={`tag-chip compact ${isPropTag ? 'editable' : 'readonly'} ${tag.toLowerCase() === 'unread' ? 'tag-unread' : ''}`}
                          >
                            <button
                              type="button"
                              className="tag-chip-label-btn"
                              title={`Filter by #${tag}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setTagFilter((prev) => (prev === tag ? null : tag));
                              }}
                            >
                              #{tag}
                            </button>
                            {isPropTag && (
                              <button
                                type="button"
                                className="tag-chip-remove"
                                disabled={isSaving}
                                title={`Remove #${tag}`}
                                aria-label={`Remove #${tag}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRemoveTag(note, tag);
                                }}
                              >
                                ×
                              </button>
                            )}
                          </span>
                        );
                      })}
                      <TagPickerButton
                        compact
                        activeTags={note.propertyTags}
                        suggestedTags={suggestedTags}
                        disabled={isSaving}
                        onAddTag={(tg) => onAddTag(note, tg)}
                        onRemoveTag={(tg) => onRemoveTag(note, tg)}
                      />
                    </div>

                    <div className="clippings-home-meta-details">
                      {author && <span className="meta-author">{author}</span>}
                      {note.created && <span>{note.created}</span>}
                      {domain &&
                        (sourceUrl ? (
                          <a
                            href={sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="meta-source-link"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {domain} <ExternalLink size={10} />
                          </a>
                        ) : (
                          <span>{domain}</span>
                        ))}
                    </div>
                  </div>
                </div>

                {/* Right-side compact controls: Mark Read, Quick 1-7 Rate, Properties, Progress Ring */}
                <div
                  className="clippings-home-row-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  {isUnread && (
                    <button
                      type="button"
                      className="icon-btn row-action-btn"
                      disabled={isSaving}
                      title="Mark as read (removes #unread)"
                      aria-label={`Mark ${note.basename} as read`}
                      onClick={() => onToggleUnread(note)}
                    >
                      <Check size={15} />
                    </button>
                  )}

                  <div className="popover-anchor">
                    <button
                      type="button"
                      className={`row-rate-btn ${rating !== null ? 'rated' : ''}`}
                      disabled={isSaving}
                      title={rating !== null ? `Rated ${rating}/7 — click to change` : 'Rate 1–7'}
                      onClick={() =>
                        setRatingOpenPath((cur) => (cur === note.path ? null : note.path))
                      }
                    >
                      <Star size={13} fill={rating !== null ? 'currentColor' : 'none'} />
                      {rating !== null && <span>{rating}/7</span>}
                    </button>
                    {ratingPopoverVisible && (
                      <div className="popover-card rate-popover">
                        <div className="rate-popover-label">{ratingKey}</div>
                        <div className="rating-picker compact">
                          {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                            <button
                              key={n}
                              type="button"
                              className={`rating-pill ${rating === n ? 'active' : ''}`}
                              onClick={() => {
                                setRatingOpenPath(null);
                                onRateNote(note, rating === n ? null : n);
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
                    className="icon-btn row-action-btn"
                    title="Edit YAML Properties"
                    aria-label={`Properties for ${note.basename}`}
                    onClick={() => onOpenProperties(note)}
                  >
                    <SlidersHorizontal size={14} />
                  </button>

                  {progress && progress.percent > 0 && (
                    <ProgressRing percent={progress.percent} size={34} />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
