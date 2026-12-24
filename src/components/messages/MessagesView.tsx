import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ago,
  BeeperError,
  firstName,
  getBeeper,
  messageText,
  plural,
  postBeeper,
  useBeeperChange,
  type BeeperStatus,
  type Chat,
  type Message,
  type Page,
  type Person,
  type SlackThread,
} from '../../lib/beeper';
import { Archive, ArrowLeft, CircleDot, Hash, Maximize2, MessagesSquare, Pin } from 'lucide-react';
import { Composer } from './Composer';
import { Avatar, Timeline } from './Timeline';
import '../../messages.css';

export type MessagesTab = 'inbox' | 'threads' | 'archive';
export interface MessagesTarget {
  tab: MessagesTab;
  chat?: string;
  thread?: string;
  /** Message to scroll to in the channel. */
  focus?: string;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');

export function BeeperSetup({ status }: { status: BeeperStatus }) {
  const denied = new URLSearchParams(window.location.search).has('denied');
  return (
    <div className="msg-setup">
      <h2>{status.offline ? 'Open Beeper Desktop' : 'Connect to Beeper'}</h2>
      <p>
        {status.offline
          ? 'Messages come from Beeper Desktop, which needs to be running on this Mac.'
          : 'Beeper will ask you to approve access. Turn on “Allow sensitive actions” so you can reply from here. Your messages stay on this Mac.'}
      </p>
      {denied && <p className="msg-failed">Beeper did not approve the connection.</p>}
      {!status.offline && (
        <a className="btn btn-primary" href={'http://localhost:' + window.location.port + '/api/beeper/connect'}>
          Connect
        </a>
      )}
    </div>
  );
}

interface MessagesViewProps {
  status: BeeperStatus;
  live: boolean;
  target: MessagesTarget;
  onNavigate: (target: MessagesTarget) => void;
}

export function MessagesView({ status, live, target, onNavigate }: MessagesViewProps) {
  const { tab, chat, thread, focus } = target;
  const slackAccounts = useMemo(() => new Set(status.accounts.filter((a) => a.slack).map((a) => a.id)), [status.accounts]);
  const [channel, setChannel] = useState('');
  if (!status.connected) return <BeeperSetup status={status} />;

  const tabs: [MessagesTab, string][] = [
    ['inbox', 'Inbox'],
    ['threads', status.unreadThreads ? 'Slack threads (' + status.unreadThreads + ')' : 'Slack threads'],
    ['archive', 'Archive'],
  ];
  const note = !live
    ? 'Reconnecting to Beeper…'
    : status.sync.running && status.sync.total
      ? 'Finding threads: ' + status.sync.done + ' of ' + status.sync.total + ' Slack chats'
      : status.sync.error;

  return (
    <div className={'msg-view' + (chat ? ' open' : '') + (chat && thread && tab !== 'threads' ? ' side' : '')}>
      <section className="msg-list">
        <nav className="msg-tabs">
          {tabs.map(([key, label]) => (
            <button key={key} type="button" aria-current={tab === key} onClick={() => onNavigate({ tab: key })}>
              {label}
            </button>
          ))}
        </nav>
        {tab === 'threads' ? (
          <ThreadList
            status={status}
            channel={channel}
            onChannel={setChannel}
            selected={thread}
            onSelect={(t) => onNavigate({ tab, chat: t.chat, thread: t.root })}
          />
        ) : (
          <ChatList key={tab} tab={tab} status={status} selected={chat} onSelect={(c) => onNavigate({ tab, chat: c.id })} />
        )}
        {note && <div className="msg-status">{note}</div>}
      </section>
      {!chat ? (
        <div className="msg-pane msg-empty">{tab === 'threads' ? 'Pick a thread to read it.' : 'Pick a chat to read it.'}</div>
      ) : tab === 'threads' && thread ? (
        <ThreadPane
          key={chat + thread}
          chat={chat}
          root={thread}
          onClose={() => onNavigate({ tab })}
          onViewInChannel={() => onNavigate({ tab: 'inbox', chat, focus: thread })}
        />
      ) : (
        <>
          <ChatPane
            key={chat}
            chat={chat}
            archived={tab === 'archive'}
            slackAccounts={slackAccounts}
            openThread={thread}
            focus={focus}
            onOpenThread={(root) => onNavigate({ tab, chat, thread: root })}
            onThreadList={() => {
              setChannel(chat);
              onNavigate({ tab: 'threads' });
            }}
            onClose={() => onNavigate({ tab })}
          />
          {thread && <ThreadPane key={thread} chat={chat} root={thread} side onClose={() => onNavigate({ tab, chat })} />}
        </>
      )}
    </div>
  );
}

/** One screen in the Home sidebar. A screen without a chat is the Slack thread list. */
export interface SidebarScreen {
  chat?: string;
  thread?: string;
  focus?: string;
  channel?: string;
}

/** Chats and threads opened from the Home sidebar, stacked like screens on a phone. */
export function SidebarMessages({ status, screens, onChange, onExpand }: { status: BeeperStatus; screens: SidebarScreen[]; onChange: (screens: SidebarScreen[]) => void; onExpand: (target: MessagesTarget) => void }) {
  const slackAccounts = useMemo(() => new Set(status.accounts.filter((a) => a.slack).map((a) => a.id)), [status.accounts]);
  const back = () => onChange(screens.slice(0, -1));
  const open = (screen: SidebarScreen) => onChange([...screens, screen]);
  const fromChannel = !!screens[screens.length - 2]?.chat;

  return screens.map((s, i) => {
    const top = i === screens.length - 1;
    if (!s.chat)
      return (
        <div key={i} className="msg-pane home-screen" hidden={!top}>
          <header className="msg-head">
            <IconButton label="Back" onClick={back}>
              <ArrowLeft size={17} />
            </IconButton>
            <div>
              <h2>Slack threads</h2>
            </div>
            <IconButton label="Open full screen" onClick={() => onExpand({ tab: 'threads' })}>
              <Maximize2 size={15} />
            </IconButton>
          </header>
          <ThreadList
            status={status}
            channel={s.channel || ''}
            onChannel={(channel) => onChange(screens.map((x, n) => (n === i ? { channel } : x)))}
            onSelect={(t) => open({ chat: t.chat, thread: t.root })}
          />
        </div>
      );
    if (!top) return null;
    const { chat, thread, focus } = s;
    return (
      <div key={i + chat + (thread || '')} className="home-screen">
        {thread ? (
          <ThreadPane
            chat={chat}
            root={thread}
            onClose={back}
            onViewInChannel={fromChannel ? undefined : () => open({ chat, focus: thread })}
            onExpand={() => onExpand(fromChannel ? { tab: 'inbox', chat, thread } : { tab: 'threads', chat, thread })}
          />
        ) : (
          <ChatPane
            chat={chat}
            archived={false}
            slackAccounts={slackAccounts}
            focus={focus}
            onOpenThread={(root) => onChange([...screens.slice(0, -1), { chat, focus: root }, { chat, thread: root }])}
            onThreadList={() => open({ channel: chat })}
            onClose={back}
            onExpand={() => onExpand({ tab: 'inbox', chat, focus })}
          />
        )}
      </div>
    );
  });
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="btn btn-ghost btn-sm msg-icon" title={label} aria-label={label} onClick={onClick}>
      {children}
    </button>
  );
}

