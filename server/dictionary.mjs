import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MARKS = { a: 'āáǎà', e: 'ēéěè', i: 'īíǐì', o: 'ōóǒò', u: 'ūúǔù', ü: 'ǖǘǚǜ', A: 'ĀÁǍÀ', E: 'ĒÉĚÈ', O: 'ŌÓǑÒ' };

const syllables = (numbered) => numbered.split(' ').filter(Boolean);
const toneOf = (syllable) => Number(syllable.match(/[1-5]$/)?.[0] || 5);

/** "lu:4" -> "lǜ" */
function prettySyllable(raw) {
  const plain = raw.replace(/u:/g, 'ü').replace(/U:/g, 'Ü').replace(/[1-5]$/, '');
  const tone = toneOf(raw);
  if (tone === 5) return plain;
  const lower = plain.toLowerCase();
  let at = lower.search(/[ae]/);
  if (at < 0) at = lower.indexOf('ou');
  if (at < 0) at = Math.max(...[...'iouü'].map((v) => lower.lastIndexOf(v)));
  const marked = MARKS[plain[at]]?.[tone - 1];
  return marked ? plain.slice(0, at) + marked + plain.slice(at + 1) : plain;
}
export const pretty = (numbered) => syllables(numbered).map(prettySyllable).join(' ');

const isCrossRef = (def) => /^(?:(?:old |archaic |erhua )?variant of|see |used in )/i.test(def);
const isReference = (def) => isCrossRef(def) || /^cl:/i.test(def);

/** Drops measure words, keeps one form of 創|创, and gives bracketed pinyin its tone marks. */
const cleanDef = (def) =>
  def
    .replace(/\s*\(CL:[^)]*\)/g, '')
    .replace(/(\p{Script=Han}+)\|(\p{Script=Han}+)/gu, '$2')
    .replace(/\[([a-zA-Z0-9:,\- ]+)\]/g, (_, p) => ' (' + p.split(',').map((x) => pretty(x.trim())).join(', ') + ')')
    .trim();
/** The first plain sense, short enough to sit beside others. */
const gloss = (meaning) =>
  meaning
    .replace(/\([^)]*\)/g, '')
    .replace(/ radical in Chinese characters.*/, ' radical')
    .split(/[;,]/)[0]
    .trim();
const meanings = (entry) => {
  const real = entry.defs.filter((d) => !isReference(d));
  return (real.length ? real : entry.defs).map(cleanDef);
};

/**
 * Looks up Chinese words in a CC-CEDICT file, as HanziLens and HanziSnap do.
 * The folder holds cedict.txt and, optionally, ids.txt (character parts) and
 * default_readings.tsv (the usual reading of characters that have several).
 */
