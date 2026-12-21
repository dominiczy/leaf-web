import { useMemo, useState } from 'react';
import { AlertTriangle, Search, SlidersHorizontal, Star, X } from 'lucide-react';
import type { NoteMetadata, ReadingProgress } from '../types';
import {
  buildClippingsBaseDefinition,
  evaluateBaseView,
  type EvaluatedRow,
} from '../lib/bases';
import { getNumericValue, getRatingKey } from '../lib/frontmatter';
import { buildNoteHref } from '../lib/markdown';
import { extractDomain, isModifiedClick, stripWikilinkBrackets } from '../lib/vaultUtils';
import { ProgressRing } from './ProgressRing';
import { TagPickerButton } from './TagPickerButton';

interface ClippingsPaneProps {
  clippingsNotes: NoteMetadata[];
  clippingsBaseSource: string | null;
  ratedBaseSource: string | null;
  suggestedTags: string[];
  activePath: string | null;
  progressMap: Record<string, ReadingProgress>;
  indexing: { active: boolean; done: number; total: number };
  savingPaths: Set<string>;
  onSelectNote: (path: string) => void;
  onAddTag: (note: NoteMetadata, tag: string) => void;
  onRemoveTag: (note: NoteMetadata, tag: string) => void;
  onOpenProperties: (note: NoteMetadata) => void;
}

export function ClippingsPane({
  clippingsNotes,
  clippingsBaseSource,
  ratedBaseSource,
  suggestedTags,
  activePath,
  progressMap,
  indexing,
  savingPaths,
  onSelectNote,
  onAddTag,
  onRemoveTag,
  onOpenProperties,
}: ClippingsPaneProps) {
  const [selectedViewName, setSelectedViewName] = useState<string>(() => {
    try {
      return localStorage.getItem('leaf-web:clippings-view') || 'Unread';
    } catch {
      return 'Unread';
    }
  });
  const [query, setQuery] = useState('');

  const baseDef = useMemo(
    () => buildClippingsBaseDefinition(clippingsBaseSource, ratedBaseSource),
    [clippingsBaseSource, ratedBaseSource],
  );

  const viewIdx = useMemo(() => {
    const idx = baseDef.views.findIndex(
      (v) => v.name.toLowerCase() === selectedViewName.toLowerCase(),
    );
    return idx >= 0 ? idx : 0;
  }, [baseDef, selectedViewName]);

  const evaluated = useMemo(
    () => evaluateBaseView(baseDef, viewIdx, clippingsNotes),
    [baseDef, viewIdx, clippingsNotes],
  );

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return evaluated.rows;
    return evaluated.rows.filter((row) => {
      const n = row.note;
      if (n.title.toLowerCase().includes(q) || n.basename.toLowerCase().includes(q)) return true;
      if (n.tags.some((t) => t.toLowerCase().includes(q))) return true;
      const author = stripWikilinkBrackets(n.properties.author).toLowerCase();
      if (author.includes(q)) return true;
      return false;
    });
  }, [evaluated.rows, query]);

  const problems = useMemo(
    () => clippingsNotes.filter((n) => n.problem),
    [clippingsNotes],
  );

  const handleSelectView = (name: string) => {
    setSelectedViewName(name);
    try {
      localStorage.setItem('leaf-web:clippings-view', name);
    } catch {
      // ignore
    }
  };

  // Group rows sequentially preserving evaluated order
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
    <div className="sidebar-pane">
      {/* View switcher pills (Unread / All / Rated — driven directly by Clippings.base & Rated.base) */}
      <div className="view-pills">
        {baseDef.views.map((v, idx) => (
          <button
            key={v.name}
            type="button"
            className={`view-pill ${idx === viewIdx ? 'active' : ''}`}
            onClick={() => handleSelectView(v.name)}
          >
            {v.name}
          </button>
        ))}
      </div>

      {/* Filter input */}
      <div className="search-input-wrap">
        <Search size={14} className="muted-icon" />
        <input
          type="text"
          placeholder="Filter clippings…"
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

      <div className="pane-meta-row">
        <span>
          {indexing.active
            ? `Indexing ${indexing.done}/${indexing.total}…`
            : `${filteredRows.length} ${filteredRows.length === 1 ? 'clipping' : 'clippings'}`}
        </span>
      </div>

      {evaluated.error && (
        <div className="alert-error compact">
          <AlertTriangle size={14} />
          <span>{evaluated.error}</span>
        </div>
      )}

      {problems.length > 0 && (
        <div className="alert-warn compact" title={problems.map((p) => `${p.name}: ${p.problem}`).join('\n')}>
          <AlertTriangle size={13} />
          <span>
            {problems.length} note{problems.length > 1 ? 's' : ''} had invalid properties
          </span>
        </div>
      )}

      <div className="clippings-list">
        {!indexing.active && groupedItems.length === 0 && !evaluated.error && (
          <div className="empty-inline">
            {query ? 'No clippings match your filter.' : 'No clippings in this view.'}
          </div>
        )}

        {groupedItems.map((item, idx) => {
          if (item.kind === 'header') {
            return (
              <div key={`grp-${idx}-${item.label}`} className="clipping-group-header">
                {item.label}
              </div>
            );
          }

          const note = item.row.note;
          const isActive = activePath === note.path;
          const isSaving = savingPaths.has(note.path);
          const ratingKey = getRatingKey(note.properties);
          const rating = getNumericValue(note.properties[ratingKey]);
          const domain = extractDomain(note.properties.source);
          const progress = progressMap[note.path];

          // Match Leaf Reader: hide implied #clippings tag on clipping rows, sort alphabetically
          const visibleTags = [...note.tags]
            .filter((t) => t.toLowerCase() !== 'clippings')
            .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

          const href = buildNoteHref(note.path);

          return (
            <div
              key={note.path}
              className={`clipping-row ${isActive ? 'active' : ''}`}
            >
              <div className="clipping-row-main">
                <a
                  href={href}
                  className="clipping-title-link"
                  onClick={(e) => {
                    if (isModifiedClick(e)) return;
                    e.preventDefault();
                    onSelectNote(note.path);
                  }}
                >
                  {note.title || note.basename}
                </a>

                <div className="clipping-tags">
                  {visibleTags.map((tag) => {
                    const isPropTag = note.propertyTags.some(
                      (pt) => pt.toLowerCase() === tag.toLowerCase(),
                    );
                    return (
                      <span
                        key={tag}
                        className={`tag-chip compact ${isPropTag ? 'editable' : 'readonly'} ${tag.toLowerCase() === 'unread' ? 'tag-unread' : ''}`}
                        title={isPropTag ? `Click × to remove #${tag}` : 'Inline tag in note text'}
                      >
                        #{tag}
                        {isPropTag && (
                          <button
                            type="button"
                            className="tag-chip-remove"
                            disabled={isSaving}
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

                <div className="clipping-meta-line">
                  {rating !== null && (
                    <span className="meta-rating" title={`Rated ${rating}/7`}>
                      <Star size={11} fill="currentColor" />
                      {rating}/7
                    </span>
                  )}
                  {note.created && <span>{note.created}</span>}
                  {domain && <span className="meta-domain">{domain}</span>}
                  <button
                    type="button"
                    className="meta-props-btn"
                    title="Edit properties"
                    aria-label={`Properties for ${note.basename}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenProperties(note);
                    }}
                  >
                    <SlidersHorizontal size={12} />
                  </button>
                </div>
              </div>

              {progress && progress.percent > 0 && (
                <div className="clipping-row-progress">
                  <ProgressRing percent={progress.percent} size={32} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
