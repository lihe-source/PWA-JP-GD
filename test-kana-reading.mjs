import { readingProgress, readingFeedback, firstAttemptSummary } from './ui-runtime.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { BASIC_KANA } from './kana-data.js';
import {
  KanaReadingProgressManager,
  acceptedRomaji,
  buildKanaReadingProgress,
  checkKanaReadingAnswer,
  normalizeRomajiAnswer
} from './kana-reading.js';

const kana = character => BASIC_KANA.find(item => item.character === character);

test('kana reading answers normalize latin input and accept common aliases', () => {
  assert.equal(normalizeRomajiAnswer(' ＳＨＩ '), 'shi');
  assert.equal(checkKanaReadingAnswer(kana('あ'), 'A').correct, true);
  assert.equal(checkKanaReadingAnswer(kana('し'), 'si').correct, true);
  assert.equal(checkKanaReadingAnswer(kana('チ'), 'ti').correct, true);
  assert.deepEqual(acceptedRomaji(kana('を')), ['wo', 'o']);
  assert.equal(checkKanaReadingAnswer(kana('ふ'), 'ho').correct, false);
});

test('kana reading progress separates hiragana and katakana statistics', () => {
  const history = [
    { id: '1', character: 'あ', script: 'hiragana', romaji: 'a', answer: 'a', correct: true, ts: 1 },
    { id: '2', character: 'あ', script: 'hiragana', romaji: 'a', answer: 'i', correct: false, ts: 2 },
    { id: '3', character: 'ア', script: 'katakana', romaji: 'a', answer: 'a', correct: true, ts: 3 }
  ];
  const progress = buildKanaReadingProgress(history);
  assert.equal(progress.length, 2);
  assert.equal(progress.find(item => item.character === 'あ').accuracy, 50);
  assert.equal(progress.find(item => item.character === 'ア').accuracy, 100);
});

test('kana reading manager stores attempts and calculates summary', () => {
  const map = new Map();
  const storage = {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value))
  };
  const manager = new KanaReadingProgressManager(storage);
  manager.recordAttempt(kana('か'), 'ka', true);
  manager.recordAttempt(kana('き'), 'ke', false);
  assert.equal(manager.getSummary().attempts, 2);
  assert.equal(manager.getSummary().correct, 1);
  assert.equal(manager.getSummary().accuracy, 50);
});

import vm from 'node:vm';
import { readFileSync } from 'node:fs';
function readingSession(characters) {
  const source = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('Views.kanaReadingPractice ='), source.indexOf('// READING QUIZ VIEW'));
  const elements = new Map();
  for (const id of ['answer', 'submit', 'feedback', 'progress-text', 'progress-fill', 'character']) elements.set('kana-reading-' + id, { value: '', style: {}, classList: {toggle(){}}, setAttribute() {}, isConnected: true, focus() {}, setSelectionRange() {} });
  const timers = [], records = [];
  const context = { readingProgress, readingFeedback, firstAttemptSummary, Views: {}, checkKanaReadingAnswer, escapeHTML: String, showToast() {},
    document: { getElementById: id => elements.get(id) }, requestAnimationFrame() {},
    KanaReadingProgress: { recordAttempt: (...args) => records.push(args) },
    Sound: { playCorrect() {}, playWrong() {} }, setTimeout: fn => (timers.push(fn), timers.length) };
  vm.runInNewContext(block, context);
  const view = context.Views.kanaReadingPractice;
  view.state.items = characters.map(kana);
  view.state.initialTotal = characters.length;
  let finished = false;
  view.renderResult = () => { finished = true; };
  return { view, elements, records, get finished() { return finished; },
    submit(answer) { elements.get('kana-reading-answer').value = answer; view._submitCurrentAnswer({}); },
    advance() { timers.shift()?.(); } };
}
test('wrong third question appends after originals, dynamic progress and persistent input', () => {
  const s = readingSession(['あ', 'い', 'し', 'か']);
  const input = s.elements.get('kana-reading-answer');
  for (const answer of ['a', 'i', 'su']) { s.submit(answer); s.advance(); }
  assert.equal(s.view.state.items.length, 5);
  assert.equal(s.view.state.items[3].character, 'か');
  assert.equal(s.view.state.items[4].character, 'し');
  assert.match(s.elements.get('kana-reading-progress-text').textContent, /4 \/ 5/);
  s.submit('ka'); s.advance();
  assert.equal(s.finished, false);
  s.submit('shi'); s.advance();
  assert.equal(s.finished, true);
  assert.equal(s.records.length, 5);
  assert.equal(s.records.filter(r => r[2]).length, 4);
  assert.equal(s.elements.get('kana-reading-answer'), input);
});
test('wrong final and retry extend session; duplicate submit and empty input do not', () => {
  const s = readingSession(['し']);
  s.submit(''); assert.equal(s.records.length, 0);
  s.submit('su');
  s.view._submitCurrentAnswer({}); // same event cannot reuse the cleared answer
  assert.equal(s.view.state.items.length, 2);
  assert.equal(s.records.length, 1);
  s.advance(); assert.equal(s.finished, false);
  s.submit('su'); s.advance();
  assert.equal(s.view.state.items.length, 3);
  assert.equal(s.finished, false);
  s.submit('si'); s.advance();
  assert.equal(s.finished, true); assert.equal(s.records.length, 3);
});
test('all correct retains original total', () => {
  const s = readingSession(['あ', 'ア']);
  s.submit('a'); s.advance(); s.submit('a'); s.advance();
  assert.equal(s.finished, true); assert.equal(s.view.state.items.length, 2);
});