export function ChatList({ tab, status, selected, onSelect }: { tab: MessagesTab; status: BeeperStatus; selected?: string; onSelect: (c: Chat) => void }) {
  const [text, setText] = useState('');
  const [account, setAccount] = useState('');
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const expanded = useRef(false);
  const loadingOlder = useRef(false);

  const load = useCallback(
    async (after?: string | null, keepOlder = false) => {
      const id = ++seq.current;
      expanded.current = !!after || keepOlder;
      try {
        const page = await getBeeper<Page<Chat>>('chats', { q: text, account, cursor: after, inbox: tab === 'archive' && 'archive' });
        if (id !== seq.current) return;
        const items = page.items.filter((c) => !c.mergedIntoChatID);
        const last = items[items.length - 1]?.lastActivity || '';
        setChats((old) => {
          if (after) return [...(old || []), ...items];
          if (!keepOlder) return items;
          const fresh = new Set(items.map((c) => c.id));
          return [...items, ...(old || []).filter((c) => !fresh.has(c.id) && (c.lastActivity || '') < last)];
        });
        if (!keepOlder) setCursor(page.hasMore ? page.oldestCursor || null : null);
        setError('');
      } catch (err) {
        if (id === seq.current) setError(errorText(err));
      }
    },
    [text, account, tab],
  );
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), text ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [load, text]);
  useBeeperChange(() => {
    if (!text && !loadingOlder.current) void load(null, expanded.current);
  });

  const loadOlder = async () => {
    loadingOlder.current = true;
    await load(cursor);
    loadingOlder.current = false;
  };

  const slackCount = status.accounts.filter((a) => a.slack).length;
  return (
    <>
      <div className="msg-tools">
        <input type="search" className="text-input" placeholder="Search chats" aria-label="Search chats" value={text} onChange={(e) => setText(e.target.value)} />
        <select className="select-input" aria-label="Account" value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="">All accounts</option>
          {status.accounts
            .filter((a) => a.network !== 'Beeper')
            .map((a) => (
              <option key={a.id} value={a.id}>
                {(a.slack && slackCount > 1 ? 'Slack · ' + a.name : a.network) + (/required|disconnected|disabled/.test(a.status) ? ' (needs reconnecting in Beeper)' : '')}
              </option>
            ))}
        </select>
      </div>
      <div className="msg-rows">
        {error && <div className="msg-failed msg-pad">{error}</div>}
        {chats?.map((c) => <ChatRow key={c.id} chat={c} selected={selected === c.id} onSelect={() => onSelect(c)} />)}
        {chats?.length === 0 && <div className="msg-pad">{text ? 'No chats match.' : 'Nothing here.'}</div>}
        {cursor && (
          <button type="button" className="btn btn-secondary btn-sm msg-more" onClick={() => void loadOlder()}>
            Show older chats
          </button>
        )}
      </div>
    </>
  );
}

