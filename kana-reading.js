import { legacyAttemptIds } from './japanese-learning.js?v=V1_10_0';

export const KANA_READING_ACCURACY_TARGET = 90;

const ROMAJI_ALIASES = Object.freeze({
  shi: ['si'],
  chi: ['ti'],
  tsu: ['tu'],
  fu: ['hu'],
  wo: ['o'],
  n: ['nn'],
  ji: ['zi']
});

export function normalizeRomajiAnswer(value) {
  return String(value || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s　._・\-]/g, '');
}

export function acceptedRomaji(kana = {}) {
  if (kana.character === 'ッ') return ['xtsu', 'ltsu'];
  const canonical = normalizeRomajiAnswer(kana.romaji);
  // ぢ/づ have standard ji/zu readings and accept common kana input spellings.
  const characterAliases = { 'ぢ': ['di'], 'ヂ': ['di'], 'づ': ['du'], 'ヅ': ['du'] }[kana.character] || [];
  return [...new Set([canonical, ...(ROMAJI_ALIASES[canonical] || []), ...characterAliases].map(normalizeRomajiAnswer).filter(Boolean))];
}

export function checkKanaReadingAnswer(kana, answer) {
  const normalized = normalizeRomajiAnswer(answer);
  return {
    normalized,
    correct: !!normalized && acceptedRomaji(kana).includes(normalized),
    expected: normalizeRomajiAnswer(kana?.romaji)
  };
}

export function mergeKanaReadingHistory(...collections) {
  const byId = new Map();
  collections.flat().filter(Boolean).forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const ts = Number(entry.ts) || Date.now() + index;
    const character = String(entry.character || '');
    if (!character) return;
    const script = entry.script === 'katakana' ? 'katakana' : 'hiragana';
    const id = String(entry.id || `kana-reading:${script}:${character}:${ts}`);
    const normalized = {
      id,
      character,
      script,
      row: String(entry.row || ''),
      romaji: normalizeRomajiAnswer(entry.romaji),
      answer: normalizeRomajiAnswer(entry.answer),
      correct: entry.correct === true,
      ts,
      date: String(entry.date || '')
    };
    const existing = byId.get(id);
    if (!existing || normalized.ts >= existing.ts) byId.set(id, normalized);
  });
  return [...byId.values()].sort((a, b) => b.ts - a.ts || a.id.localeCompare(b.id));
}

function addToProgress(progress, entry) {
    const key = `${entry.script}:${entry.character}`;
    const current = progress.get(key) || {
      key,
      character: entry.character,
      script: entry.script,
      romaji: entry.romaji,
      attempts: 0,
      correct: 0,
      lastAnswer: '',
      lastPracticedAt: 0
    };
    current.attempts += 1;
    if (entry.correct) current.correct += 1;
    if (entry.ts >= current.lastPracticedAt) {
      current.lastPracticedAt = entry.ts;
      current.lastAnswer = entry.answer;
    }
    current.accuracy = Math.round(current.correct / current.attempts * 100);
    current.mastered = current.correct / current.attempts >= 0.8;
    progress.set(key, current);
}

export function buildKanaReadingProgress(history = [], normalized = false) {
  const progress = new Map();
  const records = normalized ? history : mergeKanaReadingHistory(history);
  for (const entry of records) addToProgress(progress,entry);
  return [...progress.values()].sort((a,b) => a.key.localeCompare(b.key));
}

function csvEscape(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function parseCsvLine(line) {
  const cells = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') { value += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === ',' && !quoted) {
      cells.push(value); value = '';
    } else value += character;
  }
  cells.push(value);
  return cells;
}

export class KanaReadingProgressManager {
  constructor(storage) {
    this.storage = storage;
    this.historyKey = 'kanaReadingHistory';
  }

  getHistory() {
    if (typeof this.storage.getRecordCollection === 'function') {
      return mergeKanaReadingHistory(this.storage.getRecordCollection(this.historyKey));
    }
    try { return mergeKanaReadingHistory(JSON.parse(this.storage.getItem(this.historyKey) || '[]')); }
    catch { return []; }
  }

  saveHistory(history) {
    const normalized = mergeKanaReadingHistory(history);
    if (typeof this.storage.replaceRecordCollection === 'function') this.storage.replaceRecordCollection(this.historyKey, normalized);
    else this.storage.setItem(this.historyKey, JSON.stringify(normalized));
  }

  recordAttempt(kana, answer, correct) {
    const now = Date.now();
    const entry = {
      id: `${now}-${crypto.randomUUID?.() || Math.random().toString(36).slice(2)}`,
      character: kana.character,
      script: kana.script,
      row: kana.row,
      romaji: kana.romaji,
      answer,
      correct: correct === true,
      ts: now,
      date: new Date(now).toLocaleDateString('en-CA')
    };
    const before = this.storage.getCollectionVersion?.(this.historyKey);
    if (typeof this.storage.appendRecord === 'function') this.storage.appendRecord(this.historyKey, entry);
    else this.saveHistory([entry, ...this.getHistory()]);
    const after = this.storage.getCollectionVersion?.(this.historyKey);
    if (before != null && this._progressVersion === before && after === before+1 && this.storage.appendRecord) {
      const normalized = mergeKanaReadingHistory([entry])[0];
      if (normalized) addToProgress(this._progressMap,normalized);
      this._progressVersion = after;
    }
    return entry;
  }

