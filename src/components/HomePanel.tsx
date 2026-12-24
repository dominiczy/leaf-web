import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { NoteMetadata } from '../types';
import { buildNoteHref } from '../lib/markdown';
import { isModifiedClick } from '../lib/vaultUtils';
import { ago, getBeeper, messageText, useBeeperChange, type BeeperStatus, type Message, type Page } from '../lib/beeper';
import { BeeperSetup, ChatList, SidebarMessages, type MessagesTarget, type SidebarScreen } from './messages/MessagesView';

interface CalendarEvent {
  id: string;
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
  unreadNotes: NoteMetadata[];
  onOpenMessages: (target: MessagesTarget) => void;
  onOpenNote: (path: string) => void;
  onOpenClippings: () => void;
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

export function HomePanel({ today, status, unreadNotes, onOpenMessages, onOpenNote, onOpenClippings }: HomePanelProps) {
  const [screens, setScreens] = useState<SidebarScreen[]>([]);
  const connected = !!status?.connected;

  return (
    <aside className="home-panel" aria-label="Today at a glance">
      <div className={'home-sections' + (connected && screens.length ? ' covered' : '')}>
      <Calendar today={today} />
      {status &&
        (status.connected ? (
          <>
            <Section
              title="Messages"
              className="home-messages"
              action={
                <button type="button" className="btn-link" onClick={() => setScreens([{}])}>
                  {status.unreadThreads ? 'Slack threads (' + status.unreadThreads + ')' : 'Slack threads'}
                </button>
              }
            >
              <ChatList tab="inbox" status={status} onSelect={(c) => setScreens([{ chat: c.id }])} />
            </Section>
            <Notion onOpen={(chat) => setScreens([{ chat }])} />
          </>
        ) : (
          <Section title="Messages">
            <BeeperSetup status={status} />
          </Section>
        ))}
      {unreadNotes.length > 0 && (
        <Section
          title="To read"
          action={
            <button type="button" className="btn-link" onClick={onOpenClippings}>
              All clippings
            </button>
          }
        >
          {unreadNotes.slice(0, 5).map((n) => (
            <a
              key={n.path}
              className="home-line"
              href={buildNoteHref(n.path)}
              onClick={(e) => {
                if (isModifiedClick(e)) return;
                e.preventDefault();
                onOpenNote(n.path);
              }}
            >
              {n.title}
            </a>
          ))}
        </Section>
      )}
      </div>
      {status && connected && <SidebarMessages status={status} screens={screens} onChange={setScreens} onExpand={onOpenMessages} />}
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
          setError('');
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
                <a href={e.url} target="_blank" rel="noreferrer" title={e.location || undefined}>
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

function Notion({ onOpen }: { onOpen: (chat: string) => void }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const load = useCallback(async () => {
    try {
      const page = await getBeeper<Page<Message>>('notion');
      setMessages(page.items.filter((m) => !NOTION_WELCOME.test(messageText(m))));
    } catch {
      setMessages([]);
    }
  }, []);
  useEffect(() => void load(), [load]);
  useBeeperChange(() => void load());

  if (messages.length === 0) return null;
  return (
    <Section title="Notion">
      {messages.slice(0, 5).map((m) => {
        const link = notionLink(m);
        const text = messageText(m).replace('Slack message contains unsupported elements.', '').trim();
        return link ? (
          <a key={m.id} className="home-line" href={link} target="_blank" rel="noreferrer">
            {text} <time>{ago(m.timestamp)}</time>
          </a>
        ) : (
          <button key={m.id} type="button" className="home-line" onClick={() => onOpen(m.chatID)}>
            {text} <time>{ago(m.timestamp)}</time>
          </button>
        );
      })}
    </Section>
  );
}

const NOTION_WELCOME = /Slack integration allows you|workspace was successfully connected/;

function notionLink(m: Message): string | null {
  const doc = new DOMParser().parseFromString(m.text || '', 'text/html');
  const links = [...doc.querySelectorAll('a')].map((a) => a.href);
  return links.find((href) => /^https:\/\/(www\.|app\.)?notion\.(so|com)\//.test(href) && !/\/(help|invite)\//.test(href)) || null;
}
