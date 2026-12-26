import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { BeeperStatus } from '../lib/beeper';
import { BeeperSetup, ChatList, SidebarMessages, type ChatListHandle, type MessagesTarget, type SidebarScreen } from './messages/MessagesView';

interface CalendarEvent {
  id: string;
  calendar: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  joinUrl: string;
  url: string;
  needsReply: boolean;
}

interface HomePanelProps {
  today: string;
  status: BeeperStatus | null;
  /** Chats and threads open in the panel. Kept by the app so they survive hiding it. */
  screens: SidebarScreen[];
  onScreens: (screens: SidebarScreen[]) => void;
  onOpenMessages: (target: MessagesTarget) => void;
}

function Section({ title, className = '', action, children }: { title: string; className?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={('home-section ' + className).trim()}>
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

export function HomePanel({ today, status, screens, onScreens, onOpenMessages }: HomePanelProps) {
  const connected = !!status?.connected;
  const list = useRef<ChatListHandle>(null);

  return (
    <aside className="home-panel" aria-label="Today at a glance">
      <div className={'home-sections' + (connected && screens.length ? ' covered' : '')}>
      <Calendar today={today} />
      {status &&
        (status.connected ? (
          <Section
            title="Messages"
            className="home-messages"
            action={
              <button type="button" className="btn-link" onClick={() => onScreens([{}])}>
                {status.unreadThreads ? 'Slack threads (' + status.unreadThreads + ')' : 'Slack threads'}
              </button>
            }
          >
            <ChatList ref={list} tab="inbox" status={status} onSelect={(c) => onScreens([{ chat: c.id }])} />
          </Section>
        ) : (
          <Section title="Messages">
            <BeeperSetup status={status} />
          </Section>
        ))}
      </div>
      {status && connected && <SidebarMessages status={status} list={list} screens={screens} onChange={onScreens} onExpand={onOpenMessages} />}
    </aside>
  );
}

function Calendar({ today }: { today: string }) {
  const [events, setEvents] = useState<CalendarEvent[] | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      setNow(Date.now());
      try {
        const res = await fetch('./api/calendar', { cache: 'no-store' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        if (!stopped) {
          setEvents(data.events);
          setError(data.errors.join(' '));
        }
      } catch (err) {
        if (!stopped) setError(err instanceof Error ? err.message : 'Google Calendar could not be read.');
      }
    };
    void load();
    const timer = window.setInterval(load, 60_000);
    window.addEventListener('focus', load);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [today]);

  const midnight = new Date(today + 'T00:00:00');
  midnight.setDate(midnight.getDate() + 1);
  const startOf = (e: CalendarEvent) => new Date(e.allDay ? e.start + 'T00:00:00' : e.start).getTime();
  const endOf = (e: CalendarEvent) => new Date(e.allDay ? e.end + 'T00:00:00' : e.end).getTime();
  const left = (events || []).filter((e) => endOf(e) > now);
  const days: [string, CalendarEvent[]][] = [
    ['Today', left.filter((e) => startOf(e) < midnight.getTime())],
    ['Tomorrow', left.filter((e) => startOf(e) >= midnight.getTime())],
  ];
  const time = (ts: string) => new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

  return (
    <Section title="Calendar">
      {error && <p className="home-note msg-failed">{error}</p>}
      {events &&
        days.map(([label, list]) => (
          <div key={label} className="home-day">
            <h3>{label}</h3>
            {list.length === 0 && <p className="home-note">{label === 'Today' ? 'Nothing left today.' : 'Nothing scheduled.'}</p>}
            {list.map((e) => (
              <div key={e.id} className={'home-event' + (startOf(e) <= now && !e.allDay ? ' now' : '')}>
                <time>{e.allDay ? 'All day' : time(e.start)}</time>
                <a href={e.url} target="_blank" rel="noreferrer" title={[e.calendar, e.location].filter(Boolean).join(' · ') || undefined}>
                  {e.title}
                </a>
                {e.needsReply && <span className="home-tag">Reply</span>}
                {e.joinUrl && (
                  <a className="btn btn-accent-soft btn-xs" href={e.joinUrl} target="_blank" rel="noreferrer">
                    Join
                  </a>
                )}
              </div>
            ))}
          </div>
        ))}
    </Section>
  );
}