export function ChatRow({ chat: c, selected, onSelect }: { chat: Chat; selected?: boolean; onSelect: () => void }) {
  const unread = !c.isMuted && (c.unreadCount > 0 || c.isMarkedUnread);
  const p = c.preview;
  const other = c.participants.items.find((x) => !x.isSelf);
  const sender = p && (p.isSender ? 'You' : c.type === 'group' ? firstName(c.participants.items.find((x) => x.id === p.senderID)?.fullName || p.senderName) : '');
  return (
    <button type="button" className={'msg-row' + (unread ? ' unread' : '')} aria-current={selected} onClick={onSelect}>
      <Avatar id={c.id} name={c.title} img={c.imgURL || (c.type === 'single' ? other?.imgURL : undefined)} network={c.network} />
      <span className="msg-row-title">{c.title}</span>
      <span className="msg-row-time">
        {c.isPinned && <Pin size={11} aria-label="Pinned" />}
        {c.lastActivity && ago(c.lastActivity)}
      </span>
      <span className="msg-row-line">{p ? [sender, messageText(p)].filter(Boolean).join(': ') : c.network}</span>
      {unread && <span className="msg-count">{c.unreadCount || ''}</span>}
    </button>
  );
}

function ThreadList({ status, channel, onChannel, selected, onSelect }: { status: BeeperStatus; channel: string; onChannel: (id: string) => void; selected?: string; onSelect: (t: SlackThread) => void }) {
  const [text, setText] = useState('');
  const [filter, setFilter] = useState('');
  const [threads, setThreads] = useState<SlackThread[] | null>(null);
  const [channels, setChannels] = useState<{ id: string; title: string; threads: number }[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const seq = useRef(0);

  const load = useCallback(
    async (offset = 0) => {
      const id = ++seq.current;
      try {
        const page = await getBeeper<{ items: SlackThread[]; channels: typeof channels }>('threads', { q: text, filter, chat: channel, offset });
        if (id !== seq.current) return;
        setThreads((old) => (offset ? [...(old || []), ...page.items] : page.items));
        setChannels(page.channels);
        setMore(page.items.length === 60);
        setError('');
      } catch (err) {
        if (id === seq.current) setError(errorText(err));
      }
    },
    [text, filter, channel],
  );
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), text ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [load, text]);
  useBeeperChange(() => void load());

  return (
    <>
      <div className="msg-tools">
        <input type="search" className="text-input" placeholder="Search every thread" aria-label="Search every thread" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="segmented-control">
          {[
            ['', 'All'],
            ['mine', "I'm in"],
            ['unread', 'Unread'],
          ].map(([key, label]) => (
            <button key={key} type="button" className={filter === key ? 'active' : ''} aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {label}
            </button>
          ))}
        </div>
        <select className="select-input" aria-label="Channel" value={channel} onChange={(e) => onChannel(e.target.value)}>
          <option value="">All channels and DMs</option>
          {channels.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title} ({c.threads})
            </option>
          ))}
        </select>
      </div>
      <div className="msg-rows">
        {error && <div className="msg-failed msg-pad">{error}</div>}
        {threads?.map((t) => <ThreadRow key={t.chat + t.root} thread={t} selected={selected === t.root} onSelect={() => onSelect(t)} />)}
        {threads?.length === 0 && (
          <div className="msg-pad">
            {text ? 'No threads match.' : filter === 'unread' ? 'All caught up. Read threads stay under All.' : status.sync.running ? 'Finding your threads…' : 'No threads in the last ' + status.days + ' days.'}
          </div>
        )}
        {more && (
          <button type="button" className="btn btn-secondary btn-sm msg-more" onClick={() => void load(threads?.length)}>
            Show older threads
          </button>
        )}
      </div>
    </>
  );
}