test('mixed reading retries each wrong original once, even when the original or review ends wrong', () => {
  const session = readingSession(['し', 'あ', 'し', 'パ']);
  const originalInput = session.elements.get('kana-reading-answer');
  const progress = session.elements.get('kana-reading-progress-text');
  const feedback = session.elements.get('kana-reading-feedback');

  session.view.state.questionMode = 'mixed';
  session.submit('su');
  assert.match(feedback.innerHTML, /shi.*已追加補練/);
  assert.match(progress.textContent, /2 \/ 4.*待補練 1 題/);
  session.submit('a');
  session.submit('su');
  session.submit('ba');

  assert.deepEqual(session.view.state.items.map(kana => kana.character), ['し','あ','し','パ','し','し','パ']);
  assert.match(progress.textContent, /錯題補練 1 \/ 3/);
  assert.equal(session.finished, false);
  session.submit('su');
  assert.doesNotMatch(feedback.innerHTML, /追加補練/);
  session.submit('shi');
  session.submit('ba');
  session.advance();

  assert.equal(session.finished, true);
  assert.equal(session.records.length, 7);
  assert.equal(session.view.state.items.length, 7);
  assert.equal(session.view.state.initialTotal, 4);
  assert.equal(session.elements.get('kana-reading-answer'), originalInput);
});

test('mixed reading with all correct answers skips the review round', () => {
  const session = readingSession(['あ', 'ア']);
  session.view.state.questionMode = 'mixed';
  session.submit('a');
  session.submit('a');
  session.advance();
  assert.equal(session.finished, true);
  assert.equal(session.records.length, 2);
  assert.equal(session.view.state.items.length, 2);
});

test('weak kana follow the displayed 90% boundary and update after new attempts or cleared history', () => {
  let records = [];
  let version = 0;
  const store = {
    getCollectionVersion: () => version,
    getRecordCollection: () => records,
    appendRecord(_key, entry) { records.push(entry); version += 1; },
    replaceRecordCollection(_key, entries) { records = entries; version += 1; }
  };
  const manager = new KanaReadingProgressManager(store);
  const setScores = (character, total, correct) => {
    for (let i = 0; i < total; i++) manager.recordAttempt(kana(character), 'a', i < correct);
  };
  assert.equal(manager.getWeakKeys().size, 0);
  setScores('あ', 10, 8);
  setScores('ア', 10, 9);
  setScores('ぴ', 19, 17);
  setScores('パ', 48, 43);
  assert.deepEqual(manager.getWeakKeys(), new Set(['hiragana:あ', 'hiragana:ぴ']));
  assert.ok(!manager.getWeakKeys().has('hiragana:い'));
  assert.equal(manager.getProgress().find(item => item.character === 'パ').accuracy, 90);
  setScores('あ', 10, 10);
  assert.deepEqual(manager.getWeakKeys(), new Set(['hiragana:ぴ']));
  manager.saveHistory([]);
  assert.equal(manager.getWeakKeys().size, 0);
});

test('weak reading uses the one-round retry rule and retains the first-attempt score', () => {
  const s = readingSession(['ガ', 'ぴ']);
  s.view.state.questionMode = 'weak';
  s.submit('ka');
  s.submit('pi');
  assert.match(s.elements.get('kana-reading-progress-text').textContent, /錯題補練 1 \/ 1/);
  s.submit('ka');
  s.advance();
  assert.equal(s.finished, true);
  assert.equal(s.records.length, 3);
  assert.equal(s.view.state.items.length, 3);
  assert.equal(firstAttemptSummary(s.view.state.results, s.view.state.initialTotal).accuracy, 50);
});

function answerSoundHarness(play) {
  const source = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  const files = [];
  class Player {
    set src(url) { this.url = url; files.push(new URL(url).pathname.split('/').pop()); }
    play() { return play(this.url); }
    pause() {}
  }
  const context = { window: { Audio: Player }, Audio: Player, URL, navigator: {}, document: { baseURI: 'https://example.test/app/' },
    APP_VERSION: 'test', setTimeout, clearTimeout };
  vm.runInNewContext(source.slice(source.indexOf('const Sound ='), source.indexOf('// Prime/resume Web Audio')) + '\nthis.sound = Sound;',context);
  let synthesized = 0;
  context.sound._withCtx = (_fn, _label, current) => { if (current()) synthesized++; return Promise.resolve(true); };
  return { sound: context.sound, files, get synthesized() { return synthesized; } };
}

test('two media cues are reused and unavailable or stalled media falls back to synthesis', async () => {
  const h = answerSoundHarness(url => url.includes('correct') ? Promise.resolve() : Promise.reject(Error('unavailable')));
  assert.ok(await h.sound.playCorrect());
  assert.ok(await h.sound.playWrong());
  assert.ok(await h.sound.playCorrect());
  assert.deepEqual(h.files, ['answer-correct.wav','answer-wrong.wav']);
  assert.equal(h.synthesized, 1);
  const stalled = answerSoundHarness(() => new Promise(() => {}));
  assert.ok(await stalled.sound.playWrong());
  assert.equal(stalled.synthesized, 1);
});

test('a late rejected cue cannot play over the next answer', async () => {
  let reject;
  const h = answerSoundHarness(url => url.includes('wrong') ? new Promise((_, r) => { reject = r; }) : Promise.resolve());
  const first = h.sound.playWrong();
  const next = h.sound.playCorrect();
  reject(Error('superseded'));
  assert.ok(await next);
  assert.equal(await first, false);
  assert.equal(h.synthesized, 0);
  assert.equal(h.sound.lastPlayed, '答對音效');
});
