import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Sun } from 'lucide-react';
import type { DailyNotesConfig, VaultEntry } from '../types';
import { formatLocalDate } from '../lib/tasks';
import { useTodayDate } from '../lib/useTodayDate';
import { buildNoteHref } from '../lib/markdown';
import { isModifiedClick } from '../lib/vaultUtils';

interface DailyCalendarProps {
  entries: VaultEntry[];
  dailyConfig: DailyNotesConfig;
  activePath: string | null;
  onOpenCalendar?: (dailyFolder: string) => void;
  onOpenDailyDate: (dateStr: string) => void;
  onOpenPath: (path: string) => void;
}

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

function parseLocalDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function inferDailyFolder(entries: VaultEntry[], config: DailyNotesConfig): string {
  if (config.folder) return config.folder.replace(/^\/+|\/+$/g, '');
  const counts = new Map<string, number>();
  for (const e of entries) {
    if (!e.isDir && e.ext === 'md' && /^\d{4}-\d{2}-\d{2}$/.test(e.basename)) {
      counts.set(e.folder, (counts.get(e.folder) ?? 0) + 1);
    }
  }
  let best = '';
  let max = 0;
  for (const [folder, count] of counts.entries()) {
    if (count > max) {
      best = folder;
      max = count;
    }
  }
  return best;
}

export function buildDailyDatePath(
  dateStr: string,
  entries: VaultEntry[],
  config: DailyNotesConfig,
): string {
  const folder = inferDailyFolder(entries, config);
  const expected = folder ? `${folder}/${dateStr}.md` : `${dateStr}.md`;
  const exact = entries.find((e) => !e.isDir && e.path.toLowerCase() === expected.toLowerCase());
  if (exact) return exact.path;
  const byName = entries.find(
    (e) =>
      !e.isDir &&
      e.ext === 'md' &&
      e.basename === dateStr &&
      (!folder || e.folder.toLowerCase() === folder.toLowerCase()),
  );
  return byName ? byName.path : expected;
}

