import { useCallback, useEffect, useMemo, useRef, useState, useImperativeHandle, type MouseEvent, type ReactNode, type Ref, type RefObject } from 'react';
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
import { ArrowLeft, Clock, Hash, Mail, Maximize2, MessagesSquare, MoreHorizontal, Pin } from 'lucide-react';
import { useEscape } from '../../lib/useEscape';
import { ChatMenu, isUnread, MARK_UNREAD, reminderAt, reminderText, runChatAction, type ChatAction, type MenuAt } from './ChatMenu';
import { Composer } from './Composer';
import { alreadyShown, useShown } from './shown';
import { Avatar, Timeline } from './Timeline';
import '../../messages.css';

export type MessagesTab = 'inbox' | 'threads' | 'low' | 'archive';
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
  const list = useRef<ChatListHandle>(null);
  useEscape(chat ? () => onNavigate(thread && tab !== 'threads' ? { tab, chat } : { tab }) : null);
  if (!status.connected) return <BeeperSetup status={status} />;

  const tabs: [MessagesTab, string][] = [
    ['inbox', 'Inbox'],
    ['threads', status.unreadThreads ? 'Threads (' + status.unreadThreads + ')' : 'Threads'],
    ['low', 'Low priority'],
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
          <ChatList ref={list} key={tab} tab={tab} status={status} selected={chat} onSelect={(c) => onNavigate({ tab, chat: c.id })} onLeave={() => onNavigate({ tab })} />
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
            slackAccounts={slackAccounts}
            openThread={thread}
            focus={focus}
            onOpenThread={(root) => onNavigate({ tab, chat, thread: root })}
            onThreadList={() => {
              setChannel(chat);
              onNavigate({ tab: 'threads' });
            }}
            onClose={() => onNavigate({ tab })}
            list={list}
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
export function SidebarMessages({ status, list, screens, onChange, onExpand }: { status: BeeperStatus; list: RefObject<ChatListHandle | null>; screens: SidebarScreen[]; onChange: (screens: SidebarScreen[]) => void; onExpand: (target: MessagesTarget) => void }) {
  const slackAccounts = useMemo(() => new Set(status.accounts.filter((a) => a.slack).map((a) => a.id)), [status.accounts]);
  const back = () => onChange(screens.slice(0, -1));
  const open = (screen: SidebarScreen) => onChange([...screens, screen]);
  const fromChannel = !!screens[screens.length - 2]?.chat;
  useEscape(screens.length ? back : null);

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
            slackAccounts={slackAccounts}
            focus={focus}
            onOpenThread={(root) => onChange([...screens.slice(0, -1), { chat, focus: root }, { chat, thread: root }])}
            onThreadList={() => open({ channel: chat })}
            onClose={back}
            onExpand={() => onExpand({ tab: 'inbox', chat, focus })}
            list={list}
          />
        )}
      </div>
    );
  });
}

function IconButton({ label, onClick, children }: { label: string; onClick: (e: MouseEvent<HTMLButtonElement>) => void; children: ReactNode }) {
  return (
    <button type="button" className="btn btn-ghost btn-sm msg-icon" title={label} aria-label={label} onClick={onClick}>
      {children}
    </button>
  );
}

/** Lets an open chat make a change through the list, which shows it at once and reports any failure. */
export interface ChatListHandle {
  /** The request waits for `after`, so it cannot be overtaken by one already on its way. */
  act: (chat: Chat, action: ChatAction, after?: Promise<unknown> | null) => void;
}

