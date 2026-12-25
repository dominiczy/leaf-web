import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { firstName, messageText, postBeeper, uploadToBeeper, type Message, type Person } from '../../lib/beeper';

const drafts = new Map<string, string>();
const escapeRe = (s: string) => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');

interface ComposerProps {
  chat: string;
  thread?: string;
  placeholder: string;
  people: Person[];
  quote?: Message | null;
  onClearQuote?: () => void;
  onSent: () => void;
}

/** Remount with a key per conversation so each keeps its own draft. */
export function Composer({ chat, thread, placeholder, people, quote, onClearQuote, onSent }: ComposerProps) {
  const draftKey = chat + (thread || '');
  const [text, setText] = useState(drafts.get(draftKey) || '');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [options, setOptions] = useState<Person[]>([]);
  const [pick, setPick] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const mentions = useRef(new Map<string, string>());

  useEffect(() => {
    drafts.set(draftKey, text);
  }, [draftKey, text]);
  useLayoutEffect(() => {
    const el = area.current!;
    el.style.height = 'auto';
    el.style.height = Math.min(180, el.scrollHeight) + 'px';
  }, [text]);
  useEffect(() => {
    if (quote || thread) area.current?.focus();
  }, [quote, thread]);

  const mentionAt = () => {
    const el = area.current!;
    return el.value.slice(0, el.selectionStart).match(/(?:^|\s)@([^\s@]*(?: [^\s@]*)?)$/);
  };
  const choose = (p: Person) => {
    const el = area.current!;
    const end = el.selectionStart;
    const start = end - (mentionAt()?.[1].length ?? 0) - 1;
    el.setRangeText('@' + p.fullName + ' ', start, end, 'end');
    mentions.current.set('@' + p.fullName, p.id);
    setText(el.value);
    setOptions([]);
    el.focus();
  };

  const send = async () => {
    if (busy || !(text.trim() || file)) return;
    setBusy(true);
    setError('');
    try {
      let body = text.trim();
      const names = [...mentions.current.keys()].sort((a, b) => b.length - a.length);
      if (names.length) {
        body = body.replace(
          new RegExp(names.map(escapeRe).join('|'), 'g'),
          (n) => '[' + n + '](https://matrix.to/#/' + mentions.current.get(n) + ')',
        );
      }
      let attachment;
      if (file) {
        const up = await uploadToBeeper(file);
        if (up.error) throw new Error(up.error);
        attachment = { uploadID: up.uploadID, fileName: up.fileName, mimeType: up.mimeType };
      }
      await postBeeper('send', { chat, text: body, replyTo: thread || quote?.id, attachment });
      setText('');
      setFile(null);
      mentions.current.clear();
      onClearQuote?.();
      onSent();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Message not sent');
    } finally {
      setBusy(false);
      requestAnimationFrame(() => area.current?.focus());
    }
  };

  return (
    <div className="msg-composer">
      {options.length > 0 && (
        <div className="msg-suggest">
          {options.map((p, i) => (
            <button
              key={p.id}
              type="button"
              className={i === pick ? 'on' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(p);
              }}
            >
              {p.fullName}
            </button>
          ))}
        </div>
      )}
      {(quote || file) && (
        <div className="msg-context">
          <span>
            {quote && 'Replying to ' + [firstName(quote.senderName), messageText(quote)].filter(Boolean).join(': ')}
            {quote && file && ' · '}
            {file && 'Attached ' + file.name}
          </span>
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              setFile(null);
              onClearQuote?.();
            }}
          >
            Remove
          </button>
        </div>
      )}
      <div className="msg-box">
        <textarea
          ref={area}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => {
            setText(e.target.value);
            const m = mentionAt();
            setPick(0);
            setOptions(
              m
                ? people.filter((p) => !p.isSelf && p.fullName?.toLowerCase().includes(m[1].toLowerCase())).slice(0, 6)
                : [],
            );
          }}
          onBlur={() => setOptions([])}
          onPaste={(e) => {
            const pasted = e.clipboardData.files[0];
            if (pasted) {
              e.preventDefault();
              setFile(pasted);
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (options.length) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setPick((i) => (i + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                choose(options[pick]);
                return;
              }
              if (e.key === 'Escape') {
                e.stopPropagation();
                setOptions([]);
                return;
              }
            }
            if (e.key === 'Escape' && quote) {
              e.stopPropagation();
              onClearQuote?.();
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <input ref={picker} type="file" hidden onChange={(e) => setFile(e.target.files?.[0] || null)} />
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => picker.current?.click()}>
          Attach
        </button>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !(text.trim() || file)} onClick={() => void send()}>
          Send
        </button>
      </div>
      {error && (
        <div className="msg-failed" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