export function DailyCalendar({
  entries,
  dailyConfig,
  activePath,
  onOpenCalendar,
  onOpenDailyDate,
  onOpenPath,
}: DailyCalendarProps) {
  const [open, setOpen] = useState(false);
  // Live date string that updates automatically at midnight / on tab focus without page reload!
  const todayStr = useTodayDate();
  const today = useMemo(() => parseLocalDate(todayStr), [todayStr]);

  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth());
  const wrapRef = useRef<HTMLDivElement>(null);

  // Keep calendar view month synced if day rolls over while closed
  useEffect(() => {
    if (!open) {
      setViewYear(today.getFullYear());
      setViewMonth(today.getMonth());
    }
  }, [today, open]);

  const dailyFolder = useMemo(
    () => inferDailyFolder(entries, dailyConfig),
    [entries, dailyConfig],
  );

  const existingDates = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of entries) {
      if (e.isDir || e.ext !== 'md') continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(e.basename)) continue;
      if (dailyFolder && e.folder.toLowerCase() !== dailyFolder.toLowerCase()) continue;
      map.set(e.basename, e.path);
    }
    return map;
  }, [entries, dailyFolder]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const recentDays = useMemo(() => {
    const list: { dateStr: string; label: string; shortDay: string; path: string; exists: boolean }[] =
      [];
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    const tomorrowStr = formatLocalDate(tomorrow);
    if (existingDates.has(tomorrowStr)) {
      list.push({
        dateStr: tomorrowStr,
        label: 'Tomorrow',
        shortDay: tomorrow.toLocaleDateString(undefined, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
        }),
        path: existingDates.get(tomorrowStr)!,
        exists: true,
      });
    }
    for (let offset = 0; offset < 7; offset++) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset);
      const ds = formatLocalDate(d);
      const label =
        offset === 0
          ? 'Today'
          : offset === 1
            ? 'Yesterday'
            : d.toLocaleDateString(undefined, { weekday: 'short' });
      const shortDay = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      const existingPath = existingDates.get(ds);
      list.push({
        dateStr: ds,
        label,
        shortDay,
        path: existingPath ?? buildDailyDatePath(ds, entries, dailyConfig),
        exists: Boolean(existingPath),
      });
    }
    return list;
  }, [today, existingDates, entries, dailyConfig]);

  const calendarCells = useMemo(() => {
    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const startWeekday = (firstOfMonth.getDay() + 6) % 7;
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: ({ dateStr: string; day: number; exists: boolean; path: string } | null)[] = [];
    for (let i = 0; i < startWeekday; i++) cells.push(null);
    for (let day = 1; day <= daysInMonth; day++) {
      const ds = formatLocalDate(new Date(viewYear, viewMonth, day));
      const existingPath = existingDates.get(ds);
      cells.push({
        dateStr: ds,
        day,
        exists: Boolean(existingPath),
        path: existingPath ?? buildDailyDatePath(ds, entries, dailyConfig),
      });
    }
    return cells;
  }, [viewYear, viewMonth, existingDates, entries, dailyConfig]);

  const monthTitle = new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });

  const todayPath = existingDates.get(todayStr) ?? buildDailyDatePath(todayStr, entries, dailyConfig);

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  return (
    <div className="daily-controls" ref={wrapRef}>
      {/* Always use ?daily=today and pass 'today' so it ALWAYS resolves live new Date() even across midnight! */}
      <a
        href="?daily=today"
        className={`btn btn-ghost btn-sm daily-today-btn ${activePath === todayPath ? 'active' : ''}`}
        title={`Open today's note (${todayStr}) — Cmd/Ctrl+click for new tab`}
        onClick={(e) => {
          if (isModifiedClick(e)) return;
          e.preventDefault();
          onOpenDailyDate('today');
        }}
      >
        <Sun size={14} />
        <span>Today</span>
      </a>

      <button
        type="button"
        className={`icon-btn ${open ? 'active' : ''}`}
        title="Past 7 days & Daily calendar"
        aria-label="Daily notes calendar"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) {
            const liveNow = new Date();
            setViewYear(liveNow.getFullYear());
            setViewMonth(liveNow.getMonth());
            if (onOpenCalendar) onOpenCalendar(dailyFolder || 'Areas/Journal');
          }
        }}
      >
        <Calendar size={15} />
      </button>

      {open && (
        <div className="popover-card daily-popover">
          <div className="daily-section-title">Past 7 Days</div>
          <div className="daily-recent-list">
            {recentDays.map((d) => {
              const isActive = activePath === d.path;
              const href = d.exists ? buildNoteHref(d.path) : `?daily=${d.dateStr}`;
              return (
                <a
                  key={d.dateStr}
                  href={href}
                  className={`daily-recent-item ${isActive ? 'active' : ''} ${d.exists ? '' : 'missing'}`}
                  onClick={(e) => {
                    if (isModifiedClick(e)) return;
                    e.preventDefault();
                    setOpen(false);
                    if (d.exists) onOpenPath(d.path);
                    else onOpenDailyDate(d.dateStr);
                  }}
                >
                  <span className="daily-recent-label">
                    <span className={`daily-dot ${d.exists ? 'present' : ''}`} />
                    {d.label}
                  </span>
                  <span className="daily-recent-date">{d.shortDay}</span>
                </a>
              );
            })}
          </div>

          <div className="daily-cal-header">
            <button
              type="button"
              className="icon-btn-xs"
              onClick={() => shiftMonth(-1)}
              aria-label="Previous month"
            >
              <ChevronLeft size={14} />
            </button>
            <span className="daily-cal-month">{monthTitle}</span>
            <button
              type="button"
              className="icon-btn-xs"
              onClick={() => shiftMonth(1)}
              aria-label="Next month"
            >
              <ChevronRight size={14} />
            </button>
          </div>

          <div className="daily-cal-grid">
            {WEEKDAYS.map((w) => (
              <span key={w} className="daily-cal-weekday">
                {w}
              </span>
            ))}
            {calendarCells.map((cell, idx) => {
              if (!cell) return <span key={`empty-${idx}`} />;
              const isToday = cell.dateStr === todayStr;
              const isActive = activePath === cell.path;
              const href = cell.exists ? buildNoteHref(cell.path) : `?daily=${cell.dateStr}`;
              return (
                <a
                  key={cell.dateStr}
                  href={href}
                  className={`daily-cal-day ${isToday ? 'today' : ''} ${isActive ? 'active' : ''} ${cell.exists ? 'has-note' : ''}`}
                  title={
                    cell.exists
                      ? `${cell.dateStr} — click to open (Cmd/Ctrl+click for new tab)`
                      : `${cell.dateStr} — click to create daily note`
                  }
                  onClick={(e) => {
                    if (isModifiedClick(e)) return;
                    e.preventDefault();
                    setOpen(false);
                    if (cell.exists) onOpenPath(cell.path);
                    else onOpenDailyDate(cell.dateStr);
                  }}
                >
                  <span>{cell.day}</span>
                  {cell.exists && <i className="cal-note-dot" />}
                </a>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