export function createDictionary({
  dir = process.env.DICTIONARY_DIR || path.join(os.homedir(), '.leaf-web', 'dictionary'),
} = {}) {
  const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
  let loading = null;

  async function load() {
    const optional = (name) => fs.readFile(path.join(dir, name), 'utf8').catch(() => '');
    const [cedict, ids, readings] = await Promise.all([
      fs.readFile(path.join(dir, 'cedict.txt'), 'utf8'),
      optional('ids.txt'),
      optional('default_readings.tsv'),
    ]);
    /** Word -> the lines that define it. Lines are only parsed when looked up. */
    const lines = new Map();
    const add = (word, line) => {
      const known = lines.get(word);
      if (known) known.push(line);
      else lines.set(word, [line]);
    };
    for (const line of cedict.split(/\r?\n/)) {
      if (!line || line[0] === '#') continue;
      const first = line.indexOf(' ');
      const second = line.indexOf(' ', first + 1);
      const trad = line.slice(0, first);
      const simp = line.slice(first + 1, second);
      add(simp, line);
      if (trad !== simp) add(trad, line);
    }
    const parts = new Map();
    for (const line of ids.split(/\r?\n/)) {
      if (line[0] === '#') continue;
      const [, char, shape] = line.split('\t');
      // Rarer parts than these are missing from most fonts.
      const found = shape?.replace(/\[.*?\]/g, '').match(/[\u2e80-\u2fdf\u3400-\u4dbf\u4e00-\u9fff]/g);
      if (found && shape !== char) parts.set(char, found);
    }
    const usual = new Map(readings.split(/\r?\n/).filter((l) => l && l[0] !== '#').map((l) => l.split('\t')));
    return { lines, parts, usual };
  }

  function lookups({ lines, parts, usual }) {
    const entries = (word) =>
      (lines.get(word) || []).map((line) => {
        const [, trad, simp, pinyin, defs] = line.match(/^(\S+) (\S+) \[([^\]]*)\] \/(.*)\/\s*$/) || [];
        return trad && { trad, simp, pinyin, defs: defs.split('/').map((d) => d.trim()).filter(Boolean) };
      }).filter(Boolean);

    /** An entry that only points at another one ("variant of 創|创[chuang4]") borrows its meaning. */
    function follow(entry) {
      const ref = entry.defs.map((d) => d.match(/(?:variant of|see(?: also)?|used in)\s+(\p{Script=Han}+)(?:\|(\p{Script=Han}+))?(?:\[([^\]]+)\])?/u)).find(Boolean);
      if (!ref) return entry;
      const word = ref[2] || ref[1];
      const target = entries(word).find(
        (e) => (!ref[3] || e.pinyin.toLowerCase() === ref[3].toLowerCase()) && e.defs.some((d) => !isReference(d)),
      );
      if (!target) return entry;
      if (word.length === entry.simp.length) return { ...entry, pinyin: target.pinyin, defs: target.defs };
      return { ...entry, defs: ['used in ' + word + ' (' + pretty(target.pinyin) + '): ' + meanings(target).slice(0, 2).join('; ')] };
    }

    /** The reading heard in context wins, then the character's usual one, then the fullest entry. */
    function best(word, heard = '') {
      const wanted = heard.toLowerCase();
      const score = (e) => {
        const p = e.pinyin.toLowerCase();
        return [
          p === wanted,
          !!wanted && p.replace(/[1-5]$/, '') === wanted.replace(/[1-5]$/, ''),
          usual.get(word) === p,
          !e.defs.some(isCrossRef),
          e.pinyin === p,
          !e.defs.every((d) => /surname/i.test(d)),
          e.defs.filter((d) => !isReference(d)).length,
        ].map(Number);
      };
      const ranked = entries(word)
        .map((e) => [score(e), e])
        .sort(([a], [b]) => {
          const i = a.findIndex((n, k) => n !== b[k]);
          return i < 0 ? 0 : b[i] - a[i];
        });
      const top = ranked[0]?.[1];
      return top && (top.defs.every(isReference) ? follow(top) : top);
    }

    /** Separate entries can share a reading, such as a place and a surname. */
    const allMeanings = (word, shown) => [
      ...new Set([shown, ...entries(word).filter((e) => e.pinyin === shown.pinyin && !e.defs.some(isCrossRef))].flatMap(meanings)),
    ];

    const others = (word, shown) =>
      entries(word)
        .filter((e) => e.pinyin !== shown.pinyin && e.defs.some((d) => !isReference(d)))
        .slice(0, 2)
        .map((e) => ({ pinyin: pretty(e.pinyin), meaning: meanings(e)[0] }));

    function character(char, heard) {
      const entry = best(char, heard);
      const reading = heard || entry?.pinyin || '';
      return {
        char,
        pinyin: pretty(reading),
        tone: toneOf(reading),
        meanings: entry ? allMeanings(char, entry).slice(0, 3) : [],
        others: entry ? others(char, entry) : [],
        parts: (parts.get(char) || (entry && parts.get(entry.trad)) || [])
          .filter((p) => p !== char)
          .slice(0, 5)
          .map((p) => {
            const e = best(p);
            return { char: p, meaning: e ? gloss(meanings(e)[0]) : '' };
          }),
      };
    }

    function describe(word) {
      const entry = best(word);
      const chars = [...word];
      const heard = entry ? syllables(entry.pinyin) : [];
      const paired = heard.length === chars.length;
      return {
        meanings: entry ? allMeanings(word, entry).slice(0, 5) : [],
        others: entry ? others(word, entry) : [],
        simplified: entry && entry.simp !== word ? entry.simp : undefined,
        traditional: entry && entry.simp === word && entry.trad !== word ? entry.trad : undefined,
        chars: chars.map((c, i) => character(c, paired ? heard[i] : '')),
      };
    }

    /** Splits text where a reader would, then joins neighbours that form a longer dictionary word. */
    function split(text) {
      const pieces = [...segmenter.segment(text)].flatMap(({ segment }) => {
        if (lines.has(segment)) return [segment];
        const out = [];
        const chars = [...segment];
        while (chars.length) {
          let n = chars.length;
          while (n > 1 && !lines.has(chars.slice(0, n).join(''))) n--;
          out.push(chars.splice(0, n).join(''));
        }
        return out;
      });
      const words = [];
      while (pieces.length) {
        let n = Math.min(5, pieces.length);
        while (n > 1 && !lines.has(pieces.slice(0, n).join(''))) n--;
        words.push(pieces.splice(0, n).join(''));
      }
      return words;
    }

    return (text) => {
      let start = 0;
      return split(text).map((word) => {
        const at = start;
        start += word.length;
        return { start: at, text: word, ...describe(word) };
      });
    };
  }

  return {
    /** Every word in text, or null when no dictionary is installed. */
    async words(text) {
      loading ||= load().then(lookups);
      try {
        return (await loading)(text.slice(0, 400));
      } catch (err) {
        loading = null;
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    },
  };
}
