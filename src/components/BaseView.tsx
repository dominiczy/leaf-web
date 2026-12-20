import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Code2,
  Database,
  LayoutGrid,
  Search,
  SlidersHorizontal,
  Table2,
  X,
} from 'lucide-react';
import type { NoteMetadata, VaultEntry } from '../types';
import {
  buildNoteLookup,
  compareNatural,
  evaluateBaseView,
  getRowPropertyValue,
  parseBaseFile,
  type EvaluatedRow,
} from '../lib/bases';
import { buildNoteHref, buildTargetHref } from '../lib/markdown';
import { isModifiedClick } from '../lib/vaultUtils';

interface BaseViewProps {
  basePath: string;
  baseSource: string;
  allNotes: NoteMetadata[];
  entries: VaultEntry[];
  indexing: { active: boolean; done: number; total: number };
  onIndexVault?: () => void;
  onSelectNote: (path: string) => void;
  onNavigateWikilink: (target: string) => void;
  onOpenProperties: (note: NoteMetadata) => void;
  onSaveBaseSource?: (content: string) => Promise<void>;
}

function columnLabel(col: string): string {
  if (col === 'file.name' || col === 'file.basename') return 'Name';
  if (col === 'file.ctime') return 'Created';
  if (col === 'file.mtime') return 'Modified';
  if (col === 'file.folder') return 'Folder';
  if (col.startsWith('formula.')) return col.slice('formula.'.length).replace(/_/g, ' ');
  if (col.startsWith('note.')) return col.slice('note.'.length);
  return col;
}

function formatCellValue(
  col: string,
  row: EvaluatedRow,
  entries: VaultEntry[],
  onSelectNote: (path: string) => void,
  onNavigateWikilink: (target: string) => void,
) {
  if (col === 'file.name' || col === 'file.basename') {
    const href = buildNoteHref(row.note.path);
    return (
      <a
        href={href}
        className="base-note-link"
        onClick={(e) => {
          if (isModifiedClick(e)) return;
          e.preventDefault();
          onSelectNote(row.note.path);
        }}
      >
        {row.note.title || row.note.basename}
      </a>
    );
  }

  if (col === 'tags' || col === 'file.tags') {
    if (row.note.tags.length === 0) return <span className="muted">—</span>;
    return (
      <div className="cell-tags">
        {row.note.tags.slice(0, 5).map((t) => (
          <span key={t} className="tag-chip compact readonly">
            #{t}
          </span>
        ))}
        {row.note.tags.length > 5 && (
          <span className="muted">+{row.note.tags.length - 5}</span>
        )}
      </div>
    );
  }

  if (col === 'file.ctime' || col === 'file.mtime') {
    const ts = col === 'file.ctime' ? row.note.ctime || row.note.mtime : row.note.mtime;
    if (col === 'file.ctime' && row.note.created) return row.note.created;
    return ts ? new Date(ts).toISOString().slice(0, 10) : '—';
  }

  const val = getRowPropertyValue(row, col);
  if (val == null || val === '') return <span className="muted">—</span>;

  const renderSingle = (item: unknown, idx: number) => {
    const str = item instanceof Date ? item.toISOString().slice(0, 10) : String(item);
    const wl = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/.exec(str.trim());
    if (wl) {
      const target = wl[1].trim();
      const label = (wl[2] ?? target).trim();
      return (
        <a
          key={idx}
          href={buildTargetHref(target, entries)}
          className="wikilink"
          onClick={(e) => {
            if (isModifiedClick(e)) return;
            e.preventDefault();
            onNavigateWikilink(target);
          }}
        >
          {label}
        </a>
      );
    }
    return <span key={idx}>{str}</span>;
  };

  if (Array.isArray(val)) {
    return (
      <span className="cell-list">
        {val.map((item, idx) => (
          <span key={idx}>
            {idx > 0 && ', '}
            {renderSingle(item, idx)}
          </span>
        ))}
      </span>
    );
  }
  return renderSingle(val, 0);
}

