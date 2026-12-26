import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';

interface Reading {
  pinyin: string;
  meaning: string;
}

interface HanziWord {
  start: number;
  text: string;
  meanings: string[];
  others: Reading[];
  simplified?: string;
  traditional?: string;
  chars: { char: string; pinyin: string; tone: number; meanings: string[]; others: Reading[]; parts: { char: string; meaning: string }[] }[];
}

export const HAN = /\p{Script=Han}/u;
const HAN_RUN = /\p{Script=Han}+/gu;
const SETTLE_MS = 90;

const cache = new Map<string, Promise<HanziWord[] | null>>();
let missing = false;

function wordsIn(text: string) {
  let words = cache.get(text);
  if (!words) {
    words = fetch('./api/dictionary?' + new URLSearchParams({ text }))
      .then((res) => {
        if (!res.ok) throw new Error('Dictionary request failed');
        return res.json();
      })
      .then((data: { words: HanziWord[] | null }) => {
        missing = !data.words;
        return data.words;
      });
    words.catch(() => cache.delete(text));
    cache.set(text, words);
  }
  return words;
}

const within = (range: Range, x: number, y: number) =>
  [...range.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);

function rangeOf(node: Text, start: number, end: number) {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return range;
}

/** The unbroken stretch of Chinese under a point, and which character in it was hit. */
function hanziAt(x: number, y: number) {
  let node: Node | undefined;
  let offset = 0;
  if (document.caretPositionFromPoint) {
    const caret = document.caretPositionFromPoint(x, y);
    node = caret?.offsetNode;
    offset = caret?.offset ?? 0;
  } else {
    const caret = document.caretRangeFromPoint(x, y);
    node = caret?.startContainer;
    offset = caret?.startOffset ?? 0;
  }
  if (!(node instanceof Text) || !node.parentElement?.closest('.msg-text')) return null;
  for (const run of node.data.matchAll(HAN_RUN)) {
    if (offset < run.index || offset > run.index + run[0].length) continue;
    // The caret lands between characters, so check the one on each side.
    for (const at of [offset, offset - 1])
      if (HAN.test(node.data[at] || '') && within(rangeOf(node, at, at + 1), x, y)) return { node, text: run[0], start: run.index, at: at - run.index };
  }
  return null;
}

/** Shows the pinyin and meaning of the Chinese word under the pointer in a list of messages. */
export function HanziHover({ box }: { box: RefObject<HTMLElement | null> }) {
  const [shown, setShown] = useState<{ word: HanziWord; range: Range } | null>(null);
  const card = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = box.current!;
    let timer = 0;
    let request = 0;
    let current: Range | null = null;
    const hide = () => {
      window.clearTimeout(timer);
      request++;
      if (!current) return;
      current = null;
      CSS.highlights?.delete('hanzi');
      setShown(null);
    };
    const look = async (x: number, y: number) => {
      const hit = hanziAt(x, y);
      if (!hit) return;
      const id = ++request;
      const words = await wordsIn(hit.text).catch(() => null);
      const word = words?.find((w) => hit.at >= w.start && hit.at < w.start + w.text.length);
      if (id !== request || !word || !hit.node.isConnected) return;
      const from = hit.start + word.start;
      current = rangeOf(hit.node, from, from + word.text.length);
      CSS.highlights?.set('hanzi', new Highlight(current));
      setShown({ word, range: current });
    };
    const move = (e: PointerEvent) => {
      if (current && !e.buttons && within(current, e.clientX, e.clientY)) return;
      hide();
      if (missing || e.buttons || e.pointerType === 'touch') return;
      timer = window.setTimeout(() => void look(e.clientX, e.clientY), SETTLE_MS);
    };
    el.addEventListener('pointermove', move);
    const events = ['pointerleave', 'pointerdown', 'scroll'];
    for (const type of events) el.addEventListener(type, hide);
    window.addEventListener('blur', hide);
    return () => {
      hide();
      el.removeEventListener('pointermove', move);
      for (const type of events) el.removeEventListener(type, hide);
      window.removeEventListener('blur', hide);
    };
  }, [box]);

  useLayoutEffect(() => {
    if (!shown) return;
    const word = shown.range.getClientRects()[0];
    const el = card.current;
    if (!word || !el) return;
    const { width, height } = el.getBoundingClientRect();
    const last = [...shown.range.getClientRects()].at(-1)!;
    const above = last.bottom + 8 + height > window.innerHeight - 8;
    el.style.left = Math.max(8, Math.min(word.left - 14, window.innerWidth - width - 8)) + 'px';
    el.style.top = Math.max(8, above ? word.top - height - 8 : last.bottom + 8) + 'px';
  }, [shown]);

  if (!shown) return null;
  const { word } = shown;
  const alternatives = (list: Reading[]) =>
    list.map((r) => (
      <small key={r.pinyin + r.meaning}>
        also {r.pinyin}: {r.meaning}
      </small>
    ));
  const parts = (c: HanziWord['chars'][number]) =>
    c.parts.length > 1 && <small>{c.parts.map((p) => [p.char, p.meaning].filter(Boolean).join(' ')).join(' + ')}</small>;
  return createPortal(
    <div ref={card} className="hanzi-card" role="tooltip">
      <div className="hanzi-word">
        {word.chars.map((c, i) => (
          <span key={i} className={'tone-' + c.tone}>
            <i>{c.pinyin}</i>
            {c.char}
          </span>
        ))}
        {(word.traditional || word.simplified) && (
          <small>{word.traditional ? 'trad. ' + word.traditional : 'simp. ' + word.simplified}</small>
        )}
      </div>
      <div className="hanzi-meaning">
        {word.meanings.length ? word.meanings.join('; ') : 'Not in the dictionary.'}
        {alternatives(word.others)}
        {word.chars.length === 1 && parts(word.chars[0])}
      </div>
      {word.chars.length > 1 && (
        <dl>
          {word.chars.map((c, i) => (
            <div key={i}>
              <dt className={'tone-' + c.tone}>{c.char}</dt>
              <dd>
                <b className={'tone-' + c.tone}>{c.pinyin}</b> {c.meanings.join('; ')}
                {parts(c)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>,
    document.body,
  );
}
