import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { NoteMetadata } from '../types';
import { buildNoteHref } from '../lib/markdown';
import { isModifiedClick } from '../lib/vaultUtils';
import { ago, getBeeper, messageText, postBeeper, useBeeperChange, type BeeperStatus, type Chat, type Message, type SlackThread } from '../lib/beeper';
import { BeeperSetup, ChatRow, ThreadRow, type MessagesTarget } from './messages/MessagesView';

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

interface Attention {
  chats: Chat[];
  more: number;
  threads: SlackThread[];
  notionChat: string | null;
  notion: Message[];
}

interface HomePanelProps {
  today: string;
  status: BeeperStatus | null;
  unreadNotes: NoteMetadata[];
  onOpenMessages: (target: MessagesTarget) => void;
  onOpenNote: (path: string) => void;
  onOpenClippings: () => void;
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="home-section">
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

export function HomePanel({ today, status, unreadNotes, onOpenMessages, onOpenNote, onOpenClippings }: HomePanelProps) {
  return (
    <aside className="home-panel" aria-label="Today at a glance">
      <Calendar today={today} />
      {status &&
        (status.connected ? (
          <Messages onOpen={onOpenMessages} />
        ) : (
          <Section title="Needs you">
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

function Messages({ onOpen }: { onOpen: (target: MessagesTarget) => void }) {
  const [data, setData] = useState<Attention | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setData(await getBeeper<Attention>('attention'));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Messages could not be read.');
    }
  }, []);
  useEffect(() => void load(), [load]);
  useBeeperChange(() => void load());

  const markRead = async (path: string, body: unknown) => {
    try {
      await postBeeper(path, body);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not mark this as read.');
    }
  };
  const done = (path: string, body: unknown) => (
    <button type="button" className="btn btn-ghost btn-xs home-done" onClick={() => void markRead(path, body)}>
      Mark read
    </button>
  );
  const notion = (data?.notion || []).filter((m) => !NOTION_WELCOME.test(messageText(m)));
  const clear = data && data.chats.length === 0 && data.threads.length === 0;

  return (
    <>
      <Section
        title="Needs you"
        action={
          <button type="button" className="btn-link" onClick={() => onOpen({ tab: 'inbox' })}>
            All messages
          </button>
        }
      >
        {error && <p className="home-note msg-failed">{error}</p>}
        {clear && <p className="home-note">No unread messages or threads.</p>}
        {data?.threads.map((t) => (
          <div key={t.chat + t.root} className="home-item">
            <ThreadRow thread={t} onSelect={() => onOpen({ tab: 'threads', chat: t.chat, thread: t.root })} />
            {done('thread/read', { chat: t.chat, root: t.root })}
          </div>
        ))}
        {data?.chats.map((c) => (
          <div key={c.id} className="home-item">
            <ChatRow chat={c} onSelect={() => onOpen({ tab: 'inbox', chat: c.id })} />
            {done('chat/read', { chat: c.id })}
          </div>
        ))}
        {!!data?.more && <p className="home-note">And {data.more} more in Messages.</p>}
      </Section>
      {data && (
        <Section title="Notion">
          {notion.length === 0 && (
            <p className="home-note">
              In Notion, open Settings, then Notifications, and turn on Slack notifications. They will appear here.
            </p>
          )}
          {notion.slice(0, 5).map((m) => {
            const link = notionLink(m);
            const text = messageText(m).replace('Slack message contains unsupported elements.', '').trim();
            return link ? (
              <a key={m.id} className="home-line" href={link} target="_blank" rel="noreferrer">
                {text} <time>{ago(m.timestamp)}</time>
              </a>
            ) : (
              <button key={m.id} type="button" className="home-line" onClick={() => onOpen({ tab: 'inbox', chat: m.chatID })}>
                {text} <time>{ago(m.timestamp)}</time>
              </button>
            );
          })}
        </Section>
      )}
    </>
  );
}

const NOTION_WELCOME = /Slack integration allows you|workspace was successfully connected/;

function notionLink(m: Message): string | null {
  const doc = new DOMParser().parseFromString(m.text || '', 'text/html');
  const links = [...doc.querySelectorAll('a')].map((a) => a.href);
  return links.find((href) => /^https:\/\/(www\.|app\.)?notion\.(so|com)\//.test(href) && !/\/(help|invite)\//.test(href)) || null;
}
