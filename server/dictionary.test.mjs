import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createDictionary, pretty } from './dictionary.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dictionary-'));
fs.writeFileSync(
  path.join(dir, 'cedict.txt'),
  `# comment
了 了 [le5] /(completed action marker)/
了 了 [liao3] /to finish/to understand clearly/
了解 了解 [liao3 jie3] /to understand/to find out/
解 解 [jie3] /to divide/to solve/
學 学 [xue2] /to learn/to study/
學生 学生 [xue2 sheng5] /student/CL:個|个[ge4]/
生 生 [sheng1] /to be born/raw/
綠 绿 [lu:4] /green/
王 王 [Wang2] /surname Wang/
王 王 [wang2] /king/
`,
);
fs.writeFileSync(path.join(dir, 'default_readings.tsv'), '了\tle5\n');
const { words } = createDictionary({ dir });

it('marks tones on the right vowel', () => {
  expect(pretty('lu:4 shui3 gou3 xue2 sheng5')).toBe('lǜ shuǐ gǒu xué sheng');
});

it('reads a character as its word does, and by its usual reading alone', async () => {
  const [word] = await words('了解');
  expect(word).toMatchObject({ start: 0, text: '了解', meanings: ['to understand', 'to find out'] });
  expect(word.chars[0]).toMatchObject({ pinyin: 'liǎo', tone: 3, meanings: ['to finish', 'to understand clearly'] });
  expect((await words('了'))[0].chars[0].pinyin).toBe('le');
});

it('finds traditional words and leaves out measure words', async () => {
  const [word] = await words('學生');
  expect(word).toMatchObject({ simplified: '学生', meanings: ['student'] });
  expect(word.chars[1]).toMatchObject({ pinyin: 'sheng', tone: 5, meanings: ['to be born', 'raw'] });
});

it('prefers the everyday meaning to a surname', async () => {
  const [word] = await words('王');
  expect(word.meanings).toEqual(['king']);
  expect(word.others).toEqual([{ pinyin: 'Wáng', meaning: 'surname Wang' }]);
});

it('returns null without a dictionary', async () => {
  expect(await createDictionary({ dir: path.join(dir, 'none') }).words('王')).toBe(null);
});
