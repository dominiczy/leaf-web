import { useEffect, useRef, useState } from 'react';

export interface Attachment {
  id?: string;
  type: 'unknown' | 'img' | 'video' | 'audio';
  srcURL?: string;
  fileName?: string;
  posterImg?: string;
  isVoiceNote?: boolean;
  isSticker?: boolean;
  size?: { width?: number; height?: number };
}

export interface Person {
  id: string;
  fullName?: string;
  imgURL?: string;
  isSelf?: boolean;
}

export interface ThreadSummary {
  replies: number;
  latest: string;
  unread: number;
  people: { id: string; name: string }[];
}

export interface Message {
  id: string;
  chatID: string;
  senderID: string;
  senderName?: string;
  timestamp: string;
  type?: string;
  text?: string;
  isSender?: boolean;
  isHidden?: boolean;
  isDeleted?: boolean;
  editedTimestamp?: string;
  linkedMessageID?: string;
  attachments?: Attachment[];
  reactions?: { reactionKey: string; participantID: string; imgURL?: string }[];
  sendStatus?: { status: string };
  thread?: ThreadSummary;
}

export interface Chat {
  id: string;
  accountID: string;
  network: string;
  title: string;
  type: 'single' | 'group';
  imgURL?: string;
  participants: { items: Person[]; total: number };
  lastActivity?: string;
  unreadCount: number;
  isMarkedUnread?: boolean;
  isMuted?: boolean;
  isPinned?: boolean;
  isReadOnly?: boolean;
  mergedIntoChatID?: string;
  preview?: Message;
}

export interface SlackThread {
  chat: string;
  root: string;
  title: string;
  replies: number;
  latest: string;
  unread: number;
  rootMessage: Message | null;
  lastMessage: Message;
  people: { id: string; name: string }[];
}

export interface BeeperStatus {
  connected: boolean;
  offline?: boolean;
  unreadThreads: number;
  days: number;
  sync: { running: boolean; done: number; total: number; error: string | null };
  accounts: { id: string; network: string; name?: string; status: string; statusText?: string; slack: boolean }[];
}

export interface Page<T> {
  items: T[];
  hasMore?: boolean;
  oldestCursor?: string | null;
}

export class BeeperError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch('./api/beeper/' + path, init);
  const data = await res.json();
  if (!res.ok) throw new BeeperError(data.error || 'Beeper request failed', res.status);
  return data as T;
}

type Query = Record<string, string | number | undefined | null | false>;
export const query = (values: Query) =>
  new URLSearchParams(
    Object.entries(values)
      .filter(([, v]) => v !== undefined && v !== null && v !== false && v !== '')
      .map(([k, v]) => [k, String(v)]),
  ).toString();

export const getBeeper = <T>(path: string, values: Query = {}) => request<T>(path + '?' + query(values));
export const postBeeper = <T>(path: string, body: unknown) =>
  request<T>(path, { method: 'POST', headers: { 'X-Leaf': '1' }, body: JSON.stringify(body) });
export const uploadToBeeper = (file: File) =>
  request<{ uploadID: string; fileName: string; mimeType: string; error?: string }>(
    'upload?' + query({ name: file.name }),
    { method: 'POST', headers: { 'X-Leaf': '1', 'Content-Type': file.type || 'application/octet-stream' }, body: file },
  );

export type BeeperChange = { type: string; chatID?: string };

const listeners = new Set<(change: BeeperChange) => void>();
const announce = (change: BeeperChange) => listeners.forEach((fn) => fn(change));

/** Runs callback shortly after messages change, once per burst. Pass a chat to ignore the others. */
export function useBeeperChange(callback: () => void, chat?: string) {
  const latest = useRef(callback);
  latest.current = callback;
  useEffect(() => {
    let timer = 0;
    const listener = (change: BeeperChange) => {
      if (chat && change.chatID && change.chatID !== chat) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => latest.current(), 300);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      window.clearTimeout(timer);
    };
  }, [chat]);
}

/** Connection status, kept current by the server's event stream. Use once, at the top of the app. */
export function useBeeper(enabled: boolean) {
  const [status, setStatus] = useState<BeeperStatus | null>(null);
  const [live, setLive] = useState(true);

  useEffect(() => {
    if (!enabled) return;
    let timer = 0;
    let stopped = false;
    const refresh = async () => {
      try {
        const next = await getBeeper<BeeperStatus>('state');
        if (!stopped) setStatus(next);
      } catch (err) {
        if (!stopped) {
          setStatus({
            connected: false,
            offline: err instanceof BeeperError && err.status === 503,
            unreadThreads: 0,
            days: 0,
            sync: { running: false, done: 0, total: 0, error: null },
            accounts: [],
          });
        }
      }
    };
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 300);
    };
    void refresh();
    const events = new EventSource('./api/beeper/events');
    events.addEventListener('live', (e) => {
      setLive(JSON.parse((e as MessageEvent).data).live);
      soon();
    });
    events.addEventListener('sync', (e) => {
      const sync = JSON.parse((e as MessageEvent).data);
      setStatus((s) => (s ? { ...s, sync } : s));
      if (!sync.running) announce({ type: 'sync' });
    });
    events.addEventListener('threads', () => {
      soon();
      announce({ type: 'threads' });
    });
    events.addEventListener('change', (e) => {
      soon();
      announce(JSON.parse((e as MessageEvent).data));
    });
    events.addEventListener('auth', soon);
    events.onerror = () => setLive(false);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      events.close();
    };
  }, [enabled]);

  return { status, live };
}

export const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many);
export const firstName = (name = '') => (name.startsWith('@') ? '' : name.split(' ')[0]);

export function ago(ts: string): string {
  const s = (Date.now() - new Date(ts).getTime()) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  if (s < 604800) return Math.floor(s / 86400) + 'd';
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function assetUrl(url?: string, name?: string): string | undefined {
  if (!url) return undefined;
  if (/^data:image\//.test(url)) return url;
  const source = url.startsWith('/') ? 'file://' + encodeURI(url) : url;
  return /^(mxc|localmxc|file):/.test(source) ? './api/beeper/asset?' + query({ url: source, name }) : undefined;
}

/** Chat previews name the kind of media but leave out the attachment. */
const MEDIA: Record<string, string> = { IMAGE: 'Photo', VIDEO: 'Video', AUDIO: 'Audio', VOICE: 'Voice message', FILE: 'File', STICKER: 'Sticker', LOCATION: 'Location' };

export function messageText(m?: Message | null): string {
  if (!m) return 'Original message unavailable';
  const doc = new DOMParser().parseFromString(toHtml(m.text), 'text/html');
  doc.querySelectorAll('script, style, mx-reply').forEach((n) => n.remove());
  doc.querySelectorAll('br, p, li, pre, blockquote, h1, h2, h3, td, th').forEach((n) => n.after(' '));
  const text = (doc.body.textContent || '').replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();
  if (text) return text;
  const a = m.attachments?.[0];
  if (!a) return MEDIA[m.type || ''] || 'Message';
  if (a.isVoiceNote) return 'Voice message';
  if (a.isSticker) return 'Sticker';
  return { img: 'Photo', video: 'Video', audio: 'Audio', unknown: a.fileName || 'File' }[a.type];
}

/** Beeper sends HTML for formatted messages and bare text otherwise. */
export function toHtml(text = ''): string {
  if (/<\/?[a-z][^>]*>|&(?:[a-z]+|#\d+);/i.test(text)) return text;
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