export function BaseView({
  basePath,
  baseSource,
  allNotes,
  entries,
  indexing,
  onIndexVault,
  onSelectNote,
  onNavigateWikilink,
  onOpenProperties,
  onSaveBaseSource,
}: BaseViewProps) {
  const [viewIndex, setViewIndex] = useState(0);
  const [query, setQuery] = useState('');
  const [sortOverride, setSortOverride] = useState<{
    col: string;
    dir: 'ASC' | 'DESC';
  } | null>(null);
  const [showYaml, setShowYaml] = useState(false);
  const [yamlDraft, setYamlDraft] = useState(baseSource);
  const [savingYaml, setSavingYaml] = useState(false);

  const baseDef = useMemo(() => parseBaseFile(baseSource), [baseSource]);
  const safeViewIndex = Math.min(viewIndex, Math.max(0, baseDef.views.length - 1));
  const lookup = useMemo(() => buildNoteLookup(allNotes), [allNotes]);

  const evaluated = useMemo(
    () => evaluateBaseView(baseDef, safeViewIndex, allNotes, lookup),
    [baseDef, safeViewIndex, allNotes, lookup],
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = evaluated.rows;
    if (q) {
      list = list.filter((row) => {
        if (row.note.basename.toLowerCase().includes(q)) return true;
        if (row.note.title.toLowerCase().includes(q)) return true;
        if (row.note.tags.some((t) => t.toLowerCase().includes(q))) return true;
        for (const col of evaluated.columns) {
          const val = getRowPropertyValue(row, col);
          if (val != null && String(val).toLowerCase().includes(q)) return true;
        }
        return false;
      });
    }
    if (sortOverride) {
      const { col, dir } = sortOverride;
      list = [...list].sort((a, b) => {
        const av = getRowPropertyValue(a, col);
        const bv = getRowPropertyValue(b, col);
        if (av == null || av === '') return bv == null || bv === '' ? 0 : 1;
        if (bv == null || bv === '') return -1;
        const cmp =
          typeof av === 'number' && typeof bv === 'number'
            ? av - bv
            : compareNatural(String(av), String(bv));
        return dir === 'DESC' ? -cmp : cmp;
      });
    }
    return list;
  }, [evaluated.rows, evaluated.columns, query, sortOverride]);

  const handleSortClick = (col: string) => {
    setSortOverride((prev) => {
      if (prev && prev.col === col) {
        return { col, dir: prev.dir === 'ASC' ? 'DESC' : 'ASC' };
      }
      return { col, dir: 'ASC' };
    });
  };

  const baseName = basePath.split('/').pop()?.replace(/\.base$/i, '') ?? basePath;
  const isCards = evaluated.view.type === 'cards';

  return (
    <div className="base-page">
      <div className="base-header">
        <div className="base-title-row">
          <Database size={20} className="base-icon" />
          <h1>{baseName}</h1>
          <span className="badge-soft">{basePath}</span>
          <div className="spacer" />
          <button
            type="button"
            className={`btn btn-ghost btn-sm ${showYaml ? 'active' : ''}`}
            onClick={() => {
              setYamlDraft(baseSource);
              setShowYaml((s) => !s);
            }}
          >
            <Code2 size={14} />
            <span>{showYaml ? 'View Data' : 'Edit YAML'}</span>
          </button>
        </div>

        {/* View tabs */}
        <div className="base-toolbar">
          <div className="base-view-tabs">
            {baseDef.views.map((v, idx) => (
              <button
                key={`${v.name}-${idx}`}
                type="button"
                className={`base-view-tab ${idx === safeViewIndex ? 'active' : ''}`}
                onClick={() => {
                  setViewIndex(idx);
                  setSortOverride(null);
                }}
              >
                {v.type === 'cards' ? <LayoutGrid size={13} /> : <Table2 size={13} />}
                <span>{v.name}</span>
              </button>
            ))}
          </div>

          <div className="base-toolbar-right">
            <div className="search-input-wrap compact">
              <Search size={13} className="muted-icon" />
              <input
                type="text"
                placeholder="Filter rows…"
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
                  <X size={12} />
                </button>
              )}
            </div>
            <span className="base-count">
              {indexing.active
                ? `Indexing ${indexing.done}/${indexing.total}…`
                : `${rows.length} ${rows.length === 1 ? 'note' : 'notes'}`}
            </span>
            {onIndexVault && !indexing.active && (
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={onIndexVault}
                title="Refresh notes for this Base"
              >
                Scan notes
              </button>
            )}
          </div>
        </div>
      </div>

      {showYaml ? (
        <div className="base-yaml-editor">
          <textarea
            value={yamlDraft}
            onChange={(e) => setYamlDraft(e.target.value)}
            spellCheck={false}
          />
          {onSaveBaseSource && (
            <div className="base-yaml-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={savingYaml}
                onClick={async () => {
                  setSavingYaml(true);
                  try {
                    await onSaveBaseSource(yamlDraft);
                    setShowYaml(false);
                  } finally {
                    setSavingYaml(false);
                  }
                }}
              >
                {savingYaml ? 'Saving…' : 'Save Base YAML'}
              </button>
            </div>
          )}
        </div>
      ) : evaluated.error ? (
        <div className="alert-error">
          <AlertTriangle size={16} />
          <span>{evaluated.error}</span>
        </div>
      ) : isCards ? (
        <div className="base-cards-grid">
          {rows.map((row) => (
            <div key={row.note.path} className="base-card">
              <div className="base-card-header">
                <a
                  href={buildNoteHref(row.note.path)}
                  className="base-note-link"
                  onClick={(e) => {
                    if (isModifiedClick(e)) return;
                    e.preventDefault();
                    onSelectNote(row.note.path);
                  }}
                >
                  {row.note.title || row.note.basename}
                </a>
                <button
                  type="button"
                  className="icon-btn-xs"
                  title="Edit properties"
                  onClick={() => onOpenProperties(row.note)}
                >
                  <SlidersHorizontal size={13} />
                </button>
              </div>
              <div className="base-card-fields">
                {evaluated.columns
                  .filter((c) => c !== 'file.name' && c !== 'file.basename')
                  .map((col) => (
                    <div key={col} className="base-card-field">
                      <span className="base-card-key">{columnLabel(col)}</span>
                      <span className="base-card-val">
                        {formatCellValue(col, row, entries, onSelectNote, onNavigateWikilink)}
                      </span>
                    </div>
                  ))}
              </div>
            </div>
          ))}
          {rows.length === 0 && (
            <div className="empty-inline">No notes match this Base view.</div>
          )}
        </div>
      ) : (
        <div className="base-table-wrap">
          <table className="base-table">
            <thead>
              <tr>
                {evaluated.columns.map((col) => {
                  const width =
                    evaluated.view.columnSize[col] ??
                    evaluated.view.columnSize[`note.${col}`];
                  const isSorted = sortOverride?.col === col;
                  return (
                    <th
                      key={col}
                      style={width ? { minWidth: Math.min(width, 420) } : undefined}
                      onClick={() => handleSortClick(col)}
                    >
                      <span className="th-inner">
                        {columnLabel(col)}
                        {isSorted &&
                          (sortOverride.dir === 'ASC' ? (
                            <ArrowUp size={12} />
                          ) : (
                            <ArrowDown size={12} />
                          ))}
                      </span>
                    </th>
                  );
                })}
                <th className="th-actions" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={evaluated.columns.length + 1} className="empty-table-cell">
                    No notes match this view.
                  </td>
                </tr>
              ) : (
                rows.flatMap((row, idx) => {
                  const prevGroup = idx > 0 ? rows[idx - 1].groupLabel : '';
                  const showGroupRow =
                    !sortOverride && row.groupLabel && row.groupLabel !== prevGroup;
                  const out: React.ReactNode[] = [];
                  if (showGroupRow) {
                    out.push(
                      <tr key={`grp-${row.groupLabel}-${idx}`} className="base-group-row">
                        <td colSpan={evaluated.columns.length + 1}>{row.groupLabel}</td>
                      </tr>,
                    );
                  }
                  out.push(
                    <tr key={row.note.path}>
                      {evaluated.columns.map((col) => (
                        <td key={col}>
                          {formatCellValue(col, row, entries, onSelectNote, onNavigateWikilink)}
                        </td>
                      ))}
                      <td className="td-actions">
                        <button
                          type="button"
                          className="icon-btn-xs"
                          title="Edit properties"
                          onClick={() => onOpenProperties(row.note)}
                        >
                          <SlidersHorizontal size={13} />
                        </button>
                      </td>
                    </tr>,
                  );
                  return out;
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
