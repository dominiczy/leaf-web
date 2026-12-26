import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ArchiveRestore, ArrowDownToLine, Bell, BellOff, ChevronLeft, Clock, ExternalLink, Inbox, Mail, MailOpen, Pin, PinOff } from 'lucide-react';
import { postBeeper, type Chat } from '../../lib/beeper';

export interface MenuAt {
  x: number;
  y: number;
}

/** One change made from the menu: what to send, and how the chat looks once it is done. */
export interface ChatAction {
  path: string;
  body: Record<string, unknown>;
  patch: Partial<Chat>;
  /** The chat moves to another list. */
  moves?: boolean;
}

export const runChatAction = (chat: Chat, action: ChatAction) => postBeeper(action.path, { chat: chat.id, ...action.body });

export const MARK_UNREAD: ChatAction = { path: 'chat/unread', body: {}, patch: { isMarkedUnread: true } };

export const isUnread = (c: Chat) => c.unreadCount > 0 || !!c.isMarkedUnread;

export function reminderAt(c: Chat): Date | null {
  const at = c.reminder?.remindAt ? new Date(c.reminder.remindAt) : null;
  return at && at.getTime() > Date.now() ? at : null;
}

export const reminderText = (d: Date) => d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function reminderChoices(): [string, Date][] {
  const now = new Date();
  const at = (days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
  const choices: [string, Date][] = [
    ['In 1 hour', new Date(now.getTime() + 3600_000)],
    ['In 3 hours', new Date(now.getTime() + 3 * 3600_000)],
  ];
  if (now.getHours() < 17) choices.push(['This evening', at(0, 18)]);
  choices.push(['Tomorrow morning', at(1, 9)], ['Next Monday', at((8 - now.getDay()) % 7 || 7, 9)]);
  return choices;
}

interface ChatMenuProps {
  chat: Chat;
  at: MenuAt;
  onAction: (action: ChatAction) => void;
  onOpenInBeeper: () => void;
  onClose: () => void;
}

export function ChatMenu({ chat, at, onAction, onOpenInBeeper, onClose }: ChatMenuProps) {
  const [reminding, setReminding] = useState(false);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement as HTMLElement | null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const { width, height } = ref.current!.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(at.x, window.innerWidth - width - 8)), top: Math.max(8, Math.min(at.y, window.innerHeight - height - 8)) });
    ref.current!.querySelector<HTMLElement>('button')?.focus();
  }, [at, reminding]);
  useEffect(() => {
    const before = opener.current;
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close.current();
    };
    const dismiss = () => close.current();
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', outside, true);
    window.addEventListener('blur', dismiss);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', outside, true);
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('resize', dismiss);
      if (before?.isConnected) before.focus();
    };
  }, []);

  const item = (icon: ReactNode, label: string, run: () => void, note?: string) => (
    <button key={label} type="button" role="menuitem" onClick={run}>
      {icon}
      <span>{label}</span>
      {note && <small>{note}</small>}
    </button>
  );
  const act = (action: ChatAction) => () => {
    onClose();
    onAction(action);
  };
  const update = (patch: Partial<Chat>, moves = false) => act({ path: 'chat/update', body: patch, patch, moves });
  const unread = isUnread(chat);
  const reminder = reminderAt(chat);

  return createPortal(
    <div
      ref={ref}
      className="popover-card msg-menu"
      role="menu"
      aria-label={chat.title}
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        const items = [...ref.current!.querySelectorAll<HTMLElement>('button')];
        const i = items.indexOf(document.activeElement as HTMLElement);
        if (e.key === 'ArrowDown') items[(i + 1) % items.length].focus();
        else if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length].focus();
        else if (e.key === 'Escape' || e.key === 'Tab') onClose();
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {reminding ? (
        <>
          {item(<ChevronLeft size={15} />, 'Back', () => setReminding(false))}
          <hr />
          {reminderChoices().map(([label, date]) =>
            item(
              <Clock size={15} />,
              label,
              act({ path: 'chat/remind', body: { at: date.toISOString() }, patch: { reminder: { remindAt: date.toISOString() } } }),
              date.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }),
            ),
          )}
        </>
      ) : (
        <>
          {unread
            ? item(<MailOpen size={15} />, 'Mark as read', act({ path: 'chat/read', body: {}, patch: { unreadCount: 0, isMarkedUnread: false } }))
            : item(<Mail size={15} />, 'Mark as unread', act(MARK_UNREAD))}
          {chat.isPinned ? item(<PinOff size={15} />, 'Unpin', update({ isPinned: false })) : item(<Pin size={15} />, 'Pin', update({ isPinned: true }))}
          {chat.isMuted ? item(<Bell size={15} />, 'Unmute', update({ isMuted: false })) : item(<BellOff size={15} />, 'Mute', update({ isMuted: true }))}
          {reminder
            ? item(<Clock size={15} />, 'Cancel reminder', act({ path: 'chat/remind', body: {}, patch: { reminder: null } }), reminderText(reminder))
            : item(<Clock size={15} />, 'Remind me…', () => setReminding(true))}
          <hr />
          {!chat.isArchived &&
            (chat.isLowPriority
              ? item(<Inbox size={15} />, 'Move to Inbox', update({ isLowPriority: false }, true))
              : item(<ArrowDownToLine size={15} />, 'Move to Low priority', update({ isLowPriority: true }, true)))}
          {chat.isArchived
            ? item(<ArchiveRestore size={15} />, 'Unarchive', update({ isArchived: false }, true))
            : item(<Archive size={15} />, 'Archive', update({ isArchived: true }, true))}
          <hr />
          {item(<ExternalLink size={15} />, 'Open in Beeper', () => {
            onClose();
            onOpenInBeeper();
          })}
        </>
      )}
    </div>,
    document.body,
  );
}