export function ChatList({ ref, tab, status, selected, onSelect, onLeave }: { ref?: Ref<ChatListHandle>; tab: MessagesTab; status: BeeperStatus; selected?: string; onSelect: (c: Chat) => void; /** Close the selected chat. */ onLeave?: () => void }) {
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
        const page = await getBeeper<Page<Chat>>('chats', { q: text, account, cursor: after, inbox: tab === 'archive' ? 'archive' : tab === 'low' && 'low-priority' });
        if (id !== seq.current) return;
        const items = page.items.filter((c) => !c.mergedIntoChatID);
        const last = items[items.length - 1]?.lastActivity || '';
        setChats((old) => {
          if (after) return [...(old || []), ...items];
          if (!keepOlder) return items;
          const fresh = new Set(items.map((c) => c.id));
          return [...items, ...(old || []).filter((c) => !fresh.has(c.id) && (c.lastActivity || '') < last).sort((a, b) => (b.lastActivity || '').localeCompare(a.lastActivity || ''))];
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

  const [menu, setMenu] = useState<{ chat: Chat; at: MenuAt } | null>(null);
  const act = async (c: Chat, action: ChatAction, after?: Promise<unknown> | null) => {
    // An open chat marks itself read, so close it before marking it unread.
    if (c.id === selected && (action.moves || action.patch.isMarkedUnread)) onLeave?.();
    setChats((old) => old && (action.moves && !text ? old.filter((x) => x.id !== c.id) : old.map((x) => (x.id === c.id ? { ...x, ...action.patch } : x))));
    try {
      await after;
      await runChatAction(c, action);
      if (!text) await load(null, expanded.current);
    } catch (err) {
      await load(null, expanded.current);
      setError(errorText(err));
    }
  };

  useImperativeHandle(ref, () => ({ act: (c, action, after) => void act(c, action, after) }));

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
        {chats?.map((c) => <ChatRow key={c.id} chat={c} selected={selected === c.id} onSelect={() => onSelect(c)} onMenu={(at) => setMenu({ chat: c, at })} />)}
        {chats?.length === 0 && <div className="msg-pad">{text ? 'No chats match.' : 'Nothing here.'}</div>}
        {cursor && (
          <button type="button" className="btn btn-secondary btn-sm msg-more" onClick={() => void loadOlder()}>
            Show older chats
          </button>
        )}
      </div>
      {menu && (
        <ChatMenu
          chat={menu.chat}
          at={menu.at}
          onClose={() => setMenu(null)}
          onAction={(action) => void act(menu.chat, action)}
          onOpenInBeeper={() => void postBeeper('focus', { chat: menu.chat.id }).catch((err) => setError(errorText(err)))}
        />
      )}
    </>
  );
}

/** Places a menu under the button that opened it. */
const below = (e: MouseEvent<HTMLElement>): MenuAt => {
  const box = e.currentTarget.getBoundingClientRect();
  return { x: box.left, y: box.bottom + 4 };
};

function ChatRow({ chat: c, selected, onSelect, onMenu }: { chat: Chat; selected?: boolean; onSelect: () => void; onMenu: (at: MenuAt) => void }) {
  const unread = !c.isMuted && isUnread(c);
  const reminder = reminderAt(c);
  const p = c.preview;
  const other = c.participants.items.find((x) => !x.isSelf);
  const sender = p && (p.isSender ? 'You' : c.type === 'group' ? firstName(c.participants.items.find((x) => x.id === p.senderID)?.fullName || p.senderName) : '');
  return (
    <div
      className="msg-item"
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <button type="button" className={'msg-row' + (unread ? ' unread' : '')} aria-current={selected} onClick={onSelect}>
        <Avatar id={c.id} name={c.title} img={c.imgURL || (c.type === 'single' ? other?.imgURL : undefined)} network={c.network} />
        <span className="msg-row-title">{c.title}</span>
        <span className="msg-row-time">
          {reminder && (
            <span title={'Reminder: ' + reminderText(reminder)}>
              <Clock size={11} aria-label="Reminder set" />
            </span>
          )}
          {c.isPinned && <Pin size={11} aria-label="Pinned" />}
          {c.lastActivity && ago(c.lastActivity)}
        </span>
        <span className="msg-row-line">{p ? [sender, messageText(p)].filter(Boolean).join(': ') : c.network}</span>
        {unread && <span className="msg-count">{c.unreadCount || ''}</span>}
        {c.isMuted && c.isMarkedUnread && <i className="msg-dot" title="Marked unread" />}
      </button>
      <button type="button" className="btn msg-item-menu" title="Chat options" aria-label={'Options for ' + c.title} aria-haspopup="menu" onClick={(e) => onMenu(below(e))}>
        <MoreHorizontal size={15} />
      </button>
    </div>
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
  const [chat, setChat] = useState(() => alreadyShown<Chat | null>('chat ' + id) ?? null);
  useShown('chat ' + id, chat);
  const [error, setError] = useState('');
  const current = useRef(id);
  current.current = id;
  const load = useCallback(() => {
    getBeeper<Chat>('chat', { id }).then(
      (c) => current.current === id && setChat(c),
      (err) => current.current === id && setError(errorText(err)),
    );
  }, [id]);
  useEffect(load, [load]);
  useBeeperChange(load, id);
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
  [...new Map([...a, ...b].map((m) => [m.id, m])).values()].sort(
    (x, y) => x.timestamp.localeCompare(y.timestamp) || Number(x.sortKey) - Number(y.sortKey),
  );

/** Past this many messages an unread backlog is skipped, and the chat opens at the newest message. */
const BACKLOG = 500;
const BACKLOG_MS = 3000;

interface ShownChat {
  messages: Message[] | null;
  cursor: string | null;
  quote: Message | null;
  firstNew: string | null;
}

interface ChatPaneProps {
  chat: string;
  slackAccounts: Set<string>;
  openThread?: string;
  focus?: string;
  onOpenThread: (root: string) => void;
  onThreadList: () => void;
  onClose: () => void;
  list: RefObject<ChatListHandle | null>;
  /** Set in the Home sidebar, where the header uses icons to fit. */
  onExpand?: () => void;
}

function ChatPane({ chat: id, slackAccounts, openThread, focus, onOpenThread, onThreadList, onClose, list, onExpand }: ChatPaneProps) {
  const { chat, people, error: chatError } = useChat(id);
  const [carried] = useState(() => alreadyShown<ShownChat>(id));
  const [messages, setMessages] = useState<Message[] | null>(carried?.messages ?? null);
  const [cursor, setCursor] = useState<string | null>(carried?.cursor ?? null);
  const [quote, setQuote] = useState<Message | null>(carried?.quote ?? null);
  const [firstNew, setFirstNew] = useState<string | null>(carried?.firstNew ?? null);
  useShown<ShownChat>(id, { messages, cursor, quote, firstNew });
  const known = useRef(messages);
  known.current = messages;
  const [error, setError] = useState('');
  const { attempt, onOpenInBeeper } = useActions(setError);
  /** Shown straight away, since a refresh only covers the newest messages. */
  const showReaction = (m: Message, key: string, remove: boolean) => {
    const self = chat?.participants.items.find((p) => p.isSelf)?.id || '';
    setMessages((old) =>
      (old || []).map((x) => {
        if (x.id !== m.id) return x;
        const others = (x.reactions || []).filter((r) => r.participantID !== self || r.reactionKey !== key);
        const imgURL = x.reactions?.find((r) => r.reactionKey === key)?.imgURL;
        return { ...x, reactions: remove ? others : [...others, { reactionKey: key, participantID: self, imgURL }] };
      }),
    );
  };
  const onReact = async (m: Message, key: string, remove: boolean) => {
    showReaction(m, key, remove);
    if (!(await attempt(postBeeper('react', { chat: id, id: m.id, key, remove })))) showReaction(m, key, !remove);
  };
  const slack = !!chat && slackAccounts.has(chat.accountID);
  const loaded = !!chat;
  const [menu, setMenu] = useState<MenuAt | null>(null);
  /** Off once the chat is closed or marked unread, so a late refresh cannot mark it read. */
  const reading = useRef(true);
  /** Newest message already marked read. Marking read is itself a change, so this stops it repeating. */
  const readTo = useRef<string | null>(null);
  const markingRead = useRef<Promise<unknown> | null>(null);
  /** The chat as it was when opened, before opening it marks it read. */
  const atOpen = useRef<Chat | null>(null);
  atOpen.current ??= chat;
  const opened = useRef(!!messages);
  useEffect(() => {
    reading.current = true;
    return () => {
      reading.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!loaded) return;
    try {
      let page = await getBeeper<Page<Message>>('messages', { chat: id, slack: slack && '1' });
      let items = merge([], page.items);
      const loadBackTo = async (reached: () => boolean, more = () => true) => {
        while (!reached() && page.hasMore && page.oldestCursor && more()) {
          page = await getBeeper<Page<Message>>('messages', { chat: id, slack: slack && '1', cursor: page.oldestCursor });
          items = merge(page.items, items);
        }
        return reached() || !page.hasMore;
      };
      const had = known.current || [];
      let joined = true;
      if (had.length) {
        const newest = had[had.length - 1].timestamp;
        joined = await loadBackTo(
          () => items.some((m) => m.timestamp <= newest),
          () => items.length < BACKLOG,
        );
      }
      if (focus && !had.some((m) => m.id === focus)) await loadBackTo(() => items.some((m) => m.id === focus));
      else if (!opened.current && atOpen.current?.unreadCount) {
        const { unreadCount, lastReadMessageSortKey } = atOpen.current;
        const readKey = Number(lastReadMessageSortKey || 0);
        const isNew = (m: Message) => !!m.isUnread && !m.isSender && Number(m.sortKey) > readKey;
        const latest = { page, items };
        const deadline = Date.now() + BACKLOG_MS;
        const found = await loadBackTo(
          () => items.some((m) => Number(m.sortKey) <= readKey) || items.filter(isNew).length >= unreadCount,
          () => items.length < BACKLOG && Date.now() < deadline,
        );
        if (!found) ({ page, items } = latest);
        else if (!opened.current)
          setFirstNew(items.find((m) => isNew(m) && !m.isHidden && m.type !== 'REACTION')?.id || null);
      }
      opened.current = true;
      const from = items[0]?.timestamp || '';
      setMessages((old) => merge(joined ? (old || []).filter((m) => m.timestamp < from) : [], items));
      if (!had.length || !joined || from < had[0].timestamp) setCursor(page.hasMore ? page.oldestCursor || null : null);
      setError('');
      const newest = items[items.length - 1]?.id || '';
      if (document.hasFocus() && reading.current && newest !== readTo.current) {
        readTo.current = newest;
        const request = postBeeper('chat/read', { chat: id });
        markingRead.current = request.catch(() => null);
        await request.catch((err) => {
          readTo.current = null;
          throw err;
        });
      }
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

  const leaveUnread = () => {
    if (!chat) return;
    reading.current = false;
    onClose();
    list.current?.act(chat, MARK_UNREAD, markingRead.current);
  };
  const act = async (action: ChatAction) => {
    if (action.patch.isMarkedUnread) return leaveUnread();
    if (chat && (await attempt(runChatAction(chat, action))) && action.moves) onClose();
  };
  const more = (
    <IconButton label="Chat options" onClick={(e) => setMenu(below(e))}>
      <MoreHorizontal size={16} />
    </IconButton>
  );

  return (
    <div className="msg-pane msg-first">
      <header className="msg-head">
        {onExpand ? (
          <>
            <IconButton label="Back" onClick={onClose}>
              <ArrowLeft size={17} />
            </IconButton>
            <IconButton label="Mark as unread and go back" onClick={leaveUnread}>
              <Mail size={16} />
            </IconButton>
          </>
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
            {more}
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
            <button type="button" className="btn btn-ghost btn-sm" onClick={leaveUnread}>
              Mark unread
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void attempt(postBeeper('focus', { chat: id }))}>
              Open in Beeper
            </button>
            {more}
          </>
        )}
        {menu && chat && (
          <ChatMenu
            chat={chat}
            at={menu}
            onClose={() => setMenu(null)}
            onAction={(action) => void act(action)}
            onOpenInBeeper={() => void attempt(postBeeper('focus', { chat: id }))}
          />
        )}
      </header>
      {(error || chatError) && <div className="msg-failed msg-pad">{error || chatError}</div>}
      <Timeline
        messages={messages || []}
        people={people}
        slack={slack}
        openThread={openThread}
        highlight={focus}
        firstNew={firstNew}
        scrollKey={id}
        onReply={slack ? (m) => onOpenThread(m.id) : setQuote}
        onOpenThread={onOpenThread}
        onReact={(m, key, remove) => void onReact(m, key, remove)}
        onOpenInBeeper={onOpenInBeeper}
        header={
          !messages ? (
            <div className="msg-notice msg-loading">Loading…</div>
          ) : cursor && (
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
  const [carried] = useState(() => alreadyShown<{ messages: Message[]; readTo: string | null }>(id + root));
  const [messages, setMessages] = useState<Message[]>(carried?.messages ?? []);
  const [readTo, setReadTo] = useState<string | null>(carried?.readTo ?? null);
  useShown(id + root, { messages, readTo });
  const [error, setError] = useState('');
  const opened = useRef(messages.length > 0);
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
          <>
            <IconButton label="Back" onClick={onClose}>
              <ArrowLeft size={17} />
            </IconButton>
            <IconButton label="Mark as unread and go back" onClick={() => void markUnread()}>
              <Mail size={16} />
            </IconButton>
          </>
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