  primeProgress(version, rows) {
    if (version == null || version !== this.storage.getCollectionVersion?.(this.historyKey) || version === this._progressVersion) return;
    this._progressMap = new Map(rows.map(item => [item.key,item]));
    this._progressVersion = version;
  }
  getProgress() {
    const version = this.storage.getCollectionVersion?.(this.historyKey);
    if (version == null) return buildKanaReadingProgress(this.getHistory(),true);
    if (this._progressVersion !== version) this.primeProgress(version, buildKanaReadingProgress(this.getHistory(),true));
    return [...this._progressMap.values()].map(item => ({...item})).sort((a,b) => a.key.localeCompare(b.key));
  }

  getWeakKeys() {
    const version = this.storage.getCollectionVersion?.(this.historyKey);
    const canCache = version !== undefined && version !== null;
    if (canCache && this._weakKeysVersion === version) return this._weakKeys;
    const keys = new Set(this.getProgress()
      .filter(item => item.attempts > 0 && item.accuracy < KANA_READING_ACCURACY_TARGET)
      .map(item => item.key));
    if (canCache) {
      this._weakKeysVersion = version;
      this._weakKeys = keys;
    }
    return keys;
  }

  getSummary() {
    const version = this.storage.getCollectionVersion?.(this.historyKey);
    if (version !== undefined && version !== null && this._summaryVersion === version && this._summaryCache) return structuredClone(this._summaryCache);
    const summary = this._computeSummary();
    if (version !== undefined && version !== null) { this._summaryVersion = version; this._summaryCache = structuredClone(summary); }
    return summary;
  }
  _computeSummary() {
    const progress = this.getProgress();
    const correct = progress.reduce((sum,row) => sum+row.correct,0);
    const attempts = progress.reduce((sum,row) => sum+row.attempts,0);
    return {
      attempts, correct, wrong:attempts-correct,
      accuracy: attempts ? Math.round(correct/attempts*100) : 0,
      practiced: progress.length,
      mastered: progress.filter(item => item.mastered).length,
      hiraganaPracticed: progress.filter(item => item.script === 'hiragana').length,
      katakanaPracticed: progress.filter(item => item.script === 'katakana').length
    };
  }

  mergeRemote(history) {
    const merged = mergeKanaReadingHistory(this.getHistory(), history);
    this.saveHistory(merged);
    return merged;
  }

  exportCSV() {
    const header = ['日期', '假名類型', '行別', '假名', '正確讀音', '使用者答案', '是否正確', '時間戳', '紀錄ID'];
    const rows = this.getHistory().map(item => [
      item.date,
      item.script === 'katakana' ? '片假名' : '平假名',
      item.row,
      item.character,
      item.romaji,
      item.answer,
      item.correct ? '正確' : '錯誤',
      item.ts, item.id
    ].map(csvEscape).join(','));
    return [header.join(','), ...rows].join('\n');
  }

  importCSV(text) {
    const source = String(text || '').replace(/^\uFEFF/, '').trim();
    const lines = source.split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return { added: 0, total: this.getHistory().length };
    const header = lines[0].replace(/"/g, '').trim();
    const legacyHeader = '日期,假名類型,行別,假名,正確讀音,使用者答案,是否正確,時間戳';
    if (header !== legacyHeader && header !== legacyHeader + ',紀錄ID') throw new Error('FORMAT_MISMATCH_KANA_READING');
    const before = this.getHistory();
    let matchLegacy;
    const imported = lines.slice(1).map((line, index) => {
      const columns = parseCsvLine(line);
      const ts = Number(columns[7]) || Date.now() + index;
      const script = columns[1] === '片假名' || columns[1] === 'katakana' ? 'katakana' : 'hiragana';
      const entry = {
        date: columns[0] || '',
        script,
        row: columns[2] || '',
        character: columns[3] || '',
        romaji: columns[4] || '',
        answer: columns[5] || '',
        correct: columns[6] === '正確' || columns[6] === 'true' || columns[6] === '1',
        ts
      };
      if (header !== legacyHeader && columns[8]) return { ...entry, id: columns[8] };
      matchLegacy ??= legacyAttemptIds(before, Object.keys(entry));
      return { ...entry, id: matchLegacy(entry, `import:kana-reading:${script}:${entry.character}:${ts}`) };
    });
    const merged = mergeKanaReadingHistory(before, imported);
    this.saveHistory(merged);
    return { added: Math.max(0, merged.length - before.length), total: merged.length };
  }
}
