import { kanaToRomaji, readingMatchesRows, katakanaToHiragana } from './daily-learning.js?v=V1_10_0';
import { toKatakana, toHiragana, normalizeJapaneseAnswer } from './japanese-learning.js?v=V1_10_0';
import { normalizeRomajiAnswer } from './kana-reading.js?v=V1_10_0';
import { KANA_ROWS } from './kana-data.js?v=V1_10_0';

// A box is a kana base, a small kana, a long vowel, or one visible mark.
// NFKC folds half-width kana. Use spacing marks for an independent glyph in each box.
export function spellingCells(value) {
  return normalizeJapaneseAnswer(value).normalize('NFD')
    .replace(/\u3099/g, '゛').replace(/\u309a/g, '゜');
}

export function matchesSpelling(input, answer) {
  return !!answer && toHiragana(spellingCells(input)) === toHiragana(spellingCells(answer));
}

export function makeSpellingPool(words) {
  const pool = [];
  for (const word of words) {
    const chinese = String(word?.chinese || word?.meaningZh || '').trim();
    if (!chinese) continue;
    const surface = word.english || word.japanese || '';
    // Keep a kana-only word's original script when it agrees with its reading.
    const candidates = [word.reading, word.phonetic, word.kana, surface];
    for (const value of candidates) {
      if (!value) continue;
      const kana = normalizeJapaneseAnswer(value).normalize('NFC');
      if (!/^[ぁ-ゖァ-ヶ][ぁ-ゖァ-ヶー]*$/.test(kana)) continue;
      const original = normalizeJapaneseAnswer(surface).normalize('NFC');
      const reading = toHiragana(original) === toHiragana(kana) ? original : kana;
      const provided = String(word.romaji || '').normalize('NFKC').trim();
      const romaji = /[a-zA-Zāīūēōâîûêô]/i.test(provided) && /^[\p{Script=Latin}\p{M}\s’'.-]+$/u.test(provided)
        ? provided : kanaToRomaji(reading);
      if (!romaji || /[ぁ-ヿ]/.test(romaji)) continue;
      pool.push({ ...word, english: surface || reading, chinese, spelling: { reading, romaji, cells: spellingCells(reading) } });
      break;
    }
  }
  return pool;
}

const ROW_IDS = new Set(KANA_ROWS.map(row => row.id));
export const WORD_READING_COUNTS = Object.freeze([5, 10, 15, 20, 25, 30]);
export const WORD_READING_CSV_HEADER = 'ID,日期,時間戳,假名類型,日文單詞,假名讀音,畫面題目,正確拼音,使用者答案,是否正確';

const csvCell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
function parseCsvLine(line) {
  const cells = [];
  let value = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const character = line[i];
    if (character === '"') {
      if (quoted && line[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (character === ',' && !quoted) { cells.push(value); value = ''; }
    else value += character;
  }
  cells.push(value);
  return cells;
}

export function normalizeWordReadingPreferences(value = {}) {
  const rows = Array.isArray(value.rows) ? [...new Set(value.rows.filter(row => ROW_IDS.has(row)))] : [];
  return {
    script: ['hiragana', 'katakana', 'both'].includes(value.script) ? value.script : 'hiragana',
    rows: value.rows?.includes?.('all') || !rows.length ? ['all'] : rows,
    count: WORD_READING_COUNTS.includes(Number(value.count)) ? Number(value.count) : 10
  };
}

export function makeWordReadingPool(words = [], rows = ['all']) {
  const byReading = new Map();
  for (const word of Array.isArray(words) ? words : []) {
    const surface = String(word?.english || word?.word || word?.japanese || '').trim();
    const reading = katakanaToHiragana(String(word?.reading || word?.phonetic || '').trim()).normalize('NFC');
    if (!surface || !readingMatchesRows(reading, rows)) continue;
    const romaji = kanaToRomaji(reading);
    if (!/^[a-z]+$/.test(romaji)) continue;
    // The learner only sees the kana reading, so homonyms with the same prompt
    // are one exercise even if their written words differ. Prefer an entry with
    // a translation when duplicates occur, keeping its spelling and meaning paired.
    const meaning = String(word.chinese || '').trim() || String(word.meaning || '').trim();
    if (!byReading.has(reading) || (!byReading.get(reading).meaning && meaning)) {
      byReading.set(reading, { id: String(word.id || reading), word: surface, reading, romaji, meaning });
    }
  }
  return [...byReading.values()];
}

function shuffle(items, random) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(Math.max(0, random()) * (i + 1)));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function buildWordReadingQuestions(pool, preferences = {}, random = Math.random) {
  const { script, count } = normalizeWordReadingPreferences(preferences);
  if (!pool?.length) return [];
  const questions = [];
  while (questions.length < count) {
    const round = shuffle(pool, random);
    if (round.length > 1 && questions.length && questions.at(-1).id === round[0].id) {
      const swapIndex = round.findIndex(item => item.id !== questions.at(-1).id);
      [round[0], round[swapIndex]] = [round[swapIndex], round[0]];
    }
    for (const word of round) {
      if (questions.length >= count) break;
      const questionScript = script === 'both' ? (random() < 0.5 ? 'hiragana' : 'katakana') : script;
      questions.push({ ...word, script: questionScript, display: questionScript === 'katakana' ? toKatakana(word.reading) : word.reading });
    }
  }
  return questions;
}

// Match the learner's spelling against the kana-derived answer. Keeping the vowel
// separate lets both "syuu" and "shū" match しゅう without accepting しゆう.
const readingAliases = Object.freeze({
  sy:'sh', ty:'ch', cy:'ch', jy:'j', zy:'j', tch:'(?:tch|cch)',
  si:'(?:si|shi)', ti:'(?:ti|chi)', tu:'(?:tu|tsu)', hu:'(?:hu|fu)', zi:'(?:zi|ji)',
  ā:'aa', ī:'ii', ū:'uu', ē:'(?:ee|ei)', ō:'(?:oo|ou)'
});

export function checkWordReadingAnswer(question, answer) {
  const normalized = normalizeRomajiAnswer(answer);
  const expected = normalizeRomajiAnswer(question?.romaji);
  const latin = normalized.normalize('NFD').replace(/\u0302/g, '\u0304').normalize('NFC');
  let correct = !!normalized && normalized === expected;
  if (!correct && /^[a-zāīūēō]+$/u.test(latin)) {
    const pattern = latin.replace(/(?:sy|ty|cy|jy|zy)(?=[auoāūō])|tch|si|ti|tu|hu|zi|[āīūēō]/gu,
      token => readingAliases[token]);
    correct = new RegExp('^' + pattern + '$').test(expected);
  }
  return { normalized, expected, correct };
}

export function mergeWordReadingHistory(...sources) {
  const records = new Map();
  sources.flat().forEach((item, index) => {
    if (!item || typeof item !== 'object' || !item.word || !item.reading) return;
    const ts = Number(item.ts) || 0;
    const id = String(item.id || `legacy-word-reading:${ts}:${index}:${item.word}`);
    const entry = {
      id, ts, date: String(item.date || ''), word: String(item.word), reading: String(item.reading),
      display: String(item.display || item.reading), romaji: normalizeRomajiAnswer(item.romaji),
      answer: normalizeRomajiAnswer(item.answer), script: item.script === 'katakana' ? 'katakana' : 'hiragana',
      correct: item.correct === true
    };
    if (!records.has(id)) records.set(id, entry);
  });
  return [...records.values()].sort((a, b) => b.ts - a.ts || a.id.localeCompare(b.id));
}

export function summarizeWordReadings(history) {
  const correct = history.filter(item => item.correct).length;
  return { attempts: history.length, correct, wrong: history.length - correct,
    accuracy: history.length ? Math.round(correct / history.length * 100) : 0,
    practiced: new Set(history.map(item => `${item.word}\u0000${item.reading}`)).size };
}

export class WordReadingProgressManager {
  constructor(storage) { this.storage = storage; this.historyKey = 'wordReadingHistory'; }
  getHistory(mode) {
    let records;
    if (typeof this.storage.getRecordCollection === 'function') records = this.storage.getRecordCollection(this.historyKey);
    else {
      try { records = JSON.parse(this.storage.getItem(this.historyKey) || '[]'); }
      catch { records = []; }
    }
    const history = mergeWordReadingHistory(records);
    if (mode === 'yoon') return history.filter(item => item.id.startsWith('yoon:'));
    if (mode === 'wordReading') return history.filter(item => !item.id.startsWith('yoon:'));
    return history;
  }
  saveHistory(history) {
    const normalized = mergeWordReadingHistory(history);
    if (typeof this.storage.replaceRecordCollection === 'function') this.storage.replaceRecordCollection(this.historyKey, normalized);
    else this.storage.setItem(this.historyKey, JSON.stringify(normalized));
  }
  recordAttempt(question, answer, correct) {
    const ts = Date.now();
    // The mode prefix survives existing CSV exports and older clients' Drive merges.
    const prefix = question.mode === 'yoon' ? 'yoon:' : '';
    const entry = { id: `${prefix}${ts}-${crypto.randomUUID?.() || Math.random().toString(36).slice(2)}`,
      ts, date: new Date(ts).toLocaleDateString('en-CA'), word: question.word, reading: question.reading,
      display: question.display, romaji: question.romaji, answer, script: question.script, correct: correct === true };
    if (typeof this.storage.appendRecord === 'function') this.storage.appendRecord(this.historyKey, entry);
    else this.saveHistory([entry, ...this.getHistory()]);
    return entry;
  }
  mergeRemote(records) { const merged = mergeWordReadingHistory(this.getHistory(), records); this.saveHistory(merged); return merged; }
  getSummary(mode = 'all') {
    const version = this.storage.getCollectionVersion?.(this.historyKey);
    if (version == null) return this._computeSummary(mode);
    if (version !== this._summaryVersion || !this._summaryCache) {
      this._summaryVersion = version;
      this._summaryCache = new Map();
    }
    if (!this._summaryCache.has(mode)) this._summaryCache.set(mode, this._computeSummary(mode));
    return { ...this._summaryCache.get(mode) };
  }
  _computeSummary(mode) { return summarizeWordReadings(this.getHistory(mode)); }
  exportCSV() {
    const rows = this.getHistory().map(item => [item.id, item.date, item.ts,
      item.script === 'katakana' ? '片假名' : '平假名', item.word, item.reading,
      item.display, item.romaji, item.answer, item.correct ? '正確' : '錯誤'
    ].map(csvCell).join(','));
    return [WORD_READING_CSV_HEADER, ...rows].join('\n');
  }
  importCSV(text) {
    const lines = String(text || '').replace(/^\uFEFF/, '').trim().split(/\r?\n/).filter(Boolean);
    if (lines[0]?.replace(/"/g, '').trim() !== WORD_READING_CSV_HEADER) throw new Error('FORMAT_MISMATCH_WORD_READING');
    const before = this.getHistory();
    const imported = lines.slice(1).map((line, index) => {
      const cells = parseCsvLine(line);
      const ts = Number(cells[2]) || Date.now() + index;
      return { id: cells[0] || `import:word-reading:${ts}:${index}`, date: cells[1] || '', ts,
        script: cells[3] === '片假名' ? 'katakana' : 'hiragana',
        word: cells[4] || '', reading: cells[5] || '', display: cells[6] || '',
        romaji: cells[7] || '', answer: cells[8] || '', correct: cells[9] === '正確' || cells[9] === 'true' };
    });
    const merged = mergeWordReadingHistory(before, imported);
    this.saveHistory(merged);
    return { added: Math.max(0, merged.length - before.length), total: merged.length };
  }
}