export function ThreadRow({ thread: t, selected, onSelect }: { thread: SlackThread; selected?: boolean; onSelect: () => void }) {
  const starter = t.rootMessage && (t.rootMessage.isSender ? 'You' : firstName(t.rootMessage.senderName));
  return (
    <button type="button" className={'msg-thread' + (t.unread ? ' unread' : '')} aria-current={selected} onClick={onSelect}>
      <span className="msg-thread-top">
        <b>{t.title}</b>
        <span>{ago(t.latest)}</span>
        {t.unread > 0 && <i className="msg-dot" title={plural(t.unread, 'new reply', 'new replies')} />}
      </span>
      <span className="msg-thread-start">
        {starter && <b>{starter}: </b>}
        {messageText(t.rootMessage)}
      </span>
      <span className="msg-thread-foot">
        <span className="msg-stack">
          {t.people.slice(0, 3).map((p) => (
            <Avatar key={p.id} id={p.id} name={p.name} small />
          ))}
        </span>
        <span>
          {plural(t.replies, 'reply', 'replies')} · {t.lastMessage.isSender ? 'You' : firstName(t.lastMessage.senderName)}: {messageText(t.lastMessage)}
        </span>
      </span>
    </button>
  );
}

function useChat(id: string) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let stopped = false;
    getBeeper<Chat>('chat', { id }).then(
      (c) => !stopped && setChat(c),
      (err) => !stopped && setError(errorText(err)),
    );
    return () => {
      stopped = true;
    };
  }, [id]);
  const people = useMemo(() => new Map<string, Person>(chat?.participants.items.map((p) => [p.id, p])), [chat]);
  return { chat, people, error };
}

function useActions(setError: (message: string) => void) {
  const attempt = async (work: Promise<unknown>) => {
    try {
      await work;
      setError('');
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    }
  };
  return {
    attempt,
    onReact: (m: Message, key: string, remove: boolean) => void attempt(postBeeper('react', { chat: m.chatID, id: m.id, key, remove })),
    onOpenInBeeper: (m: Message) => void attempt(postBeeper('focus', { chat: m.chatID, id: m.id })),
  };
}

const merge = (a: Message[], b: Message[]) =>
  [...new Map([...a, ...b].map((m) => [m.id, m])).values()].sort((x, y) => x.timestamp.localeCompare(y.timestamp));

