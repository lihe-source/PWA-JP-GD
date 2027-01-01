import { KANA_ROWS, getKanaSet } from './kana-data.js?v=V1_10_0';
import { toKatakana } from './japanese-learning.js?v=V1_10_0';
import { makeYoonSyllables } from './yoon.js?v=V1_10_0';

const vowels = ['a','i','u','e','o'];
const scripts = {hiragana:'平假名', katakana:'片假名'};
const sections = {basic:'清音', voiced:'濁音・半濁音', yoon:'拗音'};

export function getKanaChart(script, section) {
  const rows = new Map();
  let nasal = null;
  function add(label, item) {
    if (item.romaji === 'n') { nasal = item; return; }
    if (!rows.has(label)) rows.set(label, {label, cells: Array(5).fill(null)});
    rows.get(label).cells[vowels.indexOf(item.romaji.at(-1))] = item;
  }
  if (section === 'yoon') {
    const labels = new Map();
    for (const {reading, romaji} of makeYoonSyllables()) {
      if (!labels.has(reading[0])) labels.set(reading[0], romaji);
      add(labels.get(reading[0]), {character: script === 'katakana' ? toKatakana(reading) : reading, romaji});
    }
  } else {
    const selected = KANA_ROWS.filter(row => section === 'basic' ? row.group === 'basic' : row.group !== 'basic');
    for (const item of getKanaSet({script, rows:selected.map(row => row.id)})) add(item.row, item);
  }
  return {rows:[...rows.values()], nasal};
}

export const soundKey = romaji => romaji === 'wo' ? 'o' : romaji;

// Only the current tap owns playback. Some browsers report both a media error and a rejected play().
export function makeChartPlayer({clips, speak, stopSpeech, prepareAudio, onFailure, createAudio = () => new Audio()}) {
  let active = null;
  let usingSpeech = false;
  function stop() {
    const media = active;
    active = null;
    if (media) {
      media.onerror = media.onended = null;
      media.pause();
      media.removeAttribute('src');
    }
    if (usingSpeech) { usingSpeech = false; stopSpeech(); }
  }
  function play(item) {
    stop();
    prepareAudio?.();
    const fallback = () => {
      const reading = ({を:'お',ヲ:'オ',は:'ハ',へ:'ヘ'})[item.character] || item.character;
      usingSpeech = Boolean(speak(reading));
      if (!usingSpeech) onFailure?.();
    };
    const sample = clips?.[soundKey(item.romaji)];
    if (!sample) { fallback(); return; }
    let media;
    try {
      media = createAudio();
      active = media;
      media.onerror = () => {
        if (active !== media) return;
        stop();
        fallback();
      };
      media.onended = () => { if (active === media) stop(); };
      media.src = 'data:audio/mpeg;base64,' + sample;
      const handleError = media.onerror;
      media.play()?.catch(handleError);
    } catch {
      stop();
      fallback();
    }
  }
  return {play, stop};
}

function kanaButton(item, isNasal = false) {
  return `<button type="button" class="chart-kana" data-kana="${item.character}" data-romaji="${item.romaji}" aria-label="播放 ${item.character}（${item.romaji}）">
    <span lang="ja">${item.character}</span><small lang="en">${item.romaji}</small>${isNasal ? '<span class="chart-nasal-name">撥音</span>' : ''}
  </button>`;
}

function tableMarkup(script, section) {
  const {rows, nasal} = getKanaChart(script, section);
  const headers = [...(script === 'katakana' ? 'アイウエオ' : 'あいうえお')];
  const headerCells = headers.map((glyph, i) => `<th scope="col"><span lang="ja">${glyph}</span><small lang="en">${vowels[i]}</small></th>`).join('');
  const body = rows.map(({label, cells}) => `<tr><th scope="row" lang="en">${label}</th>${cells.map(item => item
    ? `<td>${kanaButton(item)}</td>` : '<td class="chart-gap"><span aria-hidden="true">—</span><span class="chart-sr">無假名</span></td>').join('')}</tr>`).join('');
  const foot = nasal ? `<tfoot><tr><th scope="row" lang="en">n</th><td colspan="5">${kanaButton(nasal, true)}</td></tr></tfoot>` : '';
  return `<table class="chart-table"><caption class="chart-sr">${scripts[script]}・${sections[section]}。橫向為母音，縱向為行。</caption>
    <colgroup><col class="chart-row-col"><col span="5"></colgroup>
    <thead><tr><th scope="col">行</th>${headerCells}</tr></thead><tbody>${body}</tbody>${foot}</table>`;
}

function choices(key, options, label) {
  return `<div class="chart-choices chart-${key}" role="group" aria-label="${label}">${Object.entries(options).map(([id, name]) =>
    `<button type="button" data-${key}="${id}">${name}</button>`).join('')}</div>`;
}

export function mountKanaChart(root, {script, section, clips, speak, stopSpeech, prepareAudio, onScriptChange, onSectionChange}) {
  root.innerHTML = `<header class="chart-title"><h1>五十音總表</h1></header>
    ${choices('script', scripts, '選擇字體')}${choices('section', sections, '選擇音類')}
    <p class="chart-status" role="status" aria-live="polite"></p>
    <div class="chart-table-wrap"></div>`;
  const wrap = root.querySelector('.chart-table-wrap');
  const status = root.querySelector('.chart-status');
  let selected = null;
  const player = makeChartPlayer({clips, speak, stopSpeech, prepareAudio, onFailure() {
    status.textContent = '無法播放發音，請再點一次。';
  }});
  function draw() {
    player.stop();
    selected = null;
    for (const b of root.querySelectorAll('[data-script]')) b.setAttribute('aria-pressed', b.dataset.script === script);
    for (const b of root.querySelectorAll('[data-section]')) b.setAttribute('aria-pressed', b.dataset.section === section);
    status.textContent = '點假名聽發音，再點一次可重聽。';
    wrap.innerHTML = tableMarkup(script, section);
  }
  function click(event) {
    const button = event.target.closest('button');
    if (!button || !root.contains(button)) return;
    if (button.dataset.script) {
      if (button.dataset.script === script) return;
      script = button.dataset.script;
      onScriptChange(script);
      draw();
    } else if (button.dataset.section) {
      if (button.dataset.section === section) return;
      section = button.dataset.section;
      onSectionChange(section);
      draw();
    } else if (button.dataset.kana) {
      selected?.removeAttribute('aria-current');
      selected = button;
      button.setAttribute('aria-current','true');
      const {kana, romaji} = button.dataset;
      status.textContent = romaji === 'wo' ? `${kana} · wo（日語通常讀作 o）` : `${kana} · ${romaji}`;
      player.play({character:kana, romaji});
    }
  }
  const hide = () => { if (document.hidden) player.stop(); };
  root.addEventListener('click', click);
  document.addEventListener('visibilitychange', hide);
  window.addEventListener('pagehide', player.stop);
  draw();
  return () => {
    player.stop();
    root.removeEventListener('click', click);
    document.removeEventListener('visibilitychange', hide);
    window.removeEventListener('pagehide', player.stop);
  };
}
