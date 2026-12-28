import { ArrowDown, ExternalLink, Reply } from 'lucide-react';
import { Fragment, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import {
  ago,
  assetUrl,
  firstName,
  messageText,
  plural,
  type Attachment,
  type Message,
  type Person,
} from '../../lib/beeper';
import { HAN, HanziHover } from './HanziHover';
import { NetworkLogo } from './NetworkLogo';
import { PhotoViewer, type Photo } from './PhotoViewer';
import { RichText } from './RichText';
import { alreadyShown, useShown } from './shown';

const COLORS = ['#3d6f8e', '#8a5a44', '#5b6b2f', '#7a4f7d', '#a3563b', '#2f7467', '#555f8f', '#8b6a1f'];

export function Avatar({ id, name, img, network, small }: { id: string; name?: string; img?: string; network?: string; small?: boolean }) {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + (c.codePointAt(0) || 0)) >>> 0;
  const letters = (name || '?')
    .replace(/^[#@+]/, '')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => [...w][0] || '')
    .join('')
    .toUpperCase();
  const src = assetUrl(img);
  return (
    <span className={'msg-face' + (small ? ' small' : '')} title={small ? name : undefined}>
      <span className="msg-avatar" style={{ background: COLORS[hash % COLORS.length] }} aria-hidden="true">
        {letters}
        {src && <img src={src} alt="" loading="lazy" onError={(e) => (e.currentTarget.hidden = true)} />}
      </span>
      {network && <NetworkLogo network={network} />}
    </span>
  );
}

const clock = (ts: string) => new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();
function dayLabel(ts: string) {
  const date = new Date(ts);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return 'Today';
  today.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

const attachmentUrl = (a: Attachment) => assetUrl(/^(mxc|localmxc):/.test(a.id || '') ? a.id : a.srcURL, a.fileName);

function AttachmentView({ a, onOpen }: { a: Attachment; onOpen: (src: string) => void }) {
  const src = attachmentUrl(a);
  if (!src) return <span className="msg-file">{a.fileName || 'Attachment (open in Beeper)'}</span>;
  if (a.type === 'img') {
    const { width, height } = a.size || {};
    return (
      <button type="button" className="msg-photo" aria-label="View photo" onClick={() => onOpen(src)}>
        <img
          className="msg-media"
          src={src}
          alt={a.fileName || 'Image'}
          loading="lazy"
          style={width && height ? { aspectRatio: width + ' / ' + height, width: Math.min(360, width, (320 * width) / height) } : undefined}
        />
      </button>
    );
  }
  if (a.type === 'video') return <video className="msg-media" src={src} controls preload="none" poster={assetUrl(a.posterImg)} />;
  if (a.type === 'audio') return <audio className="msg-media" src={src} controls preload="none" />;
  return (
    <a className="msg-file" href={src}>
      {a.fileName || 'Download file'}
    </a>
  );
}

/** The photos to move through while `open` is shown. Stickers are left out, unless one was opened. */
function photosIn(messages: Message[], people: Map<string, Person>, open: string): Photo[] {
  const photos = new Map<string, Photo>();
  for (const m of messages)
    for (const a of m.attachments || []) {
      const src = a.type === 'img' && attachmentUrl(a);
      if (!src || photos.has(src) || (a.isSticker && src !== open)) continue;
      const sender = m.isSender ? 'You' : people.get(m.senderID)?.fullName || m.senderName || 'Unknown';
      photos.set(src, { src, fileName: a.fileName, sender, when: dayLabel(m.timestamp) + ', ' + clock(m.timestamp) });
    }
  return [...photos.values()];
}

export interface TimelineProps {
  messages: Message[];
  people: Map<string, Person>;
  slack: boolean;
  /** Set when showing one thread: the first message is the root. */
  thread?: { readTo: string | null };
  openThread?: string | null;
  highlight?: string | null;
  /** The oldest unread message when the chat was opened. */
  firstNew?: string | null;
  header?: ReactNode;
  scrollKey: string;
  onReply?: (m: Message) => void;
  onOpenThread?: (root: string) => void;
  onReact: (m: Message, key: string, remove: boolean) => void;
  onOpenInBeeper: (m: Message) => void;
}

const TALL = 90;

/** On a tall message, moves the actions to whichever visible end is nearer the pointer. */
function placeActions(e: PointerEvent<HTMLElement>) {
  const target = e.target as Element;
  const row = target.closest<HTMLElement>('.msg');
  if (!row || target.closest('.msg-actions')) return;
  const bar = row.querySelector<HTMLElement>('.msg-actions')!;
  const { top, bottom, height } = row.getBoundingClientRect();
  const tall = height > TALL;
  row.toggleAttribute('data-tall', tall);
  if (!tall) {
    bar.style.top = '';
    return;
  }
  const view = e.currentTarget.getBoundingClientRect();
  const middle = (Math.max(top, view.top) + Math.min(bottom, view.bottom)) / 2;
  const size = bar.offsetHeight;
  const at = e.clientY > middle ? Math.min(bottom - 6, view.bottom - size - 4) : Math.max(top - size + 6, view.top + 4);
  bar.style.top = at - top + 'px';
}

/** Where the reader is: at the newest message, or at a message some way down the view. */
interface Spot {
  pinned: boolean;
  anchor: { id: string; top: number } | null;
}

export function Timeline(props: TimelineProps) {
  const { messages, slack, thread, scrollKey, highlight } = props;
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [carried] = useState(() => alreadyShown<Spot>('spot ' + scrollKey));
  const spot = useRef<Spot>(carried ? { ...carried } : { pinned: true, anchor: null });
  useShown('spot ' + scrollKey, spot.current);
  /** Where the last programmatic scroll ended, to tell it from the reader's own. */
  const placed = useRef(-1);
  const newest = useRef('');
  const reached = useRef(carried ? highlight : null);
  const [away, setAway] = useState(false);
  const [openPhoto, setOpenPhoto] = useState<string | null>(null);
  const empty = messages.length === 0;

  const distance = () => box.current!.scrollHeight - box.current!.scrollTop - box.current!.clientHeight;
  /** Puts the reader back where they were after the content or the width changes. */
  const settle = () => {
    const el = box.current!;
    const { pinned, anchor } = spot.current;
    if (pinned) el.scrollTop = el.scrollHeight;
    else if (anchor) {
      const row = inner.current!.querySelector('[data-id="' + CSS.escape(anchor.id) + '"]');
      if (row) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.top;
    }
    placed.current = el.scrollTop;
    setAway(distance() > 300);
  };
  const remember = (pinned: boolean) => {
    const { top, bottom } = box.current!.getBoundingClientRect();
    let anchor: Spot['anchor'] = null;
    for (const row of inner.current!.querySelectorAll<HTMLElement>('[data-id]')) {
      const at = row.getBoundingClientRect().top - top;
      if (anchor && at >= bottom - top) break;
      anchor = { id: row.dataset.id!, top: at };
      if (at >= 0) break;
    }
    Object.assign(spot.current, { pinned, anchor });
  };
  const goTo = (target: Element, block: ScrollLogicalPosition) => {
    target.scrollIntoView({ block });
    remember(false);
    placed.current = box.current!.scrollTop;
  };
  const toLatest = () => {
    spot.current.pinned = true;
    settle();
  };

  useLayoutEffect(() => {
    const observer = new ResizeObserver(settle);
    observer.observe(inner.current!);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [scrollKey]);

  useLayoutEffect(() => {
    const last = visible[visible.length - 1];
    if (newest.current && last && last.id !== newest.current && last.isSender) spot.current.pinned = true;
    newest.current = last?.id || '';
    settle();
  }, [messages, scrollKey]);

  useLayoutEffect(() => {
    if (empty || reached.current === highlight) return;
    reached.current = highlight;
    const target = highlight && inner.current!.querySelector('[data-id="' + CSS.escape(highlight) + '"]');
    if (target) goTo(target, 'center');
  }, [highlight, scrollKey, empty]);

  useLayoutEffect(() => {
    const line = !carried && !highlight && inner.current!.querySelector('.msg-rule.new');
    if (line) goTo(line, 'start');
  }, [scrollKey, empty]);

  const byId = new Map(messages.map((m) => [m.id, m]));
  const visible = messages.filter((m) => !m.isHidden && m.type !== 'REACTION');
  const firstNew = thread?.readTo ? visible.findIndex((m, i) => i > 0 && !m.isSender && m.timestamp > thread.readTo!) : visible.findIndex((m) => m.id === props.firstNew);

  return (
    <div
      className={'msg-scroll' + (slack ? '' : ' bubbles')}
      ref={box}
      onPointerMove={placeActions}
      onScroll={(e) => {
        setAway(distance() > 300);
        if (Math.abs(e.currentTarget.scrollTop - placed.current) <= 2) return;
        placed.current = -1;
        remember(distance() < 80);
      }}
    >
      <HanziHover box={box} />
      <div ref={inner}>
        {props.header}
        {visible.map((m, i) => {
          const prev = thread && i === 1 ? undefined : visible[i - 1];
          const newDay = !thread && (!visible[i - 1] || !sameDay(visible[i - 1].timestamp, m.timestamp));
          return (
            <Fragment key={m.id}>
              {newDay && <div className="msg-day">{dayLabel(m.timestamp)}</div>}
              {i === firstNew && <div className="msg-rule new">New</div>}
              <Row m={m} prev={newDay || i === firstNew ? undefined : prev} quoted={m.linkedMessageID ? byId.get(m.linkedMessageID) : undefined} {...props} onOpenPhoto={setOpenPhoto} />
              {thread && i === 0 && <div className="msg-rule">{plural(visible.length - 1, 'reply', 'replies')}</div>}
            </Fragment>
          );
        })}
      </div>
      {away && (
        <button type="button" className="msg-latest" aria-label="Go to newest message" title="Go to newest message" onClick={toLatest}>
          <ArrowDown size={16} />
        </button>
      )}
      {openPhoto && <PhotoViewer photos={photosIn(visible, props.people, openPhoto)} src={openPhoto} onShow={setOpenPhoto} onClose={() => setOpenPhoto(null)} />}
    </div>
  );
}

function Row({ m, prev, quoted, people, slack, thread, openThread, highlight, onReply, onOpenThread, onReact, onOpenInBeeper, onOpenPhoto }: TimelineProps & { m: Message; prev?: Message; quoted?: Message; onOpenPhoto: (src: string) => void }) {
  if (m.type === 'NOTICE') return <div className="msg-notice">{messageText(m)}</div>;
  const person = people.get(m.senderID);
  const name = person?.fullName || m.senderName || 'Unknown';
  const joined =
    !!prev &&
    prev.type !== 'NOTICE' &&
    prev.senderID === m.senderID &&
    !prev.thread &&
    (slack || !m.linkedMessageID) &&
    new Date(m.timestamp).getTime() - new Date(prev.timestamp).getTime() < 300000;
  const reactions = new Map<string, { count: number; mine: boolean; img?: string }>();
  for (const r of m.reactions || []) {
    const group = reactions.get(r.reactionKey) || { count: 0, mine: false, img: r.imgURL };
    group.count++;
    group.mine ||= !!people.get(r.participantID)?.isSelf;
    reactions.set(r.reactionKey, group);
  }
  const when = thread && !sameDay(m.timestamp, new Date().toISOString())
    ? new Date(m.timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ', ' + clock(m.timestamp)
    : clock(m.timestamp);

  return (
    <div className={'msg' + (joined ? ' joined' : '') + (m.isSender ? ' mine' : '') + (highlight === m.id ? ' flash' : '') + (HAN.test(m.text || '') ? ' has-hanzi' : '')} data-id={m.id}>
      {(slack || !m.isSender) && (joined ? <span /> : <Avatar id={m.senderID} name={name} img={person?.imgURL} />)}
      <div className="msg-body">
        {!joined && (
          <div className="msg-who">
            <b>{name}</b>
            <time title={new Date(m.timestamp).toLocaleString()}>{when}</time>
          </div>
        )}
        {!slack && m.linkedMessageID && (
          <span className="msg-quote">
            {quoted ? [firstName(quoted.senderName), messageText(quoted)].filter(Boolean).join(': ') : 'Reply to an earlier message'}
          </span>
        )}
        {m.isDeleted ? (
          <i>Message deleted</i>
        ) : (
          m.text && (
            <div className="msg-text">
              <RichText text={m.text} />
              {m.editedTimestamp && <small> (edited)</small>}
            </div>
          )
        )}
        {m.attachments?.map((a, i) => <AttachmentView key={a.id || i} a={a} onOpen={onOpenPhoto} />)}
        {reactions.size > 0 && (
          <div className="msg-reactions">
            {[...reactions].map(([key, r]) => (
              <button key={key} type="button" className={r.mine ? 'on' : ''} onClick={() => onReact(m, key, r.mine)}>
                {assetUrl(r.img) ? <img src={assetUrl(r.img)} alt={key} height={14} /> : key} {r.count}
              </button>
            ))}
          </div>
        )}
        {m.thread && (
          <button type="button" className="msg-replies" aria-current={openThread === m.id} onClick={() => onOpenThread?.(m.id)}>
            <span className="msg-stack">
              {m.thread.people.slice(0, 3).map((p) => (
                <Avatar key={p.id} id={p.id} name={p.name} img={people.get(p.id)?.imgURL} small />
              ))}
            </span>
            <b>{plural(m.thread.replies, 'reply', 'replies')}</b>
            <span>Last reply {ago(m.thread.latest)}</span>
            {m.thread.unread > 0 && <i className="msg-dot" title="New replies" />}
          </button>
        )}
        {/FAIL/.test(m.sendStatus?.status || '') && <div className="msg-failed">Not sent. Open Beeper to retry.</div>}
      </div>
      <div className="msg-actions">
        {['👍', '❤️', '✅'].map((key) => (
          <button key={key} type="button" aria-label={'React ' + key} onClick={() => onReact(m, key, false)}>
            {key}
          </button>
        ))}
        {onReply && (
          <button type="button" title={slack ? 'Reply in thread' : 'Reply'} aria-label={slack ? 'Reply in thread' : 'Reply'} onClick={() => onReply(m)}>
            <Reply size={15} />
          </button>
        )}
        <button type="button" title="Open in Beeper" aria-label="Open in Beeper" onClick={() => onOpenInBeeper(m)}>
          <ExternalLink size={14} />
        </button>
      </div>
    </div>
  );
}