interface ChatPaneProps {
  chat: string;
  archived: boolean;
  slackAccounts: Set<string>;
  openThread?: string;
  focus?: string;
  onOpenThread: (root: string) => void;
  onThreadList: () => void;
  onClose: () => void;
  /** Set in the Home sidebar, where the header uses icons to fit. */
  onExpand?: () => void;
}

function ChatPane({ chat: id, archived, slackAccounts, openThread, focus, onOpenThread, onThreadList, onClose, onExpand }: ChatPaneProps) {
  const { chat, people, error: chatError } = useChat(id);
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [quote, setQuote] = useState<Message | null>(null);
  const [error, setError] = useState('');
  const { attempt, onReact, onOpenInBeeper } = useActions(setError);
  const slack = !!chat && slackAccounts.has(chat.accountID);
  const loaded = !!chat;

  const refresh = useCallback(async () => {
    if (!loaded) return;
    try {
      let page = await getBeeper<Page<Message>>('messages', { chat: id, slack: slack && '1' });
      let items = page.items;
      while (focus && page.hasMore && page.oldestCursor && !items.some((m) => m.id === focus)) {
        page = await getBeeper<Page<Message>>('messages', { chat: id, slack: slack && '1', cursor: page.oldestCursor });
        items = [...page.items, ...items];
      }
      const from = items[0]?.timestamp || '';
      setMessages((old) => merge((old || []).filter((m) => m.timestamp < from), items));
      setCursor((old) => old ?? (page.hasMore ? page.oldestCursor || null : null));
      if (document.hasFocus()) await postBeeper('chat/read', { chat: id });
    } catch (err) {
      setError(errorText(err));
    }
  }, [id, slack, loaded, focus]);
  useEffect(() => void refresh(), [refresh]);
  useBeeperChange(() => void refresh(), id);
  useEffect(() => {
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  const older = async () => {
    try {
      const page = await getBeeper<Page<Message>>('messages', { chat: id, cursor, slack: slack && '1' });
      setMessages((old) => merge(page.items, old || []));
      setCursor(page.hasMore ? page.oldestCursor || null : null);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const archive = async () => {
    if (await attempt(postBeeper('chat/archive', { chat: id, archived: !archived }))) onClose();
  };

  return (
    <div className="msg-pane msg-first">
      <header className="msg-head">
        {onExpand ? (
          <IconButton label="Back" onClick={onClose}>
            <ArrowLeft size={17} />
          </IconButton>
        ) : (
          <button type="button" className="btn btn-ghost btn-sm msg-back" onClick={onClose}>
            Back
          </button>
        )}
        <div>
          <h2>{chat?.title || 'Loading…'}</h2>
          {chat && <small>{chat.network + (chat.type === 'group' ? ' · ' + plural(chat.participants.total, 'member') : '')}</small>}
        </div>
        {onExpand ? (
          <>
            {slack && (
              <IconButton label="Threads" onClick={onThreadList}>
                <MessagesSquare size={16} />
              </IconButton>
            )}
            <IconButton label="Archive" onClick={() => void archive()}>
              <Archive size={16} />
            </IconButton>
            <IconButton label="Open full screen" onClick={onExpand}>
              <Maximize2 size={15} />
            </IconButton>
          </>
        ) : (
          <>
            {slack && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={onThreadList}>
                Threads
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void archive()}>
              {archived ? 'Unarchive' : 'Archive'}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void attempt(postBeeper('focus', { chat: id }))}>
              Open in Beeper
            </button>
          </>
        )}
      </header>
      {(error || chatError) && <div className="msg-failed msg-pad">{error || chatError}</div>}
      <Timeline
        messages={messages || []}
        people={people}
        slack={slack}
        openThread={openThread}
        highlight={focus}
        scrollKey={id}
        onReply={slack ? (m) => onOpenThread(m.id) : setQuote}
        onOpenThread={onOpenThread}
        onReact={onReact}
        onOpenInBeeper={onOpenInBeeper}
        header={
          cursor && (
            <button type="button" className="btn btn-secondary btn-sm msg-more" onClick={() => void older()}>
              Show earlier messages
            </button>
          )
        }
      />
      {chat &&
        (chat.isReadOnly ? (
          <div className="msg-notice">You can't post here.</div>
        ) : (
          <Composer
            chat={id}
            placeholder={'Message ' + chat.title}
            people={chat.participants.items}
            quote={quote}
            onClearQuote={() => setQuote(null)}
            onSent={() => window.setTimeout(() => void refresh(), 300)}
          />
        ))}
    </div>
  );
}

function ThreadPane({ chat: id, root, side, onClose, onViewInChannel, onExpand }: { chat: string; root: string; side?: boolean; onClose: () => void; onViewInChannel?: () => void; onExpand?: () => void }) {
  const { chat, people, error: chatError } = useChat(id);
  const [messages, setMessages] = useState<Message[]>([]);
  const [readTo, setReadTo] = useState<string | null>(null);
  const [error, setError] = useState('');
  const opened = useRef(false);
  const { attempt, onReact, onOpenInBeeper } = useActions(setError);

  const refresh = useCallback(async () => {
    try {
      const data = await getBeeper<{ readTo: string | null; items: Message[] }>('thread', { chat: id, root });
      let items = data.items;
      if (!items.some((m) => m.id === root)) {
        const first = await getBeeper<Message>('message', { chat: id, id: root }).catch((err) => {
          if (err instanceof BeeperError && err.status === 404) return null;
          throw err;
        });
        items = [first || { id: root, chatID: id, senderID: '', senderName: 'Unknown', timestamp: items[0]?.timestamp || '', text: 'Original message unavailable' }, ...items];
      }
      setMessages(items);
      if (!opened.current) setReadTo(data.readTo);
      opened.current = true;
      const newest = items[items.length - 1].timestamp;
      if (document.hasFocus() && items.length > 1 && (!data.readTo || newest > data.readTo)) await postBeeper('thread/read', { chat: id, root });
      setError('');
    } catch (err) {
      setError(errorText(err));
    }
  }, [id, root]);
  useEffect(() => void refresh(), [refresh]);
  useBeeperChange(() => void refresh(), id);
  useEffect(() => {
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  const markUnread = async () => {
    if (await attempt(postBeeper('thread/read', { chat: id, root, unread: true }))) onClose();
  };

  return (
    <aside className={'msg-pane' + (side ? ' msg-second' : '')} aria-label="Thread">
      <header className="msg-head">
        {onExpand ? (
          <IconButton label="Back" onClick={onClose}>
            <ArrowLeft size={17} />
          </IconButton>
        ) : (
          <button type="button" className="btn btn-ghost btn-sm msg-back" onClick={onClose}>
            Back
          </button>
        )}
        <div>
          <h2>Thread</h2>
          <small>{chat?.title}</small>
        </div>
        {onExpand ? (
          <>
            {onViewInChannel && (
              <IconButton label="View in channel" onClick={onViewInChannel}>
                <Hash size={16} />
              </IconButton>
            )}
            <IconButton label="Mark unread" onClick={() => void markUnread()}>
              <CircleDot size={16} />
            </IconButton>
            <IconButton label="Open full screen" onClick={onExpand}>
              <Maximize2 size={15} />
            </IconButton>
          </>
        ) : (
          <>
            {onViewInChannel && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={onViewInChannel}>
                View in channel
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void markUnread()}>
              Mark unread
            </button>
          </>
        )}
        {side && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        )}
      </header>
      {(error || chatError) && <div className="msg-failed msg-pad">{error || chatError}</div>}
      <Timeline messages={messages} people={people} slack thread={{ readTo }} scrollKey={id + root} onReact={onReact} onOpenInBeeper={onOpenInBeeper} />
      {chat && !chat.isReadOnly && (
        <Composer chat={id} thread={root} placeholder="Reply in thread" people={chat.participants.items} onSent={() => window.setTimeout(() => void refresh(), 300)} />
      )}
    </aside>
  );
}
