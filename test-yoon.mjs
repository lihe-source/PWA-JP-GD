import test from 'node:test';
import assert from 'node:assert/strict';
import { makeYoonBank, selectYoonPool, buildYoonQuestions, normalizeYoonPreferences, yoonBreakdown } from './yoon.js';
import { checkWordReadingAnswer, WordReadingProgressManager } from './word-reading.js';
import { mergeLearningStates } from './learning-sync.js';

const bank = makeYoonBank();
const words = selectYoonPool(bank, { kind: 'word' });
const prompt = reading => bank.find(item => item.reading === reading);

test('empty vocabulary still offers the 33 standard morae and the screenshot word', () => {
  const syllables = selectYoonPool(bank, { kind: 'syllable' });
  assert.equal(new Set(syllables.map(item => item.reading)).size, 33);
  assert.equal(words.length, 30);
  assert.equal(prompt('しゃつ').romaji, 'shatsu');
  assert.equal(prompt('しゃつ').meaning, '襯衫');
  assert.equal(yoonBreakdown('シャツ'), 'シ ＋ ャ → シャ（sha）');
});

test('personal words are eligible only with real contracted sounds, deduplicated by reading', () => {
  const extended = makeYoonBank([
    { english: '試合', phonetic: 'しあい' }, { english: 'しやつ', phonetic: 'しやつ' },
    { english: 'シャツ', phonetic: 'ｼｬﾂ' }, { english: 'ミュージカル', chinese: '音樂劇' },
    { english: '乗車', phonetic: 'じょうしゃ', chinese: '乘車' },
    { english: 'ゃ', phonetic: 'ゃ' }, { english: '例', phonetic: 'きゃょ' }
  ]);
  assert.equal(extended.filter(item => item.reading === 'しゃつ').length, 1);
  assert(extended.some(item => item.reading === 'みゅーじかる'));
  assert(!extended.some(item => ['しあい','しやつ','ゃ','きゃょ'].includes(item.reading)));
  assert(!selectYoonPool(extended, {kind:'word', small:'ゃ'}).some(item => item.reading === 'じょうしゃ'));
  assert(selectYoonPool(extended, {kind:'word', small:'all'}).some(item => item.reading === 'じょうしゃ'));
});

test('mixed sessions cover both scripts and question types, obey filters and cycle the pool before repeats', () => {
  let seed = 25;
  const random = () => ((seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) / 4294967296);
  const prefs = {kind:'mixed', script:'both', small:'ゅ', count:100};
  const pool = selectYoonPool(bank, prefs);
  const quiz = buildYoonQuestions(pool, prefs, random);
  assert.equal(quiz.length, 100);
  assert.equal(quiz.filter(q => q.script === 'katakana').length, 50);
  assert(quiz.every(q => q.mode === 'yoon' && q.reading.includes('ゅ') && !/[ゃょ]/u.test(q.reading)));
  assert(quiz.every(q => (q.script === 'katakana' ? /ュ/ : /ゅ/).test(q.display)));
  assert.equal(new Set(quiz.slice(0, pool.length).map(q => q.reading)).size, pool.length);
  assert(quiz.every((q,i) => !i || q.reading !== quiz[i-1].reading));
  assert.equal(new Set(quiz.slice(0, 10).map(q => q.kind)).size, 2);
  assert.deepEqual(normalizeYoonPreferences(null), {script:'hiragana',kind:'mixed',small:'all',count:10});
});

test('the grader distinguishes large and small kana, accepts common romanizations and requires long vowels', () => {
  for (const [reading, accepted, rejected] of [
    ['しゃつ', ['shatsu', 'ＳＨＡＴＳＵ', 'syatu'], ['shiyatsu','shitsu','tsu']],
    ['ちゃ', ['cha','tya','cya'], ['chiya','chi']],
    ['じゃ', ['ja','jya','zya'], ['jiya']],
    ['びょういん', ['byouin','byōin'], ['biyouin','byoin']],
    ['じゅうしょ', ['juusho','jūsho','zyuusyo'], ['jiyuusho','jusho']]
  ]) {
    const q = prompt(reading);
    assert(q, reading);
    for (const a of accepted) assert(checkWordReadingAnswer(q,a).correct, a);
    for (const a of rejected) assert(!checkWordReadingAnswer(q,a).correct, a);
  }
});

test('regular and yoon attempts remain distinguishable after CSV restore and sync', () => {
  const make = () => {
    const values = new Map();
    return new WordReadingProgressManager({ getItem:k=>values.get(k), setItem:(k,v)=>values.set(k,v) });
  };
  const progress = make();
  const item = {...prompt('しゃつ'),script:'hiragana',display:'しゃつ'};
  progress.recordAttempt({...item,mode:'yoon'}, 'shiyatsu', false);
  progress.recordAttempt({...item,mode:'wordReading'}, 'shatsu', true);
  assert.equal(progress.getSummary('yoon').correct, 0);
  assert.equal(progress.getSummary('wordReading').attempts, 1);
  const restored = make();
  restored.importCSV(progress.exportCSV());
  const remote = mergeLearningStates({wordReadingHistory:restored.getHistory()}, {wordReadingHistory:progress.getHistory()});
  restored.mergeRemote(remote.wordReadingHistory);
  assert.equal(restored.getHistory('yoon').length, 1);
  assert.equal(restored.getSummary().attempts, 2);
});
