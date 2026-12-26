import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react';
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
import { RichText } from './RichText';

const COLORS = ['#3d6f8e', '#8a5a44', '#5b6b2f', '#7a4f7d', '#a3563b', '#2f7467', '#555f8f', '#8b6a1f'];
const NETWORKS: [RegExp, string, string][] = [
  [/slack/i, 'S', '#611f69'],
  [/whatsapp/i, 'W', '#1b8a4b'],
  [/signal/i, 'Si', '#3a63d8'],
  [/linkedin/i, 'in', '#0a66c2'],
  [/twitter|^x$/i, 'X', '#111111'],
  [/wechat/i, '微', '#07843f'],
  [/telegram/i, 'T', '#2481b8'],
  [/imessage/i, 'i', '#2c7a33'],
];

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
  const badge = network && (NETWORKS.find(([re]) => re.test(network)) || [null, network[0], '#5d6662']);
  return (
    <span className={'msg-face' + (small ? ' small' : '')} title={small ? name : undefined}>
      <span className="msg-avatar" style={{ background: COLORS[hash % COLORS.length] }} aria-hidden="true">
        {letters}
        {src && <img src={src} alt="" loading="lazy" onError={(e) => (e.currentTarget.hidden = true)} />}
      </span>
      {badge && (
        <span className="msg-network" style={{ background: badge[2] as string }} title={network}>
          {badge[1] as string}
        </span>
      )}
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

function AttachmentView({ a }: { a: Attachment }) {
  const src = assetUrl(/^(mxc|localmxc):/.test(a.id || '') ? a.id : a.srcURL, a.fileName);
  if (!src) return <span className="msg-file">{a.fileName || 'Attachment (open in Beeper)'}</span>;
  if (a.type === 'img') {
    const { width, height } = a.size || {};
    return (
      <a href={src} target="_blank" rel="noreferrer">
        <img
          className="msg-media"
          src={src}
          alt={a.fileName || 'Image'}
          loading="lazy"
          style={width && height ? { aspectRatio: width + ' / ' + height, width: Math.min(360, width, (320 * width) / height) } : undefined}
        />
      </a>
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

export interface TimelineProps {
  messages: Message[];
  people: Map<string, Person>;
  slack: boolean;
  /** Set when showing one thread: the first message is the root. */
  thread?: { readTo: string | null };
  openThread?: string | null;
  highlight?: string | null;
  header?: ReactNode;
  scrollKey: string;
  onReply?: (m: Message) => void;
  onOpenThread?: (root: string) => void;
  onReact: (m: Message, key: string, remove: boolean) => void;
  onOpenInBeeper: (m: Message) => void;
}

export function Timeline(props: TimelineProps) {
  const { messages, slack, thread, scrollKey, highlight } = props;
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const before = useRef({ key: '', first: '', height: 0 });

  // Stay at the newest message while content loads, unless the reader has scrolled up.
  useLayoutEffect(() => {
    const el = box.current!;
    pinned.current = !highlight;
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(inner.current!);
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollKey, highlight]);

  useLayoutEffect(() => {
    const el = box.current!;
    const first = messages[0]?.id || '';
    const prev = before.current;
    if (pinned.current) el.scrollTop = el.scrollHeight;
    else if (prev.key === scrollKey && prev.first && prev.first !== first) el.scrollTop += el.scrollHeight - prev.height;
    before.current = { key: scrollKey, first, height: el.scrollHeight };
  }, [messages, scrollKey]);

  useLayoutEffect(() => {
    if (!highlight) return;
    const target = [...(inner.current?.querySelectorAll<HTMLElement>('[data-id]') || [])].find((n) => n.dataset.id === highlight);
    target?.scrollIntoView({ block: 'center' });
  }, [highlight, scrollKey, messages.length > 0]);

  const byId = new Map(messages.map((m) => [m.id, m]));
  const visible = messages.filter((m) => !m.isHidden && m.type !== 'REACTION');
  const firstNew = thread?.readTo ? visible.findIndex((m, i) => i > 0 && !m.isSender && m.timestamp > thread.readTo!) : -1;

  return (
    <div
      className={'msg-scroll' + (slack ? '' : ' bubbles')}
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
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
              <Row m={m} prev={newDay || i === firstNew ? undefined : prev} quoted={m.linkedMessageID ? byId.get(m.linkedMessageID) : undefined} {...props} />
              {thread && i === 0 && <div className="msg-rule">{plural(visible.length - 1, 'reply', 'replies')}</div>}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

function Row({ m, prev, quoted, people, slack, thread, openThread, highlight, onReply, onOpenThread, onReact, onOpenInBeeper }: TimelineProps & { m: Message; prev?: Message; quoted?: Message }) {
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
        {m.attachments?.map((a, i) => <AttachmentView key={a.id || i} a={a} />)}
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
          <button type="button" onClick={() => onReply(m)}>
            {slack ? 'Reply in thread' : 'Reply'}
          </button>
        )}
        <button type="button" onClick={() => onOpenInBeeper(m)}>
          Open in Beeper
        </button>
      </div>
    </div>
  );
}
