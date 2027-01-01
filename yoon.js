import { kanaToRomaji, katakanaToHiragana } from './daily-learning.js?v=V1_10_0';
import { toKatakana } from './japanese-learning.js?v=V1_10_0';
import { shuffleKana, MIXED_KANA_COUNTS } from './kana-data.js?v=V1_10_0';

const BASES = 'きぎしじちにひびぴみり';
const SMALL = 'ゃゅょ';
const pairs = /[きぎしじちにひびぴみり][ゃゅょ]/gu;
export const YOON_COUNTS = Object.freeze([10, ...MIXED_KANA_COUNTS]);

// Common vocabulary is available even on a fresh offline installation.
const vocabulary = [
  ['シャツ','しゃつ','襯衫'], ['写真','しゃしん','照片'], ['電車','でんしゃ','電車'],
  ['医者','いしゃ','醫師'], ['お茶','おちゃ','茶'], ['茶碗','ちゃわん','飯碗'],
  ['客','きゃく','客人'], ['百','ひゃく','一百'], ['おもちゃ','おもちゃ','玩具'], ['邪魔','じゃま','妨礙'],
  ['趣味','しゅみ','興趣'], ['宿題','しゅくだい','作業'], ['きゅうり','きゅうり','小黃瓜'],
  ['牛乳','ぎゅうにゅう','牛奶'], ['入学','にゅうがく','入學'], ['十','じゅう','十'],
  ['住所','じゅうしょ','地址'], ['注意','ちゅうい','留意'], ['野球','やきゅう','棒球'], ['ジュース','じゅーす','果汁'],
  ['今日','きょう','今天'], ['教室','きょうしつ','教室'], ['料理','りょうり','料理'],
  ['旅行','りょこう','旅行'], ['病院','びょういん','醫院'], ['金魚','きんぎょ','金魚'],
  ['貯金','ちょきん','存款'], ['チョコ','ちょこ','巧克力'], ['図書館','としょかん','圖書館'], ['一緒','いっしょ','一起']
];

export function normalizeYoonPreferences(value) {
  const prefs = value || {};
  return {
    script: ['hiragana','katakana','both'].includes(prefs.script) ? prefs.script : 'hiragana',
    kind: ['syllable','word','mixed'].includes(prefs.kind) ? prefs.kind : 'mixed',
    small: [...SMALL].includes(prefs.small) ? prefs.small : 'all',
    count: YOON_COUNTS.includes(Number(prefs.count)) ? Number(prefs.count) : 10
  };
}

function question(kind, word, reading, meaning) {
  const groups = reading.match(pairs) || [];
  if (!groups.length || /[ゃゅょ]/u.test(reading.replace(pairs, ''))) return null;
  const romaji = kanaToRomaji(reading);
  if (!/^[a-z]+$/.test(romaji)) return null;
  return { id: kind + ':' + reading, mode:'yoon', kind, word, reading, meaning, romaji,
    small: [...new Set(groups.map(pair => pair[1]))].join('') };
}

export function makeYoonSyllables() {
  return [...BASES].flatMap(base => [...SMALL].map(mark =>
    question('syllable', base + mark, base + mark, '拗音音節')));
}

export function makeYoonBank(personalWords = []) {
  const syllables = makeYoonSyllables();
  const words = new Map(vocabulary.map(([word, reading, meaning]) =>
    [reading, question('word', word, reading, meaning)]));
  for (const item of personalWords) {
    const word = String(item?.english || item?.word || item?.japanese || '').trim();
    const reading = katakanaToHiragana(String(item?.reading || item?.phonetic || item?.kana || word)
      .normalize('NFKC').trim()).normalize('NFC');
    if (!word || words.has(reading) || !/^[ぁ-ゖー]+$/u.test(reading)) continue;
    const entry = question('word', word, reading, String(item.chinese || item.meaning || '').trim());
    if (entry) words.set(reading, entry);
  }
  return [...syllables, ...words.values()];
}

export function selectYoonPool(bank, preferences) {
  const { kind, small } = normalizeYoonPreferences(preferences);
  const readings = new Set();
  return bank.filter(item => {
    if (kind !== 'mixed' && item.kind !== kind) return false;
    if (small !== 'all' && item.small !== small) return false;
    // A one-mora word (e.g. 茶) can have the same prompt as a basic syllable.
    if (readings.has(item.reading)) return false;
    readings.add(item.reading);
    return true;
  });
}

export function buildYoonQuestions(pool, preferences, random = Math.random) {
  if (!pool.length) return [];
  const { count, kind, script } = normalizeYoonPreferences(preferences);
  const scripts = script === 'both' ? shuffleKana(Array.from({length:count},
    (_, i) => i % 2 ? 'katakana' : 'hiragana'), random) : null;
  const items = [];
  while (items.length < count) {
    const round = shuffleKana(pool, random);
    if (round.length > 1 && round[0].id === items.at(-1)?.id) {
      [round[0], round[1]] = [round[1], round[0]];
    }
    if (kind === 'mixed' && round.length > 1 && round[0].kind === round[1].kind) {
      const other = round.findIndex(item => item.kind !== round[0].kind);
      if (other > 1) [round[1], round[other]] = [round[other], round[1]];
    }
    for (const item of round) {
      const alphabet = scripts?.[items.length] || script;
      items.push({ ...item, script:alphabet,
        display:alphabet === 'katakana' ? toKatakana(item.reading) : item.reading });
      if (items.length === count) break;
    }
  }
  return items;
}

export function yoonBreakdown(display) {
  const groups = [...new Set(String(display).match(/[きぎしじちにひびぴみりキギシジチニヒビピミリ][ゃゅょャュョ]/gu) || [])];
  return groups.map(group => `${group[0]} ＋ ${group[1]} → ${group}（${kanaToRomaji(group)}）`).join('、');
}
