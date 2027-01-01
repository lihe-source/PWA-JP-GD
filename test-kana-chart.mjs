import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getKanaChart, makeChartPlayer, soundKey } from './kana-chart.js';
import clips from './kana-pronunciations.js';
import { getKanaSet } from './kana-data.js';
import { toKatakana } from './japanese-learning.js';

for (const script of ['hiragana', 'katakana']) {
  const glyph = value => script === 'katakana' ? toKatakana(value) : value;
  test(script + ' keeps vowel columns, empty positions and the independent nasal', () => {
    const chart = getKanaChart(script, 'basic');
    assert.deepEqual(chart.rows.map(row => row.label), ['a','ka','sa','ta','na','ha','ma','ya','ra','wa']);
    const chars = label => chart.rows.find(row => row.label === label).cells.map(cell => cell?.character ?? null);
    assert.deepEqual(chars('ya'), [glyph('や'),null,glyph('ゆ'),null,glyph('よ')]);
    assert.deepEqual(chars('wa'), [glyph('わ'),null,null,null,glyph('を')]);
    assert.equal(chart.nasal.character, glyph('ん'));
  });

  test(script + ' covers every kana in the curriculum exactly once with a playable MP3', () => {
    const all = ['basic','voiced','yoon'].map(section => {
      const chart = getKanaChart(script, section);
      return [...chart.rows.flatMap(row => row.cells), chart.nasal].filter(Boolean);
    });
    assert.deepEqual(all.map(section => section.length), [46,25,33]);
    assert.deepEqual(new Set(all.slice(0,2).flat().map(c => c.character)), new Set(getKanaSet({script}).map(c => c.character)));
    assert.equal(new Set(all.flat().map(c => c.character)).size, 104);
    assert.equal(Object.keys(clips).length, 101);
    assert.deepEqual(new Set(all.flat().map(item => soundKey(item.romaji))), new Set(Object.keys(clips)));
    for (const item of all.flat()) {
      const mp3 = Buffer.from(clips[soundKey(item.romaji)], 'base64');
      assert.ok(mp3.length > 400 && mp3[0] === 255 && (mp3[1] & 0xe0) === 0xe0, item.character);
    }
    assert.equal(soundKey('wo'), 'o');
    const yoon = getKanaChart(script,'yoon');
    const sha = yoon.rows.find(row => row.label === 'sha');
    assert.deepEqual(sha.cells.map(item => item?.character ?? null), [glyph('しゃ'),null,glyph('しゅ'),null,glyph('しょ')]);
  });
}

test('new taps cancel older clips, ignore stale playback errors and allow replay', async () => {
  const media = [], spoken = [];
  const player = makeChartPlayer({
    clips, speak: value => { spoken.push(value); return true; }, stopSpeech() {},
    createAudio: () => {
      let reject;
      const pending = new Promise((_, fail) => { reject = fail; });
      const clip = {play: () => pending, pause() { this.paused = true; }, removeAttribute() {}, reject};
      media.push(clip);
      return clip;
    }
  });
  const a = {character:'あ', romaji:'a'}, shi = {character:'し', romaji:'shi'};
  player.play(a); player.play(shi); player.play(shi);
  assert.ok(media[0].paused && media[1].paused);
  media[0].reject(new Error('old tap interrupted'));
  await Promise.resolve();
  assert.equal(spoken.length, 0);
  assert.equal(media[2].src, 'data:audio/mpeg;base64,' + clips.shi);
  const error = media[2].onerror;
  error(); media[2].reject(new Error('codec'));
  await Promise.resolve();
  assert.deepEqual(spoken, ['し']);
  player.stop(); error();
  assert.deepEqual(spoken, ['し']);
});

test('missing clips can use device speech and playback failure is reported', () => {
  const spoken = [], failed = [];
  const player = makeChartPlayer({
    clips: {}, speak: value => { spoken.push(value); return false; }, stopSpeech() {},
    onFailure: () => failed.push(true)
  });
  player.play({character:'ヲ',romaji:'wo'});
  assert.deepEqual(spoken,['オ']);
  assert.equal(failed.length, 1);
});

test('the current build installs the chart with its audio for offline playback', async () => {
  const read = name => readFile(new URL(name, import.meta.url), 'utf8');
  const [metadata, app, worker, html] = await Promise.all([
    read('version.json'), read('app.js'), read('sw.js'), read('index.html')
  ]);
  const {version, build} = JSON.parse(metadata);
  assert.ok(app.includes('currentBuild: ' + build + ','));
  for (const asset of ['kana-chart.js','kana-pronunciations.js']) {
    const url = './' + asset + '?v=' + version;
    assert.ok(worker.includes("'" + url + "'") && app.includes("'" + url + "'"), url);
  }
  assert.match(html, /media-src 'self' data:;/);
});
