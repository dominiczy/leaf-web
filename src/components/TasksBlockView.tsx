import { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CalendarClock,
  Check,
  CheckSquare,
  Code2,
  ExternalLink,
  Pencil,
  Tag,
  X,
} from 'lucide-react';
import type { VaultEntry, VaultTask } from '../types';
import {
  addTagToTaskDescription,
  executeTasksQuery,
  extractTagsFromTaskDescription,
  formatLocalDate,
  removeTagFromTaskDescription,
  setScheduledDateInDescription,
  type TaskDisplayOptions,
  type TaskGroupNode,
} from '../lib/tasks';
import { useTodayDate } from '../lib/useTodayDate';
import { buildNoteHref, buildTargetHref } from '../lib/markdown';
import { isModifiedClick } from '../lib/vaultUtils';
import { TagPickerButton } from './TagPickerButton';

interface TasksBlockViewProps {
  query: string;
  allTasks: VaultTask[];
  indexing: boolean;
  entries: VaultEntry[];
  suggestedTaskTags?: string[];
  onScanTasks?: () => void;
  onToggleTask: (task: VaultTask) => Promise<void>;
  onEditTask?: (task: VaultTask, nextDescription: string) => Promise<void>;
  onCancelTask?: (task: VaultTask) => Promise<void>;
  onNavigatePath: (path: string, heading?: string | null) => void;
  onNavigateWikilink: (target: string) => void;
}

function addLocalDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return formatLocalDate(d);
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
  suggestedTaskTags = [],
  onScanTasks,
  onToggleTask,
  onEditTask,
  onCancelTask,
  onNavigatePath,
  onNavigateWikilink,
}: TasksBlockViewProps) {
  const [showQuery, setShowQuery] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const todayStr = useTodayDate();
  const result = useMemo(
    () => executeTasksQuery(query, allTasks, new Date()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, allTasks, todayStr],
  );

  const autoResize = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(76, el.scrollHeight + 2)}px`;
  };

  const handleToggle = async (task: VaultTask) => {
    setBusyId(task.id);
    try {
      await onToggleTask(task);
    } finally {
      setBusyId(null);
    }
  };

  const startEditing = (task: VaultTask) => {
    if (!onEditTask) return;
    setEditingId(task.id);
    setEditDraft(task.description);
    setEditError(null);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        autoResize(textareaRef.current);
        textareaRef.current.focus();
        const len = textareaRef.current.value.length;
        textareaRef.current.setSelectionRange(len, len);
      }
    });
  };

  const saveEdit = async (task: VaultTask, overrideDesc?: string) => {
    if (!onEditTask) return;
    const nextDesc = (overrideDesc ?? editDraft).replace(/\r?\n/g, ' ').trim();
    if (!nextDesc) {
      setEditError('Task text cannot be empty.');
      return;
    }
    if (nextDesc === task.description) {
      setEditingId(null);
      return;
    }
    setBusyId(task.id);
    setEditError(null);
    try {
      await onEditTask(task, nextDesc);
      setEditingId(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to save task.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCancelStatus = async (task: VaultTask) => {
    if (!onCancelTask) return;
    setBusyId(task.id);
    setEditError(null);
    try {
      await onCancelTask(task);
      setEditingId(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to cancel task.');
    } finally {
      setBusyId(null);
    }
  };

  const renderTaskRow = (task: VaultTask) => {
    const fileName = task.path.split('/').pop()?.replace(/\.md$/i, '') ?? task.path;
    const href = buildNoteHref(task.path, task.heading || null);
    const isChecked = task.statusType === 'DONE';
    const isCancelled = task.statusType === 'CANCELLED';
    const isEditing = editingId === task.id;
    const isBusy = busyId === task.id;

    if (isEditing) {
      const draftTags = extractTagsFromTaskDescription(editDraft);
      return (
        <li key={task.id} className="tasks-widget-item editing">
          <div className="task-inline-editor">
            <textarea
              ref={textareaRef}
              rows={3}
              className="task-inline-textarea"
              value={editDraft}
              disabled={isBusy}
              placeholder="Edit task text, links, tags, or dates…"
              onChange={(e) => {
                setEditDraft(e.target.value);
                autoResize(e.target);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void saveEdit(task);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditingId(null);
                  setEditError(null);
                }
              }}
            />

            {/* Clickable Tags Row — remove with × or add/toggle from vault suggestions */}
            <div className="task-inline-tags-row">
              <span className="task-quick-label">
                <Tag size={12} /> Tags:
              </span>
              {draftTags.map((tg) => (
                <span key={tg} className="tag-chip compact editable">
                  #{tg}
                  <button
                    type="button"
                    className="tag-chip-remove"
                    disabled={isBusy}
                    title={`Remove #${tg}`}
                    aria-label={`Remove #${tg}`}
                    onClick={() => {
                      const next = removeTagFromTaskDescription(editDraft, tg);
                      setEditDraft(next);
                      requestAnimationFrame(() => autoResize(textareaRef.current));
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
              <TagPickerButton
                activeTags={draftTags}
                suggestedTags={suggestedTaskTags}
                disabled={isBusy}
                label="Tag"
                onAddTag={(tg) => {
                  const next = addTagToTaskDescription(editDraft, tg);
                  setEditDraft(next);
                  requestAnimationFrame(() => autoResize(textareaRef.current));
                }}
                onRemoveTag={(tg) => {
                  const next = removeTagFromTaskDescription(editDraft, tg);
                  setEditDraft(next);
                  requestAnimationFrame(() => autoResize(textareaRef.current));
                }}
              />
            </div>

            {/* Schedule + Save / Cancel / Drop Footer */}
            <div className="task-inline-quick-bar">
              <span className="task-quick-label">
                <CalendarClock size={12} /> Schedule:
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                disabled={isBusy}
                onClick={() =>
                  void saveEdit(task, setScheduledDateInDescription(editDraft, addLocalDays(0)))
                }
              >
                ⏳ Today
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                disabled={isBusy}
                onClick={() =>
                  void saveEdit(task, setScheduledDateInDescription(editDraft, addLocalDays(1)))
                }
              >
                ⏳ Tomorrow
              </button>
              <label className="task-date-picker-chip" title="Pick a scheduled date">
                <input
                  type="date"
                  value={task.scheduled ?? ''}
                  disabled={isBusy}
                  onChange={(e) => {
                    if (!e.target.value) return;
                    void saveEdit(task, setScheduledDateInDescription(editDraft, e.target.value));
                  }}
                />
              </label>
              {editDraft.includes('⏳') && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  disabled={isBusy}
                  onClick={() =>
                    void saveEdit(task, setScheduledDateInDescription(editDraft, null))
                  }
                >
                  Clear ⏳
                </button>
              )}
            </div>

            <div className="task-inline-footer">
              {onCancelTask && !isCancelled ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs task-cancel-btn"
                  disabled={isBusy}
                  title="Mark task cancelled ([-])"
                  onClick={() => void handleCancelStatus(task)}
                >
                  <Ban size={12} /> Drop task
                </button>
              ) : (
                <span />
              )}
              <div className="task-inline-footer-actions">
                <span className="task-shortcut-hint">⌘↵ Save · Esc Cancel</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  disabled={isBusy}
                  onClick={() => {
                    setEditingId(null);
                    setEditError(null);
                  }}
                >
                  <X size={12} /> Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  disabled={isBusy}
                  onClick={() => void saveEdit(task)}
                >
                  <Check size={12} /> Save
                </button>
              </div>
            </div>

            {editError && <div className="alert-error compact">{editError}</div>}
          </div>
        </li>
      );
    }

    return (
      <li
        key={task.id}
        className={`tasks-widget-item ${isChecked ? 'done' : ''} ${isCancelled ? 'cancelled' : ''}`}
      >
        <input
          type="checkbox"
          className="task-checkbox"
          checked={isChecked}
          disabled={isBusy}
          onChange={() => void handleToggle(task)}
          aria-label={`Toggle task from ${fileName}`}
        />
        <span
          className="tasks-widget-desc"
          onDoubleClick={() => startEditing(task)}
          title={onEditTask ? 'Double-click to edit inline' : undefined}
        >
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
        {onEditTask && !result.display.hideEditButton && (
          <button
            type="button"
            className="icon-btn-xs task-row-edit-btn"
            disabled={isBusy}
            title="Edit task inline (or double-click)"
            aria-label="Edit task"
            onClick={() => startEditing(task)}
          >
            <Pencil size={12} />
          </button>
        )}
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
          {indexing && <span className="tasks-indexing-hint">(syncing vault tasks…)</span>}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {onScanTasks && !indexing && (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={onScanTasks}
              title="Rescan vault folders for tasks"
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
          {indexing ? 'Scanning vault tasks…' : 'No matching tasks.'}
        </div>
      ) : (
        <div className="tasks-widget-body">
          {result.groups.map((g) => renderGroup(g, 0))}
        </div>
      )}
    </div>
  );
}
