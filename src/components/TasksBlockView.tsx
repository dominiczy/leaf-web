import { useMemo, useState } from 'react';
import { AlertCircle, CheckSquare, Code2, ExternalLink } from 'lucide-react';
import type { VaultEntry, VaultTask } from '../types';
import {
  executeTasksQuery,
  type TaskDisplayOptions,
  type TaskGroupNode,
} from '../lib/tasks';
import { buildNoteHref, buildTargetHref } from '../lib/markdown';
import { isModifiedClick } from '../lib/vaultUtils';

interface TasksBlockViewProps {
  query: string;
  allTasks: VaultTask[];
  indexing: boolean;
  entries: VaultEntry[];
  onScanTasks?: () => void;
  onToggleTask: (task: VaultTask) => Promise<void>;
  onNavigatePath: (path: string, heading?: string | null) => void;
  onNavigateWikilink: (target: string) => void;
}

function renderTaskDescription(
  raw: string,
  display: TaskDisplayOptions,
  entries: VaultEntry[],
  onNavigateWikilink: (target: string) => void,
) {
  let text = raw;
  if (display.hideDueDate) text = text.replace(/\s*📅\s*\d{4}-\d{2}-\d{2}/g, '');
  if (display.hideScheduledDate) text = text.replace(/\s*⏳\s*\d{4}-\d{2}-\d{2}/g, '');
  if (display.hideDoneDate) text = text.replace(/\s*✅\s*\d{4}-\d{2}-\d{2}/g, '');
  if (display.hideTags) text = text.replace(/(^|\s)#[\p{L}\p{N}_/-]+/gu, '');

  // Tokenize wikilinks [[Target|Alias]], markdown links [label](url), and inline #tags
  const parts: React.ReactNode[] = [];
  const tokenRe =
    /\[\[([^\]\n|]+?)(?:\|([^\]\n]+))?\]\]|\[([^\]]+)\]\((https?:\/\/[^)]+)\)|(^|\s)(#[\p{L}\p{N}_/-]+)/gu;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;

  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) {
      parts.push(text.slice(last, m.index));
    }
    if (m[1]) {
      const target = m[1].trim();
      const label = (m[2] ?? target).trim();
      const href = buildTargetHref(target, entries);
      parts.push(
        <a
          key={`wl-${key++}`}
          href={href}
          className="wikilink"
          onClick={(e) => {
            if (isModifiedClick(e)) return;
            e.preventDefault();
            onNavigateWikilink(target);
          }}
        >
          {label}
        </a>,
      );
    } else if (m[3] && m[4]) {
      parts.push(
        <a
          key={`ml-${key++}`}
          href={m[4]}
          target="_blank"
          rel="noopener noreferrer"
          className="task-ext-link"
        >
          {m[3]}
        </a>,
      );
    } else if (m[6]) {
      if (m[5]) parts.push(m[5]);
      parts.push(
        <span key={`tg-${key++}`} className="inline-tag">
          {m[6]}
        </span>,
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) {
    parts.push(text.slice(last));
  }
  return parts;
}

export function TasksBlockView({
  query,
  allTasks,
  indexing,
  entries,
  onScanTasks,
  onToggleTask,
  onNavigatePath,
  onNavigateWikilink,
}: TasksBlockViewProps) {
  const [showQuery, setShowQuery] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const result = useMemo(() => executeTasksQuery(query, allTasks), [query, allTasks]);

  const handleToggle = async (task: VaultTask) => {
    setTogglingId(task.id);
    try {
      await onToggleTask(task);
    } finally {
      setTogglingId(null);
    }
  };

  const renderTaskRow = (task: VaultTask) => {
    const fileName = task.path.split('/').pop()?.replace(/\.md$/i, '') ?? task.path;
    const href = buildNoteHref(task.path, task.heading || null);
    const isChecked = task.statusType === 'DONE';
    const isCancelled = task.statusType === 'CANCELLED';

    return (
      <li
        key={task.id}
        className={`tasks-widget-item ${isChecked ? 'done' : ''} ${isCancelled ? 'cancelled' : ''}`}
      >
        <input
          type="checkbox"
          className="task-checkbox"
          checked={isChecked}
          disabled={togglingId === task.id}
          onChange={() => void handleToggle(task)}
          aria-label={`Toggle task from ${fileName}`}
        />
        <span className="tasks-widget-desc">
          {renderTaskDescription(task.description, result.display, entries, onNavigateWikilink)}
          {!result.display.hideBacklinks && (
            <a
              href={href}
              className="tasks-backlink"
              title={`Open ${task.path} (Cmd/Ctrl+click for new tab)`}
              onClick={(e) => {
                if (isModifiedClick(e)) return;
                e.preventDefault();
                onNavigatePath(task.path, task.heading || null);
              }}
            >
              <ExternalLink size={11} />
              <span>
                {fileName}
                {task.heading ? ` › ${task.heading}` : ''}
              </span>
            </a>
          )}
        </span>
      </li>
    );
  };

  const renderGroup = (group: TaskGroupNode, depth: number) => (
    <div key={`${depth}-${group.name}`} className={`tasks-group depth-${depth}`}>
      {group.name && (
        <div className={`tasks-group-heading level-${depth}`}>{group.name}</div>
      )}
      {group.tasks.length > 0 && (
        <ul className="tasks-widget-list">{group.tasks.map(renderTaskRow)}</ul>
      )}
      {group.subgroups.map((sub) => renderGroup(sub, depth + 1))}
    </div>
  );

  return (
    <div className="tasks-widget">
      <div className="tasks-widget-header">
        <span className="tasks-widget-badge">
          <CheckSquare size={13} />
          <span>
            Tasks
            {!result.display.hideTaskCount && !result.error
              ? ` · ${result.tasks.length}`
              : ''}
          </span>
          {indexing && <span className="tasks-indexing-hint">(indexing vault…)</span>}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {onScanTasks && !indexing && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={onScanTasks}
              title="Scan vault folders for tasks"
            >
              Scan tasks
            </button>
          )}
          <button
            type="button"
            className="icon-btn-xs"
            title={showQuery ? 'Hide query' : 'Show tasks query'}
            onClick={() => setShowQuery((s) => !s)}
          >
            <Code2 size={13} />
          </button>
        </div>
      </div>

      {showQuery && <pre className="tasks-query-source">{query.trim()}</pre>}

      {result.error ? (
        <div className="alert-error compact">
          <AlertCircle size={14} />
          <span>{result.error}</span>
        </div>
      ) : result.tasks.length === 0 ? (
        <div className="tasks-empty">
          {indexing ? 'Indexing vault tasks…' : 'No matching tasks.'}
        </div>
      ) : (
        <div className="tasks-widget-body">
          {result.groups.map((g) => renderGroup(g, 0))}
        </div>
      )}
    </div>
  );
}
