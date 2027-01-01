import { mountKanaChart } from './kana-chart.js?v=V1_10_0';
import {sampleWords, toggleRows, modeNames, openWeakReading, mountKanaReport, organizeWordActions, foldDriveConfig} from './practice-tools.js?v=V1_10_0';
import { YOON_COUNTS, makeYoonBank, selectYoonPool, buildYoonQuestions, yoonBreakdown, normalizeYoonPreferences } from './yoon.js?v=V1_10_0';
import { SIMILAR_KANA_GROUPS, SMALL_TSU, similarKanaPool, similarKanaQuestions } from './similar-kana.js?v=V1_10_0';
import { cloudError, driveReadFetch, sessionValue, setSessionValue, verifyDriveReceipt } from './cloud-runtime.js?v=V1_10_0';
import { ViewWorkManager, preserveSettingsView, readArray, createToastController } from './interaction-runtime.js?v=V1_10_0';
import { createGeminiClient } from './gemini-client.js?v=V1_10_0';
import { BackgroundJobs } from './background-jobs.js?v=V1_10_0';
import { readingProgress, readingFeedback, firstAttemptSummary, setupPracticeViewport, applyColorTheme, themePickerMarkup, createModalFocusManager, mountSettingsGroups, enhanceKeyboardOptions, uiIcon } from './ui-runtime.js?v=V1_10_0';
import { mountSettingsVault, applySettings } from './settings-vault.js?v=V1_10_0';
let settingsVaultBusy = false;
import { syncLearningState, mergeLearningStates, mergeDeletedRecords, escapeDriveQuery } from './learning-sync.js?v=V1_10_0';
import { canUpdateApp, isPracticeActive } from './practice-lifecycle.js?v=V1_10_0';
import { mountStorageStatus } from './storage-status-ui.js?v=V1_10_0';
let StorageUI = null;
import { AppStorage } from './storage.js?v=V1_10_0';
import { BackupSchema, mergePracticeHistory } from './backup-schema.js?v=V1_10_0';
import { VersionManager } from './version-manager.js?v=V1_10_0';
import { TrendChart } from './chart-renderer.js?v=V1_10_0';
import { PUSH_CONFIG } from './push-config.js?v=V1_10_0';
import { ReminderManager, reminderErrorMessage } from './reminder-manager.js?v=V1_10_0';
import { StudyStreakManager, STUDY_ACTIVITY_TYPES, STUDY_DAYS_CSV_HEADER, mergeStudyDays, dateKeyFor } from './study-streak.js?v=V1_10_0';
import { JAPANESE_DEFAULTS, KanaProgressManager, buildKanaProgress, mergeHandwritingHistory, normalizeJapaneseAnswer, normalizeJapaneseWord, resolveWritingLayout } from './japanese-learning.js?v=V1_10_0';
import { BASIC_KANA, MIXED_KANA_COUNTS, buildMixedKanaPractice, mixedKanaPool, normalizeMixedPractice, KANA_REPEAT_OPTIONS, KANA_ROWS, kanaRowLabel, kanaRowGroupHeading, buildRepeatedKanaPractice, getKanaSet } from './kana-data.js?v=V1_10_0';
import { HandwritingEngine } from './handwriting-engine.js?v=V1_10_0';
import { DAILY_LEARNING_SOURCES, LEARNING_KANA_ROWS, dailyLearningSignature, normalizeDailyLearningPreferences, normalizeDailyVocabulary, parseDailyVocabularyResponse, parseGeneratedSentenceResponse, selectedLearningRowLabel, selectedLearningRows, selectedLearningPreferenceLabel, kanaToRomaji, katakanaToHiragana, hiraganaToKatakana, splitTargetMatches, validateGeneratedSentence, validateStoredGeneratedSentence } from './daily-learning.js?v=V1_10_0';
import { KANA_READING_ACCURACY_TARGET, KanaReadingProgressManager, checkKanaReadingAnswer } from './kana-reading.js?v=V1_10_0';
import { makeSpellingPool, matchesSpelling, spellingCells, WordReadingProgressManager, summarizeWordReadings, WORD_READING_COUNTS, normalizeWordReadingPreferences, makeWordReadingPool, buildWordReadingQuestions, checkWordReadingAnswer } from './word-reading.js?v=V1_10_0';

// ===========================
// 日本語練習 PWA - app.js V1_10_0
// V1.10.0：拗音音節與單詞讀音練習
// ===========================

const ViewWork = new ViewWorkManager();
const APP_VERSION = 'V1_10_0';
const APP_DISPLAY_VERSION = 'V1.10.0';
const APP_CACHE_VERSION = 'Japanese-PWA-V1_10_0';
const canActivateAppUpdate = () => canUpdateApp({
  document, router: Router, storage: AppStorage,
  cloudBusy: settingsVaultBusy || ViewWork.busy || BackgroundJobs.busy || !!GDrive._streakSyncPromise || !!GDrive._restoreInProgress || !!GDrive._uploadInProgress ||
    !!Views.practice?._pendingSessionSave || !!Views.home?._dailyVocabularyRequest ||
    !!Views.home?._databaseSentenceRequest || !!Views.home?._dailySentenceRequests?.size ||
    !!DB._generatedWriteTask && AppStorage.getStatus().saveState === 'saving'
});
const AppUpdater = new VersionManager({
  currentVersion: APP_VERSION,
  displayVersion: APP_DISPLAY_VERSION,
  currentBuild: 2027010101,
  cachePrefix: 'Japanese-PWA-',
  versionUrl: './version.json',
  storage: AppStorage,
  canActivate: canActivateAppUpdate
});
const DailyReminder = new ReminderManager({
  storage: AppStorage,
  config: PUSH_CONFIG
});
const resumeAppUpdateWhenSafe = () => {
  void AppStorage.flush().then(() => {
    void AppUpdater.activateWaitingIfSafe();
    void AppUpdater.reloadIfSafe();
  }).catch(() => {});
};

// ===== Web Audio Sound Effects =====
// iOS/PWA note: speechSynthesis can interrupt Web Audio.  Keep one low-latency
// context, explicitly unlock it from user gestures, and resume it before every cue.
const Sound = {
  ctx: null,
  _unlockPromise: null,
  _answerPlayers: new Map(),
  _answerToken: 0,
  _activePlayer: null,
  lastOutput: '',
  lastError: '',
  lastPlayed: '',
  lastPlayedAt: '',

  _prepareAnswerPlayers() {
    if (typeof window.Audio !== 'function' || this._answerPlayers.size) return;
    for (const kind of ['correct', 'wrong']) {
      const player = new Audio();
      player.preload = 'auto';
      player.src = new URL(`./answer-${kind}.wav?v=${APP_VERSION}`, document.baseURI).href;
      this._answerPlayers.set(kind, player);
    }
  },

  async _playAnswer(kind, label, synthesize) {
    const token = ++this._answerToken;
    const current = () => token === this._answerToken;
    const expires = Date.now() + 1000;
    let timer;
    let player;
    try {
      this._configureAudioSession();
      this._prepareAnswerPlayers();
      this._activePlayer?.pause();
      player = this._answerPlayers.get(kind);
      this._activePlayer = player;
      if (player) {
        player.currentTime = 0;
        // Call play inside the answer event. A suspended or stalled media route
        // falls back once; a later answer supersedes any pending request.
        const started = player.play();
        const played = await Promise.race([
          Promise.resolve(started).then(() => true),
          new Promise(resolve => { timer = setTimeout(() => resolve(false), 350); })
        ]);
        if (!current()) return false;
        if (played) {
          this.lastPlayed = label;
          this.lastOutput = '媒體音訊';
          this.lastPlayedAt = new Date().toISOString();
          this.lastError = '';
          this._emitStatus();
          return true;
        }
      }
    } catch {
      // Playback permission or media decoding can fail independently of Web Audio.
    } finally { clearTimeout(timer); }
    if (!current()) return false;
    player?.pause();
    // Bound resume as well: an interrupted context can remain pending in the background.
    try {
      return await Promise.race([
        this._withCtx(synthesize, label, () => current() && Date.now() < expires),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, expires - Date.now())); })
      ]);
    } finally { clearTimeout(timer); }
  },

  _configureAudioSession() {
    // iOS uses an ambient session for Web Audio by default, which is muted by the
    // Ring/Silent switch. Playback keeps learning feedback audible in an installed PWA.
    try {
      if (navigator.audioSession && navigator.audioSession.type !== 'playback') {
        navigator.audioSession.type = 'playback';
      }
    } catch {}
  },

  _getCtx() {
    this._configureAudioSession();
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      this.lastError = '此瀏覽器不支援 Web Audio API';
      return null;
    }
    if (!this.ctx || this.ctx.state === 'closed') {
      // Use the same simple AudioContext construction as V6.6. On iOS standalone
      // PWAs this is more reliable than using latencyHint plus an extra master node.
      this.ctx = new AudioContextClass();
      this.ctx.onstatechange = () => this._emitStatus();
      this.lastError = '';
    }
    return this.ctx;
  },

  _emitStatus() {
    try {
      window.dispatchEvent(new CustomEvent('quiz-sound-state', { detail: this.getStatus() }));
    } catch {}
  },

  getStatus() {
    const supported = !!(window.Audio || window.AudioContext || window.webkitAudioContext);
    const state = this.ctx?.state || (supported ? 'not-created' : 'unsupported');
    return {
      supported,
      state,
      audioSessionType: navigator.audioSession?.type || 'unavailable',
      lastError: this.lastError,
      lastOutput: this.lastOutput,
      lastPlayed: this.lastPlayed,
      lastPlayedAt: this.lastPlayedAt
    };
  },

  // Call from a direct tap/click/key action. The silent oscillator primes the
  // audio route without relying on speechSynthesis or an asynchronous timer.
  unlock() {
    try {
      this._prepareAnswerPlayers();
      this._configureAudioSession();
      const ctx = this._getCtx();
      if (!ctx) return Promise.resolve(false);

      // A running context is already ready. Avoid creating a silent oscillator on
      // every question and every key press, which is costly on iOS PWAs.
      if (ctx.state === 'running') {
        this.lastError = '';
        return Promise.resolve(true);
      }

      // pointerdown/touch/keydown can describe the same physical gesture. Share
      // one resume attempt so suspended contexts do not accumulate audio nodes.
      if (this._unlockPromise) return this._unlockPromise;

      try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.00001, ctx.currentTime);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime);
        osc.stop(ctx.currentTime + 0.015);
      } catch {}

      const resumed = ctx.resume();
      this._unlockPromise = Promise.resolve(resumed).then(() => {
        const ready = ctx.state === 'running';
        this.lastError = ready ? '' : `AudioContext 狀態：${ctx.state}`;
        this._emitStatus();
        return ready;
      }).catch(error => {
        this.lastError = error?.message || '無法啟用音效';
        this._emitStatus();
        return false;
      }).finally(() => {
        this._unlockPromise = null;
      });
      return this._unlockPromise;
    } catch (error) {
      this._unlockPromise = null;
      this.lastError = error?.message || '音效初始化失敗';
      this._emitStatus();
      return Promise.resolve(false);
    }
  },

  // Keep the V6.6 synchronous fast path. When the context is already running,
  // the oscillator is scheduled immediately inside the user's input event.
  _withCtx(fn, label, current = () => true) {
    try {
      this._configureAudioSession();
      const ctx = this._getCtx();
      if (!ctx) return Promise.resolve(false);

      const play = () => {
        if (!current()) return false;
        try {
          fn(ctx);
          this.lastOutput = 'Web Audio';
          this.lastPlayed = label;
          this.lastPlayedAt = new Date().toISOString();
          this.lastError = '';
          this._emitStatus();
          return true;
        } catch (error) {
          this.lastError = error?.message || '音效播放失敗';
          this._emitStatus();
          return false;
        }
      };

      if (ctx.state === 'running') return Promise.resolve(play());

      // resume() is invoked synchronously from the current user action. Do not
      // await before calling it, otherwise iOS may discard the activation token.
      const resumed = ctx.resume();
      return Promise.resolve(resumed).then(() => {
        if (ctx.state !== 'running') {
          this.lastError = `AudioContext 狀態：${ctx.state}`;
          this._emitStatus();
          return false;
        }
        return play();
      }).catch(error => {
        this.lastError = error?.message || '無法恢復音效';
        this._emitStatus();
        return false;
      });
    } catch (error) {
      this.lastError = error?.message || '音效播放失敗';
      this._emitStatus();
      return Promise.resolve(false);
    }
  },

  playCorrect() {
    return this._playAnswer('correct', '答對音效', ctx => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination); o.type = 'sine';
      o.frequency.setValueAtTime(523, ctx.currentTime);
      o.frequency.setValueAtTime(659, ctx.currentTime + 0.1);
      o.frequency.setValueAtTime(784, ctx.currentTime + 0.2);
      g.gain.setValueAtTime(0.46, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
      o.start(ctx.currentTime); o.stop(ctx.currentTime + 0.5);
    });
  },

  playWrong() {
    return this._playAnswer('wrong', '答錯音效', ctx => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination); o.type = 'sawtooth';
      o.frequency.setValueAtTime(200, ctx.currentTime);
      o.frequency.setValueAtTime(150, ctx.currentTime + 0.1);
      g.gain.setValueAtTime(0.36, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.32);
      o.start(ctx.currentTime); o.stop(ctx.currentTime + 0.33);
    });
  },

  // pct: 0-100 → tiered result fanfare
  playResult(pct) {
    return this._withCtx(ctx => {
      const t = ctx.currentTime;
      const schedule = (notes, type = 'sine', gain = 0.34, step = 0.11, duration = 0.35) => {
        notes.forEach((freq, i) => {
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          o.connect(g); g.connect(ctx.destination); o.type = type;
          o.frequency.value = freq;
          g.gain.setValueAtTime(0.0001, t + i * step);
          g.gain.linearRampToValueAtTime(gain, t + i * step + 0.025);
          g.gain.exponentialRampToValueAtTime(0.001, t + i * step + duration);
          o.start(t + i * step); o.stop(t + i * step + duration + 0.03);
        });
      };

      if (pct === 100) schedule([523, 659, 784, 1047, 1319], 'sine', 0.38, 0.10, 0.40);
      else if (pct >= 80) schedule([523, 659, 784, 1047], 'sine', 0.36, 0.11, 0.36);
      else if (pct >= 60) schedule([523, 659, 784], 'sine', 0.34, 0.12, 0.34);
      else if (pct >= 40) schedule([440, 523], 'triangle', 0.32, 0.15, 0.34);
      else if (pct >= 20) schedule([392, 330], 'triangle', 0.30, 0.18, 0.38);
      else {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.connect(g); g.connect(ctx.destination); o.type = 'sawtooth';
        o.frequency.setValueAtTime(280, t);
        o.frequency.linearRampToValueAtTime(180, t + 0.4);
        g.gain.setValueAtTime(0.34, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.52);
        o.start(t); o.stop(t + 0.55);
      }
    }, `總結音效 ${Math.round(Number(pct) || 0)}%`);
  }
};

// Prime/resume Web Audio from genuine user gestures. This is especially important
// after iOS speech synthesis or returning to the PWA from the background.
let lastQuizSoundPrimeAt = 0;
const primeQuizSound = () => {
  // Keep the global listeners dormant outside spelling and kana-reading practice.
  if (!document.querySelector('#quiz-ghost-input, #kana-reading-answer, #word-reading-answer, #kana-score-btn')) return;
  if (Sound.ctx?.state === 'running') return;
  const now = Date.now();
  if (now - lastQuizSoundPrimeAt < 750) return;
  lastQuizSoundPrimeAt = now;
  void Sound.unlock();
};
if ('PointerEvent' in window) {
  document.addEventListener('pointerdown', primeQuizSound, { passive: true, capture: true });
} else {
  document.addEventListener('touchstart', primeQuizSound, { passive: true, capture: true });
}
document.addEventListener('keydown', primeQuizSound, { passive: true, capture: true });

// ===== ECDICT IndexedDB Module =====
const ECDICT = {
  DB_NAME: 'ecdict_db', DB_VERSION: 1,
  STORE_NAME: 'words', META_NAME: 'meta',
  _db: null,
  async openDB() {
    if (this._db) return this._db;
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.DB_NAME, this.DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(this.STORE_NAME)) {
          db.createObjectStore(this.STORE_NAME, { keyPath: 'word' }).createIndex('word', 'word', { unique: true });
        }
        if (!db.objectStoreNames.contains(this.META_NAME)) db.createObjectStore(this.META_NAME, { keyPath: 'key' });
      };
      req.onsuccess = (e) => { this._db = e.target.result; resolve(this._db); };
      req.onerror = () => reject(req.error);
    });
  },
  async getMeta() {
    try {
      const db = await this.openDB();
      return new Promise((resolve) => {
        const tx = db.transaction(this.META_NAME, 'readonly');
        const req = tx.objectStore(this.META_NAME).get('info');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch { return null; }
  },
  async saveMeta(info) {
    const db = await this.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.META_NAME, 'readwrite');
      tx.objectStore(this.META_NAME).put({ key: 'info', ...info });
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  },
  async clearAll() {
    const db = await this.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([this.STORE_NAME, this.META_NAME], 'readwrite');
      tx.objectStore(this.STORE_NAME).clear(); tx.objectStore(this.META_NAME).clear();
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  },
  // Parse full CSV text into records, correctly handling quoted fields with embedded newlines
  _parseCSVRecords(text) {
    const records = [];
    let i = 0; const n = text.length;
    let fields = []; let cur = ''; let inQ = false;
    while (i < n) {
      const ch = text[i];
      if (ch === '"') {
        if (inQ && text[i+1] === '"') { cur += '"'; i += 2; continue; }
        inQ = !inQ; i++; continue;
      }
      if (ch === ',' && !inQ) { fields.push(cur); cur = ''; i++; continue; }
      if (!inQ && (ch === '\r' || ch === '\n')) {
        fields.push(cur); cur = '';
        if (fields.some(f => f.trim())) records.push(fields);
        fields = [];
        if (ch === '\r' && (i + 1) < n && text[i+1] === '\n') i++;
        i++; continue;
      }
      cur += ch; i++;
    }
    if (cur || fields.length) { fields.push(cur); if (fields.some(f => f.trim())) records.push(fields); }
    return records;
  },
  _mapPos(posStr) {
    if (!posStr) return '';
    // ECDICT pos field format (per README): "n:46/v:54"
    //   Each segment = code:percentage, "/" separates multiple pos.
    //   Pick the code with the highest percentage as the primary pos.
    //
    // ECDICT single-letter codes (from BNC-derived scheme):
    //   n = noun      v = verb      a = adjective   r = adverb
    //   p = prep      c = conj      u = aux/modal   d = determiner
    //   m = numeral   q = classifier/meas
    // Two-letter codes also found in ECDICT:
    //   vt = transitive verb    vi = intransitive verb    ad = adverb
    const codeMap = {
      // ── ECDICT native codes ──
      'n':'n.', 'v':'v.', 'a':'adj.', 'r':'adv.',
      'p':'prep.', 'c':'conj.', 'u':'aux.', 'd':'det.',
      'm':'num.', 'q':'meas.',
      'vt':'v.', 'vi':'v.', 'ad':'adv.', 'pron':'pron.',
      // ── Full English words (for manually-added words) ──
      'noun':'n.', 'verb':'v.', 'adjective':'adj.', 'adj':'adj.',
      'adverb':'adv.', 'adv':'adv.', 'preposition':'prep.', 'prep':'prep.',
      'conjunction':'conj.', 'conj':'conj.', 'pronoun':'pron.',
      'auxiliary':'aux.', 'aux':'aux.', 'interjection':'interj.', 'interj':'interj.',
      'numeral':'num.', 'num':'num.', 'phrase':'phrase', 'phr':'phrase',
    };
    const p = posStr.trim();
    // Format A: "n:46/v:54" — pick code with highest percentage
    if (p.includes(':')) {
      let best = '', bestPct = -1;
      p.split('/').forEach(seg => {
        const m = seg.match(/^([a-z]+):([0-9]+)/i);
        if (m) {
          const code = m[1].toLowerCase();
          const pct  = parseInt(m[2]);
          const label = codeMap[code];
          if (label && pct > bestPct) { best = label; bestPct = pct; }
        }
      });
      if (best) return best;
    }
    // Format B: plain code "n" / "adj" / "vt"
    const first = p.toLowerCase().split(/[\/\s]/)[0].replace(/\.$/, '');
    return codeMap[first] || '';
  },
  _extractChinese(translationField, posField) {
    if (!translationField) return '';
    // ECDICT translation field: each line = "pos. 中文釋義", separated by literal "\n"
    // e.g. "n. 名詞釋義\nv. 動詞釋義\nvt. 及物動詞釋義"
    const lines = translationField.split(/\\n|\n/).map(s => s.trim()).filter(Boolean);
    if (lines.length === 0) return '';

    // Find the dominant raw pos code from posField "n:46/v:54" → "v"
    // Use the FULL raw code (e.g. "ad", "vt") so we can match "ad. " or "vt. " lines
    let targetCode = '';
    if (posField) {
      const ps = posField.trim();
      if (ps.includes(':')) {
        // "n:46/v:54" — pick code with highest percentage
        let bestCode = '', bestPct = -1;
        ps.split('/').forEach(seg => {
          const m = seg.match(/^([a-z]+):([0-9]+)/i);
          if (m && parseInt(m[2]) > bestPct) { bestPct = parseInt(m[2]); bestCode = m[1].toLowerCase(); }
        });
        targetCode = bestCode;
      } else {
        // plain "n" or "adj"
        targetCode = ps.toLowerCase().split(/[\/\s]/)[0].replace(/\.$/, '');
      }
    }

    // Try to match a translation line whose prefix equals targetCode (full match, e.g. "vt. " not just "v. ")
    // Also try the single-letter fallback in case targetCode is "ad" but line uses "r. "
    const adverbAliases = { 'ad': 'r', 'adv': 'r' };
    let bestLine = lines[0];
    if (targetCode) {
      // Escape for regex: targetCode is always letters only
      const tryMatch = (code) => lines.find(l => new RegExp('^' + code + '\\.\\s', 'i').test(l));
      bestLine = tryMatch(targetCode)
              || tryMatch(adverbAliases[targetCode] || '')
              || lines[0];
    }

    // Strip leading pos prefix ("n. ", "vt. ", "adj. " …)
    bestLine = bestLine.replace(/^[a-z]+\.\s*/i, '').trim();
    return bestLine.split(/[；;]/)[0].trim() || bestLine;
  },
  async importCSV(text, onProgress) {
    // Use record-aware parser to handle quoted fields with embedded newlines
    const records = this._parseCSVRecords(text);
    // Skip header row (first record)
    const dataRecords = records.slice(1);
    const total = dataRecords.length;
    await this.clearAll(); const db = await this.openDB();
    const BATCH = 2000; let count = 0; let batch = [];
    const writeBatch = (items) => new Promise((resolve, reject) => {
      const tx = db.transaction(this.STORE_NAME, 'readwrite');
      const store = tx.objectStore(this.STORE_NAME);
      items.forEach(item => store.put(item));
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
    for (let i = 0; i < dataRecords.length; i++) {
      const cols = dataRecords[i];
      const word = (cols[0] || '').trim().toLowerCase(); if (!word) continue;
      // ECDICT columns: word(0) phonetic(1) definition(2) translation(3) pos(4)
      //                 collins(5) oxford(6) tag(7) bnc(8) frq(9) exchange(10)
      const posRaw  = (cols[4] || '').trim();
      const transRaw = (cols[3] || '').trim();
      const chinese = this._extractChinese(transRaw, posRaw);
      if (!chinese) continue;
      batch.push({
        word,
        phonetic:    (cols[1] || '').trim(),
        chinese,
        pos:         this._mapPos(posRaw),
        frq:         parseInt(cols[9]) || 0,
        translation: transRaw
      });
      count++;
      if (batch.length >= BATCH) { await writeBatch(batch); batch = []; if (onProgress) onProgress(count, total); await new Promise(r => setTimeout(r, 0)); }
    }
    if (batch.length) await writeBatch(batch);
    if (onProgress) onProgress(count, total);
    await this.saveMeta({ count, importedAt: new Date().toISOString() });
    return count;
  },
  // If a record was imported with empty pos (old data), derive pos on-the-fly
  // from the translation field prefix lines (e.g. "n. 游泳\nv. 游过" → dominant pos)
  _enrichPos(record) {
    if (!record) return record;
    if (record.pos) return record;            // already has pos — nothing to do
    if (!record.translation) return record;   // no translation to derive from

    // Parse translation lines, count pos occurrences + Chinese definition richness
    // e.g. "n. 游泳；漂浮；潮流；眩晕\nv. 游泳；游过；漂浮"
    //   n: lines=1, defs=4   v: lines=1, defs=3  → n wins by def count
    // Secondary score: number of Chinese items (separated by ；/;) on all matching lines
    const lines = record.translation.split(/\\n|\n/).map(s => s.trim()).filter(Boolean);
    const tally = {};  // code → { lines, defs }
    lines.forEach(l => {
      const m = l.match(/^([a-z]+)\.\s+(.+)/i);
      if (m) {
        const c = m[1].toLowerCase();
        const defCount = (m[2].match(/[；;]/g) || []).length + 1;
        if (!tally[c]) tally[c] = { lines: 0, defs: 0 };
        tally[c].lines += 1;
        tally[c].defs  += defCount;
      }
    });
    // Pick best: primary sort by line count, secondary by def count
    let bestCode = '', bestScore = [-1, -1];
    Object.entries(tally).forEach(([code, stat]) => {
      const score = [stat.lines, stat.defs];
      if (score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1])) {
        bestScore = score; bestCode = code;
      }
    });
    if (bestCode) {
      const derived = this._mapPos(bestCode);
      if (derived) return { ...record, pos: derived };
    }
    return record;
  },
  async search(query, limit = 20) {
    if (!query) return [];
    const db = await this.openDB(); const q = query.toLowerCase().trim();
    return new Promise((resolve) => {
      const tx = db.transaction(this.STORE_NAME, 'readonly');
      const results = []; const range = IDBKeyRange.bound(q, q + '\uffff');
      const req = tx.objectStore(this.STORE_NAME).openCursor(range);
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor && results.length < limit) { results.push(this._enrichPos(cursor.value)); cursor.continue(); }
        else { resolve(results.sort((a, b) => (b.frq || 0) - (a.frq || 0))); }
      };
      req.onerror = () => resolve([]);
    });
  },
  async isLoaded() {
    // Check actual records in the store (meta may be missing for older imports)
    try {
      const db = await this.openDB();
      return new Promise((resolve) => {
        const tx = db.transaction(this.STORE_NAME, 'readonly');
        const req = tx.objectStore(this.STORE_NAME).count();
        req.onsuccess = () => resolve(req.result > 0);
        req.onerror = () => resolve(false);
      });
    } catch { return false; }
  },
  async lookup(word) {
    try {
      const db = await this.openDB();
      return new Promise((resolve) => {
        const tx = db.transaction(this.STORE_NAME, 'readonly');
        const req = tx.objectStore(this.STORE_NAME).get(word.toLowerCase());
        req.onsuccess = () => resolve(this._enrichPos(req.result) || null);
        req.onerror = () => resolve(null);
      });
    } catch { return null; }
  }
};

// ===== DATA MANAGEMENT =====
const DB = {
  getWords() { return readArray(AppStorage, 'vocabWords'); },
  saveWords(words) { AppStorage.setItem('vocabWords', JSON.stringify(words)); },
  addWord(word) {
    const words = this.getWords();
    const normalized = normalizeJapaneseWord(word);
    const newWord = { ...normalized, id: Date.now().toString(), wrongCount: 0, createdAt: todayStr(), frequencyWeight: 1 };
    words.push(newWord); this.saveWords(words); return newWord;
  },
  upsertDailyVocabularyWord(entry) {
    if (entry?.source !== 'daily-recommendation') return null;
    const candidate = normalizeJapaneseWord({
      english: entry.wordEn,
      reading: entry.wordReading,
      romaji: entry.wordRomaji,
      partOfSpeech: entry.wordPos,
      chinese: entry.wordZh,
      jlpt: entry.wordJlpt || entry.level || 'N5'
    });
    const key = normalizeJapaneseAnswer(candidate.english);
    if (!key) return null;

    const words = this.getWords();
    const duplicates = words
      .map((word, index) => ({ word, index }))
      .filter(item => normalizeJapaneseAnswer(item.word?.english || item.word?.japanese) === key)
      .sort((a, b) => String(a.word.createdAt || '9999-12-31').localeCompare(String(b.word.createdAt || '9999-12-31')) || a.index - b.index);

    if (duplicates.length) {
      const { word: existing, index } = duplicates[0];
      const fill = (current, incoming) => String(current || '').trim() || String(incoming || '').trim();
      words[index] = normalizeJapaneseWord({
        ...existing,
        english: fill(existing.english || existing.japanese, candidate.english),
        reading: fill(existing.reading || existing.phonetic, candidate.reading),
        romaji: fill(existing.romaji, candidate.romaji),
        partOfSpeech: fill(existing.partOfSpeech, candidate.partOfSpeech),
        chinese: fill(existing.chinese, candidate.chinese),
        jlpt: fill(existing.jlpt, candidate.jlpt),
        id: existing.id,
        createdAt: existing.createdAt || todayStr(),
        wrongCount: Number(existing.wrongCount) || 0,
        frequencyWeight: Number(existing.frequencyWeight) || 1
      });
      this.saveWords(words);
      return { word: words[index], added: false };
    }

    const added = {
      ...candidate,
      id: `daily-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      wrongCount: 0,
      createdAt: todayStr(),
      frequencyWeight: 1
    };
    words.push(added);
    this.saveWords(words);
    return { word: added, added: true };
  },
  updateWord(id, data) {
    const words = this.getWords(); const idx = words.findIndex(w => w.id === id);
    if (idx !== -1) { words[idx] = { ...words[idx], ...data }; this.saveWords(words); return words[idx]; }
  },
  incrementWrongCounts(ids) {
    const pending = new Set((ids || []).map(id => String(id)));
    if (!pending.size) return 0;
    const words = this.getWords();
    let changed = 0;
    words.forEach(word => {
      if (!pending.has(String(word.id))) return;
      word.wrongCount = (Number(word.wrongCount) || 0) + 1;
      changed++;
    });
    if (changed) this.saveWords(words);
    return changed;
  },
  deleteWords(ids) { this.saveWords(this.getWords().filter(w => !ids.includes(w.id))); },
  getHistory() { return readArray(AppStorage, 'practiceHistory'); },
  saveHistory(h) { AppStorage.setItem('practiceHistory', JSON.stringify(h)); },
  // ── Reading Quiz History ──
  getReadingQuizHistory() { return readArray(AppStorage, 'readingQuizHistory'); },
  saveReadingQuizHistory(arr) { AppStorage.setItem('readingQuizHistory', JSON.stringify(arr)); },
  addReadingQuizSession(entry) {
    const history = this.getReadingQuizHistory();
    const date = entry.date || todayStr();
    const session = {
      id: entry.id || String(Date.now()),
      article: entry.article || '',
      articleZh: entry.articleZh || '',
      words: Array.isArray(entry.words) ? entry.words : [],
      questions: Array.isArray(entry.questions) ? entry.questions : [],
      answers: entry.answers || {},
      score: Number(entry.score) || 0,
      correct: Number(entry.correct) || 0,
      total: Number(entry.total) || 5,
      ts: entry.ts || Date.now()
    };
    const idx = history.findIndex(h => h.date === date);
    if (idx >= 0) history[idx].sessions = [...(history[idx].sessions || []), session];
    else history.unshift({ date, sessions: [session] });
    if (history.length > 180) history.length = 180;
    this.saveReadingQuizHistory(history);
    recordStudyActivity(STUDY_ACTIVITY_TYPES.READING_QUIZ, `reading:${session.id}`);
    return session;
  },
  exportReadingQuizCSV() {
    const history = this.getReadingQuizHistory();
    const header = ['日期','分數','正確題數','總題數','使用單字','文章','題目結果','時間戳'];
    const rows = [];
    history.forEach(h => {
      (h.sessions || []).forEach(s => {
        const words = (s.words || []).map(w => w.english || w.word || '').filter(Boolean).join(';');
        const qa = JSON.stringify({ questions: s.questions || [], answers: s.answers || {}, articleZh: s.articleZh || '' });
        rows.push([h.date, s.score || 0, s.correct || 0, s.total || 5, words, s.article || '', qa, s.ts || ''].map(v => `"${String(v).replace(/"/g,'""')}"`));
      });
    });
    return [header.join(','), ...rows.map(r => r.join(','))].join('\n');
  },
  importReadingQuizCSV(text) {
    const records = this._splitCSVRecords(text.replace(/^\uFEFF/, '').trim());
    if (records.length < 2) return { added: 0 };
    const headerLine = records[0].replace(/"/g, '').trim();
    if (headerLine !== this.CSV_HEADERS.reading) throw new Error('FORMAT_MISMATCH_READING');
    const history = this.getReadingQuizHistory();
    let added = 0;
    const seen = new Set();
    history.forEach(h => (h.sessions || []).forEach(s => seen.add(String(s.ts || s.id || '') + '|' + (s.article || '').slice(0, 40))));
    for (let i = 1; i < records.length; i++) {
      const cols = this._parseCSVLine(records[i]);
      if (cols.length < 7) continue;
      const date = (cols[0] || '').trim();
      const score = parseInt(cols[1]) || 0;
      const correct = parseInt(cols[2]) || 0;
      const total = parseInt(cols[3]) || 5;
      const wordsStr = (cols[4] || '').trim();
      const article = (cols[5] || '').trim();
      const qaRaw = (cols[6] || '').trim();
      const ts = parseInt(cols[7] || '0') || (Date.now() + i);
      if (!date || !article) continue;
      let qa = {}; try { qa = qaRaw ? JSON.parse(qaRaw) : {}; } catch { qa = {}; }
      const words = wordsStr ? wordsStr.split(';').map(w => ({ english: w.trim(), chinese: '', partOfSpeech: '' })).filter(w => w.english) : [];
      const key = String(ts) + '|' + article.slice(0, 40);
      if (seen.has(key)) continue;
      const session = { id: String(ts), article, articleZh: qa.articleZh || '', words, questions: qa.questions || [], answers: qa.answers || {}, score, correct, total, ts };
      const idx = history.findIndex(h => h.date === date);
      if (idx >= 0) history[idx].sessions = [...(history[idx].sessions || []), session];
      else history.unshift({ date, sessions: [session] });
      seen.add(key); added++;
    }
    this.saveReadingQuizHistory(history);
    return { added };
  },
  // ── Essay Writing History ──
  getEssayHistory() { return readArray(AppStorage, 'essayHistory'); },
  saveEssayHistory(arr) { AppStorage.setItem('essayHistory', JSON.stringify(arr)); },
  addEssaySession(entry) {
    // entry: { date, words:[{english,chinese,partOfSpeech}], essay, feedback, score, annotatedHtml }
    const history = this.getEssayHistory();
    const idx = history.findIndex(h => h.date === entry.date);
    const newSession = { essay: entry.essay, feedback: entry.feedback, score: entry.score, words: entry.words, annotatedHtml: entry.annotatedHtml||'', ts: Date.now() };
    if (idx >= 0) {
      // Append new session — never overwrite existing sessions
      history[idx].sessions = [...(history[idx].sessions||[]), newSession];
    } else {
      history.unshift({ date: entry.date, sessions: [newSession] });
    }
    if (history.length > 180) history.length = 180;
    this.saveEssayHistory(history);
    recordStudyActivity(STUDY_ACTIVITY_TYPES.ESSAY_REVIEW, `essay:${newSession.ts}`);
    return newSession;
  },
  exportEssayCSV() {
    const history = this.getEssayHistory();
    const header = ['日期','使用單字','文章','AI批改','分數','模式','題目'];
    const rows = [];
    history.forEach(h => {
      (h.sessions||[]).forEach(s => {
        rows.push([h.date, (s.words||[]).map(w=>w.english).join(';'), s.essay||'', s.feedback||'', s.score||'', s.essayMode||'vocab', s.topic||''].map(v=>`"${String(v).replace(/"/g,'""')}"`));
      });
    });
    return [header.join(','), ...rows.map(r=>r.join(','))].join('\n');
  },
  importEssayCSV(text) {
    const records = this._splitCSVRecords(text.replace(/^\uFEFF/, '').trim());
    if (records.length < 2) return { added: 0 };
    const headerLine = records[0].replace(/"/g, '').trim();
    if (headerLine !== this.CSV_HEADERS.essay) throw new Error('FORMAT_MISMATCH_ESSAY');
    const history = this.getEssayHistory();
    let added = 0;
    for (let i = 1; i < records.length; i++) {
      const cols = this._parseCSVLine(records[i]);
      if (cols.length < 4) continue;
      const date = (cols[0]||'').trim();
      const wordsStr = (cols[1]||'').trim();
      const essay = (cols[2]||'').trim();
      const feedback = (cols[3]||'').trim();
      const score = (cols[4]||'').trim();
      const essayMode = (cols[5]||'vocab').trim() || 'vocab';
      const topic = (cols[6]||'').trim();
      if (!date || !essay) continue;
      const words = wordsStr ? wordsStr.split(';').map(w=>({ english: w.trim(), chinese:'', partOfSpeech:'' })) : [];
      const session = { essay, feedback, score, words, essayMode, topic, ts: Date.now() + i };
      const idx = history.findIndex(h => h.date === date);
      if (idx >= 0) { history[idx].sessions = history[idx].sessions || []; history[idx].sessions.push(session); }
      else { history.unshift({ date, sessions: [session] }); added++; }
    }
    this.saveEssayHistory(history);
    return { added };
  },
  // ── AI Ask History ──
  getAiAskHistory()         { return readArray(AppStorage, 'aiAskHistory'); },
  saveAiAskHistory(arr)     { AppStorage.setItem('aiAskHistory', JSON.stringify(arr)); },
  addAiAskEntry(entry) {
    // entry: { id (YYMMDDHHMM), question, answer, ts }
    const history = this.getAiAskHistory();
    history.unshift(entry);
    if (history.length > 300) history.length = 300;
    this.saveAiAskHistory(history);
    recordStudyActivity(STUDY_ACTIVITY_TYPES.AI_ASK, `aiask:${entry.id || 'entry'}:${entry.ts || Date.now()}`);
  },
  exportAiAskCSV() {
    const history = this.getAiAskHistory();
    const header  = ['ID','問題','回覆','時間戳'];
    const rows    = history.map(e =>
      [e.id||'', e.question||'', e.answer||'', e.ts||''].map(v => `"${String(v).replace(/"/g,'""')}"`)
    );
    return [header.join(','), ...rows.map(r => r.join(','))].join('\n');
  },
  importAiAskCSV(text) {
    const records = this._splitCSVRecords(text.replace(/^\uFEFF/, '').trim());
    if (records.length < 2) return { added: 0 };
    const headerLine = records[0].replace(/"/g, '').trim();
    if (headerLine !== this.CSV_HEADERS.aiask) throw new Error('FORMAT_MISMATCH_AIASK');
    const history = this.getAiAskHistory();
    let added = 0;
    for (let i = 1; i < records.length; i++) {
      const cols = this._parseCSVLine(records[i]);
      if (cols.length < 2) continue;
      const id = (cols[0]||'').trim(); const question = (cols[1]||'').trim();
      const answer = (cols[2]||'').trim(); const ts = parseInt(cols[3]||'0') || Date.now();
      if (!id || !question) continue;
      if (!history.find(e => e.id === id)) { history.unshift({ id, question, answer, ts }); added++; }
    }
    this.saveAiAskHistory(history);
    return { added };
  },

  addPracticeSession(date, totalWords, wrongWordDetails) {
    const correct = totalWords - wrongWordDetails.length; const wrong = wrongWordDetails.length;
    const id = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.saveHistory(mergePracticeHistory(this.getHistory(), [{
      date, total: totalWords, correct, wrong, wrongWordDetails,
      sessions: [{ id, ts: Date.now(), total: totalWords, correct, wrong, wrongWordDetails }]
    }]));
    recordStudyActivity(STUDY_ACTIVITY_TYPES.WORD_QUIZ, `word:${date}:${Date.now()}`);
  },
  getApiKey() { return AppStorage.getItem('geminiApiKey') || ''; },
  saveApiKey(key) {
    AppStorage.setItem('geminiApiKey', key);
    Gemini.invalidateCatalog();
  },
  getModel() {
    // A discovered API model is not required to exist in the built-in fallback list.
    const saved = AppStorage.getItem('geminiModel') || '';
    return /^gemini-[a-z0-9.-]+$/i.test(saved) ? saved : 'gemini-helium';
  },
  saveModel(m) { AppStorage.setItem('geminiModel', m); },
  // ── Google Drive config ──
  getGDriveClientId()  { return AppStorage.getItem('gdriveClientId') ?? JAPANESE_DEFAULTS.oauthClientId; },
  setGDriveClientId(v) { AppStorage.setItem('gdriveClientId', v); },
  getGDriveFolderId()  { return AppStorage.getItem('gdriveFolderId') ?? JAPANESE_DEFAULTS.driveFolderId; },
  setGDriveFolderId(v) { AppStorage.setItem('gdriveFolderId', v); },
  getGDriveAutoSync()  { return AppStorage.getItem('gdriveAutoSync') === '1'; },
  setGDriveAutoSync(v) { AppStorage.setItem('gdriveAutoSync', v ? '1' : '0'); },
  getGDriveLastSync()  { return AppStorage.getItem('gdriveLastSync') || ''; },
  setGDriveLastSync(v) { AppStorage.setItem('gdriveLastSync', v); },
  getBoostedWords() { return readArray(AppStorage, 'boostedWords'); },
  saveBoostedWords(ids) { AppStorage.setItem('boostedWords', JSON.stringify(ids)); },
  getTtsDelay()    { return parseInt(AppStorage.getItem('ttsDelay') || '300'); },
  saveTtsDelay(ms) { AppStorage.setItem('ttsDelay', String(ms)); },
  getJlptLevel() { return AppStorage.getItem('japaneseJlptLevel') || JAPANESE_DEFAULTS.jlptLevel; },
  saveJlptLevel(level) { AppStorage.setItem('japaneseJlptLevel', String(level || 'N5').toUpperCase()); },
  getDailyLearningPreferences() {
    let saved = {};
    try { saved = JSON.parse(AppStorage.getItem('dailyLearningPreferencesV1') || '{}') || {}; } catch {}
    return normalizeDailyLearningPreferences({ ...saved, level: this.getJlptLevel() });
  },
  saveDailyLearningPreferences(patch = {}) {
    const current = this.getDailyLearningPreferences();
    const normalized = normalizeDailyLearningPreferences({ ...current, ...patch, ...(patch.rows && !patch.scriptRows ? { scriptRows: undefined } : {}) });
    this.saveJlptLevel(normalized.level);
    AppStorage.setItem('dailyLearningPreferencesV1', JSON.stringify({ source: normalized.source, rows: normalized.rows, scriptRows: normalized.scriptRows }));
    return normalized;
  },
  getRecentDailyWords() {
    let saved;
    try { saved = JSON.parse(AppStorage.getItem('todayDailyVocabularyV1') || 'null'); } catch {}
    const recent = new Set();
    const add = value => {
      if (typeof value === 'string' && value.trim()) recent.add(value.normalize('NFKC').trim());
    };
    add(saved?.words?.[0]?.word);
    if (Array.isArray(saved?.recentWords)) saved.recentWords.slice(0, 30).forEach(add);
    for (const entry of this.getSentenceLog()) {
      if (recent.size >= 30) break;
      if (entry?.source === 'daily-recommendation') add(entry.wordEn);
    }
    return [...recent].slice(0, 30);
  },
  getTodayDailyVocabulary() {
    try {
      const saved = JSON.parse(AppStorage.getItem('todayDailyVocabularyV1') || 'null');
      const preferences = this.getDailyLearningPreferences();
      const signature = dailyLearningSignature({ date: todayStr(), ...preferences });
      if (saved?.signature !== signature || !Array.isArray(saved.words) || !saved.words.length) return null;
      // 每日只保留一個推薦詞，且升級後會以目前勾選的「完整讀音」
      // 規則重新驗證舊快取。任何跨入未勾選行的詞會失效並自動重生。
      const words = normalizeDailyVocabulary(saved.words, {
        level: preferences.level,
        rows: preferences.rows,
        scriptRows: preferences.scriptRows,
        limit: 1
      });
      if (!words.length) return null;
      const normalized = { ...saved, level: preferences.level, rows: preferences.rows, scriptRows: preferences.scriptRows, words };
      if (JSON.stringify(saved.words) !== JSON.stringify(normalized.words)) {
        AppStorage.setItem('todayDailyVocabularyV1', JSON.stringify(normalized));
      }
      return normalized;
    } catch { return null; }
  },
  saveTodayDailyVocabulary(words) {
    const preferences = this.getDailyLearningPreferences();
    const data = {
      date: todayStr(),
      signature: dailyLearningSignature({ date: todayStr(), ...preferences }),
      source: DAILY_LEARNING_SOURCES.LEVEL,
      level: preferences.level,
      rows: preferences.rows,
      scriptRows: preferences.scriptRows,
      words: normalizeDailyVocabulary(words, {
        level: preferences.level,
        rows: preferences.rows,
        scriptRows: preferences.scriptRows,
        limit: 1
      }),
      recentWords: [...new Set([words[0]?.word, ...this.getRecentDailyWords()].filter(Boolean))].slice(0, 30),
      generatedAt: new Date().toISOString()
    };
    AppStorage.setItem('todayDailyVocabularyV1', JSON.stringify(data));
    return data;
  },
  getLastPracticeMode() {
    const saved = AppStorage.getItem('lastPracticeMode') || 'quiz';
    return ['quiz', 'kana', 'kanaReading', 'hiraganaChart', 'katakanaChart', 'similarKana', 'yoon', 'wordReading', 'essay', 'reading', 'aiask'].includes(saved) ? saved : 'quiz';
  },
  saveLastPracticeMode(mode) {
    const value = ['quiz', 'kana', 'kanaReading', 'hiraganaChart', 'katakanaChart', 'similarKana', 'yoon', 'wordReading', 'essay', 'reading', 'aiask'].includes(mode) ? mode : 'quiz';
    AppStorage.setItem('lastPracticeMode', value);
    return value;
  },
  getWordPracticePreferences() {
    let saved = {};
    try { saved = JSON.parse(AppStorage.getItem('wordPracticePreferencesV1') || '{}') || {}; } catch {}
    const count = [5, 10, 15, 20, 25, 30].includes(Number(saved.count)) ? Number(saved.count) : 10;
    const order = ['newest', 'all'].includes(saved.order) ? saved.order : 'all';
    return { count, order };
  },
  saveWordPracticePreferences(patch = {}) {
    const current = this.getWordPracticePreferences();
    const next = { ...current, ...patch };
    const normalized = {
      count: [5, 10, 15, 20, 25, 30].includes(Number(next.count)) ? Number(next.count) : current.count,
      order: ['newest', 'all'].includes(next.order) ? next.order : current.order
    };
    AppStorage.setItem('wordPracticePreferencesV1', JSON.stringify(normalized));
    return normalized;
  },
  getKanaPracticePreferences() {
    let saved = {};
    try { saved = JSON.parse(AppStorage.getItem('kanaPracticePreferencesV1') || '{}') || {}; } catch {}
    const validRows = new Set(KANA_ROWS.map(row => row.id));
    let rows = Array.isArray(saved.rows) ? [...new Set(saved.rows.filter(row => validRows.has(row)))] : [];
    if (saved.row && validRows.has(saved.row) && !rows.length) rows = [saved.row];
    if (saved.row === 'all' || saved.rows?.includes?.('all') || !rows.length) rows = ['all'];
    return {
      ...normalizeMixedPractice(saved),
      script: ['hiragana', 'katakana', 'both'].includes(saved.script) ? saved.script : 'hiragana',
      rows,
      mode: ['trace', 'copy', 'recall'].includes(saved.mode) ? saved.mode : 'trace',
      count: [0, 5, 10, 20].includes(Number(saved.count)) ? Number(saved.count) : 10,
      repeat: KANA_REPEAT_OPTIONS.includes(Number(saved.repeat)) ? Number(saved.repeat) : 1,
      weakOnly: saved.weakOnly === true,
      layout: ['auto', 'phone', 'tablet'].includes(saved.layout) ? saved.layout : 'auto',
      inputMode: ['auto', 'pen', 'touch'].includes(saved.inputMode) ? saved.inputMode : 'auto',
      diagnostics: saved.diagnostics === true,
      autoSpeak: saved.autoSpeak !== false
    };
  },
  saveKanaPracticePreferences(patch = {}) {
    const current = this.getKanaPracticePreferences();
    const next = { ...current, ...patch };
    const validRows = new Set(KANA_ROWS.map(row => row.id));
    let rows = Array.isArray(next.rows) ? [...new Set(next.rows.filter(row => validRows.has(row)))] : current.rows;
    if (next.rows?.includes?.('all') || !rows.length) rows = ['all'];
    const normalized = {
      ...normalizeMixedPractice(next),
      script: ['hiragana', 'katakana', 'both'].includes(next.script) ? next.script : current.script,
      rows,
      mode: ['trace', 'copy', 'recall'].includes(next.mode) ? next.mode : current.mode,
      count: [0, 5, 10, 20].includes(Number(next.count)) ? Number(next.count) : current.count,
      repeat: KANA_REPEAT_OPTIONS.includes(Number(next.repeat)) ? Number(next.repeat) : current.repeat,
      weakOnly: next.weakOnly === true,
      layout: ['auto', 'phone', 'tablet'].includes(next.layout) ? next.layout : current.layout,
      inputMode: ['auto', 'pen', 'touch'].includes(next.inputMode) ? next.inputMode : current.inputMode,
      diagnostics: next.diagnostics === true,
      autoSpeak: next.autoSpeak !== false
    };
    AppStorage.setItem('kanaPracticePreferencesV1', JSON.stringify(normalized));
    return normalized;
  },
  getKanaReadingPreferences() {
    let saved = {};
    try { saved = JSON.parse(AppStorage.getItem('kanaReadingPreferencesV1') || '{}') || {}; } catch {}
    const validRows = new Set(KANA_ROWS.map(row => row.id));
    let rows = Array.isArray(saved.rows) ? [...new Set(saved.rows.filter(row => validRows.has(row)))] : [];
    if (saved.rows?.includes?.('all') || !rows.length) rows = ['all'];
    return {
      ...normalizeMixedPractice(saved, { allowWeak: true }),
      script: ['hiragana', 'katakana', 'both'].includes(saved.script) ? saved.script : 'hiragana',
      rows,
      repeat: KANA_REPEAT_OPTIONS.includes(Number(saved.repeat)) ? Number(saved.repeat) : 1
    };
  },
  saveKanaReadingPreferences(patch = {}) {
    const current = this.getKanaReadingPreferences();
    const next = { ...current, ...patch };
    const validRows = new Set(KANA_ROWS.map(row => row.id));
    let rows = Array.isArray(next.rows) ? [...new Set(next.rows.filter(row => validRows.has(row)))] : current.rows;
    if (next.rows?.includes?.('all') || !rows.length) rows = ['all'];
    const normalized = {
      ...normalizeMixedPractice(next, { allowWeak: true }),
      script: ['hiragana', 'katakana', 'both'].includes(next.script) ? next.script : current.script,
      rows,
      repeat: KANA_REPEAT_OPTIONS.includes(Number(next.repeat)) ? Number(next.repeat) : current.repeat
    };
    AppStorage.setItem('kanaReadingPreferencesV1', JSON.stringify(normalized));
    return normalized;
  },
  getWordReadingPreferences() {
    try { return normalizeWordReadingPreferences(JSON.parse(AppStorage.getItem('wordReadingPreferencesV1') || '{}')); }
    catch { return normalizeWordReadingPreferences(); }
  },
  saveWordReadingPreferences(patch = {}) {
    const normalized = normalizeWordReadingPreferences({ ...this.getWordReadingPreferences(), ...patch });
    AppStorage.setItem('wordReadingPreferencesV1', JSON.stringify(normalized));
    return normalized;
  },
  getYoonPreferences() {
    try { return normalizeYoonPreferences(JSON.parse(AppStorage.getItem('yoonPreferencesV1') || '{}')); }
    catch { return normalizeYoonPreferences(); }
  },
  saveYoonPreferences(patch = {}) {
    const preferences = normalizeYoonPreferences({ ...this.getYoonPreferences(), ...patch });
    AppStorage.setItem('yoonPreferencesV1', JSON.stringify(preferences));
    return preferences;
  },
  getPracticePreferenceBundle() {
    return {
      lastPracticeMode: this.getLastPracticeMode(),
      wordPractice: this.getWordPracticePreferences(),
      kanaPractice: this.getKanaPracticePreferences(),
      kanaReading: this.getKanaReadingPreferences(),
      wordReading: this.getWordReadingPreferences(),
      yoon: this.getYoonPreferences(),
      dailyLearning: this.getDailyLearningPreferences()
    };
  },
  applyPracticePreferenceBundle(bundle = {}) {
    if (bundle.lastPracticeMode) this.saveLastPracticeMode(bundle.lastPracticeMode);
    if (bundle.wordPractice) this.saveWordPracticePreferences(bundle.wordPractice);
    if (bundle.kanaPractice) this.saveKanaPracticePreferences(bundle.kanaPractice);
    if (bundle.kanaReading) this.saveKanaReadingPreferences(bundle.kanaReading);
    if (bundle.wordReading) this.saveWordReadingPreferences(bundle.wordReading);
    if (bundle.yoon) this.saveYoonPreferences(bundle.yoon);
    if (bundle.dailyLearning) this.saveDailyLearningPreferences(bundle.dailyLearning);
  },
  toggleBoost(id) {
    const b = this.getBoostedWords(); const idx = b.indexOf(id);
    if (idx === -1) b.push(id); else b.splice(idx, 1);
    this.saveBoostedWords(b); return idx === -1;
  },
  isBoosted(id) { return this.getBoostedWords().includes(id); },
  getTodaySentence() {
    try {
      const sentence = JSON.parse(AppStorage.getItem('todaySentence') || 'null');
      if (!sentence || sentence.date !== todayStr()) return null;
      if (sentence.source === 'csv') return sentence;
      return validateStoredGeneratedSentence(sentence).ok ? sentence : null;
    }
    catch { return null; }
  },
  saveTodaySentence(data) { AppStorage.setItem('todaySentence', JSON.stringify({ ...data, date: data?.date || todayStr() })); },
  // AI-generated sentence log
  getSentenceLog() { return readArray(AppStorage, 'sentenceLog'); },
  dailySentenceKey(entry) {
    if (entry?.source !== 'daily-recommendation' || !entry.date || !entry.wordEn || !entry.en) return '';
    const normalize = text => String(text).normalize('NFKC').replace(/\s+/gu, '');
    return JSON.stringify([String(entry.date).replaceAll('/', '-'), normalize(entry.wordEn), normalize(entry.en)]);
  },
  saveSentenceToLog(entry) {
    const log = this.getSentenceLog();
    const now = new Date();
    const record = {
      ...entry,
      id: entry?.id || entry?.generationId || `${now.getTime()}-${Math.random().toString(36).slice(2, 10)}`,
      generatedAt: entry?.generatedAt || now.toISOString()
    };
    const key = this.dailySentenceKey(record);
    const existing = key && log.find(item => this.dailySentenceKey(item) === key);
    if (existing) return existing;
    const duplicateIndex = log.findIndex(item => item?.id && item.id === record.id);
    if (duplicateIndex >= 0) log.splice(duplicateIndex, 1);
    log.unshift(record);
    AppStorage.setItem('sentenceLog', JSON.stringify(log));
    return record;
  },
  quarantineInvalidSentence(entry, reason = 'INVALID_FORMAT') {
    if (!entry || entry.source === 'csv') return null;
    const log = this.getSentenceLog();
    const index = entry.id ? log.findIndex(item => item?.id === entry.id && item?.source !== 'csv') : -1;
    if (index < 0) return null;
    const invalid = {
      ...log[index],
      source: 'daily-recommendation-invalid',
      validationStatus: 'invalid',
      validationReason: reason,
      quarantinedAt: new Date().toISOString()
    };
    log.splice(index, 1, invalid);
    AppStorage.setItem('sentenceLog', JSON.stringify(log));
    const today = (() => { try { return JSON.parse(AppStorage.getItem('todaySentence') || 'null'); } catch { return null; } })();
    if (today?.id === entry.id) AppStorage.removeItem('todaySentence');
    return invalid;
  },
  async saveGeneratedSentence(entry, { isCurrent = () => true } = {}) {
    const previous = this._generatedWriteTask || Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      // An AI response started on Home can arrive while a Pencil stroke is active.
      // Preserve the response but postpone unrelated collection merging until practice exits.
      while (isPracticeActive(document, Router)) await new Promise(resolve => setTimeout(resolve, 500));
      let saved = entry;
      const commit = () => {
        saved = this.saveSentenceToLog(entry);
        this.upsertDailyVocabularyWord(saved);
        if (isCurrent()) this.saveTodaySentence(saved);
      };
      if (AppStorage.getStatus().mode === 'indexeddb') {
        try { await AppStorage.atomicUpdate(commit); }
        catch (error) {
          if (error?.message !== 'ATOMIC_UPDATE_IN_PROGRESS') throw error;
          await AppStorage.flush();
          await AppStorage.atomicUpdate(commit);
        }
      } else { commit(); await AppStorage.flush(); }
      return saved;
    });
    this._generatedWriteTask = task;
    return task;
  },
  // Imported sentence bank (CSV)
  getImportedSentences() { return readArray(AppStorage, 'importedSentences'); },
  saveImportedSentences(arr) { AppStorage.setItem('importedSentences', JSON.stringify(arr)); },
  importSentencesCSV(text) {
    const records = this._splitCSVRecords(text.replace(/^\uFEFF/, '').trim());
    if (records.length < 2) return { added: 0, total: 0 };
    const headers = this._parseCSVLine(records[0]).map(field => field.trim());
    const oldHeaders = this.CSV_HEADERS.sentences.split(',');
    if (oldHeaders.some(field => !headers.includes(field))) throw new Error('FORMAT_MISMATCH_SENTENCES');
    const hasIds = headers.includes('id');
    const column = (row, name) => row[headers.indexOf(name)] || '';
    const existing = this.getImportedSentences();
    const existingIds = new Set([...existing, ...this.getSentenceLog()].map(item => item.id).filter(Boolean));
    const legacyKey = item => [item.date, item.wordEn, item.en, item.reading, item.zh].join('\u0000');
    const existingLegacy = new Set(existing.map(legacyKey));
    let added = 0;
    for (let i = 1; i < records.length; i++) {
      const cols = this._parseCSVLine(records[i]);
      if (cols.length !== headers.length) throw new Error(`CSV_SENTENCE_ROW_${i + 1}_INVALID`);
      const date = column(cols, 'date').trim();
      const wordEn = column(cols, 'wordJa').trim();
      const wordPos = column(cols, 'wordPos').trim();
      const wordZh = column(cols, 'wordZh').trim();
      const en = column(cols, 'ja').trim();
      const reading = column(cols, 'reading').trim();
      const zh = column(cols, 'zh').trim();
      if (!date || !wordEn || !en || !zh) throw new Error(`CSV_SENTENCE_ROW_${i + 1}_INVALID`);
      const value = {
        date, wordEn, wordPos, wordZh, en, reading, zh,
        id: hasIds ? column(cols, 'id').trim() : `legacy-csv-${i}-${date}-${wordEn}`,
        generatedAt: column(cols, 'generatedAt').trim(),
        wordReading: column(cols, 'wordReading').trim(),
        wordRomaji: column(cols, 'wordRomaji').trim(),
        generationId: column(cols, 'generationId').trim(),
        learningSignature: column(cols, 'learningSignature').trim(),
        source: column(cols, 'source').trim() || 'csv'
      };
      if (hasIds && value.id) {
        if (existingIds.has(value.id)) continue;
        existingIds.add(value.id);
      } else {
        const key = legacyKey(value);
        if (existingLegacy.has(key)) continue;
        existingLegacy.add(key);
        value.id = `legacy-csv-${i}-${Date.now()}`;
      }
      existing.unshift(value);
      added++;
    }
    this.saveImportedSentences(existing);
    return { added, total: existing.length };
  },
  exportSentencesCSV() {
    const wordMap = {};
    this.getWords().forEach(w => { wordMap[w.english.toLowerCase()] = w.chinese; });
    const ai = this.getSentenceLog().filter(e => e?.validationStatus !== 'invalid' && e?.source !== 'daily-recommendation-invalid').map(e => ({
      date: e.date, wordEn: e.wordEn, wordPos: e.wordPos||'',
      // wordZh: use stored value, fall back to DB lookup so older entries still highlight
      wordZh: e.wordZh || wordMap[(e.wordEn||'').toLowerCase()] || '',
      en: e.en, reading: e.reading || '', zh: e.zh, source: e.source || 'ai',
      id: e.id, generatedAt: e.generatedAt, wordReading: e.wordReading,
      wordRomaji: e.wordRomaji, generationId: e.generationId, learningSignature: e.learningSignature
    }));
    const imported = this.getImportedSentences();
    const all = [...imported, ...ai];
    const header = this.CSV_HEADERS.sentencesV2.split(',');
    const rows = all.map(e => [e.date, e.wordEn, e.wordPos||'', e.wordZh||'', e.en, e.reading||'', e.zh,
      e.id||'', e.generatedAt||'', e.wordReading||'', e.wordRomaji||'', e.source||'', e.generationId||'', e.learningSignature||'']
      .map(v => `"${String(v ?? '').replace(/"/g,'""')}"`));
    return [header.join(','), ...rows.map(r => r.join(','))].join('\n');
  },
  // Combined sentence log for home display
  getCombinedSentenceLog() {
    const sources = [AppStorage.getItem('sentenceLog'), AppStorage.getItem('importedSentences')];
    if (this._combinedSentenceCache?.sources.every((raw, i) => raw === sources[i])) return this._combinedSentenceCache.result;
    const ai = this.getSentenceLog().filter(entry =>
      entry?.validationStatus !== 'invalid' && entry?.source !== 'daily-recommendation-invalid' && validateStoredGeneratedSentence(entry).ok
    );
    const imported = this.getImportedSentences();
    // Older backups may contain multiple IDs for the same daily sentence.
    const seen = new Set();
    const result = [];
    [...ai, ...imported].forEach(e => {
      const k = this.dailySentenceKey(e) || e.id || [e.date, e.wordEn, e.en, e.reading, e.zh, e.source].join('|');
      if (!seen.has(k)) { seen.add(k); result.push(e); }
    });
    // Sort newest first within the same date as well.
    result.sort((a, b) => {
      const da = a.date || ''; const db2 = b.date || '';
      return db2.localeCompare(da) || String(b.generatedAt || b.id || '').localeCompare(String(a.generatedAt || a.id || ''));
    });
    this._combinedSentenceCache = { sources, result };
    return result;
  },
  // Get sentence for today from any source
  getTodaySentenceAny() {
    const today = todayStr();
    // 1. Check AI cached (priority)
    const ai = this.getTodaySentence();
    if (ai) return ai;
    // 2. Filter all imported sentences matching today, pick one at random
    const todayImported = this.getImportedSentences().filter(s => s.date === today);
    if (todayImported.length > 0) {
      return todayImported[Math.floor(Math.random() * todayImported.length)];
    }
    return null;
  },
  // ── CSV 標頭定義（格式鎖定）──
  CSV_HEADERS: {
    vocab:     '日文語彙,假名讀音,羅馬拼音,詞性,繁體中文,JLPT,答錯次數,建立日期,頻率加權',
    essay:     '日期,使用單字,文章,AI批改,分數,模式,題目',
    sentences: 'date,wordJa,wordPos,wordZh,ja,reading,zh',
    sentencesV2: 'date,wordJa,wordPos,wordZh,ja,reading,zh,id,generatedAt,wordReading,wordRomaji,source,generationId,learningSignature',
    stats:     '日期,總題數,正確,錯誤,正確率%',
    reading:   '日期,分數,正確題數,總題數,使用單字,文章,題目結果,時間戳',
    aiask:     'ID,問題,回覆,時間戳',
    studyDays: STUDY_DAYS_CSV_HEADER,
    handwriting: '日期,假名類型,假名,羅馬拼音,練習模式,分數,實際筆畫數,標準筆畫數,時間戳',
    kanaReading: '日期,假名類型,行別,假名,正確讀音,使用者答案,是否正確,時間戳',
    wordReading: 'ID,日期,時間戳,假名類型,日文單詞,假名讀音,畫面題目,正確拼音,使用者答案,是否正確'
  },
  // 自動偵測 CSV 類型，回傳 'vocab' | 'sentences' | 'stats' | null
  detectCSVType(text) {
    const firstLine = text.trim().split('\n')[0].replace(/\r/,'').trim();
    // 去除 BOM 和引號比對
    const clean = firstLine.replace(/^\uFEFF/,'').replace(/"/g,'');
    if (clean === this.CSV_HEADERS.vocab)     return 'vocab';
    if (clean === this.CSV_HEADERS.sentences)  return 'sentences';
    if (clean === this.CSV_HEADERS.sentencesV2) return 'sentences';
    const sentenceColumns = this._parseCSVLine(firstLine.replace(/^\uFEFF/, '')).map(value => value.trim());
    if (this.CSV_HEADERS.sentences.split(',').every(field => sentenceColumns.includes(field))) return 'sentences';
    if (clean === this.CSV_HEADERS.stats)      return 'stats';
    if (clean === this.CSV_HEADERS.reading)    return 'reading';
    if (clean === this.CSV_HEADERS.essay)      return 'essay';
    if (clean === this.CSV_HEADERS.aiask)      return 'aiask';
    if (clean === this.CSV_HEADERS.studyDays)  return 'studyDays';
    if (clean === this.CSV_HEADERS.handwriting || clean === this.CSV_HEADERS.handwriting + ',紀錄ID') return 'handwriting';
    if (clean === this.CSV_HEADERS.kanaReading || clean === this.CSV_HEADERS.kanaReading + ',紀錄ID') return 'kanaReading';
    if (clean === this.CSV_HEADERS.wordReading) return 'wordReading';
    return null;
  },
  exportStudyDaysCSV() { return StudyStreak.exportCSV(); },
  importStudyDaysCSV(text) { return StudyStreak.importCSV(text); },
  exportCSV() {
    const words = this.getWords();
    const header = ['日文語彙','假名讀音','羅馬拼音','詞性','繁體中文','JLPT','答錯次數','建立日期','頻率加權'];
    const rows = words.map(w => [w.english, w.reading||w.phonetic||'', w.romaji||'', w.partOfSpeech, w.chinese, w.jlpt||'未分級', w.wrongCount||0, w.createdAt||'', w.frequencyWeight||1].map(v => `"${String(v).replace(/"/g,'""')}"`));
    return [header.join(','), ...rows.map(r => r.join(','))].join('\n');
  },
  importCSV(text) {
    const records = this._splitCSVRecords(text.replace(/^\uFEFF/, '').trim());
    if (records.length < 2) return { added: 0, skipped: 0 };
    // ── 格式驗證 ──
    const headerLine = records[0].replace(/\r/,'').trim().replace(/^\uFEFF/,'').replace(/"/g,'');
    if (headerLine !== this.CSV_HEADERS.vocab) throw new Error('FORMAT_MISMATCH_VOCAB');
    const words = this.getWords(); let added = 0, skipped = 0;
    for (let i = 1; i < records.length; i++) {
      const cols = this._parseCSVLine(records[i]);
      if (cols.length < 5) { skipped++; continue; }
      const english = (cols[0] || '').trim();
      const reading = (cols[1] || '').trim();
      const romaji = (cols[2] || '').trim();
      const partOfSpeech = (cols[3] || '').trim();
      const chinese = (cols[4] || '').trim();
      if (!english || !chinese) { skipped++; continue; }
      const existing = words.find(w => normalizeJapaneseAnswer(w.english) === normalizeJapaneseAnswer(english));
      if (existing) {
        existing.partOfSpeech = partOfSpeech; existing.chinese = chinese; existing.romaji = romaji;
        existing.phonetic = reading; existing.reading = reading; existing.jlpt = (cols[5] || '未分級').trim();
        if (cols[6]) existing.wrongCount = parseInt(cols[6]) || 0;
        if (cols[8]) existing.frequencyWeight = parseInt(cols[8]) || 1;
      } else {
        words.push(normalizeJapaneseWord({ id: (Date.now() + i).toString(), english, reading, phonetic: reading, romaji, partOfSpeech, chinese, jlpt: (cols[5]||'未分級').trim(), wrongCount: parseInt(cols[6])||0, createdAt: (cols[7]||'').trim()||todayStr(), frequencyWeight: parseInt(cols[8])||1 }));
        added++;
      }
    }
    this.saveWords(words); return { added, skipped };
  },
  // Stats CSV export
  exportStatsCSV() {
    const history = this.getHistory();
    const header = ['日期','總題數','正確','錯誤','正確率%'];
    const rows = history.map(h => {
      const pct = h.total > 0 ? Math.round((h.correct/h.total)*100) : 0;
      return [h.date, h.total||0, h.correct||0, h.wrong||0, pct].map(v=>`"${v}"`);
    });
    return [header.join(','), ...rows.map(r=>r.join(','))].join('\n');
  },
  // Stats CSV import (merge into existing history)
  importStatsCSV(text) {
    const records = this._splitCSVRecords(text.replace(/^\uFEFF/, '').trim());
    if (records.length < 2) return { added: 0, updated: 0 };
    // ── 格式驗證 ──
    const headerLine = records[0].replace(/\r/,'').trim().replace(/^\uFEFF/,'').replace(/"/g,'');
    if (headerLine !== this.CSV_HEADERS.stats) throw new Error('FORMAT_MISMATCH_STATS');
    const history = this.getHistory();
    const dataMap = {};
    history.forEach(h => { dataMap[h.date] = h; });
    let added = 0, updated = 0;
    for (let i = 1; i < records.length; i++) {
      const cols = this._parseCSVLine(records[i]);
      if (cols.length < 4) continue;
      const date = (cols[0]||'').trim();
      const total = parseInt(cols[1])||0;
      const correct = parseInt(cols[2])||0;
      const wrong = parseInt(cols[3])||0;
      if (!date || (!total && !correct && !wrong)) continue;
      if (dataMap[date]) {
        if (total > (dataMap[date].total||0)) {
          dataMap[date].total = total; dataMap[date].correct = correct; dataMap[date].wrong = wrong; updated++;
        }
      } else {
        dataMap[date] = { date, total, correct, wrong, wrongWordDetails: [] }; added++;
      }
    }
    const merged = Object.values(dataMap).sort((a,b)=>a.date.localeCompare(b.date));
    this.saveHistory(merged);
    return { added, updated };
  },
  // Split CSV text into records, respecting quoted multiline fields
  _splitCSVRecords(text) {
    const records = [];
    let current = '';
    let inQuote = false;
    const src = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (ch === '"') {
        if (inQuote && src[i + 1] === '"') { current += '""'; i++; }
        else { inQuote = !inQuote; current += ch; }
      } else if (ch === '\n' && !inQuote) {
        records.push(current); current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) records.push(current);
    return records;
  },
  _parseCSVLine(line) {
    const result = []; let current = ''; let inQuote = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (inQuote && line[i+1] === '"') { current += '"'; i++; } else inQuote = !inQuote; }
      else if (ch === ',' && !inQuote) { result.push(current); current = ''; }
      else { current += ch; }
    }
    result.push(current); return result;
  }
};

function getOrCreateJapaneseDeviceId() {
  let id = AppStorage.getItem('japaneseDeviceId') || '';
  if (!id) {
    id = crypto.randomUUID?.() || `device-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    AppStorage.setItem('japaneseDeviceId', id);
  }
  return id;
}

const StudyStreak = new StudyStreakManager({
  storage: AppStorage,
  getDeviceId: getOrCreateJapaneseDeviceId
});
const KanaProgress = new KanaProgressManager(AppStorage);
const KanaReadingProgress = new KanaReadingProgressManager(AppStorage);
const WordReadingProgress = new WordReadingProgressManager(AppStorage);

function getStudyHistorySources() {
  return {
    history: DB.getHistory(),
    readingQuizHistory: DB.getReadingQuizHistory(),
    essayHistory: DB.getEssayHistory(),
    aiAskHistory: DB.getAiAskHistory(),
    handwritingHistory: KanaProgress.getHistory(),
    kanaReadingHistory: KanaReadingProgress.getHistory(),
    wordReadingHistory: WordReadingProgress.getHistory()
  };
}

function refreshStudyStreakUI() {
  const summary = StudyStreak.getSummary();
  const values = {
    'streak-current-days': summary.current,
    'streak-longest-days': summary.longest,
    'streak-total-days': summary.totalDays,
    'settings-streak-current': summary.current,
    'settings-streak-longest': summary.longest,
    'settings-streak-total': summary.totalDays
  };
  Object.entries(values).forEach(([id, value]) => {
    const element = document.getElementById(id);
    if (element) element.textContent = String(value);
  });
  const todayState = document.getElementById('streak-today-state');
  if (todayState) {
    todayState.textContent = summary.practicedToday ? '今天已完成練習' : '今天尚未完成練習';
    todayState.classList.toggle('is-complete', summary.practicedToday);
  }
  const daily = document.getElementById('today-score');
  if (daily) {
    const day = todayStr();
    const spell = DB.getHistory().find(row => row.date?.replaceAll('-', '/') === day);
    const reads = AppStorage.dailyReadingTotals(day.replaceAll('/', '-'));
    const total = reads.total + Number(spell?.total || 0);
    const correct = reads.correct + Number(spell?.correct || 0);
    daily.textContent = total ? `今日拼寫與讀音  ${total} 題 · 答對 ${Math.round(correct*100/total)}%` : '今日拼寫與讀音  0 題';
  }
  const week = document.getElementById('study-week');
  if (week) {
    const practiced = new Set(StudyStreak.getDayKeys());
    const today = new Date();
    const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (today.getDay() + 6) % 7, 12);
    week.innerHTML = ['一', '二', '三', '四', '五', '六', '日'].map((label, index) => {
      const day = new Date(monday); day.setDate(monday.getDate() + index);
      const key = dateKeyFor(day);
      const done = practiced.has(key);
      return `<div class="study-week-day ${done ? 'is-done' : ''}" ${key === dateKeyFor(today) ? 'aria-current="date"' : ''} aria-label="${key} ${done ? '已練習' : '未練習'}"><span>${label}</span><b aria-hidden="true">${done ? '✓' : day.getDate()}</b></div>`;
    }).join('');
  }
  const syncState = document.getElementById('study-streak-sync-status');
  if (syncState) {
    const state = StudyStreak.getSyncState();
    syncState.textContent = state.pending
      ? '本機有待同步的練習紀錄'
      : state.lastSync ? `練習紀錄已同步：${new Date(state.lastSync).toLocaleString('zh-TW')}` : '練習紀錄尚未同步';
  }
}

function recordStudyActivity(type, eventId = '') {
  const recorded = StudyStreak.recordActivity(type, { eventId: `${getOrCreateJapaneseDeviceId()}:${eventId || Date.now()}` });
  DailyReminder.recordPracticeCompletion({
    occurredAt: recorded.day?.firstActivityAt || new Date(),
    activityType: type
  });
  refreshStudyStreakUI();
  queueMicrotask(() => GDrive.scheduleStudyStreakSync());
}

function syncDailyReminderFromStudyDays() {
  const today = dateKeyFor(new Date());
  const day = StudyStreak.getDay(today);
  if (!day) return false;
  return DailyReminder.recordPracticeCompletion({
    occurredAt: day.firstActivityAt || day.lastActivityAt || new Date(),
    activityType: day.activities?.at(-1) || 'practice'
  });
}

// ===== GEMINI API =====
const Gemini = createGeminiClient(DB);

// ===== GOOGLE DRIVE SYNC =====
const GDrive = {
  _authEpoch: 0,
  _token: null,
  _email: null,
  _client: null,
  _clientKey: '',
  _gisPromise: null,
  _silentRestorePromise: null,
  _streakSyncTimer: null,
  _streakSyncPromise: null,
  _learningFileCache: new Map(),
  STUDY_STREAK_FILE: 'japanese_learning_state.json',
  SESSION_KEYS: {
    token: 'japaneseGdriveToken',
    email: 'japaneseGdriveEmail',
    expiry: 'japaneseGdriveExpiry',
    clientId: 'japaneseGdriveSessionClientId',
    scope: 'japaneseGdriveSessionScope',
    lastLogin: 'japaneseGdriveLastLoginAt'
  },
  SCOPE: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email',
  EXPIRY_MARGIN_MS: 5 * 60 * 1000,
  REQUEST_TIMEOUT_MS: 20000,
  UPLOAD_TIMEOUT_MS: 45000,

  isSignedIn() { return !!this._token && !this._isTokenExpired(); },
  hasRememberedSession() {
    return !!this.getUserEmail() || !!AppStorage.getItem(this.SESSION_KEYS.lastLogin);
  },
  getUserEmail() { return this._email || AppStorage.getItem(this.SESSION_KEYS.email) || ''; },
  getSessionStatus() {
    if (this.isSignedIn()) return 'active';
    return this.hasRememberedSession() ? 'remembered' : 'none';
  },

  _loadGIS() {
    if (window.google?.accounts?.oauth2) return Promise.resolve();
    if (this._gisPromise) return this._gisPromise;
    this._gisPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.dataset.gis = '1';
      const finish = error => {
        clearTimeout(timeout);
        script.onload = script.onerror = null;
        if (error) { script.remove(); reject(error); }
        else resolve();
      };
      const timeout = setTimeout(() => finish(new Error('GIS_LOAD_TIMEOUT')), 12000);
      script.onload = () => finish(window.google?.accounts?.oauth2 ? null : new Error('GIS_LOAD_FAILED'));
      script.onerror = () => finish(new Error('GIS_LOAD_FAILED'));
      document.head.appendChild(script);
    }).catch(error => {
      this._gisPromise = null;
      throw error;
    });
    return this._gisPromise;
  },

  preload() {
    if (!navigator.onLine || !DB.getGDriveClientId()) return;
    void this._loadGIS().catch(error => {
      console.info('[GDrive] GIS preload deferred:', error.message);
    });
  },

  _progress(options, message, percent = 0) {
    try { options?.onProgress?.({ message, percent: percent >= 100 ? 100 : null }); } catch {}
  },

  _transferController: null,
  cancelTransfer() { this._transferController?.abort(); },
  async _fetch(url, options = {}, timeoutMs = this.REQUEST_TIMEOUT_MS) {
    const controller = new AbortController();
    if (options.signal?.aborted) throw new Error('OPERATION_CANCELLED');
    const cancel = () => controller.abort();
    options.signal?.addEventListener('abort', cancel, { once:true });
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const cleanup = () => { clearTimeout(timeout); options.signal?.removeEventListener('abort', cancel); };
    try {
      const response = await driveReadFetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({})); cleanup();
        if (response.status === 401) this._clearTokenOnly();
        throw cloudError(response.status, detail);
      }
      if (!response.body || response.status === 204) {
        cleanup();
        return response;
      }
      // Keep the deadline alive until the body is consumed. Fetch can resolve
      // headers while Drive stalls indefinitely during response.json().
      return new Proxy(response, {
        get(target, property) {
          if (['json', 'text', 'arrayBuffer', 'blob', 'formData'].includes(property)) {
            return async (...args) => {
              try { return await target[property](...args); }
              catch (error) {
                if (options.signal?.aborted) throw new Error('OPERATION_CANCELLED');
                if (error?.name === 'AbortError') throw new Error('DRIVE_TIMEOUT');
                throw error;
              } finally { cleanup(); }
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        }
      });
    } catch (error) {
      cleanup();
      if (error?.code === 'DRIVE_HTTP') throw error;
      if (options.signal?.aborted) throw new Error('OPERATION_CANCELLED');
                if (error?.name === 'AbortError') throw new Error('DRIVE_TIMEOUT');
      throw new Error('無法連上 Google Drive，可能是網路、代理或服務限制；本機資料仍保留。');
    }
  },

  _sessionClientId() { return AppStorage.getItem(this.SESSION_KEYS.clientId) || ''; },
  _sessionScope() { return AppStorage.getItem(this.SESSION_KEYS.scope) || ''; },
  _expiry() { return parseInt(sessionValue(this.SESSION_KEYS.expiry) || '0', 10) || 0; },
  _isTokenExpired() { return !this._token || Date.now() > this._expiry() - this.EXPIRY_MARGIN_MS; },
  _hasSameClientAndScope(clientId) {
    return this._sessionClientId() === clientId && this._sessionScope() === this.SCOPE;
  },

  _saveSession(token, email, expiresIn, clientId) {
    const exp = Date.now() + (Number(expiresIn) || 3500) * 1000;
    this._token = token;
    this._email = email === undefined ? this.getUserEmail() : email;
    // Access tokens are intentionally session-only and never written to localStorage/IndexedDB.
    setSessionValue(this.SESSION_KEYS.token, token);
    setSessionValue(this.SESSION_KEYS.expiry, String(exp));
    AppStorage.setItem(this.SESSION_KEYS.email, this._email || '');
    AppStorage.setItem(this.SESSION_KEYS.clientId, clientId || DB.getGDriveClientId());
    AppStorage.setItem(this.SESSION_KEYS.scope, this.SCOPE);
    AppStorage.setItem(this.SESSION_KEYS.lastLogin, new Date().toISOString());
  },

  _clearTokenOnly() {
    this._token = null;
    setSessionValue(this.SESSION_KEYS.token, null);
    setSessionValue(this.SESSION_KEYS.expiry, null);
  },

  _clearSession() {
    this._token = null;
    this._email = null;
    setSessionValue(this.SESSION_KEYS.token, null);
    setSessionValue(this.SESSION_KEYS.expiry, null);
    [this.SESSION_KEYS.email, this.SESSION_KEYS.clientId, this.SESSION_KEYS.scope, this.SESSION_KEYS.lastLogin]
      .forEach(k => AppStorage.removeItem(k));
  },

  tryRestoreFromStorage() {
    const clientId = DB.getGDriveClientId();
    const token = sessionValue(this.SESSION_KEYS.token);
    const email = AppStorage.getItem(this.SESSION_KEYS.email) || '';
    const exp = this._expiry();
    if (email) this._email = email;
    if (!token || !clientId || !this._hasSameClientAndScope(clientId)) return false;
    if (Date.now() > exp - this.EXPIRY_MARGIN_MS) return false;
    this._token = token;
    this._email = email;
    return true;
  },

  _createClient(clientId, callback, errorCallback) {
    this._clientKey = clientId + '|' + this.SCOPE;
    this._client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: this.SCOPE,
      include_granted_scopes: true,
      callback,
      error_callback: errorCallback
    });
    return this._client;
  },

  async _refreshUserEmail(accessToken) {
    const epoch = this._authEpoch;
    try {
      const response = await this._fetch('https://www.googleapis.com/oauth2/v1/userinfo', {
        headers: { Authorization: 'Bearer ' + accessToken }
      }, 12000);
      if (!response.ok) return;
      const info = await response.json();
      if (this._authEpoch !== epoch || this._token !== accessToken || !info.email) return;
      this._email = info.email;
      AppStorage.setItem(this.SESSION_KEYS.email, info.email);
      this.scheduleStudyStreakSync(500);
    } catch (error) {
      console.info('[GDrive] Account email refresh deferred:', error.message);
    }
  },

  _requestToken(options = {}) {
    if (this._tokenRequest) return this._tokenRequest;
    const request = this._requestTokenOnce(options);
    this._tokenRequest = request;
    request.finally(() => { if (this._tokenRequest === request) this._tokenRequest = null; }).catch(() => {});
    return request;
  },
  async _requestTokenOnce({ promptMode, accountHint = '' } = {}) {
    const clientId = DB.getGDriveClientId();
    if (!clientId) throw new Error('NO_CLIENT_ID');
    const epoch = this._authEpoch;
    if (!window.google?.accounts?.oauth2) {
      this.preload();
      throw new Error('Google 登入元件準備中，請稍候再按一次。');
    }
    if (epoch !== this._authEpoch || clientId !== DB.getGDriveClientId()) throw new Error('AUTH_CONTEXT_CHANGED');
    const hint = accountHint || this.getUserEmail();
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => fail(new Error('AUTH_TIMEOUT')), 30000);
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err || 'AUTH_FAILED')));
      };
      const handleToken = (resp) => {
        if (settled) return;
        if (epoch !== this._authEpoch || clientId !== DB.getGDriveClientId()) { fail(new Error('AUTH_CONTEXT_CHANGED')); return; }
        if (resp.error) { fail(new Error(resp.error)); return; }
        if (!resp.access_token || (google.accounts.oauth2.hasGrantedAllScopes &&
            !google.accounts.oauth2.hasGrantedAllScopes(resp, ...this.SCOPE.split(' ')))) {
          fail(new Error('請允許 Google Drive 檔案及帳戶識別權限，再重新連線。')); return;
        }
        settled = true;
        clearTimeout(timer);
        this._authEpoch++;
        const choosingAccount = /select_account/.test(promptMode || '');
        this._saveSession(resp.access_token, choosingAccount ? '' : this.getUserEmail(), resp.expires_in, clientId);
        resolve();
        // User info is useful for display, but it must not delay login or Drive operations.
        void this._refreshUserEmail(resp.access_token);
      };
      const req = {};
      // An empty prompt is meaningful to Google: it reuses a previously approved
      // account without showing the account chooser. Do not test truthiness here,
      // otherwise GIS falls back to its default `select_account` prompt.
      if (promptMode !== undefined) req.prompt = promptMode;
      if (hint) req.login_hint = hint;
      try {
        const client = this._createClient(
          clientId,
          handleToken,
          e => fail(new Error(e?.type || e?.message || 'AUTH_FAILED'))
        );
        client.requestAccessToken(req);
      } catch (error) {
        fail(error);
      }
    });
  },

  async silentRefresh() {
    if (this.tryRestoreFromStorage()) return;
    throw new Error('TOKEN_EXPIRED');
  },

  async signIn() {
    await this._requestToken({ promptMode: 'select_account' });
  },

  async reconnect() {
    await this._requestToken({ promptMode: '', accountHint: this.getUserEmail() });
  },

  async ensureToken(options = {}) {
    const interactive = !!options.interactive;
    if (this.isSignedIn()) return;
    if (this.tryRestoreFromStorage()) return;
    if (interactive) {
      // Keep the token request inside the original tap. A silent attempt followed by
      // a second request loses Safari's user activation and can block the popup.
      await this._requestToken({
        promptMode: this.getUserEmail() ? '' : 'consent select_account',
        accountHint: this.getUserEmail()
      });
      return;
    }
    try { await this.silentRefresh(); }
    catch (error) {
      if (error?.message === 'AUTH_CONTEXT_CHANGED') throw error;
      this._clearTokenOnly();
      throw new Error('TOKEN_EXPIRED');
    }
  },

  async tryRestoreToken() {
    const restored = this.tryRestoreFromStorage();
    if (!restored) this._clearTokenOnly();
    return restored;
  },

  async disconnect() {
    await this.ensureToken({ interactive:true });
    const epoch = this._authEpoch, token = this._token;
    await new Promise((resolve,reject) => {
      const timer = setTimeout(() => reject(new Error('解除授權逾時，請至 Google 帳戶確認授權狀態。')),15000);
      google.accounts.oauth2.revoke(token, response => {
        clearTimeout(timer);
        if (response?.successful) resolve(); else reject(new Error('Google 尚未確認解除授權，請稍後重試。'));
      });
    });
    if (epoch === this._authEpoch) this.signOut();
  },
  signOut() {
    this._authEpoch++;
    this.cancelTransfer();
    this._client = null;
    this._clientKey = '';
    this._silentRestorePromise = null;
    clearTimeout(this._streakSyncTimer);
    this._streakSyncTimer = null;
    this._learningFileCache.clear();
    this._clearSession();
  },

  _getDeviceId() {
    return getOrCreateJapaneseDeviceId();
  },

  _buildCollections() {
    return {
      words: DB.getWords(),
      history: DB.getHistory(),
      sentences: DB.getSentenceLog(),
      imported: DB.getImportedSentences(),
      boosted: DB.getBoostedWords(),
      readingQuizHistory: DB.getReadingQuizHistory(),
      essayHistory: DB.getEssayHistory(),
      aiAskHistory: DB.getAiAskHistory(),
      studyDays: StudyStreak.getDays(),
      handwritingHistory: KanaProgress.getHistory(),
      kanaReadingHistory: KanaReadingProgress.getHistory(),
      wordReadingHistory: WordReadingProgress.getHistory(),
      kanaProgress: KanaProgress.getProgress(),
      preferences: [{
        jlptLevel: DB.getJlptLevel(),
        ttsDelay: DB.getTtsDelay(),
        geminiModel: DB.getModel(),
        practice: DB.getPracticePreferenceBundle(), deletedRecords: this.getDeletedRecords()
      }]
    };
  },

  async _prepareBackup(options = {}) {
    const getters = {
      words: () => DB.getWords(), history: () => DB.getHistory(), sentences: () => DB.getSentenceLog(),
      imported: () => DB.getImportedSentences(), boosted: () => DB.getBoostedWords(),
      readingQuizHistory: () => DB.getReadingQuizHistory(), essayHistory: () => DB.getEssayHistory(), aiAskHistory: () => DB.getAiAskHistory(),
      studyDays: () => StudyStreak.getDays(), handwritingHistory: () => KanaProgress.getHistory(),
      kanaReadingHistory: () => KanaReadingProgress.getHistory(), wordReadingHistory: () => WordReadingProgress.getHistory(),
      kanaProgress: () => KanaProgress.getProgress(), preferences: () => [{ jlptLevel: DB.getJlptLevel(), ttsDelay: DB.getTtsDelay(), geminiModel: DB.getModel(), practice: DB.getPracticePreferenceBundle(), deletedRecords: this.getDeletedRecords() }]
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      await AppStorage.flush();
      const versions = () => JSON.stringify([...AppStorage.collectionVersions || []]);
      const before = versions();
      const collections = {};
      let step=0, records=0;
      const stages=Object.entries(getters);
      for (const [key, getter] of stages) {
        this._progress(options, `整理備份 ${++step}/${stages.length} · 已讀取 ${records} 筆`, 30+Math.floor(step*20/stages.length));
        await new Promise(resolve => setTimeout(resolve, 0));
        if (options.signal?.aborted) throw new Error('OPERATION_CANCELLED');
        collections[key] = getter();
        records += collections[key]?.length || 0;
      }
      if (before !== versions() || AppStorage.atomicLock) continue;
      return BackgroundJobs.run('prepare-backup', { collections,
        metadata: { appVersion: APP_DISPLAY_VERSION, deviceId: this._getDeviceId(), revision: Date.now() }
      }, { signal: options.signal, onStage: message => this._progress(options, message) });
    }
    throw new Error('資料正在更新，請稍後重新備份。');
  },

  _buildPayload() {
    return BackupSchema.attach(this._buildCollections(), {
      appVersion: APP_DISPLAY_VERSION,
      deviceId: this._getDeviceId(),
      revision: Date.now()
    });
  },

  _countPayloadItems(data = {}) {
    return BackupSchema.counts(data);
  },

  _comparePayloads(localData, cloudData) {
    return BackupSchema.compare(localData, cloudData);
  },

  _formatCounts(counts = {}) {
    return [
      '單字 ' + (counts.words || 0),
      '例句 ' + (counts.examples || 0),
      '練習 ' + (counts.practice || 0),
      '加強 ' + (counts.boosted || 0),
      '閱讀測驗 ' + (counts.reading || 0),
      '文章 ' + (counts.essay || 0),
      'AI詢問 ' + (counts.aiAsk || 0),
      '練習天數 ' + (counts.studyDays || 0),
      '五十音手寫 ' + (counts.handwriting || 0),
      '五十音讀音 ' + (counts.kanaReading || 0),
      '單詞讀音 ' + (counts.wordReading || 0)
    ].join('・');
  },

  getDeletedRecords() { return readArray(AppStorage, 'syncDeletedRecords'); },
  async clearLearningHistory(collection, manager) {
    const deleted = mergeDeletedRecords(this.getDeletedRecords(), manager.getHistory().map(record => collection + ':' + record.id));
    await AppStorage.atomicUpdate(() => {
      AppStorage.setItem('syncDeletedRecords', JSON.stringify(deleted));
      manager.saveHistory([]); StudyStreak.markPending();
    });
    this.scheduleStudyStreakSync();
  },
  _studyStateName() {
    return `japanese_learning_state_${this._getDeviceId().replace(/[^a-zA-Z0-9_-]/g, '')}.json`;
  },

  async _listStudyStreakFiles() {
    const folderId = DB.getGDriveFolderId();
    let q = `(name='${this.STUDY_STREAK_FILE}' or name contains 'japanese_learning_state_') and mimeType='application/json' and trashed=false`;
    if (folderId) q += ` and '${escapeDriveQuery(folderId)}' in parents`;
    const files = [];
    let pageToken = '';
    do {
      const params = new URLSearchParams({ q, fields: 'nextPageToken,files(id,name,createdTime,modifiedTime)', orderBy: 'modifiedTime desc', pageSize: '100' });
      if (pageToken) params.set('pageToken', pageToken);
      const response = await this._fetch('https://www.googleapis.com/drive/v3/files?' + params, {
        headers: { Authorization: 'Bearer ' + this._token }
      });
      if (!response.ok) {
        if (response.status === 401) this._clearTokenOnly();
        throw new Error('STREAK_LIST_FAILED: ' + response.status);
      }
      const data = await response.json();
      files.push(...(data.files || []));
      pageToken = data.nextPageToken || '';
    } while (pageToken);
    return files;
  },

  async _downloadStudyStreakFile(fileId, ready = async () => {}, metadata = {}) {
    fileId = String(fileId || '');
    const modifiedTime = String(metadata?.modifiedTime || '');
    const cached = this._learningFileCache.get(fileId);
    if (cached && modifiedTime && cached.modifiedTime === modifiedTime) return cached.data;
    const response = await this._fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
      headers: { Authorization: 'Bearer ' + this._token }
    });
    if (!response.ok) {
      if (response.status === 401) this._clearTokenOnly();
      throw new Error('STREAK_DOWNLOAD_FAILED: ' + response.status);
    }
    const raw = await response.text();
    await ready();
    const data = JSON.parse(raw);
    if (!data || data.dataType !== 'japanese-learning-state' || !Array.isArray(data.studyDays)) throw new Error('STREAK_FILE_INVALID');
    this._learningFileCache.set(fileId, { modifiedTime, data });
    return data;
  },

  _buildStudyStreakPayload(studyDays, handwritingHistory = KanaProgress.getHistory(), kanaReadingHistory = KanaReadingProgress.getHistory(), wordReadingHistory = WordReadingProgress.getHistory()) {
    return {
      dataType: 'japanese-learning-state',
      deletedRecords: this.getDeletedRecords(),
      schemaVersion: 1,
      appVersion: APP_DISPLAY_VERSION,
      deviceId: this._getDeviceId(),
      userEmail: this.getUserEmail(),
      revision: Date.now(),
      updatedAt: new Date().toISOString(),
      studyDays: mergeStudyDays(studyDays),
      handwritingHistory: mergeHandwritingHistory(handwritingHistory),
      kanaProgress: buildKanaProgress(handwritingHistory),
      kanaReadingHistory,
      wordReadingHistory
    };
  },

  async _createStudyStreakFile(payload) {
    const boundary = 'streak_boundary_' + Date.now();
    const folderId = DB.getGDriveFolderId();
    const metadata = {
      name: this._studyStateName(),
      mimeType: 'application/json',
      description: 'Japanese PWA cross-device learning state',
      appProperties: { dataType: 'japanese-learning-state' },
      ...(folderId ? { parents: [folderId] } : {})
    };
    const body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'
      + JSON.stringify(metadata) + '\r\n--' + boundary + '\r\nContent-Type: application/json\r\n\r\n'
      + JSON.stringify(payload) + '\r\n--' + boundary + '--';
    const response = await this._fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + this._token, 'Content-Type': 'multipart/related; boundary=' + boundary },
      body
    }, this.UPLOAD_TIMEOUT_MS);
    if (!response.ok) {
      if (response.status === 401) this._clearTokenOnly();
      throw new Error('STREAK_CREATE_FAILED: ' + response.status);
    }
    return response.json();
  },

  async _updateStudyStreakFile(fileId, payload) {
    const response = await this._fetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + this._token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }, this.UPLOAD_TIMEOUT_MS);
    if (!response.ok) {
      if (response.status === 401) this._clearTokenOnly();
      throw new Error('STREAK_UPDATE_FAILED: ' + response.status);
    }
    return response.json();
  },

  async _readStudyStreakFiles(files, ready = async () => {}) {
    const results = new Array(files.length);
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < files.length) {
        const index = nextIndex++;
        try { results[index] = { status: 'fulfilled', value: await this._downloadStudyStreakFile(files[index].id, ready, files[index]) }; }
        catch (reason) { results[index] = { status: 'rejected', reason }; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, Math.max(1, files.length)) }, worker));
    if (results.some(result => result.status === 'rejected')) {
      throw new Error('部分雲端學習資料暫時無法讀取，已保留原資料，請稍後重試。');
    }
    await ready();
    return mergeLearningStates(...results.map(result => result.value));
  },

  async syncStudyStreak(options = {}) {
    if (this._streakSyncPromise) return this._streakSyncPromise;
    this._streakSyncPromise = (async () => {
      this._progress(options, '確認 Google 授權…', 10);
      await this.ensureToken(options);
      const account = this.getUserEmail();
      const folder = DB.getGDriveFolderId();
      const clientId = DB.getGDriveClientId();
      let ownFile = null;
      const ready = async () => {
        while (isPracticeActive(document, Router) || this._restoreInProgress) await new Promise(resolve => setTimeout(resolve, 500));
        if (!this.hasRememberedSession() || this.getUserEmail() !== account ||
            DB.getGDriveFolderId() !== folder || DB.getGDriveClientId() !== clientId) {
          throw new Error('帳戶或資料夾已變更，已停止本次同步。');
        }
      };
      await AppStorage.flush();
      const snapshots = new Map();
      const historyFor = manager => {
        const key = manager.historyKey;
        const revision = AppStorage.getCollectionVersion(key);
        if (revision == null) return manager.getHistory();
        if (snapshots.get(key)?.revision !== revision) {
          snapshots.set(key,{revision, rows:manager.getHistory()});
        }
        return snapshots.get(key).rows;
      };
      const result = await syncLearningState({
        ready,
        readLocal: () => ({ deletedRecords: this.getDeletedRecords(), studyDays: StudyStreak.getDays(), handwritingHistory: historyFor(KanaProgress), kanaReadingHistory: historyFor(KanaReadingProgress), wordReadingHistory: historyFor(WordReadingProgress) }),
        writeLocal: (state, changed) => {
          if (changed.includes('studyDays')) StudyStreak.replace(state.studyDays, { markPending: true });
          if (changed.includes('deletedRecords')) AppStorage.setItem('syncDeletedRecords', JSON.stringify(state.deletedRecords || []));
          if (changed.includes('handwritingHistory')) KanaProgress.saveHistory(state.handwritingHistory);
          if (changed.includes('kanaReadingHistory')) KanaReadingProgress.saveHistory(state.kanaReadingHistory);
          if (changed.includes('wordReadingHistory')) WordReadingProgress.saveHistory(state.wordReadingHistory);
        },
        readRemote: async () => {
          this._progress(options, '讀取跨裝置學習資料…', 30);
          const files = await this._listStudyStreakFiles();
          ownFile = files.find(file => file.name === this._studyStateName()) || null;
          return this._readStudyStreakFiles(files, ready);
        },
        writeRemote: async (state, delta) => {
          this._progress(options, '保存合併後的學習資料…', 65);
          const ownState = ownFile ? this._learningFileCache.get(ownFile.id)?.data : {};
          const contribution = mergeLearningStates(ownState, delta || state);
          const payload = this._buildStudyStreakPayload(contribution.studyDays, contribution.handwritingHistory, contribution.kanaReadingHistory, contribution.wordReadingHistory);
          payload.deletedRecords = contribution.deletedRecords || [];
          // Each device publishes its own file. Concurrent devices cannot
          // overwrite each other's answers; legacy shared files remain readable.
          if (ownFile) await this._updateStudyStreakFile(ownFile.id, payload);
          else ownFile = await this._createStudyStreakFile(payload);
        },
        flush: () => AppStorage.flush(),
        markPending: () => StudyStreak.markPending(),
        markSynced: at => StudyStreak.markSynced(at)
      });
      refreshStudyStreakUI();
      syncDailyReminderFromStudyDays();
      this._progress(options, result.pending ? '新答案已保留，等待下次同步' : '學習資料同步完成', result.pending ? 90 : 100);
      if (result.pending) this.scheduleStudyStreakSync(1200);
      return { ...result, summary: StudyStreak.getSummary() };
    })();
    try { return await this._streakSyncPromise; }
    catch (error) { StudyStreak.markPending(); throw error; }
    finally { this._streakSyncPromise = null; resumeAppUpdateWhenSafe(); }
  },

  scheduleStudyStreakSync(delay = 1200) {
    clearTimeout(this._streakSyncTimer);
    this._streakSyncTimer = null;
    if (!navigator.onLine || !this.hasRememberedSession() || !DB.getGDriveClientId()) return;
    const runWhenPracticeIsIdle = () => {
      // A Drive sync downloads, merges and serializes handwriting history. On
      // iPhone/iPad this can briefly occupy the main thread just as the user
      // starts the next character. Keep the local save immediate, but defer the
      // cloud work until the handwriting/reading input surface is gone.
      if (isPracticeActive(document, Router) || this._restoreInProgress || this._uploadInProgress || AppStorage.atomicLock) {
        this._streakSyncTimer = setTimeout(runWhenPracticeIsIdle, 2500);
        return;
      }
      this._streakSyncTimer = null;
      void this.syncStudyStreak({ interactive: false }).catch(error => {
        StudyStreak.markPending();
        refreshStudyStreakUI();
        console.warn('[GDrive] Study streak sync deferred.', error.message);
      });
    };
    this._streakSyncTimer = setTimeout(runWhenPracticeIsIdle, delay);
  },

  async upload(options = {}) {
    if (this._uploadInProgress || this._transferController) throw new Error('已有備份傳輸進行中，請稍候。');
    this._uploadInProgress = true;
    const controller = new AbortController();
    this._transferController = controller;
    options = { ...options, signal: options.signal || controller.signal };
    try {
    this._progress(options, '確認 Google 授權…', 10);
    await this.ensureToken(options);
    const authEpoch = this._authEpoch;
    if (options.signal.aborted) throw new Error('OPERATION_CANCELLED');
    this._progress(options, '整理本機備份資料…', 30);
    await new Promise(resolve => requestAnimationFrame(() => resolve()));
    await AppStorage.flush();
    const prepared = await this._prepareBackup(options);
    const data = prepared.data;
    const folderId = DB.getGDriveFolderId();
    const ts       = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = 'japanese_backup_' + ts + '.json';
    const boundary = 'japanese_boundary_' + Date.now();
    const dataCounts = this._countPayloadItems(data);
    const summary  = {
      words:     dataCounts.words,
      sentences: dataCounts.examples,
      stats:     dataCounts.practice,
      boosted:   dataCounts.boosted,
      reading:   dataCounts.reading,
      essay:     dataCounts.essay,
      aiAsk:     dataCounts.aiAsk,
      studyDays: dataCounts.studyDays,
      handwriting: dataCounts.handwriting,
      total:     dataCounts.total,
      version:   APP_DISPLAY_VERSION
    };
    const metadata = { name: fileName, mimeType: 'application/json', description: JSON.stringify(summary), ...(folderId ? { parents: [folderId] } : {}) };
    const body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'
      + JSON.stringify(metadata) + '\r\n--' + boundary + '\r\nContent-Type: application/json\r\n\r\n'
      + prepared.serialized + '\r\n--' + boundary + '--';
    if (authEpoch !== this._authEpoch || folderId !== DB.getGDriveFolderId()) throw new Error('AUTH_CONTEXT_CHANGED');
    this._progress(options, `上傳 ${dataCounts.total} 筆至 Google Drive…`, 55);
    const r = await this._fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,size,createdTime', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + this._token, 'Content-Type': 'multipart/related; boundary=' + boundary },
      body, signal: options.signal
    }, this.UPLOAD_TIMEOUT_MS);
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      if (r.status === 401) { this._clearTokenOnly(); throw new Error('TOKEN_EXPIRED'); }
      throw new Error('UPLOAD_FAILED: ' + (err.error?.message || r.status));
    }
    const receipt = await r.json();
    verifyDriveReceipt(receipt, prepared.serialized);
    if (authEpoch !== this._authEpoch || folderId !== DB.getGDriveFolderId()) throw new Error('AUTH_CONTEXT_CHANGED');
    if (options.signal.aborted) throw new Error('OPERATION_CANCELLED');
    AppStorage.setItem('gdriveBackupReceipt', JSON.stringify({ id: receipt.id, size: receipt.size, at: new Date().toISOString(), folderId }));
    const now = new Date().toLocaleString('zh-TW');
    DB.setGDriveLastSync(now);
    AppStorage.setItem('gdriveLastBackupAt', now);
    await AppStorage.flush();
    this._progress(options, '備份上傳完成', 100);
    // The full backup already contains study days. Keep the separate live-state
    // union in the background so it never blocks the user's upload button.
    this.scheduleStudyStreakSync(250);
    return now;
    } finally { this._uploadInProgress = false; if (this._transferController === controller) this._transferController = null; resumeAppUpdateWhenSafe(); }
  },

  async listBackups(options = {}) {
    this._progress(options, '確認 Google 授權…', 10);
    await this.ensureToken(options);
    const authEpoch = this._authEpoch;
    this._progress(options, '讀取雲端備份清單…', 45);
    const folderId = DB.getGDriveFolderId();
    let q = "name contains 'japanese_backup_' and mimeType='application/json' and trashed=false";
    if (folderId) q += " and '" + escapeDriveQuery(folderId) + "' in parents";
    const params = new URLSearchParams({ q, fields: 'files(id,name,createdTime,description)', orderBy: 'createdTime desc', pageSize: '10' });
    const r = await this._fetch('https://www.googleapis.com/drive/v3/files?' + params, {
      headers: { Authorization: 'Bearer ' + this._token }
    });
    if (!r.ok) {
      if (r.status === 401) { this._clearTokenOnly(); throw new Error('TOKEN_EXPIRED'); }
      throw new Error('LIST_FAILED: ' + r.status);
    }
    const data = await r.json();
    this._progress(options, '備份清單讀取完成', 100);
    if (authEpoch !== this._authEpoch || folderId !== DB.getGDriveFolderId()) throw new Error('AUTH_CONTEXT_CHANGED');
    return data.files || [];
  },

  async downloadFile(fileId, options = {}) {
    if (this._transferController) throw new Error('已有傳輸進行中，請稍候。');
    const controller = new AbortController(); this._transferController = controller;
    options = { ...options, signal: options.signal || controller.signal };
    try {
    this._progress(options, '確認 Google 授權…', 10);
    await this.ensureToken(options);
    const authEpoch = this._authEpoch;
    const folderId = DB.getGDriveFolderId();
    this._progress(options, '下載備份資料…', 50);
    const r = await this._fetch('https://www.googleapis.com/drive/v3/files/' + fileId + '?alt=media', {
      headers: { Authorization: 'Bearer ' + this._token }, signal: options.signal
    });
    if (!r.ok) {
      if (r.status === 401) { this._clearTokenOnly(); throw new Error('TOKEN_EXPIRED'); }
      throw new Error('DOWNLOAD_FAILED: ' + r.status);
    }
    if (Number(r.headers?.get?.('content-length') || 0) > BackupSchema.maxBytes) { controller.abort(); throw new Error('BACKUP_TOO_LARGE'); }
    const raw = await r.text();
    while (isPracticeActive(document, Router)) {
      if (options.signal.aborted) throw new Error('OPERATION_CANCELLED');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    const data = await BackgroundJobs.run('parse-backup', { raw }, { signal: options.signal });
    if (authEpoch !== this._authEpoch || folderId !== DB.getGDriveFolderId()) throw new Error('AUTH_CONTEXT_CHANGED');
    // Do not add context fields to the checksum-covered backup itself.
    this._downloadContexts ||= new WeakMap();
    this._downloadContexts.set(data, { authEpoch, folderId });
    this._progress(options, '備份下載完成', 100);
    return data;
    } finally { if (this._transferController === controller) this._transferController = null; }
  },

  async autoRestoreIfCloudHasMore(options = {}) {
    const files = await this.listBackups(options);
    const authEpoch = this._authEpoch;
    const folderId = DB.getGDriveFolderId();
    const localPayload = (await this._prepareBackup(options)).data;
    if (!files.length) {
      return { status: 'no_backup', localCounts: this._countPayloadItems(localPayload), cloudCounts: null, file: null };
    }
    const latestFile = files[0];
    const cloudData = await this.downloadFile(latestFile.id, options);
    const comparison = await BackgroundJobs.run('compare-backups', { local: localPayload, cloud: cloudData });
    if (authEpoch !== this._authEpoch || folderId !== DB.getGDriveFolderId()) throw new Error('AUTH_CONTEXT_CHANGED');

    if (comparison.same) {
      return { status: 'same', ...comparison, file: latestFile };
    }
    if (comparison.conflict) {
      return { status: 'conflict', ...comparison, file: latestFile };
    }
    if (!comparison.cloudIsStrictSuperset) {
      return { status: 'skipped', ...comparison, file: latestFile };
    }
    if (AppStorage.getStatus().mode !== 'indexeddb') {
      return { status: 'safety_blocked', ...comparison, file: latestFile };
    }

    if (isPracticeActive(document, Router) || this._streakSyncPromise) return { status: 'skipped', ...comparison, file: latestFile };
    const latestLocal = this._buildCollections();
    const expectedCollections = JSON.stringify(latestLocal);
    const latestComparison = await BackgroundJobs.run('compare-backups', { local: latestLocal, cloud: cloudData });
    if (JSON.stringify(this._buildCollections()) !== expectedCollections) return { status: 'conflict', ...latestComparison, file: latestFile };
    if (!latestComparison.cloudIsStrictSuperset) return { status: 'conflict', ...latestComparison, file: latestFile };
    const syncedAt = await this.applyDownload(cloudData, 'overwrite', { expectedCollections });
    return { status: 'restored', syncedAt, ...comparison, file: latestFile };
  },

  async applyDownload(data, mode, options = {}) {
    if (this._restoreInProgress) throw new Error('已有還原作業進行中，請稍候。');
    if (this._streakSyncPromise) throw new Error('學習資料正在同步，請完成後再還原。');
    const authEpoch = this._authEpoch;
    const folderId = DB.getGDriveFolderId();
    const downloadContext = this._downloadContexts?.get(data);
    if (downloadContext && (downloadContext.authEpoch !== authEpoch || downloadContext.folderId !== folderId)) throw new Error('AUTH_CONTEXT_CHANGED');
    this._restoreInProgress = true;
    try {
    const validation = await BackgroundJobs.run('validate-backup', data);
    if (!validation.valid) throw new Error('BACKUP_INVALID_' + validation.reason);
    const normalized = validation.collections;
    const present = new Set(validation.presentCollections);
    await AppStorage.flush();
    if (!options.skipSnapshot) {
      const snapshot = await AppStorage.createRecoverySnapshot((await this._prepareBackup()).data, 'before-manual-cloud-restore');
      if (!snapshot && mode === 'overwrite') throw new Error('無法建立復原點，已停止覆蓋。請先匯出救援備份。');
    }
    if (isPracticeActive(document, Router)) throw new Error('請完成練習後再還原備份。');
    if (authEpoch !== this._authEpoch || folderId !== DB.getGDriveFolderId()) throw new Error('AUTH_CONTEXT_CHANGED');
    if (options.expectedCollections && JSON.stringify(this._buildCollections()) !== options.expectedCollections) {
      throw new Error('等待還原期間本機資料已變更，已停止覆蓋，請重新比較。');
    }
    data = normalized;
    const applyAtomically = typeof AppStorage.atomicUpdate === 'function'
      ? mutator => AppStorage.atomicUpdate(mutator)
      : async mutator => { mutator(); await AppStorage.flush(); };
    await applyAtomically(() => {
    if (authEpoch !== this._authEpoch || folderId !== DB.getGDriveFolderId()) throw new Error('AUTH_CONTEXT_CHANGED');
    if (options.expectedCollections && JSON.stringify(this._buildCollections()) !== options.expectedCollections) throw new Error('等待還原期間本機資料已變更，已停止覆蓋，請重新比較。');
    if (mode === 'overwrite') {
      if (present.has('words'))        AppStorage.setItem('vocabWords',        JSON.stringify(data.words.map(normalizeJapaneseWord)));
      if (present.has('history'))      AppStorage.setItem('practiceHistory',   JSON.stringify(data.history));
      if (present.has('sentences'))    AppStorage.setItem('sentenceLog',       JSON.stringify(data.sentences));
      if (present.has('imported'))     AppStorage.setItem('importedSentences', JSON.stringify(data.imported));
      if (present.has('boosted'))      AppStorage.setItem('boostedWords',      JSON.stringify(data.boosted));
      if (present.has('readingQuizHistory')) AppStorage.setItem('readingQuizHistory', JSON.stringify(data.readingQuizHistory));
      if (present.has('essayHistory')) AppStorage.setItem('essayHistory',      JSON.stringify(data.essayHistory));
      if (present.has('aiAskHistory')) AppStorage.setItem('aiAskHistory',      JSON.stringify(data.aiAskHistory));
      if (present.has('handwritingHistory')) KanaProgress.saveHistory(data.handwritingHistory);
      if (present.has('kanaReadingHistory')) KanaReadingProgress.saveHistory(data.kanaReadingHistory);
      if (present.has('wordReadingHistory')) WordReadingProgress.saveHistory(data.wordReadingHistory);
      if (data.preferences?.[0]) {
        DB.saveJlptLevel(data.preferences[0].jlptLevel || 'N5');
        if (data.preferences[0].ttsDelay !== undefined) DB.saveTtsDelay(Number(data.preferences[0].ttsDelay));
        if (data.preferences[0].geminiModel) DB.saveModel(data.preferences[0].geminiModel);
        if (data.preferences[0].practice) DB.applyPracticePreferenceBundle(data.preferences[0].practice);
      }
      if (present.has('studyDays')) StudyStreak.replace(data.studyDays, { markPending: true });
    } else {
      const lw = DB.getWords(); const cw = data.words || [];
      const wordKey = w => [w.english || w.wordEn || '', w.reading || w.phonetic || '', w.partOfSpeech || ''].map(v => String(v).trim()).join('\u0000');
      const merged = [...lw];
      const wordIds = new Map();
      cw.forEach(w => {
        const found = merged.find(item => wordKey(item) === wordKey(w));
        if (found) { if (w.id) wordIds.set(String(w.id), found.id); return; }
        const added = merged.some(item => String(item.id) === String(w.id))
          ? { ...w, id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}` } : w;
        merged.push(added);
        if (w.id) wordIds.set(String(w.id), added.id);
      });
      AppStorage.setItem('vocabWords', JSON.stringify(merged.map(normalizeJapaneseWord)));
      AppStorage.setItem('practiceHistory', JSON.stringify(mergePracticeHistory(DB.getHistory(), data.history || [])));
      const ls = DB.getSentenceLog(); const cs = data.sentences || [];
      const sentenceIdentity = sentence => sentence?.id || [sentence?.date, sentence?.wordEn, sentence?.en, sentence?.reading, sentence?.zh, sentence?.source].join('|');
      const ss = new Set(ls.map(sentenceIdentity));
      AppStorage.setItem('sentenceLog', JSON.stringify([...ls, ...cs.filter(sentence => { const key = sentenceIdentity(sentence); if (ss.has(key)) return false; ss.add(key); return true; })]));
      const li = DB.getImportedSentences(); const ci = data.imported || [];
      const importedIdentity = sentence => sentence?.id
        ? `id:${sentence.id}`
        : `legacy:${[sentence?.date, sentence?.wordEn, sentence?.en, sentence?.reading, sentence?.zh].join('\u0000')}`;
      const iss = new Set(li.map(importedIdentity));
      AppStorage.setItem('importedSentences', JSON.stringify([...li, ...ci.filter(sentence => {
        const id = importedIdentity(sentence);
        if (iss.has(id)) return false;
        iss.add(id);
        return true;
      })]));
      const lb = new Set(DB.getBoostedWords());
      (data.boosted || []).forEach(id => lb.add(wordIds.get(String(id)) ?? id));
      AppStorage.setItem('boostedWords', JSON.stringify([...lb]));
      if (Array.isArray(data.readingQuizHistory)) {
        const lr = DB.getReadingQuizHistory(); const rm = {};
        [...lr, ...data.readingQuizHistory].forEach(h => {
          if (!rm[h.date]) { rm[h.date] = { ...h, sessions: [...(h.sessions||[])] }; }
          else { const ex = new Set((rm[h.date].sessions||[]).map(s => String(s.ts || s.id || ''))); (h.sessions||[]).forEach(s => { const key = String(s.ts || s.id || ''); if (!ex.has(key)) { rm[h.date].sessions.push(s); ex.add(key); } }); }
        });
        AppStorage.setItem('readingQuizHistory', JSON.stringify(Object.values(rm)));
      }
      if (Array.isArray(data.essayHistory)) {
        const le = DB.getEssayHistory(); const em = {};
        [...le, ...data.essayHistory].forEach(h => {
          if (!em[h.date]) { em[h.date] = { ...h, sessions: [...(h.sessions||[])] }; }
          else { const ex = new Set((em[h.date].sessions||[]).map(s => s.ts)); (h.sessions||[]).forEach(s => { if (!ex.has(s.ts)) { em[h.date].sessions.push(s); ex.add(s.ts); } }); }
        });
        AppStorage.setItem('essayHistory', JSON.stringify(Object.values(em)));
      }
      if (Array.isArray(data.aiAskHistory)) {
        const la = DB.getAiAskHistory(); const as = new Set(la.map(e => e.id));
        AppStorage.setItem('aiAskHistory', JSON.stringify([...la, ...data.aiAskHistory.filter(e => !as.has(e.id))]));
      }
      if (Array.isArray(data.handwritingHistory)) KanaProgress.mergeRemote(data.handwritingHistory);
      if (Array.isArray(data.kanaReadingHistory)) KanaReadingProgress.mergeRemote(data.kanaReadingHistory);
      if (Array.isArray(data.wordReadingHistory)) WordReadingProgress.mergeRemote(data.wordReadingHistory);
      if (data.preferences?.[0] && !AppStorage.getItem('japaneseJlptLevel')) DB.saveJlptLevel(data.preferences[0].jlptLevel || 'N5');
      if (data.preferences?.[0]?.practice) {
        const remotePractice = data.preferences[0].practice;
        if (!AppStorage.getItem('lastPracticeMode') && remotePractice.lastPracticeMode) DB.saveLastPracticeMode(remotePractice.lastPracticeMode);
        if (!AppStorage.getItem('wordPracticePreferencesV1') && remotePractice.wordPractice) DB.saveWordPracticePreferences(remotePractice.wordPractice);
        if (!AppStorage.getItem('kanaPracticePreferencesV1') && remotePractice.kanaPractice) DB.saveKanaPracticePreferences(remotePractice.kanaPractice);
        if (!AppStorage.getItem('kanaReadingPreferencesV1') && remotePractice.kanaReading) DB.saveKanaReadingPreferences(remotePractice.kanaReading);
        if (!AppStorage.getItem('yoonPreferencesV1') && remotePractice.yoon) DB.saveYoonPreferences(remotePractice.yoon);
        if (!AppStorage.getItem('wordReadingPreferencesV1') && remotePractice.wordReading) DB.saveWordReadingPreferences(remotePractice.wordReading);
        if (!AppStorage.getItem('dailyLearningPreferencesV1') && remotePractice.dailyLearning) DB.saveDailyLearningPreferences(remotePractice.dailyLearning);
      }
      StudyStreak.merge(data.studyDays || [], { markPending: true });
    }
    const deleted = mergeDeletedRecords(this.getDeletedRecords(), data.preferences?.[0]?.deletedRecords);
    if (deleted.length) {
      AppStorage.setItem('syncDeletedRecords', JSON.stringify(deleted));
      const set = new Set(deleted);
      for (const [collection, manager] of [['handwritingHistory',KanaProgress],['kanaReadingHistory',KanaReadingProgress],['wordReadingHistory',WordReadingProgress]]) {
        manager.saveHistory(manager.getHistory().filter(record => !set.has(collection+':'+record.id)));
      }
    }
    });
    const now = new Date().toLocaleString('zh-TW');
    DB.setGDriveLastSync(now);
    await AppStorage.flush();
    refreshStudyStreakUI();
    this.scheduleStudyStreakSync(300);
    return now;
    } finally { this._restoreInProgress = false; resumeAppUpdateWhenSafe(); }
  }
};

// ===== UTILITIES =====
const Toast = createToastController({
  show(message) {
    let node = document.getElementById('toast');
    if (!node) { node = document.createElement('div'); node.id = 'toast'; node.setAttribute('role', 'status'); node.setAttribute('aria-live', 'polite'); document.body.appendChild(node); }
    node.textContent = message; node.classList.add('show');
  },
  hide() { document.getElementById('toast')?.classList.remove('show'); }
});
async function showToast(msg, duration = 2200) {
  return Toast.publish(msg, duration, async message => {
    if (/已儲存|已還原|已保存/.test(message)) {
      try { await AppStorage.flush(); }
      catch { return '資料尚未儲存成功，請重試或先匯出救援備份。'; }
    }
    return message;
  });
}

async function loadZipLibrary() {
  await import('./jszip.min.js?v=3_10_1');
  return window.JSZip;
}

function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function nl2br(value) { return escapeHTML(value).replace(/\n/g, '<br>'); }
function escapeAttr(value) { return escapeHTML(value).replace(/`/g, '&#96;'); }
const ModalFocus = createModalFocusManager();
const Modal = {
  show(html, onClose = null) {
    this.onClose?.();
    this.onClose = onClose;
    const o = document.getElementById('modal-overlay');
    const content = document.getElementById('modal-content');
    content.innerHTML = html;
    o.classList.remove('hidden');
    o.setAttribute('aria-hidden', 'false');
    ModalFocus.open(o, content, () => { if (!GDrive._restoreInProgress) { GDrive.cancelTransfer(); this.hide(); } });
    o.onclick = (e) => { if (e.target === o && !GDrive._restoreInProgress) { GDrive.cancelTransfer(); this.hide(); } };
  },
  hide() {
    const overlay = document.getElementById('modal-overlay');
    overlay.classList.add('hidden');
    overlay.setAttribute('aria-hidden', 'true');
    this.onClose?.();
    this.onClose = null;
    ModalFocus.close();
    queueMicrotask(resumeAppUpdateWhenSafe);
  }
};
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}/${String(d.getMonth()+1).padStart(2,'0')}/${String(d.getDate()).padStart(2,'0')}`;
}
function selectWords(count, mode, boostedIds, all = DB.getWords()) {
  return sampleWords(all,count,mode,boostedIds);
}
function escapeRegex(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function highlightEn(text, word) {
  const safeText = escapeHTML(text);
  if (!word || !safeText) return safeText;
  const safeWord = escapeHTML(word);
  return safeText.replace(new RegExp(`(${escapeRegex(safeWord)})`, 'gi'), '<span class="hl-en">$1</span>');
}
function highlightZh(text, wordZh) {
  const safeText = escapeHTML(text);
  if (!wordZh || !safeText) return safeText;
  const tokens = String(wordZh).split(/[、，,；;／/\s]+/)
    .map(t => t.replace(/[（(）)【】「」『』""''<>]/g,'').trim())
    .filter(t => t.length >= 2)
    .map(t => escapeHTML(t));
  if (!tokens.length) return safeText;
  tokens.sort((a,b) => b.length - a.length);
  const pattern = tokens.map(t => escapeRegex(t)).join('|');
  return safeText.replace(new RegExp(`(${pattern})`, 'g'), '<span class="hl-zh">$1</span>');
}
function highlightJapaneseTarget(text, target) {
  return splitTargetMatches(text, target).map(segment => segment.match
    ? `<mark class="hl-ja-target">${escapeHTML(segment.value)}</mark>`
    : escapeHTML(segment.value)
  ).join('');
}
const TTS = {
  _synth: window.speechSynthesis || null,
  _enabled: AppStorage.getItem('ttsEnabled') !== 'false',
  _active: null,
  _pending: null,
  _timer: null,
  get enabled() { return this._enabled; },
  set enabled(v) { this._enabled = v; AppStorage.setItem('ttsEnabled', v); },

  cancelPending() { this._pending = null; },
  stop() {
    const busy = this._active || this._synth?.speaking || this._synth?.pending;
    this._active = null;
    this._pending = null;
    clearTimeout(this._timer); this._timer = null;
    // Invalidate callbacks before cancel: some engines emit error synchronously.
    if (busy) { try { this._synth?.cancel(); } catch {} }
  },

  speak(text, rate = 0.85, options = {}) {
    if (!this._synth || (!this._enabled && !options.force)) return false;
    text = String(text || '').trim();
    if (!text) return false;
    if (options.queueLatest && this._active) {
      // Finish the current sound. Keep at most the latest requested question.
      this._pending = this._active.text === text ? null : { text, rate, options };
      return true;
    }
    this.stop();
    let utter;
    try {
      utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'ja-JP'; utter.rate = rate; utter.pitch = 1; utter.volume = 1;
      const voices = this._synth.getVoices().filter(v => /^ja(?:[-_]|$)/i.test(v.lang));
      const preferred = voices.find(v => v.localService) || voices[0];
      if (preferred) utter.voice = preferred;
      // Retain the utterance until end/error; no polling or repeated cancel/resume.
      this._active = utter;
      const finish = error => {
        if (this._active !== utter) return;
        clearTimeout(this._timer); this._timer = null;
        this._active = null;
        const next = this._pending; this._pending = null;
        if (error) {
          if (!['canceled', 'interrupted'].includes(error)) showToast(`日文發音未完成（${error}），請再按「發音」重試。`, 4500);
          return;
        }
        if (next) this.speak(next.text, next.rate, next.options);
      };
      utter.onend = () => finish();
      utter.onerror = event => finish(event.error || 'speech-error');
      this._timer = setTimeout(() => {
        if (this._active !== utter) return;
        this.stop();
        showToast('日文發音逾時，請再按「發音」重試，並確認裝置音訊設定。', 4500);
      }, Math.max(12000, text.length * 1000));
      if (this._synth.paused) this._synth.resume();
      this._synth.speak(utter);
      return true;
    } catch {
      this.stop();
      showToast('無法播放日文發音，請確認裝置支援日文語音後重試。', 4500);
      return false;
    }
  },

  speakWhenReady(text, rate = 0.85, options = {}) {
    // Speak in the tap event even when the voice list is initially empty.
    // lang=ja-JP lets the system select a voice without a delayed voiceschanged replay.
    return this.speak(text, rate, options);
  },

  speakKana(text, rate = 0.62, { immediate = false } = {}) {
    // Both paths are synchronous on first request; handwriting has its own preference.
    return this.speak(text, rate, { force: true, queueLatest: true });
  }
};

function loadPracticeDraft(key) {
  try { return JSON.parse(AppStorage.getItem('practiceDraft:' + key) || 'null'); } catch { return null; }
}
function savePracticeDraft(key, value) {
  try { AppStorage.setItem('practiceDraft:' + key, JSON.stringify({ ...value, updatedAt: Date.now() })); }
  catch { showToast('草稿尚未儲存，請先保留輸入內容。', 4500); }
}
function beginAIWork(container, status, label) {
  const job = ViewWork.start(container, status);
  status.innerHTML = `<div class="ai-work-status" role="status"><span>${escapeHTML(label)}</span><button type="button" class="btn-secondary">取消</button></div>`;
  const text = status.querySelector('span');
  status.querySelector('button').onclick = () => job.controller.abort();
  // Cancellation leaves the view owned by this job so its catch/finally can
  // present the cancellation and unlock controls. A detached/replaced view cannot.
  job.current = () => job.owns();
  job.options.onProgress = ({ attempt, maxAttempts }) => { if (job.current()) text.textContent = `${label}（請求 ${attempt}/${maxAttempts}）`; };
  return job;
}

// ===== ROUTER — FIX: quiz guard applies to ALL nav clicks including practice =====
const Router = {
  currentView: 'home',
  scrollPositions: new Map(),
  quizActive: false,
  essayActive: false,
  handwritingActive: false,
  navigate(view, params = {}, force = false) {
    this.requestLeave(() => this._doNavigate(view, params), force);
  },
  requestLeave(action, force = false) {
    // Block ALL navigation (even back to practice) when quiz is active
    if ((this.quizActive || this.essayActive || this.handwritingActive) && !force) {
      const isEssay = this.essayActive && !this.quizActive;
      const isHandwriting = this.handwritingActive;
      // If already on that view AND quiz is active → show warning
      Modal.show(`
        <div class="modal-handle"></div>
        <div class="modal-title">⚠️ ${isEssay ? "文章撰寫中" : isHandwriting ? "五十音書寫中" : "測驗進行中"}</div>
        <p style="color:var(--text-muted);font-size:14px;margin-bottom:16px">
          ${isEssay ? "離開將會中斷目前的文章撰寫，<br>草稿會保留在這台裝置，回到相同模式可繼續。" : isHandwriting ? "離開將會中斷目前的五十音書寫，<br>尚未評分的字不會被記錄。" : "離開將會中斷目前的測驗，<br>進度將不會被記錄。"}確定要離開嗎？
        </p>
        <div class="modal-actions">
          <button class="modal-btn-cancel" id="stay-btn">${isEssay ? "繼續撰寫" : isHandwriting ? "繼續書寫" : "繼續測驗"}</button>
          <button class="modal-btn-delete" id="leave-btn">${isEssay ? "離開撰寫" : isHandwriting ? "離開書寫" : "離開測驗"}</button>
        </div>
      `);
      document.getElementById('stay-btn').addEventListener('click', () => Modal.hide());
      document.getElementById('leave-btn').addEventListener('click', () => {
        Modal.hide(); this.quizActive = false; this.essayActive = false; this.handwritingActive = false; ViewWork.cancel(); action();
      });
      return;
    }
    ViewWork.cancel();
    action();
  },
  _doNavigate(view, params) {
    ViewWork.cancel();
    if (this.currentView === 'practice') Views.practice?.cleanupQuiz?.();
    if (this.currentView === 'kanaReadingPractice' || document.getElementById('kana-reading-answer')) Views.kanaReadingPractice?.cleanup?.();
    Views.kanaChart?.cleanup?.();
    Views.similarKanaPractice?.cleanup?.();
    if (document.querySelector('.yoon-session') || this.currentView === 'yoonPractice') Views.yoonPractice?.cleanup?.();
    if (this.currentView === 'wordReadingPractice' || document.getElementById('word-reading-answer')) Views.wordReadingPractice?.cleanup?.();
    if (this.currentView === 'kanaPractice' || this.handwritingActive || document.documentElement.classList.contains('kana-view-active')) Views.kanaPractice?.cleanup?.();
    const activeNavView = ['practice', 'kanaPractice', 'kanaReadingPractice', 'kanaChart', 'similarKanaPractice', 'yoonPractice', 'wordReadingPractice', 'essay', 'readingQuiz', 'aiAsk'].includes(view) ? 'practice' : view;
    document.querySelectorAll('.nav-btn').forEach(btn => {
      const active = btn.dataset.view === activeNavView;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
    });
    const oldScroller = document.getElementById('view-container');
    this.scrollPositions.set(this.currentView, oldScroller?.scrollTop || 0);
    this.currentView = view;
    const container = document.getElementById('view-container');
    container.innerHTML = '';
    const viewDiv = document.createElement('div');
    viewDiv.id = `${view}-view`; viewDiv.className = 'view-enter';
    container.appendChild(viewDiv);
    try { Views[view].render(viewDiv, params); }
    catch (error) {
      viewDiv.innerHTML = `<section class="settings-card"><h2>此頁資料暫時無法載入</h2><p>${escapeHTML(error.message)}</p><button class="btn-secondary" data-storage-action="export">匯出救援資料</button><p id="storage-operation-message" role="status"></p></section>`;
    }
    enhanceKeyboardOptions(viewDiv);
    container.scrollTop = ['home', 'database', 'stats', 'settings'].includes(view) ? (this.scrollPositions.get(view) || 0) : 0;
    setTimeout(() => {
      window.updateScrollFabs?.();
      resumeAppUpdateWhenSafe();
    }, 0);
  }
};

// ===== VIEWS =====
const Views = {};

// ===========================
// HOME VIEW
// ===========================
Views.home = {
  // Request state belongs to the home view. Keeping it on the parent Views
  // object made `this._dailySentenceRequests` undefined inside these methods,
  // so a successfully saved word was immediately replaced by an error card.
  _dailyVocabularyRequest: null,
  _dailyVocabularySerial: 0,
  _dailySentenceRequests: new Map(),
  _dailySentenceSerial: 0,

  render(container) {
    const streak = StudyStreak.getSummary();
    const lastMode = DB.getLastPracticeMode();
    const fallbackReading = lastMode === 'quiz' && !DB.getWords().length;
    const modeLabel = fallbackReading || lastMode === 'kanaReading'
      ? ({weak:'五十音弱項',mixed:'五十音混合讀音'}[DB.getKanaReadingPreferences().questionMode] || modeNames.kanaReading)
      : modeNames[lastMode];
    const startLabel = ['hiraganaChart', 'katakanaChart'].includes(lastMode) ? '開啟' : '開始練習';
    const dailyPreferences = DB.getDailyLearningPreferences();
    const levelLearning = dailyPreferences.source === DAILY_LEARNING_SOURCES.LEVEL;
    container.innerHTML = `
      <div class="home-dashboard">
        <header class="home-brand">
          <div class="home-brand-name"><img src="icon-192.png?v=V1_10_0" width="40" height="40" alt=""><h1>日文練習</h1></div>
          <button type="button" class="home-account" data-nav="settings" aria-label="開啟帳號與設定">${uiIcon('settings')}<small>${APP_DISPLAY_VERSION}</small></button>
        </header>
        <section class="study-streak-card" aria-labelledby="study-streak-title">
          <div class="week-heading">
            <h2 id="study-streak-title">本週學習</h2>
            <time class="week-dateline">${new Intl.DateTimeFormat('zh-TW', {month:'long',day:'numeric',weekday:'long'}).format(new Date())}</time>
          </div>
          <div class="study-streak-today ${streak.practicedToday ? 'is-complete' : ''}" id="streak-today-state">${streak.practicedToday ? '今天已完成練習' : '今天尚未完成練習'}</div>
          <div class="today-score" id="today-score"></div>
          <div class="journal-metrics">
            <div><span>連續練習</span><strong id="streak-current-days">${streak.current}</strong><small>天</small></div>
            <div><span>歷史最長</span><strong id="streak-longest-days">${streak.longest}</strong><small>天</small></div>
            <div><span>累積練習</span><strong id="streak-total-days">${streak.totalDays}</strong><small>天</small></div>
          </div>
          <div class="study-week" id="study-week" role="group" aria-label="本週練習紀錄"></div>
          <button type="button" class="journal-start" data-nav="${fallbackReading ? 'kanaReadingPractice' : 'practice'}">${startLabel} · ${modeLabel} <span aria-hidden="true">→</span></button>
        </section>
        <section class="home-practice-links" aria-labelledby="quick-title">
          <h2 id="quick-title">練習捷徑</h2>
          <div class="home-menu-grid">
            <button type="button" class="menu-card" data-nav="kanaPractice"><span class="menu-glyph" lang="ja" aria-hidden="true">あ</span><span><strong>五十音手寫</strong><small>看字形，練筆順</small></span></button>
            <button type="button" class="menu-card" data-nav="kanaReadingPractice"><span class="menu-glyph" lang="ja" aria-hidden="true">カ</span><span><strong>五十音讀音</strong><small>看假名，輸入拼音</small></span></button>
            <button type="button" class="menu-card" data-nav="kanaChart"><span class="menu-glyph" lang="ja" aria-hidden="true">五</span><span><strong>五十音總表</strong><small>查平假名、片假名與發音</small></span></button>
            <button type="button" class="menu-card" data-nav="yoonPractice"><span class="menu-glyph" lang="ja" aria-hidden="true">ゃ</span><span><strong>拗音練習</strong><small>小ゃ、ゅ、ょ的合讀</small></span></button>
            <button type="button" class="menu-card" data-nav="similarKanaPractice"><span class="menu-glyph" lang="ja" aria-hidden="true">ツ</span><span><strong>相似字形</strong><small>辨認易混淆的假名</small></span></button>
            <button type="button" class="menu-card" data-nav="wordReadingPractice"><span class="menu-glyph" lang="ja" aria-hidden="true">語</span><span><strong>單詞讀音</strong><small>看單詞，輸入拼音</small></span></button>
            <button type="button" class="menu-card" data-nav="spell"><span class="menu-glyph" lang="ja" aria-hidden="true">字</span><span><strong>單字拼寫</strong><small>看中文，填假名</small></span></button>
            <button type="button" class="menu-card" data-nav="weak"><span class="menu-glyph" lang="ja" aria-hidden="true">復</span><span><strong>弱項練習</strong><small>讀音低於 90%</small></span></button>
          </div>
        </section>
        <div class="home-hero" id="hero-card">
          <div class="hero-label">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
            <span>${levelLearning ? '今日推薦單字' : '今日例句'}</span>
            <small class="hero-learning-context">${levelLearning ? `JLPT ${escapeHTML(dailyPreferences.level)}・${escapeHTML(selectedLearningPreferenceLabel(dailyPreferences))}` : '來源：單字庫'}</small>
          </div>
          <div id="hero-content">
            <div class="hero-idle">${levelLearning ? '正在準備今日推薦單字…' : '點右上角 ↻ 產生今日例句'}</div>
          </div>
          <button class="hero-refresh-btn" id="hero-refresh" aria-label="重新產生今天的學習內容" title="重新產生">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
          </button>
        </div>
        <details class="sentence-log-section" id="home-sentence-history" ${this._historyExpanded ? 'open' : ''}>
          <summary class="sentence-log-header">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
            每日例句記錄
          </summary>
          <div id="sentence-log-content"></div>
        </details>
      </div>
    `;
    container.querySelectorAll('[data-nav]').forEach(el => {
      const navigate = () => {
        const target = el.dataset.nav;
        if (target === 'weak') return openWeakReading(DB, Router, 'both');
        if (target === 'spell') return Router.navigate('practice', {restoreLast:false});
        Router.navigate(target, target === 'practice' ? { restoreLast: true } : {});
      };
      el.addEventListener('click', navigate);
      if (el.tagName !== 'BUTTON') {
        el.setAttribute('role', 'button'); el.tabIndex = 0;
        el.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); navigate(); }
        });
      }
    });
    const historyPanel = container.querySelector('#home-sentence-history');
    historyPanel.addEventListener('toggle', () => {
      if (!historyPanel.isConnected) return;
      this._historyExpanded = historyPanel.open;
      if (historyPanel.open) this.renderSentenceLog();
    });
    document.getElementById('hero-refresh').addEventListener('click', () => this.loadHero(true));
    if (levelLearning) {
      const cached = DB.getTodayDailyVocabulary();
      if (cached) {
        this.displayDailyVocabulary(cached);
        queueMicrotask(() => this.ensureDailyVocabularySentence(cached));
      }
      else queueMicrotask(() => this.loadDailyVocabulary(false));
    } else {
      // 單字庫模式沿用既有流程，不會自動消耗 AI 配額。
      const cached = DB.getTodaySentenceAny();
      if (cached) this.displaySentence(cached);
    }
    this.renderSentenceLog();
    refreshStudyStreakUI();
  },
  async loadHero(forceNew) {
    const refresh = document.getElementById('hero-refresh');
    if (refresh) {
      refresh.disabled = true;
      refresh.setAttribute('aria-busy', 'true');
    }
    try {
      return DB.getDailyLearningPreferences().source === DAILY_LEARNING_SOURCES.LEVEL
        ? await this.loadDailyVocabulary(forceNew) : await this.loadSentence(forceNew);
    } finally {
      if (refresh) {
        refresh.disabled = false;
        refresh.removeAttribute('aria-busy');
      }
    }
  },
  async loadDailyVocabulary(forceNew = false) {
    let heroContent = document.getElementById('hero-content');
    if (!heroContent) return null;
    const cached = DB.getTodayDailyVocabulary();
    if (!forceNew && cached) {
      this.displayDailyVocabulary(cached);
      void this.ensureDailyVocabularySentence(cached);
      return cached;
    }
    if (!DB.getApiKey()) {
      heroContent.innerHTML = '<div class="daily-vocab-message">請先在設定頁填入 Gemini API Key，才能依等級產生推薦單字。</div>';
      return null;
    }
    if (cached && forceNew) {
      const status = document.getElementById('daily-vocab-sentence-status');
      if (status) status.textContent = '正在選擇新的推薦詞…';
    }
    const preferences = DB.getDailyLearningPreferences();
    const requestKey = dailyLearningSignature({ date: todayStr(), ...preferences });
    if (this._dailyVocabularyRequest?.key === requestKey) {
      if (!cached) heroContent.innerHTML = '<div class="hero-loading"><div class="loading-dots"><span></span><span></span><span></span></div><span>正在產生今日推薦單字…</span></div>';
      return this._dailyVocabularyRequest.promise;
    }
    const requestId = ++this._dailyVocabularySerial;
    if (!cached) heroContent.innerHTML = '<div class="hero-loading"><div class="loading-dots"><span></span><span></span><span></span></div><span>正在產生今日推薦單字…</span></div>';
    const promise = (async () => {
      try {
        const words = await Gemini.generateDailyVocabulary({ ...preferences, recentWords: DB.getRecentDailyWords() });
        if (!words.length) throw new Error('PARSE_ERROR');
        const currentPreferences = DB.getDailyLearningPreferences();
        const currentKey = dailyLearningSignature({ date: todayStr(), ...currentPreferences });
        if (requestId !== this._dailyVocabularySerial || currentKey !== requestKey) return null;
        const saved = DB.saveTodayDailyVocabulary(words);
        if (document.getElementById('hero-content')) this.displayDailyVocabulary(saved);
        // Example generation has its own error/status handling. It must never
        // fall through to the vocabulary catch and replace a valid word card.
        void this.ensureDailyVocabularySentence(saved, { forceNew });
        return saved;
      } catch (error) {
        if (requestId !== this._dailyVocabularySerial) return null;
        const latest = DB.getTodayDailyVocabulary();
        if (latest) {
          if (document.getElementById('hero-content')) this.displayDailyVocabulary(latest);
          void this.ensureDailyVocabularySentence(latest);
          if (forceNew) showToast(Gemini.describeError(error, '更換推薦詞'));
          return latest;
        }
        heroContent = document.getElementById('hero-content');
        if (!heroContent) return null;
        const message = Gemini.describeError(error, '推薦單字');
        heroContent.innerHTML = `<div class="daily-vocab-message">${escapeHTML(message)}<br><span class="gemini-error-help">請點右上角重試，或到設定頁執行「測試 Gemini 連線」。</span></div>`;
        return null;
      } finally {
        if (this._dailyVocabularyRequest?.id === requestId) this._dailyVocabularyRequest = null;
      }
    })();
    this._dailyVocabularyRequest = { id: requestId, key: requestKey, promise };
    return promise;
  },
  displayDailyVocabulary(data) {
    const heroContent = document.getElementById('hero-content');
    if (!heroContent) return;
    const words = Array.isArray(data?.words) ? data.words : [];
    if (!words.length) {
      heroContent.innerHTML = '<div class="daily-vocab-message">尚無今日推薦單字，請點右上角重新產生。</div>';
      return;
    }
    heroContent.innerHTML = `
      <div class="daily-vocab-grid">
        ${words.map((word, index) => `
          <article class="daily-vocab-card">
            <div class="daily-vocab-index">${index + 1}</div>
            <div class="daily-vocab-main">
              <div class="daily-vocab-word">${escapeHTML(word.word)}</div>
              <div class="daily-vocab-reading">${escapeHTML(word.reading)} <span>${escapeHTML(word.romaji)}</span></div>
              <div class="daily-vocab-meaning">${escapeHTML(word.meaning)}</div>
            </div>
            <div class="daily-vocab-side">
              <span>${escapeHTML(word.partOfSpeech || '語彙')}</span>
              <button type="button" class="daily-vocab-speak" data-daily-speak="${escapeAttr(word.reading)}" aria-label="播放 ${escapeAttr(word.reading)} 發音">${uiIcon('sound')}</button>
            </div>
          </article>
        `).join('')}
      </div>
      <div class="daily-sentence-preview" id="daily-sentence-preview" data-word="${escapeAttr(words[0]?.word || '')}"></div>
      <div class="daily-vocab-sentence-status" id="daily-vocab-sentence-status" role="status" aria-live="polite">正在同步至每日例句…</div>`;
    heroContent.querySelectorAll('[data-daily-speak]').forEach(button => {
      button.addEventListener('click', () => TTS.speakKana(button.dataset.dailySpeak, 0.72, { immediate: true }));
    });
  },
  displayRecommendedSentence(entry) {
    const preview = document.getElementById('daily-sentence-preview');
    if (!preview || preview.dataset.word !== entry.wordEn) return;
    preview.innerHTML = `<p lang="ja">${highlightJapaneseTarget(entry.en, entry.wordEn)}</p>${entry.reading ? `<p class="japanese-reading" lang="ja">${highlightJapaneseTarget(entry.reading, entry.wordReading)}</p>` : ''}<p class="daily-sentence-zh">${escapeHTML(entry.zh)}</p><button type="button" class="btn-secondary" id="daily-open-log">查看例句記錄 <span aria-hidden="true">›</span></button>`;
    preview.querySelector('button')?.addEventListener('click', () => {
      const panel = document.getElementById('home-sentence-history');
      if (panel) {
        panel.open = true;
        panel.querySelector('summary').focus({ preventScroll: true });
        panel.scrollIntoView({ block: 'start' });
      }
    });
  },
  _dailySentenceContextIsCurrent(context) {
    const current = DB.getTodayDailyVocabulary();
    const currentWord = current?.words?.[0]?.word || '';
    return todayStr() === context.date &&
      current?.signature === context.signature &&
      normalizeJapaneseAnswer(currentWord) === normalizeJapaneseAnswer(context.word);
  },
  _dailySentenceErrorMessage(error) {
    const message = String(error?.message || '');
    if (message === 'STALE_DAILY_SENTENCE_REQUEST') return '';
    if (/STORAGE_WRITE_FAILED|STORAGE_READ_ONLY|ATOMIC_|資料尚未完整儲存/.test(message)) return '例句已建立，但本機保存失敗；請重試儲存後再關閉程式。';
    return `推薦詞已保留；${Gemini.describeError(error, '例句建立')}`;
  },
  async ensureDailyVocabularySentence(data, { forceNew = false } = {}) {
    const word = Array.isArray(data?.words) ? data.words[0] : null;
    if (!word?.word) return null;
    const context = {
      id: crypto.randomUUID?.() || `${Date.now()}-${++this._dailySentenceSerial}`,
      date: String(data.date || todayStr()),
      signature: String(data.signature || dailyLearningSignature({ date: todayStr(), ...DB.getDailyLearningPreferences() })),
      word: String(word.word),
      reading: String(word.reading || ''),
      level: String(data.level || DB.getJlptLevel()),
      rows: Array.isArray(data.rows) ? [...data.rows] : ['all']
    };
    const requestKey = `${context.date}|${context.signature}|${context.word}|${context.reading}`;
    this._dailySentenceActiveKey = requestKey;
    if (this._dailySentenceRequests.has(requestKey)) return this._dailySentenceRequests.get(requestKey);

    const request = (async () => {
      const getStatus = () => document.getElementById('daily-vocab-sentence-status');
      const pending = this._dailySentenceUnsaved?.get(requestKey);
      if (pending) {
        try {
          const recovered = await DB.saveGeneratedSentence(pending, { isCurrent: () => this._dailySentenceContextIsCurrent(context) && this._dailySentenceActiveKey === requestKey });
          this._dailySentenceUnsaved.delete(requestKey);
          if (this._dailySentenceContextIsCurrent(context) && this._dailySentenceActiveKey === requestKey) {
            this.renderSentenceLog();
            this.displayRecommendedSentence(recovered);
          }
          return recovered;
        } catch (error) {
          const status = getStatus();
          if (status) status.textContent = this._dailySentenceErrorMessage(error);
          return null;
        }
      }
      const existing = DB.getSentenceLog().find(entry =>
        entry?.date === context.date && entry?.source === 'daily-recommendation' &&
        normalizeJapaneseAnswer(entry?.wordEn) === normalizeJapaneseAnswer(context.word)
      );
      if (existing && !forceNew) {
        const validation = validateStoredGeneratedSentence(existing);
        if (validation.ok) {
          DB.upsertDailyVocabularyWord(existing);
          if (this._dailySentenceContextIsCurrent(context) && this._dailySentenceActiveKey === requestKey) {
            DB.saveTodaySentence(existing);
            await AppStorage.flush();
            const status = getStatus();
            if (status) status.textContent = '已儲存至今日例句練習';
            this.displayRecommendedSentence(existing);
          }
          return existing;
        }
        DB.quarantineInvalidSentence(existing, validation.reason);
      }

      const loadingStatus = getStatus();
      if (loadingStatus) loadingStatus.textContent = existing && !forceNew
        ? '已攔截異常舊例句，正在重新建立…'
        : forceNew ? '正在建立並保留新的例句記錄…' : '正在建立、檢查並儲存今日例句…';
      try {
        const result = await Gemini.generateSentence({
          english: context.word,
          reading: context.reading,
          romaji: word.romaji || '',
          partOfSpeech: word.partOfSpeech || '語彙',
          chinese: word.meaning || '',
          level: context.level
        });
        const finalValidation = validateGeneratedSentence(result, { word: context.word });
        if (!finalValidation.ok) {
          const error = new Error('SENTENCE_VALIDATION_FAILED');
          error.validationReason = finalValidation.reason;
          throw error;
        }
        const entry = {
          id: context.id,
          generationId: context.id,
          date: context.date,
          wordEn: context.word,
          wordZh: word.meaning || '',
          wordPos: word.partOfSpeech || '語彙',
          wordReading: context.reading,
          wordRomaji: word.romaji || '',
          wordJlpt: context.level,
          ...finalValidation.value,
          source: 'daily-recommendation',
          validationStatus: 'valid',
          contentVersion: 2,
          generation: result.generation || null,
          learningSignature: context.signature
        };
        let savedEntry;
        try {
          savedEntry = await DB.saveGeneratedSentence(entry, {
            isCurrent: () => this._dailySentenceContextIsCurrent(context) && this._dailySentenceActiveKey === requestKey
          });
        } catch (error) {
          this._dailySentenceUnsaved ||= new Map();
          this._dailySentenceUnsaved.set(requestKey, entry);
          throw error;
        }
        if (this._dailySentenceContextIsCurrent(context) && this._dailySentenceActiveKey === requestKey) {
          this.renderSentenceLog();
          const status = getStatus();
          if (status) status.textContent = '已檢查並儲存至今日例句練習';
          this.displayRecommendedSentence(savedEntry);
        }
        return savedEntry;
      } catch (error) {
        const message = this._dailySentenceErrorMessage(error);
        const status = getStatus();
        if (status && message && this._dailySentenceContextIsCurrent(context) && this._dailySentenceActiveKey === requestKey) status.textContent = message;
        return null;
      }
    })().finally(() => {
      if (this._dailySentenceRequests.get(requestKey) === request) this._dailySentenceRequests.delete(requestKey);
    });
    this._dailySentenceRequests.set(requestKey, request);
    return request;
  },
  async loadSentence(forceNew) {
    const heroContent = document.getElementById('hero-content');
    if (!heroContent) return;
    // If not force, show cached and stop — user must press ↻ to generate
    if (!forceNew) {
      const cached = DB.getTodaySentenceAny();
      if (cached) { this.displaySentence(cached); }
      return;
    }
    // Check prerequisites before calling API
    if (!DB.getApiKey()) {
      heroContent.innerHTML = `<div style="font-size:13px;opacity:0.8">請先在設定頁填入 Gemini API Key</div>`;
      return;
    }
    const words = DB.getWords();
    if (!words.length) { heroContent.innerHTML = `<div style="font-size:13px;opacity:0.8">請先在資料庫新增單字</div>`; return; }
    if (this._databaseSentenceRequest) return this._databaseSentenceRequest;
    const generationId = crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`;
    const generationDate = todayStr();
    this._databaseSentenceActiveId = generationId;
    heroContent.innerHTML = `<div class="hero-loading"><div class="loading-dots"><span></span><span></span><span></span></div><span>正在生成例句...</span></div>`;
    const request = (async () => { try {
      const word = words[Math.floor(Math.random() * words.length)];
      const result = await Gemini.generateSentence(word);
      if (!result.en || !result.zh) throw new Error('Invalid');
      const entry = {
        id: generationId, generationId, date: generationDate, wordEn: word.english, wordZh: word.chinese, wordPos: word.partOfSpeech,
        wordReading: word.reading || word.phonetic || '', wordRomaji: word.romaji || '',
        en: result.en, reading: result.reading || '', zh: result.zh,
        source: 'database-generated', validationStatus: 'valid', contentVersion: 2,
        generation: result.generation || null
      };
      const saved = await DB.saveGeneratedSentence(entry, { isCurrent: () =>
        this._databaseSentenceActiveId === generationId &&
        DB.getDailyLearningPreferences().source !== DAILY_LEARNING_SOURCES.LEVEL
      });
      if (this._databaseSentenceActiveId === generationId && document.getElementById('hero-content') &&
          DB.getDailyLearningPreferences().source !== DAILY_LEARNING_SOURCES.LEVEL) {
        this.displaySentence(saved);
        this.renderSentenceLog();
      }
      return saved;
    } catch(e) {
      if (this._databaseSentenceActiveId !== generationId || !document.getElementById('hero-content')) return null;
      const errText = Gemini.describeError(e, '例句生成');
      document.getElementById('hero-content').innerHTML = `<div style="font-size:13px;opacity:0.85;line-height:1.6">${escapeHTML(errText)}<br><span style="font-size:11px;opacity:0.6">點右上角 ↻ 重試</span></div>`;
      return null;
    } })().finally(() => {
      if (this._databaseSentenceRequest === request) this._databaseSentenceRequest = null;
    });
    this._databaseSentenceRequest = request;
    return request;
  },
  displaySentence(entry) {
    const heroContent = document.getElementById('hero-content');
    if (!heroContent) return;
    const sourceTag = entry.source === 'csv'
      ? `<span class="hero-source-tag">📄 CSV</span>`
      : entry.source === 'daily-recommendation'
        ? `<span class="hero-source-tag">🌱 每日推薦</span>`
        : `<span class="hero-source-tag">✨ AI</span>`;
    heroContent.innerHTML = `
      <div class="hero-sentence">
        <div>${highlightJapaneseTarget(entry.en, entry.wordEn)}</div>
        ${entry.reading ? `<div class="japanese-reading" lang="ja">${highlightJapaneseTarget(entry.reading, entry.wordReading)}</div>` : ''}
        <span class="zh-text">${highlightZh(entry.zh, entry.wordZh)}</span>
        <div style="margin-top:8px;display:flex;align-items:center;gap:6px">
          <span class="log-word-chip" style="margin:0">${escapeHTML(entry.wordEn)} <span style="opacity:0.6;font-size:10px">${escapeHTML(entry.wordPos||'')}</span></span>
          ${sourceTag}
        </div>
      </div>`;
  },
  renderSentenceLog() {
    const logContent = document.getElementById('sentence-log-content');
    if (!logContent || logContent.closest('details')?.open === false) return;
    const log = DB.getCombinedSentenceLog();
    if (!log.length) {
      logContent.innerHTML = `<div class="log-empty">尚無例句記錄<br><span style="font-size:12px">可生成 AI 例句，或在設定頁匯入 CSV 例句</span></div>`;
      return;
    }
    // Keep the first paint bounded even after years of sentence history.
    this._sentenceLogPage ||= 0;
    const pageCount = Math.ceil(log.length / 10);
    this._sentenceLogPage = Math.min(this._sentenceLogPage, pageCount - 1);
    const visible = log.slice(this._sentenceLogPage * 10, (this._sentenceLogPage + 1) * 10);
    let previousDate = null;
    logContent.innerHTML = `<div class="sentence-log-scroll">${visible.map(entry => { const dateHeading = entry.date !== previousDate ? `<h3 class="history-date-heading">${escapeHTML(entry.date)}</h3>` : ''; previousDate = entry.date; return `${dateHeading}
      <div class="log-entry-card">
        <div class="log-entry-header">
          <span class="log-date">${escapeHTML(entry.date)}</span>
          <span class="log-word-chip">${escapeHTML(entry.wordEn)} <span style="opacity:0.6;font-size:10px">${escapeHTML(entry.wordPos||'')}</span></span>
          ${entry.source === 'csv' ? `<span class="log-source-csv">CSV</span>` : entry.source === 'daily-recommendation' ? `<span class="log-source-csv">每日推薦</span>` : ''}
        </div>
        <div class="log-entry-en">${highlightJapaneseTarget(entry.en, entry.wordEn)}</div>
        ${entry.reading ? `<div class="japanese-reading" lang="ja">${highlightJapaneseTarget(entry.reading, entry.wordReading)}</div>` : ''}
        <div class="log-entry-zh">${highlightZh(entry.zh, entry.wordZh)}</div>
      </div>`; }).join('')}</div><nav class="list-pagination" aria-label="例句分頁"><button type="button" id="sentence-log-prev" ${this._sentenceLogPage === 0 ? 'disabled' : ''}>上一頁</button><span>第 ${this._sentenceLogPage + 1}/${pageCount} 頁 · 共 ${log.length} 筆</span><button type="button" id="sentence-log-more" ${this._sentenceLogPage + 1 >= pageCount ? 'disabled' : ''}>下一頁</button></nav>`;
    const changePage = offset => {
      this._sentenceLogPage += offset;
      this.renderSentenceLog();
      const panel = logContent.closest('details');
      panel?.querySelector('summary')?.focus({ preventScroll: true });
      panel?.scrollIntoView({ block: 'start' });
    };
    logContent.querySelector('#sentence-log-prev')?.addEventListener('click', () => changePage(-1));
    logContent.querySelector('#sentence-log-more')?.addEventListener('click', () => changePage(1));
  }
};


// ===========================
// PRACTICE MODE SELECTOR — shared by quiz / essay / AI ask
// ===========================
function practiceRowSelection(rows, script) {
  if (rows.includes('all')) return `全部 ${KANA_ROWS.length} 行`;
  if (rows.length <= 3) return rows.map(row => kanaRowLabel(row, script)).join('、');
  return `已選 ${rows.length} 行`;
}

function mixedKanaSetupMarkup({ allowWeak = false } = {}) {
  const scriptPicker = (script, label) => `
    <details class="kana-row-picker mixed-row-picker" data-mixed-script="${script}">
      <summary><span>${label}</span><span class="kana-row-summary" data-mixed-summary></span></summary>
      <div class="kana-row-grid" role="group" aria-label="${label}練習範圍">
        <button class="kana-row-chip" type="button" data-mixed-row="all">全選</button>
        <button class="kana-row-chip" type="button" data-mixed-group="basic">清音</button>
        <button class="kana-row-chip" type="button" data-mixed-group="voiced">濁音</button>
        <button class="kana-row-chip" type="button" data-mixed-group="semiVoiced">半濁音</button>
        ${KANA_ROWS.map(row => `${kanaRowGroupHeading(row.id)}<button class="kana-row-chip" type="button" data-mixed-row="${row.id}">${kanaRowLabel(row.id, script)}</button>`).join('')}
      </div>
    </details>`;
  return `<div class="mixed-kana-setup">
    <div class="option-label">出題方式</div>
    <div class="question-mode-options" role="group" aria-label="出題方式">
      <button class="chip" type="button" data-question-mode="repeat">逐字重複</button>
      <button class="chip" type="button" data-question-mode="mixed">混合練習</button>
      ${allowWeak ? '<button class="chip" type="button" data-question-mode="weak">弱項練習</button>' : ''}
    </div>
    <div class="mixed-kana-fields" hidden>
      <div class="option-label">練習題數</div>
      <div class="mixed-count-options" role="group" aria-label="練習題數">
        ${MIXED_KANA_COUNTS.map(count => `<button type="button" class="kana-repeat-chip" data-mixed-count="${count}">${count} 題</button>`).join('')}
      </div>
      <div class="option-label">假名範圍</div>
      ${scriptPicker('hiragana', '平假名')}${scriptPicker('katakana', '片假名')}
      <p class="mixed-kana-status" role="status"></p>
    </div>
  </div>`;
}

function bindMixedKanaSetup(container, state, persist, update) {
  const root = container.querySelector('.mixed-kana-setup');
  const legacy = container.querySelectorAll('[data-repeat-only]');
  const mark = (button, selected) => {
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  };
  const paint = () => {
    const mixed = state.questionMode === 'mixed';
    root.querySelector('.mixed-kana-fields').hidden = !mixed;
    legacy.forEach(element => { element.hidden = mixed; });
    root.querySelectorAll('[data-question-mode]').forEach(button => mark(button, button.dataset.questionMode === state.questionMode));
    root.querySelectorAll('[data-mixed-count]').forEach(button => mark(button, Number(button.dataset.mixedCount) === state.mixedCount));
    root.querySelectorAll('[data-mixed-script]').forEach(group => {
      const script = group.dataset.mixedScript;
      const rows = state.mixedRows[script];
      const all = rows.length === KANA_ROWS.length;
      group.querySelector('[data-mixed-summary]').textContent = rows.length ? practiceRowSelection(all ? ['all'] : rows, script) : '未選取';
      group.querySelectorAll('[data-mixed-group]').forEach(btn => {
        const ids = KANA_ROWS.filter(r=>r.group===btn.dataset.mixedGroup);
        mark(btn, ids.every(r=>rows.includes(r.id)));
      });
      group.querySelectorAll('[data-mixed-row]').forEach(button => {
        const row = button.dataset.mixedRow;
        if (row === 'all') button.textContent = all ? '取消全選' : '全選';
        mark(button, row === 'all' ? all : rows.includes(row));
      });
    });
    const size = mixedKanaPool(state.mixedRows).length;
    root.querySelector('.mixed-kana-status').textContent = size
      ? `從 ${size} 個假名隨機出 ${state.mixedCount} 題` : '請至少選擇一行平假名或片假名。';
  };
  root.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { questionMode, mixedCount, mixedRow, mixedGroup } = button.dataset;
    let patch;
    if (questionMode) patch = { questionMode };
    else if (mixedCount) patch = { mixedCount: Number(mixedCount) };
    else if (mixedRow || mixedGroup) {
      const script = button.closest('[data-mixed-script]').dataset.mixedScript;
      const rows = state.mixedRows[script];
      let selected;
      if (mixedGroup) selected=toggleRows(rows,KANA_ROWS.filter(row=>row.group===mixedGroup).map(row=>row.id));
      else if (mixedRow === 'all') selected = rows.length === KANA_ROWS.length ? [] : KANA_ROWS.map(row => row.id);
      else selected = rows.includes(mixedRow) ? rows.filter(row => row !== mixedRow) : [...rows, mixedRow];
      patch = { mixedRows: { ...state.mixedRows, [script]: selected } };
    } else return;
    Object.assign(state, patch);
    persist(patch);
    paint();
    update();
  });
  paint();
}

function renderPracticeModeSelector(currentMode = 'quiz') {
  DB.saveLastPracticeMode(currentMode);
  const isQuiz = currentMode === 'quiz';
  const isKana = currentMode === 'kana';
  const isKanaReading = currentMode === 'kanaReading';
  const isWordReading = currentMode === 'wordReading';
  const isEssay = currentMode === 'essay';
  const isReading = currentMode === 'reading';
  const isAiAsk = currentMode === 'aiask';
  return `
    <div class="practice-mode-bar">
      <label for="practice-mode-select">練習模式</label>
      <select class="practice-mode-select" id="practice-mode-select" aria-label="選擇練習模式">
        <option value="quiz" ${isQuiz ? 'selected' : ''}>單字拼寫</option>
        <option value="kana" ${isKana ? 'selected' : ''}>五十音手寫</option>
        <option value="kanaReading" ${isKanaReading ? 'selected' : ''}>五十音讀音</option>
        <optgroup label="五十音總表">
          <option value="hiraganaChart" ${currentMode === 'hiraganaChart' ? 'selected' : ''}>平假名總表</option>
          <option value="katakanaChart" ${currentMode === 'katakanaChart' ? 'selected' : ''}>片假名總表</option>
        </optgroup>
        <option value="yoon" ${currentMode === 'yoon' ? 'selected' : ''}>拗音練習（ゃ・ゅ・ょ）</option>
        <option value="similarKana" ${currentMode === 'similarKana' ? 'selected' : ''}>相似字形讀音</option>
        <option value="wordReading" ${isWordReading ? 'selected' : ''}>單詞讀音</option>
        <option value="essay" ${isEssay ? 'selected' : ''}>文章撰寫</option>
        <option value="reading" ${isReading ? 'selected' : ''}>文章閱讀測驗</option>
        <option value="aiask" ${isAiAsk ? 'selected' : ''}>AI 詢問</option>
      </select>
    </div>`;
}

function renderPracticeModeInContainer(container, mode) {
  if (mode === 'kana') Views.kanaPractice.render(container);
  else if (mode === 'kanaReading') Views.kanaReadingPractice.render(container);
  else if (mode === 'hiraganaChart' || mode === 'katakanaChart') {
    Views.kanaChart.render(container, {script: mode === 'katakanaChart' ? 'katakana' : 'hiragana'});
  }
  else if (mode === 'yoon') Views.yoonPractice.render(container);
  else if (mode === 'similarKana') Views.similarKanaPractice.render(container);
  else if (mode === 'wordReading') Views.wordReadingPractice.render(container);
  else if (mode === 'essay') Views.essay.render(container);
  else if (mode === 'reading') Views.readingQuiz.render(container);
  else if (mode === 'aiask') Views.aiAsk.render(container);
  else Views.practice.render(container);
}

function bindPracticeModeSelector(container, currentMode = 'quiz') {
  const selector = container.querySelector('#practice-mode-select');
  if (!selector) return;
  selector.dataset.currentMode = currentMode;
  selector.addEventListener('change', (e) => {
    const mode = e.target.value;
    if (mode === selector.dataset.currentMode) return;
    selector.value = selector.dataset.currentMode;
    Router.requestLeave(() => {
    DB.saveLastPracticeMode(mode);
    Router.essayActive = false;
    Router.quizActive = false;
    Router.handwritingActive = false;
    Views.kanaPractice?.cleanup?.();
    Views.kanaReadingPractice?.cleanup?.();
    Views.kanaChart?.cleanup?.();
    Views.similarKanaPractice?.cleanup?.();
    Views.wordReadingPractice?.cleanup?.();
    Views.yoonPractice?.cleanup?.();
    renderPracticeModeInContainer(container, mode);
    });
  });
}

Views.kanaChart = {
  section: 'basic',
  clips: null,
  dispose: null,

  cleanup() {
    this.dispose?.();
    this.dispose = null;
  },

  render(container, options = {}) {
    this.cleanup();
    const script = options.script || (DB.getLastPracticeMode() === 'katakanaChart' ? 'katakana' : 'hiragana');
    const mode = script + 'Chart';
    container.innerHTML = `<div class="kana-chart-page">${renderPracticeModeSelector(mode)}
      <section class="kana-chart" aria-label="五十音總表"><p role="status">載入五十音總表中…</p></section></div>`;
    bindPracticeModeSelector(container, mode);
    const root = container.querySelector('.kana-chart');
    const mount = clips => {
      if (!root.isConnected) return;
      this.dispose = mountKanaChart(root, {
        script, section:this.section, clips,
        speak: value => TTS.speak(value, 0.70, {force:true}),
        stopSpeech: () => TTS.stop(),
        prepareAudio() {
          TTS.stop();
          Sound._configureAudioSession();
        },
        onScriptChange: next => {
          const selector = container.querySelector('#practice-mode-select');
          const nextMode = next + 'Chart';
          selector.value = selector.dataset.currentMode = nextMode;
          DB.saveLastPracticeMode(nextMode);
        },
        onSectionChange: next => { this.section = next; }
      });
    };
    if (this.clips) mount(this.clips);
    else import('./kana-pronunciations.js?v=V1_10_0').then(
      module => { this.clips = module.default; mount(this.clips); },
      () => mount(null)
    );
  }
};

// ===========================
// PRACTICE VIEW
// ===========================
Views.practice = {
  state: { selectedCount: 10, selectedMode: 'all', phase: 'setup', words: [], currentIdx: 0, wrongWords: [], showAnswer: false, waitingRetype: false },
  _pendingWrongIds: new Set(),
  _ttsTimer: null,
  _retryTimer: null,
  _answerTimer: null,
  _resultTimer: null,
  _sessionSaveTimer: null,
  _pendingSessionSave: null,
  _canQueueAdvance: false,
  _queuedAdvance: false,
  _questionToken: 0,

  _clearTimer(name) {
    if (this[name] === null) return;
    clearTimeout(this[name]);
    this[name] = null;
  },

  _clearQuestionTimers() {
    this._clearTimer('_ttsTimer');
    this._clearTimer('_retryTimer');
    this._clearTimer('_answerTimer');
    this._clearTimer('_resultTimer');
    TTS.cancelPending();
  },

  _detachGhostHandlers(ghost) {
    if (!ghost) return;
    [
      ['beforeinput', '_beforeInputH'],
      ['input', '_inputH'],
      ['keydown', '_keydownH'],
      ['compositionstart', '_compositionStartH'],
      ['compositionend', '_compositionEndH']
    ].forEach(([type, key]) => {
      if (ghost[key]) ghost.removeEventListener(type, ghost[key]);
      ghost[key] = null;
    });
    if (this._enterNextH) {
      ghost.removeEventListener('keydown', this._enterNextH);
      this._enterNextH = null;
    }
  },

  _focusGhost() {
    const ghost = this._ghost;
    if (!ghost?.isConnected || document.activeElement === ghost) return;
    try { ghost.focus({ preventScroll: true }); }
    catch { ghost.focus(); }
  },

  _recordWrong(word) {
    if (word?.id !== undefined && word?.id !== null) this._pendingWrongIds.add(String(word.id));
  },

  _flushWrongCounts() {
    if (!this._pendingWrongIds.size) return;
    DB.incrementWrongCounts([...this._pendingWrongIds]);
    this._pendingWrongIds.clear();
  },

  _persistPendingSession() {
    if (this._sessionSaveTimer !== null) {
      clearTimeout(this._sessionSaveTimer);
      this._sessionSaveTimer = null;
    }
    const save = this._pendingSessionSave;
    this._pendingSessionSave = null;
    if (save) save();
  },

  cleanupQuiz() {
    const ghost = this._ghost || document.getElementById('quiz-ghost-input');
    const hadActiveQuiz = !!ghost || this.state.phase === 'quiz';
    this._questionToken++;
    this._persistPendingSession();
    this._clearQuestionTimers();
    this._flushWrongCounts();
    this._detachGhostHandlers(ghost);
    if (ghost) {
      ghost.style.pointerEvents = 'none';
      ghost.blur();
      ghost.remove();
    }
    this._ghost = null;
    this._canQueueAdvance = false;
    this._queuedAdvance = false;
    if (hadActiveQuiz) TTS.stop();
    Router.quizActive = false;
    resumeAppUpdateWhenSafe();
  },

  render(container, options = {}) {
    this.cleanupQuiz();
    if (options?.restoreLast) {
      const lastMode = DB.getLastPracticeMode();
      if (lastMode !== 'quiz') {
        renderPracticeModeInContainer(container, lastMode);
        return;
      }
    }
    this.state.phase = 'setup';
    this.renderSetup(container);
    setTimeout(resumeAppUpdateWhenSafe, 0);
  },
  renderSetup(container) {
    Router.quizActive = false;
    const savedPreferences = DB.getWordPracticePreferences();
    this.state.selectedCount = savedPreferences.count;
    this.state.selectedMode = savedPreferences.order;
    const version = AppStorage.getCollectionVersion('vocabWords');
    if (!this._spellCache || version == null || this._spellCache.version !== version) {
      const words=DB.getWords();
      this._spellCache = {version, count:words.length, pool: makeSpellingPool(words)};
    }
    const spellingPool = this._spellCache.pool;
    const totalWords = spellingPool.length;
    const skipped = this._spellCache.count - totalWords;
    const savedDelay = DB.getTtsDelay();
    const orderLabel = this.state.selectedMode === 'newest' ? '最新' : '隨機';
    const delayLabel = savedDelay === 0 ? '立即' : savedDelay < 1000 ? `${savedDelay}ms` : `${savedDelay / 1000}s`;
    container.innerHTML = `
      <div class="practice-compact-page word-practice-page">
      <div class="section-header practice-page-header"><h1 class="section-title">練習</h1></div>
      ${renderPracticeModeSelector('quiz')}
      <section class="practice-compact-card word-practice-setup-card">
        <div class="practice-compact-heading">
          <div class="practice-compact-mark" aria-hidden="true">日</div>
          <div><h2>單字拼寫練習</h2><p>看中文和羅馬拼音，輸入平假名或片假名。濁點、半濁點各占一格。</p></div>
        </div>
        <div class="practice-summary-strip" aria-label="單字拼寫設定摘要">
          <div><strong>${totalWords}</strong><span>題庫</span></div>
          <div><strong id="word-summary-count">${Math.min(totalWords,this.state.selectedCount)}</strong><span>實際題數</span></div>
          <div><strong id="word-summary-order">${orderLabel}</strong><span>順序</span></div>
          <div><strong id="word-summary-delay">${delayLabel}</strong><span>延遲</span></div>
        </div>
        ${skipped ? `<div class="no-api-warning">已略過 ${skipped} 個單字，請在單字庫確認中文、假名讀音與羅馬拼音。</div>` : ''}
        ${!this._spellCache.count ? `<div class="no-api-warning"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>資料庫尚無單字，請先新增單字</div>` : ''}
        <div class="option-group practice-compact-group">
          <div class="option-label">練習題數</div>
          <div class="option-chips practice-six-grid">${[5,10,15,20,25,30].map(n=>`<button class="chip ${n===this.state.selectedCount?'selected':''}" data-count="${n}">${n}</button>`).join('')}</div>
        </div>
        <div class="option-group practice-compact-group">
          <div class="option-label">出題順序</div>
          <div class="option-radio-group practice-two-grid">
            <div class="radio-option ${this.state.selectedMode==='newest'?'selected':''}" data-mode="newest"><div class="radio-circle"></div><div><div class="radio-text">從最新加入開始</div><div class="radio-sub">依加入日期由新到舊，不重複</div></div></div>
            <div class="radio-option ${this.state.selectedMode==='all'?'selected':''}" data-mode="all"><div class="radio-circle"></div><div><div class="radio-text">全部隨機</div><div class="radio-sub">依練習權重隨機選字</div></div></div>
          </div>
        </div>
        <div class="option-group practice-compact-group">
          <div class="option-label">唸單字延遲</div>
          <div class="option-chips practice-five-grid">
            ${[0,300,600,1000,2000].map(ms => {
              const label = ms === 0 ? '立即' : ms < 1000 ? ms+'ms' : (ms/1000)+'s';
              return `<button class="chip ${ms === savedDelay ? 'selected' : ''}" data-tts-delay="${ms}">${label}</button>`;
            }).join('')}
          </div>
        </div>
        <button class="btn-primary" id="start-btn" ${totalWords===0?'disabled':''}>開始 ${Math.min(totalWords,this.state.selectedCount)} 題練習</button>
      </section>
      </div>
    `;
    const state = this.state;
    container.querySelectorAll('[data-count]').forEach(btn => btn.addEventListener('click', () => {
      container.querySelectorAll('[data-count]').forEach(b=>b.classList.remove('selected')); btn.classList.add('selected'); state.selectedCount = parseInt(btn.dataset.count);
      DB.saveWordPracticePreferences({ count: state.selectedCount });
      const summaryCount = document.getElementById('word-summary-count');
      const actual = Math.min(totalWords,state.selectedCount);
      if (summaryCount) summaryCount.textContent = String(actual);
      container.querySelector('#start-btn').textContent = `開始 ${actual} 題練習`;
    }));
    container.querySelectorAll('[data-mode]').forEach(opt => opt.addEventListener('click', () => {
      container.querySelectorAll('[data-mode]').forEach(o=>o.classList.remove('selected')); opt.classList.add('selected'); state.selectedMode = opt.dataset.mode;
      DB.saveWordPracticePreferences({ order: state.selectedMode });
      const summaryOrder = document.getElementById('word-summary-order');
      if (summaryOrder) summaryOrder.textContent = state.selectedMode === 'newest' ? '最新' : '隨機';
    }));
    bindPracticeModeSelector(container, 'quiz');
    container.querySelectorAll('[data-tts-delay]').forEach(btn => {
      btn.addEventListener('click', () => {
        container.querySelectorAll('[data-tts-delay]').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        const ms = parseInt(btn.dataset.ttsDelay);
        DB.saveTtsDelay(ms);
        const summaryDelay = document.getElementById('word-summary-delay');
        if (summaryDelay) summaryDelay.textContent = ms === 0 ? '立即' : ms < 1000 ? `${ms}ms` : `${ms / 1000}s`;
      });
    });

    document.getElementById('start-btn').addEventListener('click', () => {
      void Sound.unlock(); // Prime AudioContext on user gesture before quiz starts
      const selected = selectWords(state.selectedCount, state.selectedMode, DB.getBoostedWords(), spellingPool);
      if (!selected.length) { showToast('沒有可練習的單字'); return; }
      state.words = selected; state.currentIdx = 0; state.wrongWords = []; state.phase = 'quiz';
      state.showAnswer = false; state.waitingRetype = false;
      this._pendingWrongIds.clear();
      Router.quizActive = true; this.initQuizShell(container);
      // Pre-warm speech synthesis so first word has voices ready
      if (window.speechSynthesis) { window.speechSynthesis.getVoices(); }
      this.renderQuiz(container);
    });
  },
  initQuizShell(container) {
    container.innerHTML = `
      <div class="progress-bar-wrap" id="quiz-progress-wrap">
        <div class="progress-label"><span id="progress-text">進度 1 / ${this.state.words.length}</span><span id="progress-pct">0%</span></div>
        <div class="progress-bar"><div class="progress-fill" id="progress-fill" style="transform:scaleX(0)"></div></div>
      </div>
      <div class="quiz-area kana-spelling">
        <div class="quiz-word-info" id="quiz-word-info"></div>
        <div class="letter-input-wrap" id="letter-wrap" lang="ja"></div>
        <div class="kana-spelling-tools" role="group" aria-label="假名輸入輔助">
          <button type="button" class="btn-secondary" data-kana-key="゛"><b lang="ja">゛</b>濁點</button>
          <button type="button" class="btn-secondary" data-kana-key="゜"><b lang="ja">゜</b>半濁點</button>
          <button type="button" class="btn-secondary" data-kana-key="delete">刪一格</button>
        </div>
      </div>
      <div class="quiz-actions" id="quiz-actions"></div>
    `;
    this._setupGhostInput();
  },
  _setupGhostInput() {
    let ghost = document.getElementById('quiz-ghost-input');
    if (!ghost) {
      ghost = document.createElement('input');
      ghost.id = 'quiz-ghost-input';
      // Keep a real input focused for the iOS keyboard, but make it visually inert.
      // type="text" avoids native search-field decoration work while typing.
      ghost.type = 'text';
      ghost.style.cssText = `position:absolute;left:50%;top:50%;width:1px;height:1px;opacity:0.01;border:0;padding:0;margin:0;outline:none;background:transparent;color:transparent;caret-color:transparent;font-size:16px;line-height:1;z-index:1;pointer-events:none;clip-path:inset(50%);transform:translateZ(0);-webkit-appearance:none;appearance:none;`;
      ghost.setAttribute('autocapitalize','none');
      ghost.setAttribute('autocorrect','off');
      ghost.setAttribute('autocomplete','off');
      ghost.setAttribute('spellcheck','false');
      ghost.setAttribute('inputmode','text');
      ghost.setAttribute('lang','ja');
      ghost.setAttribute('aria-label','輸入平假名或片假名');
      ghost.setAttribute('aria-describedby','spelling-hint');
      ghost.setAttribute('enterkeyhint','done');
      ghost.setAttribute('name', 'quiz-' + Date.now()); // unique name prevents browser autocomplete
      document.querySelector('.quiz-area').appendChild(ghost);
    }
    ghost.readOnly = false;
    this._ghost = ghost; return ghost;
  },
  renderQuiz(container) {
    this._clearQuestionTimers();
    const questionToken = ++this._questionToken;
    const state = this.state; const word = state.words[state.currentIdx];
    const total = state.words.length; const current = state.currentIdx + 1;
    const progress = Math.round((state.currentIdx / total) * 100);
    state.showAnswer = false; state.waitingRetype = false;
    const progressText = document.getElementById('progress-text');
    const progressPct = document.getElementById('progress-pct');
    const progressFill = document.getElementById('progress-fill');
    if (progressText) progressText.textContent = `進度 ${current} / ${total}`;
    if (progressPct) progressPct.textContent = `${progress}%`;
    if (progressFill) progressFill.style.transform = `scaleX(${progress / 100})`;
    const wordInfo = document.getElementById('quiz-word-info');
    if (wordInfo) {
      const ttsOn = TTS.enabled;
      wordInfo.innerHTML = `
        <div class="quiz-chinese">${escapeHTML(word.chinese)}</div>
        <div class="quiz-phonetic-row">
          <span class="quiz-phonetic" lang="ja-Latn">${escapeHTML(word.spelling.romaji)}</span>
          <button class="tts-inline-btn ${ttsOn?'':'tts-off'}" id="tts-replay-btn" title="${ttsOn?'再聽一次':'發音已關閉'}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>${ttsOn?`<path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>`:`<line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>`}</svg>
          </button>
        </div>
        <div class="quiz-hint" id="spelling-hint" role="status"></div>
      `;
      document.getElementById('tts-replay-btn')?.addEventListener('click', () => {
        this._clearTimer('_ttsTimer');
        TTS.cancelPending();
        if (TTS.enabled) {
          TTS.speakWhenReady(word.spelling.reading, 0.75);
        } else {
          TTS.enabled = true;
          this.renderQuiz(container); // re-render to update icon state
        }
      });
    }
    const actionsEl = document.getElementById('quiz-actions');
    if (actionsEl) actionsEl.innerHTML = `<button class="btn-secondary" id="show-answer-btn">顯示答案</button>`;
    this.buildLetterBoxes(word, container);
    document.getElementById('show-answer-btn')?.addEventListener('click', () => this.showAnswer(word, container));
    // Track the timer so an old question can never begin speaking during a new one.
    // The first valid keystroke also cancels a delayed cue; the replay button remains available.
    const ttsDelay = DB.getTtsDelay();
    this._ttsTimer = setTimeout(() => {
      this._ttsTimer = null;
      if (questionToken !== this._questionToken || state.words[state.currentIdx] !== word) return;
      TTS.speakWhenReady(word.spelling.reading, 0.82);
    }, ttsDelay);
  },
  buildLetterBoxes(word, container) {
    const wrap = document.getElementById('letter-wrap');
    const ghost = this._ghost;
    if (!wrap || !ghost) return;

    const correctStr = word.spelling.cells;
    const maxLen = correctStr.length;
    const fragment = document.createDocumentFragment();
    const allBoxDivs = Array.from(correctStr, () => {
      const box = document.createElement('div');
      box.className = 'letter-box-vis';
      fragment.appendChild(box);
      return box;
    });
    wrap.replaceChildren(fragment);

    // Remove handlers from the previous question/retry before binding the new ones.
    this._detachGhostHandlers(ghost);
    this._canQueueAdvance = false;
    this._queuedAdvance = false;

    let userInput = '';
    let committed = '';
    let renderedInput = null;
    let evaluating = false;
    let composing = false;
    const prevCls = new Array(allBoxDivs.length).fill(null);
    const prevTxt = new Array(allBoxDivs.length).fill(null);

    ghost.value = '';
    // IME composition temporarily contains romaji; limiting the native input to
    // the answer length would truncate Japanese conversion on iOS/iPadOS.
    ghost.maxLength = Math.max(128, maxLen * 5);
    const tools = container.querySelector('.kana-spelling-tools');
    tools.hidden = false;
    const hint = container.querySelector('#spelling-hint');
    const defaultHint = `輸入假名，共 ${maxLen} 格・濁點、半濁點各占一格`;
    hint.textContent = defaultHint;

    const writeBox = (index, state, text) => {
      if (index < 0 || index >= allBoxDivs.length) return;
      const box = allBoxDivs[index];
      const className = state ? `letter-box-vis ${state}` : 'letter-box-vis';
      if (prevTxt[index] !== text) {
        box.textContent = text;
        box.toggleAttribute('data-mark', text === '゛' || text === '゜');
        prevTxt[index] = text;
      }
      if (prevCls[index] !== className) {
        box.className = className;
        prevCls[index] = className;
      }
    };

    const paintIndex = (index, value) => {
      if (index < value.length) writeBox(index, 'filled', value[index]);
      else if (index === value.length && index < allBoxDivs.length) writeBox(index, 'cursor cursor-active', '');
      else writeBox(index, '', '');
    };

    const updateDefaultVisual = () => {
      const next = userInput;
      const previous = renderedInput;
      if (previous === null) {
        for (let i = 0; i < allBoxDivs.length; i++) paintIndex(i, next);
      } else if (next.length === previous.length + 1 && next.startsWith(previous)) {
        // Common typing path: update only the old cursor/typed character and new cursor.
        paintIndex(previous.length, next);
        paintIndex(next.length, next);
      } else if (previous.length === next.length + 1 && previous.startsWith(next)) {
        // Common backspace path: update only the removed character/new cursor and old cursor.
        paintIndex(next.length, next);
        paintIndex(previous.length, next);
      } else {
        let firstChanged = 0;
        const commonLength = Math.min(previous.length, next.length);
        while (firstChanged < commonLength && previous[firstChanged] === next[firstChanged]) firstChanged++;
        const lastChanged = Math.min(allBoxDivs.length - 1, Math.max(previous.length, next.length));
        for (let i = firstChanged; i <= lastChanged; i++) paintIndex(i, next);
      }
      renderedInput = next;
    };

    const updateVisual = (state = 'default') => {
      if (state === 'correct') {
        for (let i = 0; i < allBoxDivs.length; i++) writeBox(i, 'correct', userInput[i] || '');
        renderedInput = userInput;
        return;
      }
      if (state === 'wrong') {
        for (let i = 0; i < allBoxDivs.length; i++) writeBox(i, 'wrong', userInput[i] || '');
        renderedInput = userInput;
        return;
      }
      updateDefaultVisual();
    };

    const evaluate = () => {
      if (userInput.length < maxLen || evaluating) return;
      evaluating = true;
      const snapshot = userInput;
      if (this.state.showAnswer) return;
      this._canQueueAdvance = matchesSpelling(snapshot, correctStr);
      if (this._canQueueAdvance) tools.hidden = true;
      // Run answer evaluation inside the native input event. This preserves the
      // iOS user-activation token so AudioContext.resume() and the cue can start
      // immediately after the final character, without adding input latency.
      this._checkAnswer(word, this._canQueueAdvance, container, updateVisual);
    };

    const applyNativeValue = event => {
      if (this.state.showAnswer || evaluating) return;
      const raw = ghost.value;
      const next = spellingCells(raw);
      const isComposing = composing || !!event?.isComposing;
      // Never rewrite active IME text. Keep the last committed value so a kanji
      // conversion or an oversized paste cannot grade a truncated prefix.
      if (!isComposing) {
        if (/[^ぁ-ゖァ-ヶー゛゜]/.test(next) || next.length > maxLen) {
          ghost.value = committed;
          userInput = committed;
          updateDefaultVisual();
          hint.textContent = next.length > maxLen ? '超過格數，請檢查輸入。' : '請切換日文鍵盤，保留假名，勿轉成漢字。';
          return;
        }
        committed = next;
        hint.textContent = defaultHint;
        if (raw !== next) ghost.value = next;
      }

      const isFirstValidInput = userInput.length === 0 && next.length > 0;
      if (next !== userInput) {
        userInput = next;
        updateDefaultVisual();
      }
      if (isFirstValidInput) {
        this._clearTimer('_ttsTimer');
        TTS.cancelPending();
      }
      if (isComposing) return;
      evaluate();
    };

    // Do not prevent normal insert/delete operations. Let WebKit update the real input
    // natively, then mirror its value to the visual boxes in the input event.
    ghost._beforeInputH = event => {
      if (this.state.showAnswer || evaluating) event.preventDefault();
    };
    ghost._inputH = event => applyNativeValue(event);
    ghost._compositionStartH = () => { composing = true; };
    ghost._compositionEndH = () => { composing = false; applyNativeValue(); };
    tools.onpointerdown = event => event.preventDefault();
    tools.onmousedown = event => event.preventDefault();
    tools.onclick = event => {
      const key = event.target.closest('[data-kana-key]')?.dataset.kanaKey;
      if (!key || evaluating || this.state.showAnswer) return;
      this._focusGhost();
      if (composing) {
        hint.textContent = '請先確認鍵盤上的假名，再使用輔助按鍵。';
        return;
      }
      if (key !== 'delete' && !/[ぁ-ゖァ-ヶ]$/.test(committed)) {
        hint.textContent = '請先輸入假名，再加上濁點或半濁點。';
        return;
      }
      ghost.value = key === 'delete' ? committed.slice(0, -1) : committed + key;
      applyNativeValue();
    };
    ghost._keydownH = event => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      if (userInput.length < maxLen) {
        hint.textContent = `還差 ${maxLen - userInput.length} 格，請檢查濁點或半濁點。`;
        event.preventDefault();
      } else if (evaluating && this._canQueueAdvance) {
        event.preventDefault();
        this._queuedAdvance = true;
      }
    };

    ghost.addEventListener('beforeinput', ghost._beforeInputH, { passive: false });
    ghost.addEventListener('input', ghost._inputH, { passive: true });
    ghost.addEventListener('compositionstart', ghost._compositionStartH, { passive: true });
    ghost.addEventListener('compositionend', ghost._compositionEndH, { passive: true });
    ghost.addEventListener('keydown', ghost._keydownH);

    ghost.style.pointerEvents = 'auto';
    wrap.style.cursor = 'text';
    wrap.onclick = event => {
      event.stopPropagation();
      this._focusGhost();
    };
    const quizArea = document.querySelector('.quiz-area');
    if (quizArea) quizArea.onclick = () => this._focusGhost();

    void Sound.unlock();
    this._focusGhost();
    updateDefaultVisual();
  },
  _checkAnswer(word, isCorrect, container, updateVisual) {
    const questionToken = this._questionToken;
    const isCurrentQuestion = () => questionToken === this._questionToken && this.state.words[this.state.currentIdx] === word;

    if (isCorrect) {
      // Start audio within the native input event, then move full-word colouring to
      // the next frame so the final typed letter is never delayed.
      this.state.waitingRetype = false;
      void Sound.playCorrect();
      requestAnimationFrame(() => {
        if (!isCurrentQuestion()) return;
        updateVisual('correct');
        requestAnimationFrame(() => {
          if (isCurrentQuestion()) this.showNextBtn(word, container);
        });
      });
    } else {
      void Sound.playWrong();
      requestAnimationFrame(() => { if (isCurrentQuestion()) updateVisual('wrong'); });
      if (!this.state.wrongWords.find(w => w.id === word.id)) {
        this.state.wrongWords.push(word);
        this._recordWrong(word);
      }
      this._clearTimer('_retryTimer');
      this._retryTimer = setTimeout(() => {
        this._retryTimer = null;
        if (!isCurrentQuestion()) return;
        this.buildLetterBoxes(word, container);
        if (!this.state.waitingRetype && !document.getElementById('show-answer-btn')) {
          const actionsEl = document.getElementById('quiz-actions');
          if (actionsEl) { const btn = document.createElement('button'); btn.className='btn-secondary'; btn.id='show-answer-btn'; btn.textContent='顯示答案'; btn.addEventListener('click',()=>this.showAnswer(word,container)); actionsEl.prepend(btn); }
        }
      }, 800);
    }
  },
  showAnswer(word, container) {
    this._clearQuestionTimers();
    // Invalidate any answer-colouring rAF queued by the final input event.
    const questionToken = ++this._questionToken;
    const state = this.state; state.showAnswer = true;
    // Count as wrong silently
    if (!state.wrongWords.find(w => w.id === word.id)) {
      state.wrongWords.push(word);
      this._recordWrong(word);
    }
    const correctStr = word.spelling.cells;
    const actionsEl  = document.getElementById('quiz-actions');
    const boxes      = document.querySelectorAll('.letter-box-vis');
    // Flash correct letters in red
    boxes.forEach((box,i) => {
      box.className = 'letter-box-vis wrong';
      box.textContent = correctStr[i] || '';
      box.toggleAttribute('data-mark', correctStr[i] === '゛' || correctStr[i] === '゜');
    });
    if (!actionsEl) return;
    actionsEl.innerHTML = `<div class="answer-reveal answer-reveal-wrong"><div class="revealed-word revealed-word-wrong">${escapeHTML(word.spelling.reading)}</div><div class="reveal-hint">請再輸入一次，濁點和半濁點各占一格</div></div>`;
    state.waitingRetype = true;
    // Keep input locked until rebuilding finishes. This removes the old 80 ms
    // window where fast retyping was accepted and then silently erased.
    this._answerTimer = setTimeout(() => {
      this._answerTimer = null;
      if (questionToken !== this._questionToken || state.words[state.currentIdx] !== word) return;
      state.showAnswer = false;
      this.buildLetterBoxes(word, container);
    }, 80);
  },
  showNextBtn(word, container) {
    const actionsEl = document.getElementById('quiz-actions');
    if (!actionsEl || this.state.words[this.state.currentIdx] !== word) return;
    if (this._ghost && this._enterNextH) {
      this._ghost.removeEventListener('keydown', this._enterNextH);
      this._enterNextH = null;
    }
    const isLast = this.state.currentIdx + 1 >= this.state.words.length;
    actionsEl.innerHTML = `<div class="correct-answer-row">${escapeHTML(word.english)}${word.english === word.spelling.reading ? '' : '（' + escapeHTML(word.spelling.reading) + '）'}</div><button class="btn-primary" id="next-btn">${isLast ? '查看結果 →' : '下一題 → (Enter)'}</button>`;
    let advanced = false;
    const doNext = () => {
      if (advanced) return;
      advanced = true;
      this._clearQuestionTimers();
      if (this._ghost && this._enterNextH) this._ghost.removeEventListener('keydown', this._enterNextH);
      this._enterNextH = null;
      this.state.currentIdx++;
      if (this.state.currentIdx >= this.state.words.length) {
        Router.quizActive = false;
        const ghost = document.getElementById('quiz-ghost-input');
        this._detachGhostHandlers(ghost);
        if (ghost) { ghost.style.pointerEvents='none'; ghost.blur(); ghost.remove(); }
        this._ghost = null;
        this.renderResult(container);
      } else {
        this.renderQuiz(container);
      }
    };
    const advanceWasQueued = this._queuedAdvance;
    this._queuedAdvance = false;
    this._canQueueAdvance = false;
    if (advanceWasQueued) {
      doNext();
      return;
    }
    document.getElementById('next-btn')?.addEventListener('click', doNext);
    this._enterNextH = (e) => { if (e.key==='Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); doNext(); } };
    if (this._ghost) {
      this._ghost.addEventListener('keydown', this._enterNextH);
      this._focusGhost();
    }
  },
  renderResult(container) {
    const state = this.state; const total = state.words.length; const wrongCount = state.wrongWords.length;
    const correctCount = total - wrongCount; const pct = total > 0 ? Math.round((correctCount/total)*100) : 0;
    state.phase = 'result';
    this._flushWrongCounts();
    const sessionDetails = state.wrongWords.map(w=>({english:w.english,partOfSpeech:w.partOfSpeech,chinese:w.chinese}));
    this._resultTimer = setTimeout(() => {
      this._resultTimer = null;
      void Sound.playResult(pct);
    }, 150);
    container.innerHTML = `
      <div class="result-view">
        <div class="result-score">
          <div class="result-circle"><div class="result-percent">${pct}%</div><div class="result-label">正確率</div></div>
          <div class="result-stats"><span class="stat-correct">✓ 正確 ${correctCount}</span><span style="color:var(--border)">|</span><span class="stat-wrong">✗ 錯誤 ${wrongCount}</span><span style="color:var(--border)">|</span><span>共 ${total} 題</span></div>
        </div>
        ${wrongCount > 0 ? `<div class="wrong-list-title">需要加強的單字（${wrongCount}個）</div>` : ''}
        ${wrongCount === 0 ? `<div style="text-align:center;padding:24px;color:var(--text-muted);font-weight:700">🎉 全部答對！太棒了！</div>`
          : state.wrongWords.map(w=>`
            <div class="wrong-word-card" data-id="${w.id}">
              <div class="wrong-word-en">${escapeHTML(w.english)}${w.english === w.spelling.reading ? '' : '（' + escapeHTML(w.spelling.reading) + '）'}</div>
              <div class="wrong-word-meta"><span class="wrong-word-pos">${escapeHTML(w.partOfSpeech || '')}</span><span class="wrong-word-zh">${escapeHTML(w.chinese)}</span></div>
              <button class="boost-btn ${DB.isBoosted(w.id)?'boosted':''}" data-boost="${w.id}">${DB.isBoosted(w.id)?'✓ 已加強練習':'⚡ 加入加強練習'}</button>
            </div>`).join('')}
        <div style="height:16px"></div>
        <button class="btn-primary" id="back-home-btn">回到主頁</button>
        <div style="height:8px"></div>
        <button class="btn-secondary" id="retry-btn">重新練習</button>
      </div>
    `;
    this._pendingSessionSave = () => DB.addPracticeSession(todayStr(), total, sessionDetails);
    this._sessionSaveTimer = setTimeout(() => this._persistPendingSession(), 0);
    container.querySelectorAll('[data-boost]').forEach(btn => btn.addEventListener('click', () => {
      const id = btn.dataset.boost; const isBoosted = DB.toggleBoost(id);
      btn.textContent = isBoosted?'✓ 已加強練習':'⚡ 加入加強練習'; btn.classList.toggle('boosted', isBoosted);
      showToast(isBoosted?'已加入加強練習清單':'已移除加強練習');
    }));
    document.getElementById('back-home-btn').addEventListener('click', () => Router.navigate('home'));
    document.getElementById('retry-btn').addEventListener('click', () => {
      this.cleanupQuiz();
      state.phase='setup';
      this.renderSetup(container);
    });
  }
};


// ===========================
// KANA HANDWRITING VIEW — iPad / Apple Pencil optimized
// ===========================
Views.kanaPractice = {
  engine: null,
  _viewportHandler: null,
  state: {
    script: 'hiragana', rows: ['all'], mode: 'trace', repeat: 1, weakOnly: false, layout: 'auto', autoSpeak: true,
    selection: 'random', items: [], initialTotal: 0, index: 0, results: [], scored: false
  },

  cleanup() {
    TTS.stop();
    this.engine?.destroy?.();
    this.engine = null;
    if (this._viewportHandler) {
      window.removeEventListener('resize', this._viewportHandler);
      window.removeEventListener('orientationchange', this._viewportHandler);
      window.visualViewport?.removeEventListener?.('resize', this._viewportHandler);
      this._viewportHandler = null;
    }
    document.documentElement.classList.remove('kana-view-active');
    Router.handwritingActive = false;
    resumeAppUpdateWhenSafe();
  },

  _resolveLayout() {
    const viewportWidth = window.visualViewport?.width || window.innerWidth || 0;
    const isTouchDevice = navigator.maxTouchPoints > 0 || window.matchMedia?.('(pointer: coarse)').matches;
    return resolveWritingLayout({
      preference: this.state.layout,
      viewportWidth,
      screenWidth: window.screen?.width || viewportWidth,
      screenHeight: window.screen?.height || window.innerHeight || viewportWidth,
      touch: isTouchDevice
    });
  },

  _layoutLabel() {
    return this._resolveLayout() === 'tablet' ? '目前自動套用：iPad 寬版' : '目前自動套用：iPhone 精簡版';
  },

  _applySessionLayout() {
    if (this.engine?.pointerId != null) { this._layoutPending = true; return; }
    this._layoutPending = false;
    const session = document.querySelector('.kana-session');
    const layout = this._resolveLayout();
    if (session && session.dataset.layout !== layout) session.dataset.layout = layout;
    const detected = document.getElementById('kana-layout-detected');
    if (detected && this.state.layout === 'auto') detected.textContent = this._layoutLabel();
  },

  _bindViewportLayout() {
    if (this._viewportHandler) {
      window.removeEventListener('resize', this._viewportHandler);
      window.removeEventListener('orientationchange', this._viewportHandler);
      window.visualViewport?.removeEventListener?.('resize', this._viewportHandler);
    }
    this._viewportHandler = () => this._applySessionLayout();
    window.addEventListener('resize', this._viewportHandler, { passive: true });
    window.addEventListener('orientationchange', this._viewportHandler, { passive: true });
    window.visualViewport?.addEventListener?.('resize', this._viewportHandler, { passive: true });
  },

  render(container) {
    this.cleanup();
    this.renderSetup(container);
  },

  renderSetup(container) {
    Router.handwritingActive = false;
    document.documentElement.classList.add('kana-view-active');
    Object.assign(this.state, DB.getKanaPracticePreferences());
    const summary = KanaProgress.getSummary();
    container.innerHTML = `
      <div class="kana-setup-page">
        <div class="section-header kana-page-header"><h1 class="section-title">練習</h1></div>
        ${renderPracticeModeSelector('kana')}
        <section class="kana-setup-card kana-setup-compact">
          <div class="kana-setup-heading">
            <div class="kana-setup-mark" aria-hidden="true">あ</div>
            <div><h2>五十音手寫練習</h2><p>描紅、臨摹或看拼音默寫，可逐字重複或自訂題數混合練習。</p></div>
          </div>
          <div class="kana-summary-grid kana-summary-strip" aria-label="五十音練習摘要">
            <div><strong>${summary.practiced}</strong><span>已練</span></div>
            <div><strong>${summary.mastered}</strong><span>熟練</span></div>
            <div><strong>${summary.averageScore}</strong><span>均分</span></div>
            <div><strong>${summary.attempts}</strong><span>次數</span></div>
          </div>
          ${mixedKanaSetupMarkup()}
          <div class="kana-setup-grid">
            <div class="option-group kana-compact-group kana-script-group" data-repeat-only>
              <div class="option-label">假名類型</div>
              <div class="option-chips kana-option-chips kana-script-options">
                <button class="chip ${this.state.script==='hiragana'?'selected':''}" data-kana-script="hiragana">平假名</button>
                <button class="chip ${this.state.script==='katakana'?'selected':''}" data-kana-script="katakana">片假名</button>
                <button class="chip ${this.state.script==='both'?'selected':''}" data-kana-script="both">兩者混合</button>
              </div>
            </div>
            <details class="option-group kana-compact-group kana-row-group kana-row-picker" data-repeat-only>
              <summary><span>選擇假名行</span><span class="kana-row-summary" id="kana-row-summary"></span></summary>
              <div class="kana-row-grid" id="kana-row-grid" role="group" aria-label="選擇要練習的五十音行">
                <button class="kana-row-chip ${this.state.rows.includes('all')?'selected':''}" type="button" data-kana-row="all" aria-pressed="${this.state.rows.includes('all')}">全部行</button>
                ${KANA_ROWS.map(row => `${kanaRowGroupHeading(row.id)}<button class="kana-row-chip ${this.state.rows.includes(row.id)?'selected':''}" type="button" data-kana-row="${row.id}" aria-pressed="${this.state.rows.includes(row.id)}">${kanaRowLabel(row.id, this.state.script)}</button>`).join('')}
              </div>
            </details>
            <div class="option-group kana-compact-group kana-mode-group">
              <div class="option-label">練習方式</div>
              <div class="kana-mode-grid">
                <button class="kana-mode-option ${this.state.mode==='trace'?'selected':''}" data-kana-mode="trace"><b>描紅</b><span>顯示底稿</span></button>
                <button class="kana-mode-option ${this.state.mode==='copy'?'selected':''}" data-kana-mode="copy"><b>臨摹</b><span>看字書寫</span></button>
                <button class="kana-mode-option ${this.state.mode==='recall'?'selected':''}" data-kana-mode="recall"><b>默寫</b><span>看拼音回想</span></button>
              </div>
            </div>
            <div class="option-group kana-compact-group kana-repeat-group" data-repeat-only>
              <div class="option-label">每個假名重複次數</div>
              <div class="kana-repeat-grid" role="group" aria-label="選擇每個假名的重複次數">
                ${KANA_REPEAT_OPTIONS.map(value => `<button type="button" class="kana-repeat-chip ${value===this.state.repeat?'selected':''}" data-kana-repeat="${value}" aria-pressed="${value===this.state.repeat}">${value} 次</button>`).join('')}
              </div>
              <div class="kana-repeat-summary" id="kana-repeat-summary"></div>
            </div>
          </div>
          <details class="kana-advanced-settings">
            <summary><b>更多設定</b><span>版面、發音與書寫工具</span></summary>
            <div class="kana-advanced-content">
              <div class="option-group kana-compact-group kana-layout-option-group">
                <div class="option-label">書寫版面</div>
                <div class="kana-layout-grid" role="group" aria-label="選擇書寫版面">
                  <button type="button" class="kana-layout-option ${this.state.layout==='auto'?'selected':''}" data-kana-layout="auto"><b>自動</b><span>依裝置調整</span></button>
                  <button type="button" class="kana-layout-option ${this.state.layout==='phone'?'selected':''}" data-kana-layout="phone"><b>iPhone</b><span>單欄精簡版</span></button>
                  <button type="button" class="kana-layout-option ${this.state.layout==='tablet'?'selected':''}" data-kana-layout="tablet"><b>iPad</b><span>大畫布寬版</span></button>
                </div>
                <div class="kana-layout-detected" id="kana-layout-detected">${this.state.layout === 'auto' ? this._layoutLabel() : '使用手動指定版面'}</div>
              </div>
              <label class="kana-weak-toggle"><input type="checkbox" id="kana-auto-speak" ${this.state.autoSpeak?'checked':''}><span>進入每一題時自動播放該假名發音</span></label>
              <label class="kana-weak-toggle" data-repeat-only><input type="checkbox" id="kana-weak-only" ${this.state.weakOnly?'checked':''}><span>優先練習尚未熟練的假名（最高分未達 80）</span></label>
              <p class="kana-device-tip">iPad 建議橫向使用 Apple Pencil；偵測到 Pencil 後會暫時忽略手掌觸碰。</p>
              <label class="kana-device-tip" for="kana-input-mode">書寫工具</label>
              <select id="kana-input-mode" aria-label="書寫工具">
                <option value="auto" ${this.state.inputMode === 'auto' ? 'selected' : ''}>自動辨識</option>
                <option value="pen" ${this.state.inputMode === 'pen' ? 'selected' : ''}>僅 Apple Pencil／觸控筆</option>
                <option value="touch" ${this.state.inputMode === 'touch' ? 'selected' : ''}>手指／滑鼠</option>
              </select>
              <label class="kana-weak-toggle"><input type="checkbox" id="kana-diagnostics" ${this.state.diagnostics ? 'checked' : ''}><span>顯示書寫診斷（排查卡頓時開啟）</span></label>
            </div>
          </details>
          <p class="kana-row-summary" id="mixed-writing-note" hidden>原定題目做完後，低於 80 分的題目各補練一次。</p>
          <button class="btn-primary kana-start-btn" id="kana-start-btn">開始手寫練習</button>
        </section>
      </div>`;

    bindPracticeModeSelector(container, 'kana');
    const persistPreferences = patch => DB.saveKanaPracticePreferences(patch);
    const getPracticePool = () => {
      if (this.state.questionMode === 'mixed') return mixedKanaPool(this.state.mixedRows);
      let pool = getKanaSet({ script: this.state.script, rows: this.state.rows });
      if (this.state.weakOnly) {
        const weakKeys = KanaProgress.getWeakKeys();
        const attemptedKeys = new Set(KanaProgress.getProgress().map(item => item.key));
        const weakPool = pool.filter(item => weakKeys.has(item.id) || !attemptedKeys.has(item.id));
        if (weakPool.length) pool = weakPool;
      }
      return pool;
    };
    const updateSetupUI = () => {
      container.querySelectorAll('[data-kana-script]').forEach(button => {
        const selected = button.dataset.kanaScript === this.state.script;
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
      container.querySelectorAll('[data-kana-row]').forEach(button => {
        button.textContent = kanaRowLabel(button.dataset.kanaRow, this.state.script);
        const selected = this.state.rows.includes(button.dataset.kanaRow);
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
      container.querySelectorAll('[data-kana-repeat]').forEach(button => {
        const selected = Number(button.dataset.kanaRepeat) === this.state.repeat;
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
      const selectedCount = getKanaSet({ script: this.state.script, rows: this.state.rows }).length;
      const practiceCount = getPracticePool().length;
      const totalQuestions = this.state.questionMode === 'mixed'
        ? (practiceCount ? this.state.mixedCount : 0) : practiceCount * this.state.repeat;
      const rowSummary = document.getElementById('kana-row-summary');
      if (rowSummary) {
        const rowText = practiceRowSelection(this.state.rows, this.state.script);
        rowSummary.textContent = `${rowText}・${selectedCount} 個假名`;
      }
      const repeatSummary = document.getElementById('kana-repeat-summary');
      if (repeatSummary) {
        const orderLabel = practiceCount > 1 ? '不連續隨機' : '單一假名重複';
        repeatSummary.textContent = `${this.state.weakOnly ? '弱項優先・' : ''}${practiceCount} 個假名 × ${this.state.repeat} 次 ＝ ${totalQuestions} 題・${orderLabel}`;
      }
      document.getElementById('mixed-writing-note').hidden = this.state.questionMode !== 'mixed';
      const startButton = document.getElementById('kana-start-btn');
      if (startButton) {
        startButton.disabled = totalQuestions === 0;
        startButton.textContent = totalQuestions ? `開始 ${totalQuestions} 題手寫練習` : '目前沒有可練習的假名';
      }
    };
    container.querySelectorAll('[data-kana-script]').forEach(button => button.addEventListener('click', () => {
      this.state.script = button.dataset.kanaScript;
      persistPreferences({ script: this.state.script });
      updateSetupUI();
    }));
    container.querySelectorAll('[data-kana-row]').forEach(button => button.addEventListener('click', () => {
      const row = button.dataset.kanaRow;
      if (row === 'all') {
        this.state.rows = ['all'];
      } else {
        const selected = new Set(this.state.rows.filter(value => value !== 'all'));
        if (selected.has(row)) selected.delete(row); else selected.add(row);
        this.state.rows = selected.size ? [...selected] : ['all'];
      }
      persistPreferences({ rows: this.state.rows });
      updateSetupUI();
    }));
    container.querySelectorAll('[data-kana-mode]').forEach(button => button.addEventListener('click', () => {
      container.querySelectorAll('[data-kana-mode]').forEach(item => item.classList.remove('selected'));
      button.classList.add('selected'); this.state.mode = button.dataset.kanaMode;
      persistPreferences({ mode: this.state.mode });
    }));
    container.querySelectorAll('[data-kana-repeat]').forEach(button => button.addEventListener('click', () => {
      this.state.repeat = Number(button.dataset.kanaRepeat);
      persistPreferences({ repeat: this.state.repeat });
      updateSetupUI();
    }));
    container.querySelectorAll('[data-kana-layout]').forEach(button => button.addEventListener('click', () => {
      container.querySelectorAll('[data-kana-layout]').forEach(item => item.classList.remove('selected'));
      button.classList.add('selected'); this.state.layout = button.dataset.kanaLayout;
      persistPreferences({ layout: this.state.layout });
      const detected = document.getElementById('kana-layout-detected');
      if (detected) detected.textContent = this.state.layout === 'auto' ? this._layoutLabel() : '使用手動指定版面';
    }));
    document.getElementById('kana-weak-only')?.addEventListener('change', event => {
      this.state.weakOnly = event.target.checked;
      persistPreferences({ weakOnly: this.state.weakOnly });
      updateSetupUI();
    });
    document.getElementById('kana-auto-speak')?.addEventListener('change', event => {
      this.state.autoSpeak = event.target.checked;
      persistPreferences({ autoSpeak: this.state.autoSpeak });
    });
    document.getElementById('kana-input-mode')?.addEventListener('change', event => {
      this.state.inputMode = event.target.value;
      persistPreferences({ inputMode: this.state.inputMode });
    });
    document.getElementById('kana-diagnostics')?.addEventListener('change', event => {
      this.state.diagnostics = event.target.checked;
      persistPreferences({ diagnostics: this.state.diagnostics });
    });
    bindMixedKanaSetup(container, this.state, persistPreferences, updateSetupUI);
    updateSetupUI();
    this._bindViewportLayout();
    document.getElementById('kana-start-btn')?.addEventListener('click', () => {
      void Sound.unlock();
      persistPreferences({
        script: this.state.script, rows: this.state.rows, mode: this.state.mode,
        repeat: this.state.repeat, weakOnly: this.state.weakOnly, layout: this.state.layout,
        autoSpeak: this.state.autoSpeak
      });
      const pool = getPracticePool();
      this.state.items = this.state.questionMode === 'mixed'
        ? buildMixedKanaPractice(pool, this.state.mixedCount) : buildRepeatedKanaPractice(pool, this.state.repeat);
      this.state.initialTotal = this.state.items.length;
      this.state.index = 0; this.state.results = []; this.state.scored = false;
      if (!this.state.items.length) { showToast('此條件沒有可練習的假名'); return; }
      Router.handwritingActive = true;
      this.renderWriter(container);
    });
  },

  renderWriter(container) {
    if (this.engine && this.engine.canvas === document.getElementById('kana-writing-canvas')) {
      this._resetWriterQuestion(container);
      return;
    }
    this.engine?.destroy?.(); this.engine = null;
    const kana = this.state.items[this.state.index];
    const total = this.state.items.length;
    const progress = Math.round(this.state.index / total * 100);
    const hideCharacter = this.state.mode === 'recall';
    this.state.scored = false;
    container.innerHTML = `
      <div class="kana-session" data-mode="${this.state.mode}" data-layout="${this._resolveLayout()}">
        <header class="kana-session-header">
          <button class="kana-back-btn" id="kana-exit-btn" type="button" aria-label="返回設定">‹</button>
          <div class="kana-session-progress"><span>${this._progressLabel()}</span><div><i style="width:${progress}%"></i></div></div>
          <span class="kana-mode-badge">${({trace:'描紅',copy:'臨摹',recall:'默寫'})[this.state.mode]}</span>
        </header>
        <div class="kana-session-body">
        <div class="kana-workspace">
          <aside class="kana-reference-card">
            <span class="kana-script-label">${kana.scriptLabel}・${kana.rowLabel}</span>
            <div class="kana-reference-character ${hideCharacter ? 'is-hidden' : ''}" id="kana-reference-character">${hideCharacter ? '？' : kana.character}</div>
            <strong class="kana-romaji">${escapeHTML(kana.romaji)}</strong>
            <span class="kana-stroke-count">標準 ${kana.strokes.length} 畫</span>
            <div class="kana-reference-actions">
              <button class="btn-secondary kana-small-btn" id="kana-listen-btn" type="button">${uiIcon('sound')} 發音</button>
              <button class="btn-secondary kana-small-btn" id="kana-animate-btn" type="button">${uiIcon('play')} 筆順</button>
              ${hideCharacter ? '<button class="btn-secondary kana-small-btn" id="kana-reveal-btn" type="button">顯示字形</button>' : ''}
            </div>
          </aside>
          <section class="kana-canvas-card">
            <div class="kana-canvas-caption"><span id="kana-stroke-live">請開始書寫</span><span>分數為本機輔助判定</span>${this.state.diagnostics ? '<small id="kana-diagnostic-status" aria-live="off">書寫診斷已開啟</small>' : ''}</div>
            <div class="kana-canvas-stage"><canvas class="kana-writing-canvas" id="kana-writing-canvas" aria-label="${kana.character} 手寫區"></canvas></div>
            <div class="kana-canvas-tools">
              <button type="button" id="kana-undo-btn">↶ 復原</button>
              <button type="button" id="kana-clear-btn">清除</button>
              <button type="button" id="kana-guide-btn">顯示筆畫</button>
            </div>
          </section>
        </div>
        <section class="kana-score-panel" id="kana-score-panel" aria-live="polite">
          <div class="kana-inline-metrics">
            <div class="kana-inline-total"><span>本題分數</span><b id="kana-score-value">—</b></div>
            <div><span>筆形</span><b id="kana-score-shape">— / 40</b></div>
            <div><span>畫數</span><b id="kana-score-count">— / 25</b></div>
            <div><span>方向</span><b id="kana-score-direction">— / 15</b></div>
            <div><span>起收筆</span><b id="kana-score-endpoints">— / 10</b></div>
            <div><span>配置</span><b id="kana-score-balance">— / 10</b></div>
          </div>
          <p class="kana-inline-feedback" id="kana-score-feedback">寫完後按「評分」，結果會直接顯示在這裡。</p>
        </section>
        </div>
        <div class="kana-session-actions"><button class="btn-primary" id="kana-score-btn">評分</button></div>
      </div>`;

    this._bindViewportLayout();
    const scrollContainer = document.getElementById('view-container');
    if (scrollContainer) scrollContainer.scrollTop = 0;

    const canvas = document.getElementById('kana-writing-canvas');
    this.engine = new HandwritingEngine(canvas, {
      inputMode: this.state.inputMode,
      diagnostics: this.state.diagnostics,
      onStrokeEnd: () => {
        if (this._layoutPending) requestAnimationFrame(() => this._applySessionLayout());
      },
      onDiagnostic: metrics => {
        const status = document.getElementById('kana-diagnostic-status');
        if (status) status.textContent = `事件 P95 ${metrics.handlerP95Ms.toFixed(1)}ms / P99 ${metrics.handlerP99Ms.toFixed(1)}ms・繪製 P95 ${metrics.drawP95Ms.toFixed(1)}ms・間隔 P95 ${metrics.inputGapP95Ms.toFixed(1)}ms・中斷 ${metrics.interruptions}・長任務 ${metrics.longTasks} 次（最長 ${metrics.maxLongTaskMs.toFixed(1)}ms；瀏覽器未支援時不計）`;
      },
      onChange: count => {
        const label = document.getElementById('kana-stroke-live');
        if (label) label.textContent = count ? `已寫 ${count} 畫` : '請開始書寫';
      }
    });
    this.engine.setMode(this.state.mode);
    this.engine.setKana(kana);

    document.getElementById('kana-undo-btn')?.addEventListener('click', () => { if (!this.state.scored) this.engine?.undo(); });
    document.getElementById('kana-clear-btn')?.addEventListener('click', () => { if (!this.state.scored) this.engine?.clear(); });
    document.getElementById('kana-guide-btn')?.addEventListener('click', () => this.engine?.revealGuide());
    document.getElementById('kana-animate-btn')?.addEventListener('click', () => this.engine?.animateGuide());
    document.getElementById('kana-listen-btn')?.addEventListener('click', () => TTS.speakKana(this.state.items[this.state.index].character));
    document.getElementById('kana-reveal-btn')?.addEventListener('click', event => {
      const reference = document.getElementById('kana-reference-character');
      if (reference) { reference.textContent = this.state.items[this.state.index].character; reference.classList.remove('is-hidden'); }
      this.engine?.revealGuide(); event.currentTarget.hidden = true;
    });
    document.getElementById('kana-exit-btn')?.addEventListener('click', () => {
      Modal.show(`<div class="modal-handle"></div><div class="modal-title">離開五十音書寫？</div><p style="color:var(--text-muted);font-size:14px;margin-bottom:16px">已評分的字會保留，尚未評分的字不會記錄。</p><div class="modal-actions"><button class="modal-btn-cancel" id="kana-stay">繼續書寫</button><button class="modal-btn-delete" id="kana-leave">離開</button></div>`);
      document.getElementById('kana-stay')?.addEventListener('click', () => Modal.hide());
      document.getElementById('kana-leave')?.addEventListener('click', () => { Modal.hide(); this.cleanup(); this.renderSetup(container); });
    });
    document.getElementById('kana-score-btn')?.addEventListener('click', event => {
      if (!this.state.scored) this.scoreCurrent(container, this.state.items[this.state.index], event.currentTarget);
      else if (this.state.index + 1 >= this.state.items.length) this._finishWriterSession(container);
      else { this.state.index += 1; this.renderWriter(container); }
    });

    // renderWriter is entered directly from the Start / Next user gesture, so
    // speaking here works reliably in iPhone and iPad standalone PWA mode.
    if (this.state.autoSpeak) TTS.speakKana(kana.character, 0.62, { immediate: true });
  },

  _progressLabel() {
    return this.state.questionMode === 'mixed'
      ? readingProgress('五十音手寫', this.state)
      : `五十音手寫 ${this.state.index + 1} / ${this.state.items.length}`;
  },

  _resetWriterQuestion(container) {
    const kana = this.state.items[this.state.index];
    this.state.scored = false;
    if (!this.state.autoSpeak) TTS.stop();
    this.engine.setKana(kana);
    const character = document.getElementById('kana-reference-character');
    character.textContent = this.state.mode === 'recall' ? '？' : kana.character;
    character.classList.toggle('is-hidden', this.state.mode === 'recall');
    container.querySelector('.kana-script-label').textContent = `${kana.scriptLabel}・${kana.rowLabel}`;
    container.querySelector('.kana-romaji').textContent = kana.romaji;
    container.querySelector('.kana-stroke-count').textContent = `標準 ${kana.strokes.length} 畫`;
    container.querySelector('.kana-session-progress > span').textContent = this._progressLabel();
    container.querySelector('.kana-session-progress i').style.width = `${Math.round(this.state.index / this.state.items.length * 100)}%`;
    this.engine.canvas.setAttribute('aria-label', `${kana.character} 手寫區`);
    const reveal = document.getElementById('kana-reveal-btn');
    if (reveal) reveal.hidden = false;
    this._updateInlineScore();
    document.getElementById('kana-score-btn').textContent = '評分';
    const session = container.querySelector('.kana-session');
    session?.classList.remove('is-scored');
    container.querySelector('.kana-session-actions').classList.remove('is-scored');
    const sessionBody = container.querySelector('.kana-session-body');
    if (sessionBody) sessionBody.scrollTop = 0;
    if (this.state.autoSpeak) TTS.speakKana(kana.character, 0.62, { immediate: true });
  },

  scoreCurrent(container, kana, button) {
    if (this.state.scored || !this.engine) return;
    if (this.engine.pointerId != null) { showToast('請先抬起筆或手指再評分'); return; }
    const result = this.engine.score();
    if (!result.strokeCount) { showToast('請先寫下假名再評分'); return; }
    this.state.scored = true;
    void (result.score >= 80 ? Sound.playCorrect() : Sound.playWrong());
    this.state.results.push({ kana, ...result });
    const mixed = this.state.questionMode === 'mixed';
    if (mixed && result.score < 80 && this.state.index < this.state.initialTotal) this.state.items.push(kana);
    KanaProgress.recordAttempt(kana, result, this.state.mode);
    recordStudyActivity(STUDY_ACTIVITY_TYPES.KANA_HANDWRITING, `kana:${kana.id}:${Date.now()}`);
    const isLast = this.state.index + 1 >= this.state.items.length;
    const average = isLast ? Math.round(this.state.results.reduce((sum, item) => sum + item.score, 0) / this.state.results.length) : 0;
    const mastered = isLast ? this.state.results.filter(item => item.score >= 80).length : 0;
    this._updateInlineScore(result, isLast ? { average, mastered, total: this.state.results.length } : null);
    const startsReview = mixed && !isLast && this.state.index + 1 === this.state.initialTotal;
    button.textContent = isLast ? '查看練習總結' : startsReview ? '開始錯題補練' : '下一個假名';
    const progressLabel = container.querySelector('.kana-session-progress > span');
    if (mixed && progressLabel) progressLabel.textContent = this._progressLabel();
    const session = container.querySelector('.kana-session');
    session?.classList.add('is-scored');
    container.querySelector('.kana-session-actions')?.classList.add('is-scored');
    // Update values only: never navigate, rebuild/resize the canvas, or scroll
    // after scoring. The score region already occupies its final space.
    if (isLast) GDrive.scheduleStudyStreakSync(900);
  },

  _updateInlineScore(result = null, completion = null) {
    const values = {
      'value': result ? `${result.score} 分` : '—',
      'shape': `${result?.shape ?? '—'} / 40`,
      'count': `${result?.strokeCountScore ?? '—'} / 25`,
      'direction': `${result?.direction ?? '—'} / 15`,
      'endpoints': `${result?.endpoints ?? '—'} / 10`,
      'balance': `${result?.balance ?? '—'} / 10`
    };
    for (const [key, value] of Object.entries(values)) {
      const field = document.getElementById(`kana-score-${key}`);
      if (field) field.textContent = value;
    }
    const feedback = document.getElementById('kana-score-feedback');
    if (feedback) feedback.textContent = completion
      ? `五十音手寫完成（${completion.total} 題）\n平均 ${completion.average} 分・${completion.mastered} 題達 80 分。請按下方查看完整總結。`
      : !result ? '寫完後按「評分」，結果會直接顯示在這裡。'
      : result.score >= 80 ? '字形與畫數表現良好！筆順請再對照示範確認。'
      : result.score >= 60 ? '已接近標準，請對照淡藍色筆畫再練一次。'
      : '建議播放筆順動畫，留意起筆位置與筆畫順序。';
    for (const id of ['kana-undo-btn', 'kana-clear-btn']) {
      const tool = document.getElementById(id);
      if (tool) tool.disabled = !!result;
    }
  },

  _finishWriterSession(container) {
    this.renderResult(container);
  },

  renderResult(container) {
    this.cleanup();
    const results = Array.isArray(this.state.results) ? this.state.results : [];
    if (!results.length) { this.renderSetup(container); return; }
    const total = results.length;
    const average = Math.round(results.reduce((sum, item) => sum + Number(item.score || 0), 0) / total);
    const mastered = results.filter(item => Number(item.score || 0) >= 80).length;
    const highest = Math.max(...results.map(item => Number(item.score || 0)));
    const needsPractice = total - mastered;
    const initialTotal = this.state.questionMode === 'mixed' ? this.state.initialTotal : total;
    const reviewTotal = total - initialTotal;
    const resultCount = reviewTotal ? `原定 ${initialTotal} 題 ＋ 補練 ${reviewTotal} 題` : `${total} 題`;
    const modeLabel = ({ trace: '描紅', copy: '臨摹', recall: '默寫' })[this.state.mode] || '手寫';
    container.innerHTML = `
      <div class="kana-result-page">
        <section class="kana-result-view kana-handwriting-result" aria-labelledby="kana-result-title">
          <span class="kana-result-mark">練習完成</span>
          <h1 id="kana-result-title">五十音手寫總結</h1>
          <p class="kana-result-context">${escapeHTML(modeLabel)}・${resultCount}</p>
          <div class="kana-result-summary kana-handwriting-summary" aria-label="本次手寫練習摘要">
            <div><strong>${average}</strong><span>平均分數</span></div>
            <div><strong>${mastered}/${total}</strong><span>達 80 分</span></div>
            <div><strong>${highest}</strong><span>最高分數</span></div>
            <div><strong>${needsPractice}</strong><span>需要加強</span></div>
          </div>
          <h2 class="kana-result-list-title">每題成績</h2>
          <div class="kana-result-list kana-handwriting-result-list" tabindex="0" aria-label="每題手寫成績，可上下捲動">
            ${results.map((item, index) => {
              const score = Number(item.score || 0);
              return `<div>
                <b>${escapeHTML(item.kana?.character || '—')}</b>
                <span>${index < initialTotal ? `第 ${index + 1} 題` : `補練 ${index - initialTotal + 1}`}・${escapeHTML(item.kana?.romaji || '')}</span>
                <strong class="${score >= 80 ? 'is-mastered' : ''}">${score}</strong>
              </div>`;
            }).join('')}
          </div>
          <div class="kana-result-actions">
            <button class="btn-primary" id="kana-result-retry" type="button">再練一次</button>
            <button class="btn-secondary" id="kana-result-back" type="button">返回練習設定</button>
          </div>
        </section>
      </div>`;
    const scrollContainer = document.getElementById('view-container');
    if (scrollContainer) scrollContainer.scrollTop = 0;
    document.getElementById('kana-result-retry')?.addEventListener('click', () => {
      if (this.state.questionMode === 'mixed') {
        this.state.items = buildMixedKanaPractice(mixedKanaPool(this.state.mixedRows), this.state.mixedCount);
      } else {
        const uniquePool = [...new Map(this.state.items.map(item => [item.id, item])).values()];
        this.state.items = buildRepeatedKanaPractice(uniquePool, this.state.repeat);
      }
      this.state.initialTotal = this.state.items.length;
      this.state.index = 0;
      this.state.results = [];
      this.state.scored = false;
      if (!this.state.items.length) { this.renderSetup(container); return; }
      Router.handwritingActive = true;
      this.renderWriter(container);
    });
    document.getElementById('kana-result-back')?.addEventListener('click', () => this.renderSetup(container));
  }
};


// ===========================
// KANA READING VIEW — kana to romaji practice
// ===========================
Views.kanaReadingPractice = {
  title: '五十音讀音',
  state: {
    script: 'hiragana', rows: ['all'], repeat: 1,
    items: [], initialTotal: 0, index: 0, results: [], answered: false, transitioning: false
  },
  _advanceTimer: null,

  cleanup() {
    if (this._advanceTimer !== null) {
      clearTimeout(this._advanceTimer);
      this._advanceTimer = null;
    }
    TTS.stop();
    Router.quizActive = false;
    resumeAppUpdateWhenSafe();
  },

  _focusAnswerInput(input) {
    if (!input?.isConnected || input.disabled) return false;
    const focus = () => {
      if (!input?.isConnected || input.disabled || document.activeElement === input) return;
      try { input.focus({ preventScroll: true }); }
      catch { input.focus(); }
      try {
        const end = input.value.length;
        input.setSelectionRange(end, end);
      } catch {}
    };
    // The first focus must stay synchronous with Start／Next. iOS only opens the
    // software keyboard when focus is part of the user's current tap or key event.
    focus();
    // Desktop browsers and a few iPadOS transitions may replace the active element
    // during layout. Retry only when the synchronous focus did not stick.
    requestAnimationFrame(() => {
      if (document.activeElement !== input) focus();
    });
    return document.activeElement === input;
  },

  render(container) {
    this.cleanup();
    this.renderSetup(container);
  },

  renderSetup(container) {
    Object.assign(this.state, DB.getKanaReadingPreferences());
    this.state.items = [];
    this.state.initialTotal = 0;
    this.state.index = 0;
    this.state.results = [];
    this.state.lastFeedback = '';
    this.state.answered = false;
    const summary = KanaReadingProgress.getSummary();
    container.innerHTML = `
      <div class="kana-reading-page kana-setup-page practice-compact-page">
        <div class="section-header kana-page-header practice-page-header"><h1 class="section-title">練習</h1></div>
        ${renderPracticeModeSelector('kanaReading')}
        <section class="kana-reading-setup-card kana-setup-card kana-setup-compact practice-compact-card">
          <div class="kana-setup-heading">
            <div class="kana-setup-mark" aria-hidden="true">A</div>
            <div><h2>五十音讀音練習</h2><p>看平假名或片假名，輸入對應的羅馬拼音。例如看到「あ」，輸入「a」。</p></div>
          </div>
          <div class="kana-summary-grid kana-summary-strip" aria-label="五十音讀音練習摘要">
            <div><strong>${summary.practiced}</strong><span>已練</span></div>
            <div><strong>${summary.correct}</strong><span>答對</span></div>
            <div><strong>${summary.accuracy}%</strong><span>含補練正確率</span></div>
            <div><strong>${summary.attempts}</strong><span>總題數</span></div>
          </div>
          ${mixedKanaSetupMarkup({ allowWeak: true })}
          <div class="kana-setup-grid kana-reading-setup-grid">
            <div class="option-group kana-compact-group kana-script-group" data-repeat-only>
              <div class="option-label">假名類型</div>
              <div class="option-chips kana-option-chips kana-script-options">
                <button class="chip ${this.state.script==='hiragana'?'selected':''}" type="button" data-reading-script="hiragana">平假名</button>
                <button class="chip ${this.state.script==='katakana'?'selected':''}" type="button" data-reading-script="katakana">片假名</button>
                <button class="chip ${this.state.script==='both'?'selected':''}" type="button" data-reading-script="both">兩者混合</button>
              </div>
            </div>
            <details class="option-group kana-compact-group kana-row-group kana-row-picker" data-repeat-only>
              <summary><span>選擇假名行</span><span class="kana-row-summary" id="kana-reading-row-summary"></span></summary>
              <div class="kana-row-grid kana-row-grid-compact" role="group" aria-label="選擇五十音行">
                <button class="kana-row-chip ${this.state.rows.includes('all')?'selected':''}" type="button" data-reading-row="all" aria-pressed="${this.state.rows.includes('all')}">全部行</button>
                ${KANA_ROWS.map(row => `${kanaRowGroupHeading(row.id)}<button class="kana-row-chip ${this.state.rows.includes(row.id)?'selected':''}" type="button" data-reading-row="${row.id}" aria-pressed="${this.state.rows.includes(row.id)}">${kanaRowLabel(row.id, this.state.script)}</button>`).join('')}
              </div>
            </details>
            <div class="option-group kana-compact-group kana-repeat-group" data-repeat-only>
              <div class="option-label">每字練習次數</div>
              <div class="kana-repeat-grid" role="group" aria-label="選擇每個假名的練習次數">
                ${KANA_REPEAT_OPTIONS.map(value => `<button type="button" class="kana-repeat-chip ${value===this.state.repeat?'selected':''}" data-reading-repeat="${value}" aria-pressed="${value===this.state.repeat}">${value} 次</button>`).join('')}
              </div>
              <div class="kana-repeat-summary" id="kana-reading-repeat-summary"></div>
            </div>
          </div>
          <p class="kana-row-summary" id="repeat-reading-note" hidden>答錯的題目會追加到尾端補練；補練再答錯也會追加，總題數會隨之增加。</p>
          <p class="kana-row-summary" id="mixed-reading-note" hidden>答錯時會顯示正確拼音，原定題目做完後，答錯的題目各補練一次。</p>
          <p class="kana-row-summary" id="weak-reading-note" role="status" hidden></p>
          <button class="btn-primary kana-start-btn" id="kana-reading-start-btn">開始讀音練習</button>
        </section>
      </div>`;

    bindPracticeModeSelector(container, 'kanaReading');
    const getPracticePool = () => {
      const { questionMode, mixedRows, script, rows } = this.state;
      if (questionMode === 'mixed') return mixedKanaPool(mixedRows);
      const pool = getKanaSet({ script, rows });
      if (questionMode !== 'weak') return pool;
      const weakKeys = KanaReadingProgress.getWeakKeys();
      return pool.filter(kana => weakKeys.has(kana.id));
    };
    const updateSetupUI = () => {
      container.querySelectorAll('[data-reading-script]').forEach(button => {
        const selected = button.dataset.readingScript === this.state.script;
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
      container.querySelectorAll('[data-reading-row]').forEach(button => {
        button.textContent = kanaRowLabel(button.dataset.readingRow, this.state.script);
        const selected = this.state.rows.includes(button.dataset.readingRow);
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
      container.querySelectorAll('[data-reading-repeat]').forEach(button => {
        const selected = Number(button.dataset.readingRepeat) === this.state.repeat;
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
      const pool = getPracticePool();
      const weak = this.state.questionMode === 'weak';
      const total = this.state.questionMode === 'mixed'
        ? (pool.length ? this.state.mixedCount : 0) : pool.length * this.state.repeat;
      const rowLabel = practiceRowSelection(this.state.rows, this.state.script);
      const rowSummary = document.getElementById('kana-reading-row-summary');
      if (rowSummary) rowSummary.textContent = `${rowLabel}・${pool.length} 個${weak ? '弱項' : '假名'}`;
      const repeatSummary = document.getElementById('kana-reading-repeat-summary');
      if (repeatSummary) repeatSummary.textContent = `${pool.length} 個假名 × ${this.state.repeat} 次 ＝ ${total} 題${pool.length>1?'・不連續隨機':''}`;
      document.getElementById('repeat-reading-note').hidden = this.state.questionMode !== 'repeat';
      document.getElementById('mixed-reading-note').hidden = this.state.questionMode !== 'mixed';
      const weakNote = document.getElementById('weak-reading-note');
      weakNote.hidden = !weak;
      if (weak) {
        const target = KANA_READING_ACCURACY_TARGET;
        weakNote.textContent = pool.length
          ? `只抽已練過、正確率低於 ${target}% 的假名。原題答錯會在最後補練一次。`
          : summary.attempts
            ? `此範圍沒有正確率低於 ${target}% 的已練假名，可以改選假名類型或行別。`
            : '還沒有五十音讀音紀錄。先練習逐字重複或混合練習，這裡就會依成績挑出弱項。';
      }
      const start = document.getElementById('kana-reading-start-btn');
      if (start) {
        start.disabled = !total;
        start.textContent = total ? `開始 ${total} 題${weak ? '弱項' : '讀音'}練習` : weak ? '此範圍沒有弱項題目' : '目前沒有可練習的假名';
      }
    };
    container.querySelectorAll('[data-reading-script]').forEach(button => button.addEventListener('click', () => {
      this.state.script = button.dataset.readingScript;
      DB.saveKanaReadingPreferences({ script: this.state.script });
      updateSetupUI();
    }));
    container.querySelectorAll('[data-reading-row]').forEach(button => button.addEventListener('click', () => {
      const row = button.dataset.readingRow;
      if (row === 'all') this.state.rows = ['all'];
      else {
        const selected = new Set(this.state.rows.filter(value => value !== 'all'));
        if (selected.has(row)) selected.delete(row); else selected.add(row);
        this.state.rows = selected.size ? [...selected] : ['all'];
      }
      DB.saveKanaReadingPreferences({ rows: this.state.rows });
      updateSetupUI();
    }));
    container.querySelectorAll('[data-reading-repeat]').forEach(button => button.addEventListener('click', () => {
      this.state.repeat = Number(button.dataset.readingRepeat);
      DB.saveKanaReadingPreferences({ repeat: this.state.repeat });
      updateSetupUI();
    }));
    document.getElementById('kana-reading-start-btn')?.addEventListener('click', () => {
      void Sound.unlock();
      const pool = getPracticePool();
      this.state.items = this.state.questionMode === 'mixed'
        ? buildMixedKanaPractice(pool, this.state.mixedCount) : buildRepeatedKanaPractice(pool, this.state.repeat);
      this.state.initialTotal = this.state.items.length;
      if (!this.state.items.length) {
        updateSetupUI();
        showToast('此條件沒有可練習的假名');
        return;
      }
      this.state.index = 0;
      this.state.results = [];
      this.state.lastFeedback = '';
      this.state.answered = false;
      this.state.transitioning = false;
      DB.saveKanaReadingPreferences({ script: this.state.script, rows: this.state.rows, repeat: this.state.repeat });
      Router.quizActive = true;
      this.renderQuestion(container);
    });
    bindMixedKanaSetup(container, this.state, patch => DB.saveKanaReadingPreferences(patch), updateSetupUI);
    updateSetupUI();
  },

  renderQuestion(container) {
    container.innerHTML = `
      <div class="kana-reading-session">
        <header class="kana-session-header">
          <button class="kana-back-btn" id="kana-reading-exit-btn" type="button" aria-label="離開讀音練習">‹</button>
          <div class="kana-session-progress"><span id="kana-reading-progress-text"></span><div><i id="kana-reading-progress-fill"></i></div></div>
        </header>
        <section class="kana-reading-question-card">
          <div class="kana-reading-character" id="kana-reading-character"></div>
          <p>輸入羅馬拼音，按鍵盤「下一個／換行」送出並自動換題</p>
          <form class="kana-reading-answer-form" id="kana-reading-answer-form">
            <input id="kana-reading-answer" type="text" inputmode="text" lang="en" enterkeyhint="next" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="8" aria-label="輸入假名的羅馬拼音" placeholder="例如：a">
            <button class="btn-primary" id="kana-reading-submit" type="submit">送出並下一題</button>
          </form>
          <div class="kana-reading-feedback" id="kana-reading-feedback" role="status" aria-live="polite"></div>
          <button class="btn-secondary kana-reading-listen" id="kana-reading-listen" type="button">${uiIcon('sound')} 播放假名發音</button>
        </section>
      </div>`;
    const input = document.getElementById('kana-reading-answer');
    const form = document.getElementById('kana-reading-answer-form');
    input?.addEventListener('beforeinput', event => {
      if (this.state.transitioning) event.preventDefault();
    });
    input?.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      form?.requestSubmit();
    });
    document.getElementById('kana-reading-listen')?.addEventListener('click', () => {
      const kana = this.state.items[this.state.index];
      if (kana?.character === 'ッ') { showToast('小促音沒有單獨讀音；本題以 xtsu 或 ltsu 識別。', 4000); return; }
      if (kana) TTS.speakKana(kana.character, 0.62, { immediate: true });
    });
    document.getElementById('kana-reading-exit-btn')?.addEventListener('click', () => {
      Modal.show(`<div class="modal-handle"></div><div class="modal-title">離開${this.title}練習？</div><p style="color:var(--text-muted);font-size:14px;margin-bottom:16px">已完成的題目會保留，這次未完成的進度不列入測驗結果。</p><div class="modal-actions"><button class="modal-btn-cancel" id="kana-reading-stay">繼續練習</button><button class="modal-btn-delete" id="kana-reading-leave">離開</button></div>`);
      document.getElementById('kana-reading-stay')?.addEventListener('click', () => Modal.hide());
      document.getElementById('kana-reading-leave')?.addEventListener('click', () => { Modal.hide(); this.cleanup(); this.renderSetup(container); });
    });
    form?.addEventListener('submit', event => {
      event.preventDefault();
      this._submitCurrentAnswer(container);
      this._focusAnswerInput(input);
    });
    this._paintCurrentQuestion();
    this._focusAnswerInput(input);
  },

  _paintCurrentQuestion() {
    const kana = this.state.items[this.state.index];
    const total = this.state.items.length;
    if (!kana || !total) return;
    const progress = Math.round(this.state.index / total * 100);
    const isLast = this.state.index + 1 >= total;
    this.state.answered = false;
    this.state.transitioning = false;
    const progressText = document.getElementById('kana-reading-progress-text');
    const progressFill = document.getElementById('kana-reading-progress-fill');
    const character = document.getElementById('kana-reading-character');
    const input = document.getElementById('kana-reading-answer');
    const submit = document.getElementById('kana-reading-submit');
    const feedback = document.getElementById('kana-reading-feedback');
    if (progressText) progressText.textContent = readingProgress(this.title, this.state);
    if (progressFill) progressFill.style.width = `${progress}%`;
    if (document.getElementById('app')?.classList.contains('practice-keyboard')) document.getElementById('view-container').scrollTop = 0;
    if (character) {
      character.textContent = kana.character;
      character.classList.toggle('is-small-tsu', kana.character === 'ッ');
      character.setAttribute('aria-label', `題目 ${kana.character}`);
    }
    if (input) {
      input.value = '';
      input.placeholder = kana.character === 'ッ' ? '小促音輸入：xtsu 或 ltsu' : '例如：a';
      input.disabled = false;
      input.setAttribute('aria-label', `輸入 ${kana.character} 的羅馬拼音`);
      input.setAttribute('enterkeyhint', 'next');
    }
    const listen = document.getElementById('kana-reading-listen');
    if (listen) listen.hidden = kana.character === 'ッ';
    if (submit) {
      submit.disabled = false;
      const singleReview = ['mixed', 'weak'].includes(this.state.questionMode);
      submit.textContent = singleReview && this.state.index + 1 === this.state.initialTotal
        ? '送出答案' : isLast ? (singleReview ? '送出並完成' : '送出答案（答對後完成）') : '送出並下一題';
    }
    if (feedback) feedback.innerHTML = this.state.lastFeedback || '';
  },

  _submitCurrentAnswer(container) {
    if (this.state.transitioning) return;
    const kana = this.state.items[this.state.index];
    const total = this.state.items.length;
    const input = document.getElementById('kana-reading-answer');
    const submit = document.getElementById('kana-reading-submit');
    if (!kana || !input || !total) return;
      const checked = checkKanaReadingAnswer(kana, input?.value || '');
      if (!checked.normalized) { showToast('請先輸入羅馬拼音'); this._focusAnswerInput(input); return; }
      this.state.answered = true;
      this.state.transitioning = true;
      const result = { kana, answer: checked.normalized, correct: checked.correct };
      this.state.results.push(result);
      const singleReview = ['mixed', 'weak'].includes(this.state.questionMode);
      const queued = !checked.correct && (!singleReview || this.state.index < this.state.initialTotal);
      if (queued) this.state.items.push({ ...kana });
      const updatedTotal = this.state.items.length;
      const progressText = document.getElementById('kana-reading-progress-text');
      const progressFill = document.getElementById('kana-reading-progress-fill');
      if (progressText) progressText.textContent = readingProgress(this.title, this.state);
      if (progressFill) progressFill.style.width = `${Math.round((this.state.index + 1) / updatedTotal * 100)}%`;
      void (checked.correct ? Sound.playCorrect() : Sound.playWrong());
      KanaReadingProgress.recordAttempt(kana, checked.normalized, checked.correct);
      const feedback = document.getElementById('kana-reading-feedback');
      this.state.lastFeedback = readingFeedback(result, kana.character, checked.expected, queued ? updatedTotal - this.state.initialTotal : null);
      if (feedback) feedback.innerHTML = this.state.lastFeedback;
      if (submit) {
        submit.disabled = true;
        submit.textContent = this.state.index + 1 >= updatedTotal ? '正在完成…' : '正在前往下一題…';
      }
      // Keep the same input element focused. Replacing or disabling it makes iOS
      // dismiss the keyboard, which forced the learner to tap and scroll each time.
    if (this.state.index + 1 >= this.state.items.length) {
      this._advanceTimer = setTimeout(() => { this._advanceTimer = null; this.renderResult(container); }, 250);
    } else {
      this.state.index += 1;
      this._paintCurrentQuestion();
      this._focusAnswerInput(input);
    }
  },

  renderResult(container) {
    Router.quizActive = false;
    const results = this.state.results;
    const firstAttempt = firstAttemptSummary(results, this.state.initialTotal);
    const correct = results.filter(item => item.correct).length;
    const score = results.length ? Math.round(correct / results.length * 100) : 0;
    const wrong = results.filter(item => !item.correct);
    setTimeout(() => { void Sound.playResult(score); }, 150);
    recordStudyActivity(STUDY_ACTIVITY_TYPES.KANA_READING, `kana-reading:${todayStr()}:${Date.now()}`);
    GDrive.scheduleStudyStreakSync(350);
    container.innerHTML = `
      <div class="kana-reading-result-view">
        <div class="kana-result-mark">${score >= 80 ? '上手！' : score >= 60 ? '進步中' : '再練習'}</div>
        <h1>${this.state.questionMode === 'weak' ? '五十音弱項練習' : this.title}完成</h1>
        <p>原定 ${this.state.initialTotal} 題 ＋ 錯題補練 ${results.length - this.state.initialTotal} 題 ＝ 完成 ${results.length} 題</p>
        <div class="kana-result-summary"><div><strong>${score}</strong><span>正確率</span></div><div><strong>${correct}/${results.length}</strong><span>答對題數</span></div></div><p class="first-attempt-summary">首次作答：${firstAttempt.correct}/${firstAttempt.total} 題答對（${firstAttempt.accuracy}%）</p>
        ${this.renderAnswerReview ? this.renderAnswerReview(results, wrong) : wrong.length ? `<section class="kana-reading-wrong-list"><h2>${['mixed', 'weak'].includes(this.state.questionMode) ? '本回錯題' : '需要加強'}</h2>${wrong.map(item => `<div><b>${escapeHTML(item.kana.character)}</b><span>你的答案：${escapeHTML(item.answer)}</span><strong>${escapeHTML(item.kana.romaji)}</strong></div>`).join('')}</section>` : '<div class="kana-reading-perfect">🎉 全部答對！</div>'}
        <button class="btn-primary" id="kana-reading-again">再練一次</button>
        <button class="btn-secondary" id="kana-reading-home">回到主頁</button>
      </div>`;
    this.bindAnswerReview?.();
    document.getElementById('kana-reading-again')?.addEventListener('click', () => this.renderSetup(container));
    document.getElementById('kana-reading-home')?.addEventListener('click', () => Router.navigate('home'));
    refreshStudyStreakUI();
    resumeAppUpdateWhenSafe();
  }
};

Views.similarKanaPractice = Object.assign(Object.create(Views.kanaReadingPractice), {
  title: '相似字形讀音',
  state: { items: [], initialTotal: 0, index: 0, results: [], repeat: 1, transitioning: false },
  _advanceTimer: null,
  renderAnswerReview(results, wrong) {
    this.reviewRows = results.map((result, index) => ({ result, number: index + 1 }));
    this.reviewPage = 0;
    return `<section class="similar-result-list" aria-labelledby="similar-review-title">
      <header class="similar-review-header"><h2 id="similar-review-title" tabindex="-1">本次作答總表（含補練）</h2>
        ${wrong.length ? `<label><input type="checkbox" id="similar-wrong-only">只看錯題（${wrong.length}）</label>` : ''}</header>
      <div id="similar-review-rows">${this.reviewRowsHTML(this.reviewRows)}</div>
      <nav class="list-pagination" id="similar-review-pages" aria-label="本次作答總表分頁" ${results.length <= 20 ? 'hidden' : ''}>
        <button type="button" id="similar-review-prev" disabled>上一頁</button>
        <span id="similar-review-count" role="status">第 1／${Math.ceil(results.length / 20)} 頁</span>
        <button type="button" id="similar-review-next">下一頁</button>
      </nav></section>`;
  },
  reviewRowsHTML(rows) {
    const start = this.reviewPage * 20;
    return rows.slice(start, start + 20).map(({ result, number }) => `
      <div class="similar-result-row ${result.correct ? 'is-correct' : 'is-wrong'}">
        <b lang="ja">${number}. ${escapeHTML(result.kana.character)}</b>
        <span>${result.correct ? '答對' : '答錯'}・你的答案：${escapeHTML(result.answer)}</span>
        <strong>正確：${escapeHTML(result.kana.romaji)}${result.kana.character === 'ッ' ? '（小促音輸入碼）' : ''}</strong>
      </div>`).join('');
  },
  bindAnswerReview() {
    const pages = document.getElementById('similar-review-pages');
    if (!pages) return;
    const filter = document.getElementById('similar-wrong-only');
    const prev = document.getElementById('similar-review-prev');
    const next = document.getElementById('similar-review-next');
    const update = () => {
      const rows = filter?.checked ? this.reviewRows.filter(row => !row.result.correct) : this.reviewRows;
      const count = Math.ceil(rows.length / 20);
      document.getElementById('similar-review-rows').innerHTML = this.reviewRowsHTML(rows);
      document.getElementById('similar-review-count').textContent = `第 ${this.reviewPage + 1}／${count} 頁`;
      pages.hidden = count <= 1;
      prev.disabled = this.reviewPage === 0;
      next.disabled = this.reviewPage + 1 >= count;
    };
    filter?.addEventListener('change', () => { this.reviewPage = 0; update(); });
    const move = offset => {
      this.reviewPage += offset;
      update();
      const heading = document.getElementById('similar-review-title');
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: 'start' });
    };
    prev.addEventListener('click', () => move(-1));
    next.addEventListener('click', () => move(1));
  },
  renderSetup(container) {
    this.cleanup();
    const repeat = DB.getKanaReadingPreferences().repeat;
    Object.assign(this.state, { repeat, items: [], initialTotal: 0, index: 0, results: [], lastFeedback: '', answered: false, transitioning: false });
    container.innerHTML = `<div class="kana-setup-page practice-compact-page">
      <div class="section-header"><h1 class="section-title">練習</h1></div>
      ${renderPracticeModeSelector('similarKana')}
      <section class="kana-setup-card kana-setup-compact">
        <div class="kana-setup-heading"><div class="kana-setup-mark" aria-hidden="true">あ</div><div><h2>相似字形讀音練習</h2><p>平假名與片假名混合，辨認字形並輸入羅馬拼音。</p></div></div>
        <div class="option-label">相似字形組合（全部混合出題）</div>
        <div class="similar-group-grid">${SIMILAR_KANA_GROUPS.map(group => `<div lang="ja">${[...group].join('・')}</div>`).join('')}</div>
        <p class="kana-row-summary">重複出現在不同組的字只計一次，共 ${similarKanaPool().length} 個字形。每輪全部練到，順序隨機且相同字形不相鄰。</p>
        <div class="option-label">每個字形練習次數</div>
        <div class="kana-repeat-grid">${KANA_REPEAT_OPTIONS.map(n => `<button type="button" class="kana-repeat-chip ${n===repeat?'selected':''}" data-similar-repeat="${n}" aria-pressed="${n===repeat}">${n} 次</button>`).join('')}</div>
        <p class="daily-script-note">「ッ」是小促音，沒有單獨讀音；本模式輸入 xtsu 或 ltsu 識別。「ツ」才輸入 tsu。答錯會追加到最後補練，紀錄納入五十音讀音統計與雲端備份。</p>
        <button type="button" class="btn-primary kana-start-btn" id="similar-start">開始練習</button>
      </section></div>`;
    bindPracticeModeSelector(container, 'similarKana');
    const update = () => {
      container.querySelectorAll('[data-similar-repeat]').forEach(button => {
        const selected = Number(button.dataset.similarRepeat) === this.state.repeat;
        button.classList.toggle('selected', selected); button.setAttribute('aria-pressed', String(selected));
      });
      container.querySelector('#similar-start').textContent = `開始 ${similarKanaPool().length * this.state.repeat} 題相似字形練習`;
    };
    container.querySelectorAll('[data-similar-repeat]').forEach(button => button.addEventListener('click', () => {
      this.state.repeat = Number(button.dataset.similarRepeat);
      DB.saveKanaReadingPreferences({ repeat: this.state.repeat }); update();
    }));
    container.querySelector('#similar-start').addEventListener('click', () => {
      void Sound.unlock();
      this.state.items = similarKanaQuestions(this.state.repeat);
      this.state.initialTotal = this.state.items.length;
      Router.quizActive = true;
      this.renderQuestion(container);
    });
    update();
  }
});

// A word's entire kana reading must belong to the selected rows. The question
// shows only kana; the word and meaning are revealed in the result list.
Views.wordReadingPractice = {
  title: '單詞讀音',
  renderPrompt(element, item) { element.textContent = item.display; },
  state: { script: 'hiragana', rows: ['all'], count: 10, items: [], initialTotal: 0, index: 0, results: [], lastFeedback: '', transitioning: false },
  _advanceTimer: null,

  cleanup() {
    if (this._advanceTimer !== null) clearTimeout(this._advanceTimer);
    this._advanceTimer = null;
    TTS.stop();
    Router.quizActive = false;
    resumeAppUpdateWhenSafe();
  },
  render(container) { this.cleanup(); this.renderSetup(container); },
  _pool() {
    const saved = DB.getTodayDailyVocabulary()?.words || [];
    const version = AppStorage.getCollectionVersion('vocabWords');
    const key = JSON.stringify([version,saved,this.state.rows]);
    if (version == null || this._poolKey !== key) {
      this._poolWords = makeWordReadingPool([...DB.getWords(), ...saved], this.state.rows);
      this._poolKey = key;
    }
    return this._poolWords;
  },
  renderSetup(container) {
    Object.assign(this.state, DB.getWordReadingPreferences(), { items: [], initialTotal: 0, index: 0, results: [], lastFeedback: '', transitioning: false });
    const summary = WordReadingProgress.getSummary('wordReading');
    container.innerHTML = `<div class="kana-reading-page kana-setup-page practice-compact-page">
      <div class="section-header kana-page-header practice-page-header"><h1 class="section-title">練習</h1></div>
      ${renderPracticeModeSelector('wordReading')}
      <section class="kana-reading-setup-card kana-setup-card kana-setup-compact practice-compact-card">
        <div class="kana-setup-heading"><div class="kana-setup-mark" aria-hidden="true">語</div><div><h2>單詞讀音練習</h2><p>看單詞的假名讀音，輸入完整羅馬拼音。只使用所選行內的音出題。</p></div></div>
        <div class="kana-summary-grid kana-summary-strip" aria-label="單詞讀音練習摘要">
          <div><strong>${summary.practiced}</strong><span>已練單詞</span></div><div><strong>${summary.correct}</strong><span>答對</span></div>
          <div><strong>${summary.accuracy}%</strong><span>含補練正確率</span></div><div><strong>${summary.attempts}</strong><span>總題數</span></div>
        </div>
        <div class="kana-setup-grid kana-reading-setup-grid">
          <div class="option-group kana-compact-group kana-script-group"><div class="option-label">假名類型</div><div class="option-chips kana-option-chips kana-script-options">
            <button type="button" class="chip" data-word-script="hiragana">平假名</button>
            <button type="button" class="chip" data-word-script="katakana">片假名</button>
            <button type="button" class="chip" data-word-script="both">兩者混合</button>
          </div></div>
          <details class="option-group kana-compact-group kana-row-group kana-row-picker">
              <summary><span>選擇假名行</span><span class="kana-row-summary" id="word-reading-row-summary"></span></summary>
              <div class="kana-row-grid kana-row-grid-compact" role="group" aria-label="選擇單詞包含的五十音行">
              <button type="button" class="kana-row-chip" data-word-row="all">全部行</button>
              ${KANA_ROWS.map(row => `${kanaRowGroupHeading(row.id)}<button type="button" class="kana-row-chip" data-word-row="${row.id}">${kanaRowLabel(row.id, this.state.script)}</button>`).join('')}
            </div>
            </details>
          <div class="option-group kana-compact-group kana-repeat-group"><div class="option-label">練習題數</div><div class="kana-repeat-grid" role="group" aria-label="選擇練習題數">
            ${WORD_READING_COUNTS.map(count => `<button type="button" class="kana-repeat-chip" data-word-count="${count}">${count} 題</button>`).join('')}
          </div><div class="kana-repeat-summary">候選詞少於題數時會重複出題；答錯的詞會追加至尾端補練。</div></div>
        </div><button class="btn-primary kana-start-btn" id="word-reading-start" type="button">開始單詞讀音練習</button>
      </section></div>`;
    bindPracticeModeSelector(container, 'wordReading');
    const update = () => {
      container.querySelectorAll('[data-word-script]').forEach(button => {
        const selected = button.dataset.wordScript === this.state.script;
        button.classList.toggle('selected', selected); button.setAttribute('aria-pressed', String(selected));
      });
      container.querySelectorAll('[data-word-row]').forEach(button => {
        button.textContent = kanaRowLabel(button.dataset.wordRow, this.state.script);
        const selected = this.state.rows.includes(button.dataset.wordRow);
        button.classList.toggle('selected', selected); button.setAttribute('aria-pressed', String(selected));
      });
      container.querySelectorAll('[data-word-count]').forEach(button => {
        const selected = Number(button.dataset.wordCount) === this.state.count;
        button.classList.toggle('selected', selected); button.setAttribute('aria-pressed', String(selected));
      });
      const available = this._pool().length;
      const rowSummary = document.getElementById('word-reading-row-summary');
      if (rowSummary) rowSummary.textContent = `${practiceRowSelection(this.state.rows, this.state.script)}・符合 ${available} 詞`;
      const start = document.getElementById('word-reading-start');
      if (start) { start.disabled = !available; start.textContent = available ? `開始 ${this.state.count} 題單詞讀音練習` : '目前沒有符合條件的單詞，請增加單詞或選擇其他行'; }
    };
    const save = () => DB.saveWordReadingPreferences({ script: this.state.script, rows: this.state.rows, count: this.state.count });
    container.querySelectorAll('[data-word-script]').forEach(button => button.addEventListener('click', () => { this.state.script = button.dataset.wordScript; save(); update(); }));
    container.querySelectorAll('[data-word-row]').forEach(button => button.addEventListener('click', () => {
      const row = button.dataset.wordRow;
      if (row === 'all') this.state.rows = ['all'];
      else { const chosen = new Set(this.state.rows.filter(value => value !== 'all')); if (chosen.has(row)) chosen.delete(row); else chosen.add(row); this.state.rows = chosen.size ? [...chosen] : ['all']; }
      save(); update();
    }));
    container.querySelectorAll('[data-word-count]').forEach(button => button.addEventListener('click', () => { this.state.count = Number(button.dataset.wordCount); save(); update(); }));
    document.getElementById('word-reading-start')?.addEventListener('click', () => {
      void Sound.unlock();
      this.state.items = buildWordReadingQuestions(this._pool(), this.state);
      if (!this.state.items.length) { showToast('目前沒有符合條件的單詞'); return; }
      this.state.initialTotal = this.state.items.length;
      this.state.index = 0; this.state.results = [];
    this.state.lastFeedback = ''; this.state.transitioning = false;
      Router.quizActive = true;
      this.renderQuestion(container);
    });
    update();
  },
  renderQuestion(container) {
    container.innerHTML = `<div class="kana-reading-session word-reading-session${this.reviewOriginalsOnce ? ' yoon-session' : ''}">
      <header class="kana-session-header"><button class="kana-back-btn" id="word-reading-exit" type="button" aria-label="離開${this.title}">‹</button><div class="kana-session-progress"><span id="word-reading-progress-text"></span><div><i id="word-reading-progress-fill"></i></div></div></header>
      <section class="kana-reading-question-card"><div class="kana-reading-character word-reading-character" id="word-reading-character" lang="ja"></div>
        <div class="word-reading-meaning" id="word-reading-meaning" aria-label="單詞中文翻譯"></div>
        <p>輸入完整羅馬拼音，按鍵盤「下一個／換行」送出並自動換題</p>
        <form class="kana-reading-answer-form" id="word-reading-form"><input id="word-reading-answer" type="text" inputmode="text" lang="en" enterkeyhint="next" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="80" aria-label="輸入單詞羅馬拼音" placeholder="輸入羅馬拼音"><button class="btn-primary" id="word-reading-submit" type="submit">送出並下一題</button></form>
        <div class="kana-reading-feedback" id="word-reading-feedback" role="status" aria-live="polite"></div>
      </section></div>`;
    const input = document.getElementById('word-reading-answer');
    const form = document.getElementById('word-reading-form');
    input?.addEventListener('beforeinput', event => { if (this.state.transitioning) event.preventDefault(); });
    input?.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); form?.requestSubmit(); } });
    form?.addEventListener('submit', event => { event.preventDefault(); this.submitAnswer(container); this._focus(input); });
    document.getElementById('word-reading-exit')?.addEventListener('click', () => {
      Modal.show(`<div class="modal-handle"></div><div class="modal-title">離開${this.title}？</div><p>已作答的題目會保留在練習紀錄。</p><div class="modal-actions"><button class="modal-btn-cancel" id="word-reading-stay">繼續練習</button><button class="modal-btn-delete" id="word-reading-leave">離開</button></div>`);
      document.getElementById('word-reading-stay')?.addEventListener('click', () => Modal.hide());
      document.getElementById('word-reading-leave')?.addEventListener('click', () => { Modal.hide(); this.cleanup(); this.renderSetup(container); });
    });
    this.paintQuestion(); this._focus(input);
  },
  _focus(input) { return Views.kanaReadingPractice._focusAnswerInput(input); },
  paintQuestion() {
    const item = this.state.items[this.state.index]; if (!item) return;
    this.state.transitioning = false;
    const progress = document.getElementById('word-reading-progress-text');
    const fill = document.getElementById('word-reading-progress-fill');
    const character = document.getElementById('word-reading-character');
    const meaning = document.getElementById('word-reading-meaning');
    const input = document.getElementById('word-reading-answer');
    const submit = document.getElementById('word-reading-submit');
    if (progress) progress.textContent = readingProgress(this.title, this.state);
    if (fill) fill.style.width = `${Math.round(this.state.index / this.state.items.length * 100)}%`;
    if (document.getElementById('app')?.classList.contains('practice-keyboard')) document.getElementById('view-container').scrollTop = 0;
    if (character) this.renderPrompt(character, item);
    if (meaning) meaning.textContent = item.meaning || '尚無中文翻譯';
    if (input) { input.value = ''; input.setAttribute('aria-label', `輸入 ${item.display} 的完整羅馬拼音`); }
    if (submit) { submit.disabled = false; submit.textContent = '送出並下一題'; }
    const feedback = document.getElementById('word-reading-feedback'); if (feedback) feedback.innerHTML = this.state.lastFeedback || '';
  },
  submitAnswer(container) {
    if (this.state.transitioning) return;
    const item = this.state.items[this.state.index];
    const input = document.getElementById('word-reading-answer');
    if (!item || !input) return;
    const checked = checkWordReadingAnswer(item, input.value);
    if (!checked.normalized) { showToast('請先輸入羅馬拼音'); this._focus(input); return; }
    this.state.transitioning = true;
    this.state.results.push({ item, answer: checked.normalized, expected: checked.expected, correct: checked.correct });
    const queued = !checked.correct && (!this.reviewOriginalsOnce || this.state.index < this.state.initialTotal);
    if (queued) this.state.items.push({ ...item });
    void (checked.correct ? Sound.playCorrect() : Sound.playWrong());
    WordReadingProgress.recordAttempt(item, checked.normalized, checked.correct);
    const feedback = document.getElementById('word-reading-feedback');
    this.state.lastFeedback = readingFeedback({ answer: checked.normalized, correct: checked.correct }, item.display, checked.expected, queued ? this.state.items.length - this.state.initialTotal : null);
    if (!checked.correct && this.correctionHint) this.state.lastFeedback += this.correctionHint(item);
    if (feedback) feedback.innerHTML = this.state.lastFeedback;
    const progress = document.getElementById('word-reading-progress-text');
    const fill = document.getElementById('word-reading-progress-fill');
    if (progress) progress.textContent = readingProgress(this.title, this.state);
    if (fill) fill.style.width = `${Math.round((this.state.index + 1) / this.state.items.length * 100)}%`;
    const submit = document.getElementById('word-reading-submit'); if (submit) { submit.disabled = true; submit.textContent = '正在前往下一題…'; }
    if (this.state.index + 1 >= this.state.items.length) {
      this._advanceTimer = setTimeout(() => { this._advanceTimer = null; this.renderResult(container); }, 250);
    } else {
      this.state.index += 1;
      this.paintQuestion();
      this._focus(input);
    }
  },
  renderResult(container) {
    Router.quizActive = false;
    const results = this.state.results;
    const firstAttempt = firstAttemptSummary(results, this.state.initialTotal);
    const correct = results.filter(result => result.correct).length;
    const score = results.length ? Math.round(correct / results.length * 100) : 0;
    recordStudyActivity(STUDY_ACTIVITY_TYPES.WORD_READING, `word-reading:${todayStr()}:${Date.now()}`);
    GDrive.scheduleStudyStreakSync(350);
    container.innerHTML = `<div class="kana-reading-result-view word-reading-result-view">
      <div class="kana-result-mark">${score >= 80 ? '上手！' : score >= 60 ? '進步中' : '再練習'}</div><h1>${this.title}完成</h1>
      <p>原定 ${this.state.initialTotal} 題 ＋ 錯題補練 ${results.length - this.state.initialTotal} 題 ＝ 完成 ${results.length} 題</p>
      <div class="kana-result-summary"><div><strong>${score}</strong><span>正確率</span></div><div><strong>${correct}/${results.length}</strong><span>答對題數</span></div></div><p class="first-attempt-summary">首次作答：${firstAttempt.correct}/${firstAttempt.total} 題答對（${firstAttempt.accuracy}%）</p>
      <section class="word-reading-result-list" aria-label="${this.title}作答總表"><h2>作答總表</h2>${results.map((result, index) => `<div class="word-reading-result-item ${result.correct ? 'is-correct' : 'is-wrong'}">
        <div><span>${result.correct ? '✓ 答對' : '✗ 答錯'} · ${index + 1}. </span><b lang="ja">${escapeHTML(result.item.display)}</b><small>${escapeHTML(result.item.word)}${result.item.meaning ? `・${escapeHTML(result.item.meaning)}` : ''}</small></div>
        <div><span>你的拼音：<strong>${escapeHTML(result.answer)}</strong></span><span>正確拼音：<strong>${escapeHTML(result.expected)}</strong></span></div>
        ${!result.correct && this.correctionHint ? this.correctionHint(result.item) : ''}
      </div>`).join('')}</section>
      <button class="btn-primary" id="word-reading-again" type="button">再練一次</button><button class="btn-secondary" id="word-reading-home" type="button">回到主頁</button></div>`;
    document.getElementById('word-reading-again')?.addEventListener('click', () => this.renderSetup(container));
    document.getElementById('word-reading-home')?.addEventListener('click', () => Router.navigate('home'));
    setTimeout(() => { void Sound.playResult(score); }, 150);
    refreshStudyStreakUI(); resumeAppUpdateWhenSafe();
  }
};


Views.yoonPractice = Object.assign(Object.create(Views.wordReadingPractice), {
  title: '拗音練習',
  state: {},
  reviewOriginalsOnce: true,
  _advanceTimer: null,

  renderPrompt(element, item) {
    element.innerHTML = escapeHTML(item.display).replace(/[ゃゅょャュョ]/gu, '<mark class="yoon-small">$&</mark>');
  },
  correctionHint(item) {
    return `<small class="yoon-breakdown" lang="ja">${escapeHTML(yoonBreakdown(item.display))}</small>`;
  },
  renderSetup(container) {
    Object.assign(this.state, DB.getYoonPreferences(), {questionMode:'yoon', items:[], results:[],
      index:0, initialTotal:0, lastFeedback:'', transitioning:false});
    const version = AppStorage.getCollectionVersion('vocabWords');
    if (!this.bank || version == null || version !== this.bankVersion) {
      this.bank = makeYoonBank(DB.getWords());
      this.bankVersion = version;
    }
    const groups = [
      ['script','假名類型',[['hiragana','平假名'],['katakana','片假名'],['both','兩者混合']]],
      ['kind','題型',[['mixed','音節＋單詞'],['syllable','只練音節'],['word','只練單詞']]],
      ['small','小假名範圍',[['all','全部'],['ゃ','ゃ／ャ'],['ゅ','ゅ／ュ'],['ょ','ょ／ョ']]],
      ['count','練習題數',YOON_COUNTS.map(n => [n, n + ' 題'])]
    ];
    container.innerHTML = `<div class="kana-reading-page kana-setup-page practice-compact-page">
      <div class="section-header practice-page-header"><h1 class="section-title">練習</h1></div>
      ${renderPracticeModeSelector('yoon')}
      <section class="kana-setup-card kana-setup-compact practice-compact-card yoon-setup">
        <div class="kana-setup-heading"><div class="kana-setup-mark" lang="ja" aria-hidden="true">ゃ</div>
          <div><h2>拗音練習</h2><p>小寫的「ゃ、ゅ、ょ」和前一個假名合讀成一拍。看題目，輸入完整羅馬拼音。</p></div></div>
        <div id="yoon-example" class="yoon-example"></div>
        <div class="yoon-options">${groups.map(([key, label, choices]) => `
          <fieldset><legend>${label}</legend><div class="yoon-choices">${choices.map(([value,text]) => `
            <button type="button" class="chip" data-yoon-option="${key}" data-value="${value}">${text}</button>`).join('')}</div></fieldset>`).join('')}</div>
        <p class="yoon-pool-summary" id="yoon-pool-summary" role="status"></p>
        <button type="button" class="btn-primary kana-start-btn" id="yoon-start"></button>
      </section></div>`;
    bindPracticeModeSelector(container, 'yoon');
    const start = container.querySelector('#yoon-start');
    let pool;
    const update = () => {
      for (const button of container.querySelectorAll('[data-yoon-option]')) {
        const on = String(this.state[button.dataset.yoonOption]) === button.dataset.value;
        button.classList.toggle('selected', on);
        button.setAttribute('aria-pressed', String(on));
      }
      pool = selectYoonPool(this.bank, this.state);
      const syllables = pool.filter(item => item.kind === 'syllable').length;
      container.querySelector('#yoon-pool-summary').textContent =
        [syllables && syllables + ' 組音節', pool.length > syllables && (pool.length - syllables) + ' 個單詞']
          .filter(Boolean).join('、') + '。原題答錯，回合末補練一次。';
      const example = { 'ゅ':['しゅみ','興趣'], 'ょ':['としょかん','圖書館'] }[this.state.small] || ['しゃつ','襯衫'];
      const display = this.state.script === 'katakana' ? hiraganaToKatakana(example[0]) : example[0];
      container.querySelector('#yoon-example').innerHTML = `<b lang="ja">${display.replace(/[ゃゅょャュョ]/gu,'<mark class="yoon-small">$&</mark>')}</b>
        <span><strong>${kanaToRomaji(display)} · ${example[1]}</strong><small lang="ja">${yoonBreakdown(display)}</small></span>`;
      start.disabled = !pool.length;
      start.textContent = `開始 ${this.state.count} 題拗音練習`;
    };
    container.querySelector('.yoon-options').addEventListener('click', event => {
      const button = event.target.closest('[data-yoon-option]');
      if (!button) return;
      const key = button.dataset.yoonOption;
      const prefs = DB.saveYoonPreferences({[key]:button.dataset.value});
      Object.assign(this.state, prefs);
      update();
    });
    start.addEventListener('click', () => {
      if (!pool.length || Router.quizActive) return;
      void Sound.unlock();
      this.state.items = buildYoonQuestions(pool, this.state);
      this.state.initialTotal = this.state.items.length;
      Router.quizActive = true;
      this.renderQuestion(container);
    });
    update();
  }
});

// ===========================
// READING QUIZ VIEW
// ===========================
Views.readingQuiz = {
  state: { phase: 'setup', words: [], article: '', articleZh: '', questions: [], answers: {}, submitted: false, score: 0, correct: 0, translationLoading: false },

  _blankState() {
    return { phase: 'setup', words: [], article: '', articleZh: '', questions: [], answers: {}, submitted: false, score: 0, correct: 0, translationLoading: false };
  },

  render(container) {
    this.state = this._blankState();
    this.renderSetup(container);
  },

  renderSetup(container) {
    Router.quizActive = false;
    const totalWords = DB.getWords().length;
    const hasKey = !!DB.getApiKey();
    const canStart = totalWords >= 5 && hasKey;
    container.innerHTML = `
      <div class="practice-compact-page reading-practice-page">
      <div class="section-header practice-page-header"><h1 class="section-title">練習</h1></div>
      ${renderPracticeModeSelector('reading')}
      <section class="reading-setup-card practice-compact-card">
        <div class="practice-compact-heading">
          <div class="practice-compact-mark" aria-hidden="true">読</div>
          <div><h2>文章閱讀測驗</h2><p>從單字庫選出 5 個日文語彙，依 JLPT 等級生成短文與選擇題。</p></div>
        </div>
        <div class="reading-rule-grid practice-summary-strip">
          <div><strong>5</strong><span>個單字</span></div>
          <div><strong>5</strong><span>題測驗</span></div>
          <div><strong>20</strong><span>分 / 題</span></div>
          <div><strong>100</strong><span>滿分</span></div>
        </div>
        ${!hasKey ? `<div class="no-api-warning" style="margin-top:12px">請先在設定頁填入 Gemini API Key</div>` : ''}
        ${totalWords < 5 ? `<div class="no-api-warning" style="margin-top:12px">資料庫至少需要 5 個單字，目前只有 ${totalWords} 個</div>` : ''}
        <button class="btn-primary" id="reading-start-btn" ${canStart ? '' : 'disabled'}>生成文章並開始測驗</button>
      </section>
      <div id="reading-generate-status"></div>
      </div>
    `;
    bindPracticeModeSelector(container, 'reading');
    document.getElementById('reading-start-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('reading-start-btn');
      const status = document.getElementById('reading-generate-status');
      const selected = selectWords(5, 'all', DB.getBoostedWords());
      if (selected.length < 5) { showToast('資料庫至少需要 5 個單字'); return; }
      btn.disabled = true;
      const job = beginAIWork(container, status, 'AI 正在生成日文閱讀文章與測驗…');
      try {
        const result = await Gemini.generateReadingQuiz(selected, job.options);
        if (!job.current()) return;
        this.state = { ...this._blankState(), phase: 'quiz', words: selected, article: result.article, questions: result.questions, answers: {}, submitted: false, score: 0, correct: 0 };
        Router.quizActive = true;
        this.renderQuiz(container);
      } catch(err) {
        if (!job.current()) return;
        let msg = Gemini.describeError(err, '文章閱讀測驗');
        if (err.message === 'NO_API_KEY') msg = '請先在設定頁填入 Gemini API Key';
        else if (err.message === 'NETWORK_ERROR') msg = '網路連線失敗，請確認連線後重試';
        else if (String(err.message || '').includes('quota') || String(err.message || '').includes('429')) msg = 'API 配額或請求頻率限制，請稍後再試';
        else if (String(err.message || '').includes('API') || String(err.message || '').includes('permission')) msg = 'API Key 或模型權限異常，請到設定頁確認';
        if (status) status.innerHTML = `<div class="essay-error">${escapeHTML(msg)}<div class="essay-error-detail">${escapeHTML(err.message || '')}</div></div>`;
        btn.disabled = false;
      } finally { job.finish(); if (btn.isConnected) btn.disabled = false; }
    });
  },

  renderQuiz(container) {
    const state = this.state;
    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">文章閱讀測驗</h1></div>
      ${renderPracticeModeSelector('reading')}
      <div class="reading-quiz-shell">
        <div class="reading-article-card" id="reading-article-top">
          <div class="reading-section-title-row">
            <div class="reading-section-title">AI 生成文章</div>
            <button class="reading-article-zh-btn" id="reading-article-zh-btn" aria-expanded="false">顯示中文</button>
          </div>
          <div class="reading-hint">綠色粗體底線單字可點擊，會跳到下方對應題目。中文翻譯可展開在文章下方，方便上下對照。</div>
          <div class="reading-article" id="reading-article">${this._buildArticleHtml(state.article, state.words)}</div>
          <div class="reading-article-zh-panel" id="reading-article-zh-panel" hidden>
            <div class="reading-article-zh-panel-head">
              <span>中文翻譯</span>
              <span>可與上方日文文章對照閱讀</span>
            </div>
            <div class="reading-article reading-article-zh" id="reading-article-zh-content"></div>
          </div>
        </div>
        <div class="reading-questions-card">
          <div class="reading-section-title">日文語意選擇題</div>
          <div class="reading-score-note">每題 20 分，共 100 分。請選出與題目單字最接近的日文近義詞。</div>
          <div class="reading-question-list">
            ${state.questions.map((q, i) => this._questionHtml(q, i)).join('')}
          </div>
          <div class="reading-submit-row">
            <button class="btn-primary" id="reading-submit-btn" disabled>提交答案</button>
            <button class="btn-secondary" id="reading-regenerate-btn">重新生成</button>
          </div>
          <div id="reading-result-area"></div>
        </div>
      </div>
      <div style="height:20px"></div>
    `;
    bindPracticeModeSelector(container, 'reading');
    this._bindQuizEvents(container);
    setTimeout(() => window.updateScrollFabs?.(), 0);
  },

  _buildArticleHtml(article, words, options = {}) {
    const interactive = options.interactive !== false;
    const idPrefix = options.idPrefix || 'reading-word';
    let html = nl2br(article || '');
    (words || []).forEach((w, i) => {
      const safeWord = escapeHTML(w.english || w.word || '');
      if (!safeWord) return;
      const pattern = new RegExp(`\\b(${escapeRegex(safeWord)})\\b`, 'gi');
      let firstMatch = true;
      html = html.replace(pattern, (match) => {
        if (interactive) {
          const idAttr = firstMatch ? ` id="${idPrefix}-${i}"` : '';
          firstMatch = false;
          return `<button class="reading-word-token"${idAttr} data-q="${i}"><strong><u>${match}</u></strong></button>`;
        }
        return `<span class="reading-word-token reading-word-token-static"><strong><u>${match}</u></strong></span>`;
      });
    });
    return html;
  },

  _buildArticleZhHtml(text, words) {
    let html = nl2br(text || '');
    const tokens = [];
    (words || []).forEach(w => {
      String(w.chinese || '')
        .split(/[、，,；;／/\s]+/)
        .map(t => t.replace(/[（(）)【】「」『』“”"'<>]/g, '').trim())
        .filter(t => t.length >= 2)
        .forEach(t => tokens.push(t));
    });
    const unique = [...new Set(tokens)].sort((a, b) => b.length - a.length);
    unique.forEach(token => {
      const safeToken = escapeHTML(token);
      if (!safeToken) return;
      html = html.replace(new RegExp(`(${escapeRegex(safeToken)})`, 'g'), '<span class="reading-zh-token"><strong><u>$1</u></strong></span>');
    });
    return html;
  },

  _questionHtml(q, i) {
    const selected = this.state.answers[i];
    const submitted = this.state.submitted;
    const isCorrect = submitted && selected && selected.toLowerCase() === String(q.correctSynonym || '').toLowerCase();
    return `<div class="reading-question-card ${submitted ? (isCorrect ? 'correct' : 'wrong') : ''}" id="reading-question-${i}">
      <div class="reading-question-head">
        <div>
          <div class="reading-q-num">Q${i + 1}｜20 分</div>
          <div class="reading-q-word">${escapeHTML(q.word || '')}<span>${escapeHTML(q.partOfSpeech || '')}</span></div>
          <button class="reading-meaning-btn" data-q="${i}">顯示中文意思</button>
        </div>
        <div class="reading-question-actions">
          <button class="reading-return-word-btn" data-word-index="${i}">回到單字 ↑</button>
        </div>
      </div>
      <div class="reading-options">
        ${(q.options || []).map(opt => {
          const optSafe = escapeHTML(opt);
          const chosen = selected === opt;
          const correct = submitted && opt.toLowerCase() === String(q.correctSynonym || '').toLowerCase();
          const wrong = submitted && chosen && !correct;
          return `<button class="reading-option-btn ${chosen ? 'selected' : ''} ${correct ? 'correct' : ''} ${wrong ? 'wrong' : ''}" data-q="${i}" data-opt="${escapeAttr(opt)}" ${submitted ? 'disabled' : ''}>${optSafe}</button>`;
        }).join('')}
      </div>
      ${submitted ? `<div class="reading-answer-note ${isCorrect ? 'ok' : 'ng'}">${isCorrect ? '✓ 正確' : `✗ 答錯，正確答案是 ${escapeHTML(q.correctSynonym || '')}`}</div>` : ''}
    </div>`;
  },

  _bindQuizEvents(container) {
    container.querySelectorAll('.reading-word-token').forEach(btn => {
      btn.addEventListener('click', () => this._scrollToQuestion(parseInt(btn.dataset.q)));
    });
    container.querySelectorAll('.reading-return-word-btn').forEach(btn => {
      btn.addEventListener('click', () => this._scrollToWord(parseInt(btn.dataset.wordIndex)));
    });
    container.querySelectorAll('.reading-meaning-btn').forEach(btn => {
      btn.addEventListener('click', () => this._showWordMeaning(parseInt(btn.dataset.q)));
    });
    document.getElementById('reading-article-zh-btn')?.addEventListener('click', () => this._toggleArticleTranslation());
    container.querySelectorAll('.reading-option-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const qIdx = parseInt(btn.dataset.q);
        this.state.answers[qIdx] = btn.dataset.opt;
        const card = document.getElementById(`reading-question-${qIdx}`);
        card?.querySelectorAll('.reading-option-btn').forEach(b => b.classList.toggle('selected', b === btn));
        this._updateSubmitState();
      });
    });
    document.getElementById('reading-submit-btn')?.addEventListener('click', () => this.submit(container));
    document.getElementById('reading-regenerate-btn')?.addEventListener('click', () => Router.requestLeave(() => this.renderSetup(container)));
  },

  _updateSubmitState() {
    const done = Object.keys(this.state.answers || {}).length >= 5;
    const btn = document.getElementById('reading-submit-btn');
    if (btn) btn.disabled = !done;
  },

  _scrollToQuestion(i) {
    const target = document.getElementById(`reading-question-${i}`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },

  _scrollToWord(i) {
    const target = document.getElementById(`reading-word-${i}`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },

  _showFloating(title, bodyHtml, extraClass = '') {
    let overlay = document.getElementById('reading-floating-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'reading-floating-overlay';
      overlay.className = 'reading-floating-overlay';
      document.body.appendChild(overlay);
    }
    overlay.innerHTML = `<div class="reading-floating-card ${extraClass}" role="dialog" aria-modal="true">
      <div class="reading-floating-head">
        <div class="reading-floating-title">${escapeHTML(title)}</div>
        <button class="reading-floating-close" id="reading-floating-close" aria-label="關閉">×</button>
      </div>
      <div class="reading-floating-body">${bodyHtml}</div>
    </div>`;
    const close = () => overlay.classList.remove('show');
    overlay.classList.add('show');
    overlay.onclick = (e) => { if (e.target === overlay) close(); };
    document.getElementById('reading-floating-close')?.addEventListener('click', close);
  },

  _showWordMeaning(i) {
    const q = this.state.questions?.[i] || {};
    const w = this.state.words?.[i] || {};
    const word = q.word || w.english || '';
    const pos = q.partOfSpeech || w.partOfSpeech || '';
    const zh = q.chinese || w.chinese || '目前沒有中文意思';
    this._showFloating(`${word} 中文意思`, `<div class="reading-meaning-word">${escapeHTML(word)}${pos ? `<span>${escapeHTML(pos)}</span>` : ''}</div><div class="reading-meaning-zh">${escapeHTML(zh)}</div>`, 'reading-meaning-floating');
  },

  _setArticleTranslationPanel({ open, html = '', loading = false, errorHtml = '' } = {}) {
    const panel = document.getElementById('reading-article-zh-panel');
    const content = document.getElementById('reading-article-zh-content');
    const btn = document.getElementById('reading-article-zh-btn');
    if (!panel || !content || !btn) return;
    panel.hidden = !open;
    panel.classList.toggle('show', !!open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = open ? '收合中文' : '顯示中文';
    if (loading) {
      content.innerHTML = `<div class="reading-loading"><div class="loading-dots"><span></span><span></span><span></span></div><span>AI 正在翻譯文章...</span></div>`;
    } else if (errorHtml) {
      content.innerHTML = errorHtml;
    } else if (html) {
      content.innerHTML = html;
    }
  },

  async _toggleArticleTranslation() {
    const panel = document.getElementById('reading-article-zh-panel');
    const btn = document.getElementById('reading-article-zh-btn');
    if (!panel || !btn) return;
    if (!panel.hidden && panel.classList.contains('show')) {
      this._setArticleTranslationPanel({ open: false });
      return;
    }
    if (this.state.articleZh) {
      this._setArticleTranslationPanel({
        open: true,
        html: this._buildArticleZhHtml(this.state.articleZh, this.state.words)
      });
      panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    this._setArticleTranslationPanel({ open: true, loading: true });
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (btn) btn.disabled = true;
    const owner = panel.closest('.view-enter');
    const job = ViewWork.start(owner, panel);
    try {
      const zh = await Gemini.translateReadingArticle(this.state.article, this.state.words, job.options);
      if (!job.current()) return;
      this.state.articleZh = zh;
      this._setArticleTranslationPanel({
        open: true,
        html: this._buildArticleZhHtml(zh, this.state.words)
      });
    } catch (err) {
      if (!job.current()) return;
      let msg = Gemini.describeError(err, '文章翻譯');
      if (err.message === 'NO_API_KEY') msg = '請先在設定頁填入 Gemini API Key';
      else if (err.message === 'NETWORK_ERROR') msg = '網路連線失敗，請確認連線後重試';
      this._setArticleTranslationPanel({
        open: true,
        errorHtml: `<div class="essay-error">${escapeHTML(msg)}<div class="essay-error-detail">${escapeHTML(err.message || '')}</div></div>`
      });
    } finally {
      job.finish();
      if (btn) btn.disabled = false;
    }
  },

  submit(container) {
    if (this.state.submitted) return;
    let correct = 0;
    this.state.questions.forEach((q, i) => {
      const ans = this.state.answers[i] || '';
      if (ans.toLowerCase() === String(q.correctSynonym || '').toLowerCase()) correct++;
    });
    const score = correct * 20;
    this.state.correct = correct;
    this.state.score = score;
    this.state.submitted = true;
    Router.quizActive = false;
    DB.addReadingQuizSession({
      date: todayStr(),
      article: this.state.article,
      articleZh: this.state.articleZh || '',
      words: this.state.words,
      questions: this.state.questions,
      answers: this.state.answers,
      correct,
      total: 5,
      score,
      ts: Date.now()
    });
    Sound.playResult(score);
    this.renderQuiz(container);
    const result = document.getElementById('reading-result-area');
    const color = score >= 80 ? 'var(--correct)' : score >= 60 ? '#f5a623' : 'var(--danger)';
    if (result) {
      result.innerHTML = `<div class="reading-result-card">
        <div class="reading-result-score" style="color:${color}">${score}<span>/100</span></div>
        <div class="reading-result-text">答對 ${correct} / 5 題</div>
        <button class="btn-primary" id="reading-new-test-btn">再測一次</button>
      </div>`;
      document.getElementById('reading-new-test-btn')?.addEventListener('click', () => this.renderSetup(container));
      result.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
};

// ===========================
// DATABASE VIEW
// ===========================
Views.database = {
  deleteMode: false, selectedIds: new Set(),
  aiCorrectMode: false, aiCorrectIds: new Set(),
  sortMode: 'createdAt',
  collator: new Intl.Collator('ja'),
  render(container) {
    this.sortMode = AppStorage.getItem('dbSortMode') || 'createdAt';
    this.deleteMode = false;
    this.selectedIds = new Set();
    this.aiCorrectMode = false;
    this.aiCorrectIds = new Set();
    this.renderList(container);
  },
  _page: 0,
  _search: '',
  _sortWords(words) {
    const arr = [...words];
    if (this.sortMode === 'alpha') {
      arr.sort((a, b) => this.collator.compare(a.reading || a.phonetic || a.english, b.reading || b.phonetic || b.english)
        || this.collator.compare(a.english, b.english));
    } else if (this.sortMode === 'wrongCount') {
      arr.sort((a, b) => (b.wrongCount || 0) - (a.wrongCount || 0));
    } else {
      // createdAt: newest first (default)
      arr.sort((a, b) => {
        const ta = String(a.createdAt || ''); const tb = String(b.createdAt || '');
        if (ta === tb) return String(b.id).localeCompare(String(a.id));
        return tb.localeCompare(ta);
      });
    }
    return arr;
  },
  _sortedWords() {
    const raw = AppStorage.getItem('vocabWords');
    if (this._sortedCache?.raw !== raw || this._sortedCache?.mode !== this.sortMode) {
      this._sortedCache = { raw, mode: this.sortMode, words: this._sortWords(DB.getWords()) };
    }
    return this._sortedCache.words;
  },
  _refreshWordList(container) {
    const rawWords = this._sortedWords();
    const fold = value => katakanaToHiragana(String(value || '').normalize('NFKC').toLowerCase());
    const needle = fold(this._search.trim());
    let words = rawWords;
    if (needle) {
      this._sortedCache.searchText ??= rawWords.map(word =>
        [word.english, word.chinese, word.reading || word.phonetic, word.romaji].map(fold).join('\n'));
      if (this._sortedCache.query !== needle) {
        this._sortedCache.matches = rawWords.filter((word, index) => this._sortedCache.searchText[index].includes(needle));
        this._sortedCache.query = needle;
      }
      words = this._sortedCache.matches;
    }
    const pages = Math.max(1, Math.ceil(words.length / 40));
    this._page = Math.max(0, Math.min(this._page, pages - 1));
    const pageWords = words.slice(this._page * 40, (this._page + 1) * 40);
    const boostedIds = new Set(DB.getBoostedWords());
    const dm  = this.deleteMode;  const sel = this.selectedIds;
    const acm = this.aiCorrectMode; const acs = this.aiCorrectIds;
    // Update badge
    const badge = container.querySelector('.word-count-badge');
    if (badge) badge.textContent = needle ? `符合 ${words.length}／${rawWords.length} 個單字` : rawWords.length + ' 個單字';
    const deleteButton = container.querySelector('#delete-toggle-btn');
    const correctButton = container.querySelector('#ai-correct-btn');
    if (deleteButton) deleteButton.disabled = !rawWords.length;
    if (correctButton) correctButton.disabled = !rawWords.length || !DB.getApiKey();
    // Update list
    const listEl = container.querySelector('#db-list');
    if (!listEl) return;
    if (words.length === 0) {
      listEl.innerHTML = `<div class="db-empty"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="display:block;margin:auto"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg><div class="db-empty-title">尚無單字</div><div class="db-empty-sub">點選「新增」或使用「日語辭典」加入語彙</div></div>`;
      if (needle) listEl.innerHTML = '<div class="db-empty"><div class="db-empty-title">查無符合的單字</div><div class="db-empty-sub">請更換關鍵字或清空搜尋條件</div></div>';
      const pager = container.querySelector('#db-pagination');
      if (pager) { pager.innerHTML = ''; pager.onclick = null; }
      return;
    }
    listEl.innerHTML = pageWords.map(w => {
      const boosted = boostedIds.has(w.id);
      return `<div class="db-word-card ${dm?'delete-mode':acm?'ai-correct-mode':''}" data-id="${escapeHTML(w.id)}">
        <div class="db-checkbox ${dm&&sel.has(w.id)?'checked':acm&&acs.has(w.id)?'checked ai-check':''}" data-id="${escapeHTML(w.id)}"></div>
        <div class="db-word-main">
          <div class="db-word-en">${escapeHTML(w.english)}${w.partOfSpeech?`<span class="db-word-pos">${escapeHTML(w.partOfSpeech)}</span>`:''}${boosted?'<span class="boost-badge">⚡</span>':''}</div>
          ${w.phonetic?`<div class="db-word-phonetic">${escapeHTML(w.phonetic)}${w.romaji ? `・${escapeHTML(w.romaji)}` : ''}</div>`:''}
          <div class="db-word-zh">${escapeHTML(w.chinese)}</div>
          <div class="db-word-meta"><span>${escapeHTML(w.createdAt||'—')}</span><span>答錯 ${escapeHTML(w.wrongCount||0)}次</span>${(w.frequencyWeight||1)>1?`<span>加權${escapeHTML(w.frequencyWeight)}x</span>`:''}</div>
        </div>
        <div class="db-word-actions">
          <button class="db-tts-btn" data-tts="${escapeHTML(w.english)}" aria-label="播放 ${escapeHTML(w.english)} 的發音"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg></button>
          ${(!dm&&!acm)?`<button class="db-word-edit-btn" data-edit="${escapeHTML(w.id)}" aria-label="編輯 ${escapeHTML(w.english)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg></button>`:''}
        </div>
      </div>`;
    }).join('');
    const pager = container.querySelector('#db-pagination');
    if (pager) {
      pager.innerHTML = '<button type="button" data-page="prev" '+(this._page === 0 ? 'disabled' : '')+'>上一頁</button><span>第 '+(this._page + 1)+'/'+pages+' 頁 · '+words.length+' 個單字</span><button type="button" data-page="next" '+(this._page + 1 >= pages ? 'disabled' : '')+'>下一頁</button>';
      pager.onclick = event => {
        const button = event.target.closest('[data-page]'); if (!button || button.disabled) return;
        this._page += button.dataset.page === 'next' ? 1 : -1;
        this._refreshWordList(container);
        listEl.scrollIntoView({ block: 'start', behavior: 'instant' });
      };
    }
    listEl.onclick = event => {
      const sound = event.target.closest('.db-tts-btn');
      if (sound) { TTS.speakWhenReady(sound.dataset.tts, .82); return; }
      const edit = event.target.closest('.db-word-edit-btn');
      if (edit) { const word = pageWords.find(item => String(item.id) === edit.dataset.edit); if (word) this.showEditModal(word, container); return; }
      const card = event.target.closest('.db-word-card'); if (!card) return;
      const id = pageWords.find(word => String(word.id) === card.dataset.id)?.id;
      if (id === undefined) return;
      const selected = this.deleteMode ? this.selectedIds : this.aiCorrectMode ? this.aiCorrectIds : null;
      if (!selected) return;
      selected[selected.has(id) ? 'delete' : 'add'](id);
      const checkbox = card.querySelector('.db-checkbox');
      checkbox?.classList.toggle('checked', selected.has(id));
      checkbox?.classList.toggle('ai-check', this.aiCorrectMode && selected.has(id));
      const button = container.querySelector(this.deleteMode ? '#delete-toggle-btn' : '#ai-correct-run-btn');
      if (button) button.textContent = this.deleteMode ? '確認 ('+selected.size+')' : '執行 AI 更正 ('+selected.size+')';
    };
  },

  renderList(container) {
    const words = this._sortedWords();
    const dm = this.deleteMode; const sel = this.selectedIds;
    const acm = this.aiCorrectMode; const acs = this.aiCorrectIds;
    const ecdictMeta = null;
    const ecdictLoaded = false;
    container.innerHTML = `
      <div class="section-header">
        <h1 class="section-title">我的單字庫</h1>
        <span class="word-count-badge">${words.length} 個單字</span>
      </div>
      <div class="db-toolbar">
        <button class="btn-icon btn-add" id="add-word-btn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>新增</button>
        <button class="btn-icon btn-export" id="export-btn">${uiIcon('download')}匯出</button>
        <button class="btn-icon btn-import" id="import-btn">${uiIcon('upload')}匯入</button>
        <button class="btn-icon ${dm?'btn-delete-confirm':'btn-delete-toggle'}" id="delete-toggle-btn"${words.length===0?' disabled':''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>${dm?(sel.size>0?`確認(${sel.size})`:'確認'):'刪除'}</button>
        <button class="btn-icon ${acm?'btn-ai-correct-active':'btn-ai-correct'}" id="ai-correct-btn"${!DB.getApiKey()||words.length===0?' disabled':''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 9.5-9.5z"/></svg>${acm?'取消更正':'AI 更正'}</button>
        ${acm?`<button class="btn-icon btn-ai-correct-run" id="ai-correct-run-btn" style="background:var(--primary);color:#fff">${acs.size>0?`執行 AI 更正 (${acs.size})`:'執行 AI 更正'}</button>`:''}
      </div>
      <input type="file" id="csv-file-input" accept=".csv" style="display:none">
      <!-- 排序列 -->
      <div class="db-sort-bar">
        <span class="db-sort-label">排序：</span>
        <button class="db-sort-chip ${this.sortMode==='createdAt'?'active':''}" data-sort="createdAt" aria-pressed="${this.sortMode === 'createdAt'}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
          建立時間
        </button>
        <button class="db-sort-chip ${this.sortMode==='alpha'?'active':''}" data-sort="alpha" aria-pressed="${this.sortMode === 'alpha'}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6l8-3 8 3"/><path d="M4 10h16"/><path d="M4 14h16"/><path d="M4 18h16"/></svg>
          五十音順
        </button>
        <button class="db-sort-chip ${this.sortMode==='wrongCount'?'active':''}" data-sort="wrongCount" aria-pressed="${this.sortMode === 'wrongCount'}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          錯誤次數
        </button>
      </div>
      ${dm ? `<button id="db-back-to-top" class="db-back-to-top" title="回到頂部"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="18 15 12 9 6 15"/></svg></button>` : ''}
      <label class="db-local-search"><input id="db-local-search" type="search" autocomplete="off" aria-label="搜尋本機單字" placeholder="搜尋日文、中文或拼音" value="${escapeHTML(this._search)}"></label>
      <details class="lookup-card">
        <!-- Card header -->
        <summary class="lookup-card-header">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;flex-shrink:0"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
          <span>日語辭典</span>
        </summary>
        <!-- Segmented tab control -->
        <div class="lookup-seg-wrap">
          <div class="lookup-seg">
            <button class="lookup-seg-btn" data-tab="ecdict">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;flex-shrink:0"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
              <span class="lookup-seg-label">ECDICT</span>
              ${ecdictLoaded
                ? `<span class="lookup-seg-sub">${Math.round(ecdictMeta.count/10000)}萬字</span>`
                : `<span class="lookup-seg-sub unloaded">未載入</span>`}
            </button>
            <button class="lookup-seg-btn active" data-tab="ai">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;flex-shrink:0"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.22 4.22l2.12 2.12M17.66 17.66l2.12 2.12M2 12h3M19 12h3M4.22 19.78l2.12-2.12M17.66 6.34l2.12-2.12"/></svg>
              <span class="lookup-seg-label">AI 查詢</span>
              <span class="lookup-seg-sub">${(Gemini.AVAILABLE_MODELS.find(m=>m.id===DB.getModel())?.id || DB.getModel()).replace('gemini-','').replace('-it','')}</span>
            </button>
          </div>
        </div>
        <!-- ECDICT pane -->
        <div class="lookup-pane" id="pane-ecdict" style="display:none">
          ${ecdictLoaded
            ? `<div class="ecdict-search-wrap">
                <div class="ecdict-search-row">
                  <input class="ecdict-search-input" id="ecdict-search" placeholder="搜尋 ECDICT 單字..." autocorrect="off" autocapitalize="off" spellcheck="false">
                  <button class="ecdict-clear-btn" id="ecdict-clear-btn" title="清除" style="display:none">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                  </button>
                </div>
                <div class="ecdict-results" id="ecdict-results"></div>
               </div>
               <div class="ecdict-actions"><button class="btn-icon btn-ecdict-reload" id="ecdict-reload-btn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>重新載入 CSV</button></div>`
            : `<div class="ecdict-intro"><p>載入 ECDICT.csv 後可快速搜尋單字並新增至練習庫。<br>資料儲存於本機，無需網路。</p><button class="btn-ecdict-load" id="ecdict-load-btn"><svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M2 7C2 5.9 2.9 5 4 5H10L12 7H20C21.1 7 22 7.9 22 9V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V7Z" fill="#f5a623" stroke="#d4891a" stroke-width="1.5" stroke-linejoin="round"/><path d="M2 10H22V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V10Z" fill="#ffc84a" stroke="#d4891a" stroke-width="1.5" stroke-linejoin="round"/></svg>選擇 ECDICT.csv 檔案</button></div>`}
          <div id="ecdict-progress" style="display:none"><div class="ecdict-progress-bar"><div class="ecdict-progress-fill" id="ecdict-progress-fill"></div></div><div class="ecdict-progress-text" id="ecdict-progress-text">準備中...</div></div>
        </div>
        <!-- AI pane -->
        <div class="lookup-pane" id="pane-ai">
          ${DB.getApiKey()
            ? `<div class="ai-search-wrap">
                <div class="ecdict-search-row">
                  <div class="ai-input-wrap">
                    <input class="ecdict-search-input" id="ai-word-input" placeholder="輸入日文單字查詢..." autocorrect="off" autocapitalize="off" spellcheck="false">
                    <button class="ecdict-clear-btn ai-clear-btn" id="ai-word-clear-btn" title="清除" style="display:none">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </button>
                  </div>
                  <button class="ai-search-btn" id="ai-search-btn" title="查詢">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:16px;height:16px"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                  </button>
                </div>
                <div id="ai-results"></div>
               </div>`
            : `<div class="ecdict-intro"><p>使用 Gemini AI 查詢日文語彙、假名讀音、羅馬拼音、詞性與繁體中文釋義。<br>請先在設定頁填入 Gemini API Key。</p><button class="btn-ecdict-load" id="ai-goto-settings-btn">前往設定</button></div>`}
        </div>
        <input type="file" id="ecdict-file-input" accept=".csv" style="display:none">
      </details>
      <div class="db-list-scroll"><div class="db-list" id="db-list"></div></div>
      <nav id="db-pagination" class="list-pagination" aria-label="單字庫分頁"></nav>
    `;
    organizeWordActions(container, dm || acm);
    this._refreshWordList(container);
    const search = container.querySelector('#db-local-search');
    let localSearchTimer;
    const updateSearch = () => {
      clearTimeout(localSearchTimer);
      if (!search.isConnected) return;
      this._page = 0;
      this._search = search.value;
      this._refreshWordList(container);
      document.getElementById('view-container').scrollTop = 0;
    };
    search.addEventListener('compositionstart', () => clearTimeout(localSearchTimer));
    search.addEventListener('compositionend', updateSearch);
    search.addEventListener('input', event => {
      if (event.isComposing) {
        clearTimeout(localSearchTimer);
        return;
      }
      if (search.value === this._search) return;
      clearTimeout(localSearchTimer);
      // Retain the typed query even when the user navigates away inside the debounce window.
      this._search = search.value;
      this._page = 0;
      localSearchTimer = setTimeout(updateSearch, 80);
    });
    // ── Tab switching ──
    document.querySelectorAll('.lookup-seg-btn').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.lookup-seg-btn').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        const pane = tab.dataset.tab;
        document.getElementById('pane-ecdict').style.display = pane === 'ecdict' ? '' : 'none';
        document.getElementById('pane-ai').style.display = pane === 'ai' ? '' : 'none';
        if (pane === 'ai') setTimeout(() => document.getElementById('ai-word-input')?.focus(), 50);
      });
    });

    // ── Go to settings (when no API key) ──
    document.getElementById('ai-goto-settings-btn')?.addEventListener('click', () => Router.navigate('settings'));

    // ── AI word lookup ──
    const aiWordInput = document.getElementById('ai-word-input');
    const aiSearchBtn = document.getElementById('ai-search-btn');
    const aiResults   = document.getElementById('ai-results');

    const existingWordsSet = () => new Set(DB.getWords().map(w => w.english.toLowerCase()));

    const renderAIResults = (entries) => {
      if (!aiResults) return;
      if (!entries.length) {
        aiResults.innerHTML = '<div class="ecdict-no-result">查無結果，請確認單字拼寫</div>';
        return;
      }
      const existing = existingWordsSet();
      aiResults.innerHTML = entries.map((e, idx) => {
        const alreadyIn = existing.has((e.english||'').toLowerCase());
        return `<div class="ai-result-card" data-idx="${idx}">
          <div class="ai-result-top">
            <span class="ai-result-word">${escapeHTML(e.english)}</span>
            ${e.phonetic ? `<span class="ai-result-phonetic">${escapeHTML(e.phonetic)}${e.romaji ? `・${escapeHTML(e.romaji)}` : ''}</span>` : ''}
            <span class="ai-result-pos-badge">${escapeHTML(e.pos||'')}</span>
            ${e.jlpt ? `<span class="ai-result-pos-badge">${escapeHTML(e.jlpt)}</span>` : ''}
          </div>
          <div class="ai-result-zh">${escapeHTML(e.chinese||'')}</div>
          ${e.example ? `<div class="ai-result-example">${escapeHTML(e.example)}${e.exampleReading ? `<small>${escapeHTML(e.exampleReading)}</small>` : ''}</div>` : ''}
          ${alreadyIn
            ? `<button class="ecdict-add-btn added" disabled>✓ 已在詞庫</button>`
            : `<button class="ecdict-add-btn ai-add-btn" data-idx="${idx}">＋ 加入詞庫</button>`}
        </div>`;
      }).join('');

      // Bind add buttons
      aiResults.querySelectorAll('.ai-add-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const entry = entries[parseInt(btn.dataset.idx)];
          DB.addWord({
            english:      entry.english,
            partOfSpeech: entry.pos || '',
            chinese:      entry.chinese || '',
            phonetic:     entry.phonetic || '',
            reading:      entry.reading || entry.phonetic || '',
            romaji:       entry.romaji || '',
            example:      entry.example || '',
            exampleReading: entry.exampleReading || '',
            jlpt:         entry.jlpt || '未分級'
          });
          btn.textContent = '✓ 已在詞庫';
          btn.classList.add('added');
          btn.disabled = true;
          showToast(`✓ 已加入「${entry.english}」${entry.pos ? ' ' + entry.pos : ''}`);
          // Clear the search input and hide ✕ button
          const _inp = document.getElementById('ai-word-input');
          const _clr = document.getElementById('ai-word-clear-btn');
          if (_inp) _inp.value = '';
          if (_clr) _clr.style.display = 'none';
          // Instantly update the word list below without re-rendering the whole page
          this._refreshWordList(container);
        });
      });
    };

    const doAISearch = async () => {
      const word = aiWordInput?.value.trim();
      if (!word) return;
      if (!aiResults) return;
      aiResults.innerHTML = '<div class="ai-loading"><span class="ai-spinner"></span>AI 查詢中...</div>';
      aiSearchBtn && (aiSearchBtn.disabled = true);
      try {
        const entries = await Gemini.lookupWord(word);
        renderAIResults(entries);
      } catch(err) {
        let msg = '查詢失敗，請稍後再試';
        const detail = String(err?.message || '');
        if (detail === 'NO_API_KEY') msg = '請先在設定頁填入 Gemini API Key';
        else if (detail === 'NETWORK_ERROR') msg = '網路錯誤，請確認連線';
        else if (/api key|apikey|invalid|permission|authentication/i.test(detail)) msg = 'API Key 無效或權限不足，請至設定頁確認';
        else if (/quota|rate limit/i.test(detail)) msg = '模型配額或速率限制已滿，請稍後再試或更換模型';
        else if (/user location is not supported|region|location|failed_precondition|REGION_UNSUPPORTED/i.test(detail)) msg = 'Gemini API 受目前網路或地區限制，請改用可支援 Gemini API 的網路，或至設定頁確認 API Key';
        else if (/model|not found|not supported|deprecated/i.test(detail)) msg = '目前模型不可用，已嘗試 fallback；請到設定頁改選其他模型';
        aiResults.innerHTML = `<div class="ecdict-no-result">${msg}${detail && detail !== msg ? `<br><span style="font-size:11px;opacity:.65">${escapeHTML(detail)}</span>` : ''}</div>`;
      } finally {
        aiSearchBtn && (aiSearchBtn.disabled = false);
      }
    };

    aiSearchBtn?.addEventListener('click', doAISearch);
    aiWordInput?.addEventListener('keydown', e => { if (e.key === 'Enter') doAISearch(); });

    // X clear button for ai-word-input
    const aiWordClearBtn = document.getElementById('ai-word-clear-btn');
    aiWordInput?.addEventListener('input', () => {
      if (aiWordClearBtn) aiWordClearBtn.style.display = aiWordInput.value ? '' : 'none';
    });
    aiWordClearBtn?.addEventListener('click', () => {
      if (aiWordInput) { aiWordInput.value = ''; aiWordInput.focus(); }
      if (aiResults)   aiResults.innerHTML = '';
      if (aiWordClearBtn) aiWordClearBtn.style.display = 'none';
    });

    // ECDICT events
    const ecdictFileInput = document.getElementById('ecdict-file-input');
    const handleEcdictFile = async (file) => {
      if (!file) return;
      const progressEl = document.getElementById('ecdict-progress');
      const progressFill = document.getElementById('ecdict-progress-fill');
      const progressText = document.getElementById('ecdict-progress-text');
      if (progressEl) progressEl.style.display = 'block';
      const text = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = e => resolve(e.target.result); reader.onerror = reject; if(progressText) progressText.textContent='讀取檔案中...'; reader.readAsText(file, 'UTF-8'); });
      if(progressText) progressText.textContent = '解析中，請稍候...';
      try {
        const count = await ECDICT.importCSV(text, (loaded, total) => {
          const pct = Math.round((loaded/total)*100);
          if (progressFill) progressFill.style.width = pct+'%';
          if (progressText) progressText.textContent = `已處理 ${loaded.toLocaleString()} / ${total.toLocaleString()} 筆...`;
        });
        showToast(`✓ ECDICT 已載入 ${count.toLocaleString()} 個單字`, 3000);
        this.renderList(container);
      } catch(err) { console.error(err); showToast('載入失敗，請確認檔案格式'); if(progressEl) progressEl.style.display='none'; }
    };
    ecdictFileInput?.addEventListener('change', async (e) => { const file = e.target.files[0]; e.target.value=''; await handleEcdictFile(file); });
    document.getElementById('ecdict-load-btn')?.addEventListener('click', () => ecdictFileInput.click());
    document.getElementById('ecdict-reload-btn')?.addEventListener('click', () => ecdictFileInput.click());
    // ECDICT search
    const ecdictSearchInput = document.getElementById('ecdict-search');
    const ecdictResults = document.getElementById('ecdict-results');
    const ecdictClearBtn = document.getElementById('ecdict-clear-btn');
    const clearEcdictSearch = () => {
      if (ecdictSearchInput) { ecdictSearchInput.value = ''; ecdictSearchInput.focus(); }
      if (ecdictResults) ecdictResults.innerHTML = '';
      if (ecdictClearBtn) ecdictClearBtn.style.display = 'none';
    };
    ecdictClearBtn?.addEventListener('click', clearEcdictSearch);

    let searchTimer = null;
    ecdictSearchInput?.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const q = ecdictSearchInput.value.trim();
      if (ecdictClearBtn) ecdictClearBtn.style.display = ecdictSearchInput.value ? 'flex' : 'none';
      if (!q) { ecdictResults.innerHTML=''; return; }
      searchTimer = setTimeout(async () => {
        const results = await ECDICT.search(q, 15);
        if (!ecdictResults) return;
        if (!results.length) { ecdictResults.innerHTML=`<div class="ecdict-no-result">查無結果</div>`; return; }
        const existingWords = new Set(DB.getWords().map(w => w.english));
        ecdictResults.innerHTML = results.map(r => `
          <div class="ecdict-result-item" data-word="${escapeAttr(r.word)}" data-pos="${escapeAttr(r.pos)}" data-zh="${encodeURIComponent(r.chinese||'')}" data-phonetic="${escapeAttr(r.phonetic||'')}">
            <div class="ecdict-result-word">${escapeHTML(r.word)}${r.phonetic?`<span class="ecdict-result-phonetic">/${escapeHTML(r.phonetic)}/</span>`:''}</div>
            <div class="ecdict-result-zh">${escapeHTML(r.chinese)}</div>
            ${existingWords.has(r.word)?`<button class="ecdict-add-btn added" disabled>✓ 已在詞庫</button>`:`<button class="ecdict-add-btn" data-add="${escapeAttr(r.word)}">＋ 加入詞庫</button>`}
          </div>`).join('');
        const POS_OPTIONS = [
          { code:'n.',     label:'n.     名詞' },
          { code:'v.',     label:'v.     動詞' },
          { code:'adj.',   label:'adj.  形容詞' },
          { code:'adv.',   label:'adv.  副詞' },
          { code:'prep.',  label:'prep. 介系詞' },
          { code:'conj.',  label:'conj. 連接詞' },
          { code:'pron.',  label:'pron. 代名詞' },
          { code:'aux.',   label:'aux.  助動詞' },
          { code:'num.',   label:'num.  數詞' },
          { code:'interj.',label:'interj. 感嘆詞' },
          { code:'',       label:'（不設定）' },
        ];
        ecdictResults.querySelectorAll('[data-add]').forEach(btn => btn.addEventListener('click', () => {
          const item = btn.closest('.ecdict-result-item');
          // If picker already open, close it
          if (item.querySelector('.ecdict-pos-picker')) {
            item.querySelector('.ecdict-pos-picker').remove();
            btn.style.display = '';
            return;
          }
          // Hide the add button and show pos picker
          btn.style.display = 'none';
          const suggested = item.dataset.pos || '';
          const picker = document.createElement('div');
          picker.className = 'ecdict-pos-picker';
          picker.innerHTML = `
            <div class="ecdict-pos-picker-label">選擇詞性後加入詞庫：</div>
            <div class="ecdict-pos-chips">
              ${POS_OPTIONS.map(o => `<button class="ecdict-pos-chip${o.code === suggested ? ' suggested' : ''}" data-pos="${o.code}">${o.label}</button>`).join('')}
            </div>
            <button class="ecdict-pos-cancel">取消</button>
          `;
          item.appendChild(picker);
          // Cancel
          picker.querySelector('.ecdict-pos-cancel').addEventListener('click', () => {
            picker.remove();
            btn.style.display = '';
          });
          // Select pos and add
          picker.querySelectorAll('.ecdict-pos-chip').forEach(chip => {
            chip.addEventListener('click', () => {
              const chosenPos = chip.dataset.pos;
              DB.addWord({ english: item.dataset.word, partOfSpeech: chosenPos, chinese: decodeURIComponent(item.dataset.zh), phonetic: item.dataset.phonetic });
              // Update button to "已在詞庫"
              picker.remove();
              btn.style.display = '';
              btn.textContent = '✓ 已在詞庫'; btn.classList.add('added'); btn.disabled = true;
              showToast(`✓ 已加入「${item.dataset.word}」${chosenPos ? ' ' + chosenPos : ''}`);
              // 清除搜尋欄並隱藏結果
              const si = document.getElementById('ecdict-search');
              const cb = document.getElementById('ecdict-clear-btn');
              const er = document.getElementById('ecdict-results');
              if (si) si.value = '';
              if (cb) cb.style.display = 'none';
              if (er) er.innerHTML = '';
              this._refreshWordList(container);
            });
          });
        }));
      }, 300);
    });
    // Back-to-top button (delete mode)
    document.getElementById('db-back-to-top')?.addEventListener('click', () => {
      // Scroll the main content area to top
      const scroller = document.getElementById('view-container');
      if (scroller) scroller.scrollTo({ top: 0, behavior: 'smooth' });
    });
    // Sort chips
    container.querySelectorAll('.db-sort-chip').forEach(btn => btn.addEventListener('click', () => {
      this.sortMode = btn.dataset.sort;
      this._page = 0;
      AppStorage.setItem('dbSortMode', this.sortMode);
      container.querySelectorAll('.db-sort-chip').forEach(chip => {
        const selected = chip === btn;
        chip.classList.toggle('active', selected);
        chip.setAttribute('aria-pressed', String(selected));
      });
      this._refreshWordList(container);
    }));
    // Toolbar events
    document.getElementById('add-word-btn')?.addEventListener('click', () => this.showAddModal(container));
    document.getElementById('export-btn')?.addEventListener('click', () => {
      if (!this._sortedWords().length) { showToast('資料庫是空的'); return; }
      const blob = new Blob(['\uFEFF'+DB.exportCSV()], {type:'text/csv;charset=utf-8;'});
      const url = URL.createObjectURL(blob); const a = document.createElement('a');
      a.href=url; a.download=`japanese_vocab_${todayStr().replace(/\//g,'-')}.csv`; a.click(); URL.revokeObjectURL(url);
      showToast('✓ CSV 已匯出');
    });
    document.getElementById('import-btn')?.addEventListener('click', () => document.getElementById('csv-file-input').click());
    document.getElementById('csv-file-input')?.addEventListener('change', (e) => {
      const file = e.target.files[0]; if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try { const result = DB.importCSV(ev.target.result); showToast(`✓ 已匯入 ${result.added} 個新單字${result.skipped>0?`，略過 ${result.skipped} 筆`:''}`); this.renderList(container); }
        catch(err) { showToast(err.message==='FORMAT_MISMATCH_VOCAB' ? '❌ 格式錯誤：請使用單字庫 CSV（可先匯出取得範本）' : '匯入失敗，請確認 CSV 格式', 3500); }
        e.target.value = '';
      };
      reader.readAsText(file, 'UTF-8');
    });
    const svgTrash = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>`;
    document.getElementById('delete-toggle-btn')?.addEventListener('click', () => {
      if (dm && sel.size > 0) this.confirmDelete(container);
      else if (dm) { this.deleteMode=false; this.selectedIds.clear(); this.renderList(container); }
      else { this.deleteMode=true; this.aiCorrectMode=false; this.aiCorrectIds.clear(); this.renderList(container); }
    });
    document.getElementById('ai-correct-btn')?.addEventListener('click', () => {
      if (!DB.getApiKey()) { showToast('請先在設定頁填入 Gemini API Key'); return; }
      if (acm) { this.aiCorrectMode=false; this.aiCorrectIds.clear(); this.renderList(container); }
      else { this.aiCorrectMode=true; this.deleteMode=false; this.selectedIds.clear(); this.renderList(container); }
    });
    document.getElementById('ai-correct-run-btn')?.addEventListener('click', () => {
      if (this.aiCorrectIds.size === 0) { showToast('請先勾選要更正的單字'); return; }
      this.runAiCorrect(container);
    });
  },
  async runAiCorrect(container) {
    const ids = [...this.aiCorrectIds];
    const words = DB.getWords().filter(w => ids.includes(w.id));
    if (!words.length) return;

    // Show progress modal
    Modal.show(`<div class="modal-handle"></div>
      <div class="modal-title">AI 查詢中…</div>
      <div style="text-align:center;padding:20px 0">
        <span class="ai-spinner" style="width:32px;height:32px;border-width:3px;display:inline-block"></span>
        <div id="ai-correct-status" style="margin-top:12px;color:var(--text-secondary);font-size:14px">正在查詢 ${words.length} 個單字…</div>
      </div>`);

    const results = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const statusEl = document.getElementById('ai-correct-status');
      if (statusEl) statusEl.textContent = `查詢中 ${i+1} / ${words.length}：${w.english}`;
      try {
        const entries = await Gemini.lookupWord(w.english);
        results.push({ original: w, entries: (entries && entries.length) ? entries : null, error: null });
      } catch(e) {
        results.push({ original: w, entries: null, error: e.message || '查詢失敗' });
      }
    }
    Modal.hide();
    this.showAiCorrectConfirmModal(results, container);
  },

  showAiCorrectConfirmModal(results, container) {
    const hasData = results.filter(r => r.entries && r.entries.length);
    const noData  = results.filter(r => !r.entries);
    const POS_OPTS = ['n.','v.','adj.','adv.','prep.','conj.','pron.','aux.','num.','interj.'];

    Modal.show(`<div class="modal-handle"></div>
      <div class="modal-title">確認 AI 更正</div>
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:12px">
        取得 ${hasData.length} 筆建議${noData.length ? `，${noData.length} 筆查無結果` : ''}。
        可修改中文後按「確認修正」套用。
      </div>
      <div id="ai-correct-list" style="max-height:55vh;overflow-y:auto;display:flex;flex-direction:column;gap:10px">
        ${results.map(r => {
          if (!r.entries || !r.entries.length) {
            return `<div style="padding:10px;background:var(--surface);border-radius:8px;border:1px solid var(--border);opacity:0.6">
              <span style="font-weight:600;color:var(--text-primary)">${r.original.english}</span>
              <span style="margin-left:8px;font-size:12px;color:var(--danger)">❌ ${r.error || '查無結果'}</span>
            </div>`;
          }
          const rawPhonetic = (r.entries[0].phonetic || '').replace(/^\/+|\/+$/g, '');
          // Default to entry matching original pos, else first
          const defIdx = Math.max(0, r.entries.findIndex(e => e.pos === r.original.partOfSpeech));
          return `<div class="ai-correct-item" data-word-id="${r.original.id}" data-phonetic="${rawPhonetic}" style="padding:12px;background:var(--surface);border-radius:10px;border:1px solid var(--border)">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap">
              <span style="font-weight:700;font-size:15px;color:var(--text-primary)">${r.entries[0].english}</span>
              ${rawPhonetic ? `<span style="font-size:12px;color:var(--text-secondary)">/${rawPhonetic}/</span>` : ''}
              <span style="font-size:11px;color:var(--text-muted);margin-left:auto">原：${r.original.partOfSpeech||'—'} ${r.original.chinese}</span>
            </div>
            <div style="display:flex;gap:8px;align-items:center;margin-bottom:6px">
              <span style="font-size:12px;color:var(--text-secondary);white-space:nowrap">詞性</span>
              <select class="ai-correct-pos" style="flex:1;padding:5px 8px;font-size:13px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--text-primary)"
                data-all-entries="${encodeURIComponent(JSON.stringify(r.entries))}">
                ${r.entries.map((e, i) => `<option value="${i}" ${i===defIdx?'selected':''}>${escapeHTML(e.pos)}</option>`).join('')}
              </select>
            </div>
            <div style="display:flex;gap:8px;align-items:center">
              <span style="font-size:12px;color:var(--text-secondary);white-space:nowrap">中文</span>
              <input class="ai-correct-zh" type="text"
                style="flex:1;padding:5px 8px;font-size:13px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--text-primary)"
                value="${escapeAttr(r.entries[defIdx].chinese)}">
            </div>
          </div>`;
        }).join('')}
      </div>
      <div style="display:flex;gap:8px;margin-top:14px">
        <button class="modal-btn-cancel" id="ai-cc-cancel" style="flex:1">取消</button>
        <button class="modal-btn-confirm" id="ai-cc-confirm" style="flex:2${!hasData.length?' opacity:0.4;pointer-events:none':''}">確認修正 ${hasData.length} 個</button>
      </div>`);

    // Wire: when pos changes, update chinese field
    document.querySelectorAll('.ai-correct-pos').forEach(sel => {
      sel.addEventListener('change', () => {
        const entries = JSON.parse(decodeURIComponent(sel.dataset.allEntries));
        const idx = parseInt(sel.value);
        const zhInput = sel.closest('.ai-correct-item').querySelector('.ai-correct-zh');
        if (zhInput && entries[idx]) zhInput.value = entries[idx].chinese;
      });
    });

    document.getElementById('ai-cc-cancel').addEventListener('click', () => {
      Modal.hide();
      this.aiCorrectMode = false; this.aiCorrectIds.clear();
      this.renderList(container);
    });

    document.getElementById('ai-cc-confirm').addEventListener('click', () => {
      let updated = 0;
      document.querySelectorAll('.ai-correct-item[data-word-id]').forEach(item => {
        const id = item.dataset.wordId;
        const phonetic = item.dataset.phonetic || '';
        const posSel = item.querySelector('.ai-correct-pos');
        const zhInput = item.querySelector('.ai-correct-zh');
        if (!posSel || !zhInput) return;
        const posText = posSel.options[posSel.selectedIndex]?.text || '';
        const chinese = zhInput.value.trim();
        if (!chinese) return;
        DB.updateWord(id, { phonetic, partOfSpeech: posText, chinese });
        updated++;
      });
      Modal.hide();
      this.aiCorrectMode = false; this.aiCorrectIds.clear();
      showToast(`✓ 已更正 ${updated} 個單字`);
      this.renderList(container);
    });
  },
  confirmDelete(container) {
    const count = this.selectedIds.size;
    Modal.show(`<div class="modal-handle"></div><div class="modal-title">確認刪除</div><p style="color:var(--text-muted);font-size:14px;margin-bottom:16px">確定要刪除這 <strong style="color:var(--danger)">${count}</strong> 個單字嗎？</p><div class="modal-actions"><button class="modal-btn-cancel" id="cancel-del">取消</button><button class="modal-btn-delete" id="confirm-del">確認刪除 ${count} 個</button></div>`);
    document.getElementById('cancel-del').addEventListener('click', () => Modal.hide());
    document.getElementById('confirm-del').addEventListener('click', () => {
      DB.deleteWords([...this.selectedIds]); this.deleteMode=false; this.selectedIds.clear();
      Modal.hide(); showToast(`已刪除 ${count} 個單字`); this.renderList(container);
    });
  },
  showAddModal(container) {
    const posOptions = ['名詞','五段動詞','一段動詞','不規則動詞','い形容詞','な形容詞','副詞','助詞','接續詞','慣用語'];
    Modal.show(`<div class="modal-handle"></div><div class="modal-title">新增日文語彙</div>
      <div class="form-group"><label class="form-label" for="new-en">日文語彙 *</label><input class="form-input" id="new-en" placeholder="例：食べる" lang="ja" autocorrect="off" autocapitalize="off" spellcheck="false" inputmode="text"></div>
      <div class="form-group"><label class="form-label" for="new-pos">詞性 *</label><select class="form-select" id="new-pos">${posOptions.map(p=>`<option>${escapeHTML(p)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label" for="new-zh">繁體中文意思 *</label><input class="form-input" id="new-zh" placeholder="例：吃；食用"></div>
      <div class="form-group"><label class="form-label" for="new-phonetic">假名讀音（可選）</label><input class="form-input" id="new-phonetic" placeholder="例：たべる" lang="ja" autocorrect="off" autocapitalize="off"></div>
      <div class="form-group"><label class="form-label" for="new-romaji">羅馬拼音（可選）</label><input class="form-input" id="new-romaji" placeholder="例：taberu" autocorrect="off" autocapitalize="off"></div>
      <div class="form-group"><label class="form-label" for="new-jlpt">JLPT 等級</label><select class="form-select" id="new-jlpt">${['N5','N4','N3','N2','N1','未分級'].map(level=>`<option>${escapeHTML(level)}</option>`).join('')}</select></div>
      <div class="modal-actions"><button class="modal-btn-cancel" id="cancel-add">取消</button><button class="modal-btn-confirm" id="confirm-add">新增</button></div>`);
    document.getElementById('cancel-add').addEventListener('click', () => Modal.hide());
    document.getElementById('confirm-add').addEventListener('click', () => {
      const en=document.getElementById('new-en').value.trim(); const pos=document.getElementById('new-pos').value;
      const zh=document.getElementById('new-zh').value.trim(); const phonetic=document.getElementById('new-phonetic').value.trim();
      const romaji=document.getElementById('new-romaji').value.trim(); const jlpt=document.getElementById('new-jlpt').value;
      if (!en||!zh) { showToast('請填入日文語彙和繁體中文意思'); return; }
      DB.addWord({english:en,partOfSpeech:pos,chinese:zh,phonetic,reading:phonetic,romaji,jlpt}); Modal.hide(); showToast('✓ 日文語彙已新增'); this.renderList(container);
    });
    setTimeout(() => document.getElementById('new-en')?.focus(), 100);
  },
  showEditModal(word, container) {
    const posOptions = ['名詞','五段動詞','一段動詞','不規則動詞','い形容詞','な形容詞','副詞','助詞','接續詞','慣用語'];
    const selectedPos = word.partOfSpeech === 'p}' ? '未分類' : word.partOfSpeech;
    const selectedLevel = !word.jlpt || /^level}$/i.test(word.jlpt) ? '未分級' : word.jlpt;
    const levels = ['N5', 'N4', 'N3', 'N2', 'N1', '未分級'];
    if (selectedPos && !posOptions.includes(selectedPos)) posOptions.unshift(selectedPos);
    if (!levels.includes(selectedLevel)) levels.push(selectedLevel);
    Modal.show(`<div class="modal-handle"></div><div class="modal-title">編輯日文語彙</div>
      <div class="form-group"><label class="form-label" for="edit-en">日文語彙</label><input class="form-input" id="edit-en" value="${escapeAttr(word.english)}" lang="ja" autocorrect="off" autocapitalize="off" spellcheck="false"></div>
      <div class="form-group"><label class="form-label" for="edit-pos">詞性</label><select class="form-select" id="edit-pos">${posOptions.map(p=>`<option ${p===selectedPos?'selected':''}>${escapeHTML(p)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label" for="edit-zh">中文意思</label><input class="form-input" id="edit-zh" value="${escapeAttr(word.chinese)}"></div>
      <div class="form-group"><label class="form-label" for="edit-phonetic">假名讀音（可選）</label><input class="form-input" id="edit-phonetic" value="${escapeAttr(word.phonetic||'')}" lang="ja" autocorrect="off" autocapitalize="off"></div>
      <div class="form-group"><label class="form-label" for="edit-romaji">羅馬拼音（可選）</label><input class="form-input" id="edit-romaji" value="${escapeAttr(word.romaji||'')}" autocorrect="off" autocapitalize="off"></div>
      <div class="form-group"><label class="form-label" for="edit-jlpt">JLPT 等級</label><select class="form-select" id="edit-jlpt">${levels.map(level=>`<option ${level===selectedLevel?'selected':''}>${escapeHTML(level)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label" for="edit-weight">頻率加權</label><select class="form-select" id="edit-weight">${[1,2,3,5].map(n=>`<option value="${n}" ${n===(word.frequencyWeight||1)?'selected':''}>${n} 倍${n===1?' (預設)':''}</option>`).join('')}</select></div>
      <div style="font-size:12px;color:var(--text-muted);margin-bottom:12px">答錯次數：${word.wrongCount||0} 次</div>
      <div class="modal-actions"><button class="modal-btn-cancel" id="cancel-edit">取消</button><button class="modal-btn-confirm" id="confirm-edit">儲存</button></div>`);
    document.getElementById('cancel-edit').addEventListener('click', () => Modal.hide());
    document.getElementById('confirm-edit').addEventListener('click', () => {
      const en=document.getElementById('edit-en').value.trim(); const pos=document.getElementById('edit-pos').value;
      const zh=document.getElementById('edit-zh').value.trim(); const phonetic=document.getElementById('edit-phonetic').value.trim();
      const romaji=document.getElementById('edit-romaji').value.trim(); const jlpt=document.getElementById('edit-jlpt').value;
      const weight=parseInt(document.getElementById('edit-weight').value);
      if (!en||!zh) { showToast('請填入日文語彙和繁體中文意思'); return; }
      DB.updateWord(word.id,{english:en,japanese:en,partOfSpeech:pos,chinese:zh,phonetic,reading:phonetic,romaji,jlpt,frequencyWeight:weight});
      Modal.hide(); showToast('✓ 已儲存'); this.renderList(container);
    });
  }
};

// ===========================
// STATS VIEW — statistics display; CSV export lives in Settings
// ===========================

// ===========================
// ESSAY VIEW
// ===========================
Views.essay = {
  _mode: 'vocab',   // 'vocab' | 'ai'
  _topic: '',       // topic string (Japanese)
  _topicZh: '',     // topic string (Chinese)
  _pool: [],        // selected vocab words

  render(container, keepMode) {
    if (!keepMode) { this._mode = 'vocab'; this._topic = ''; }
    const words  = DB.getWords();
    const hasKey = !!DB.getApiKey();
    this._pool = [...words].sort(() => Math.random() - 0.5).slice(0, 3);
    const draft = loadPracticeDraft('essay:' + this._mode);
    if (draft?.text) { this._pool = draft.pool || this._pool; this._topic = draft.topic || ''; this._topicZh = draft.topicZh || ''; }
    Router.essayActive = !!draft?.text;

    const modeVocabActive = this._mode === 'vocab';

    container.innerHTML = `
      <div class="practice-compact-page essay-practice-page">
      <div class="section-header practice-page-header">
        <button class="back-link" id="essay-back-btn">← 返回</button>
        <h1 class="section-title">文章撰寫</h1>
      </div>
      ${renderPracticeModeSelector('essay')}
      <section class="practice-compact-card essay-practice-card">
      <div class="practice-compact-heading">
        <div class="practice-compact-mark" aria-hidden="true">文</div>
        <div><h2>日文文章撰寫</h2><p>選擇單字題目或 AI 出題，在同一頁完成寫作並送出批改。</p></div>
      </div>
      ${!hasKey ? '<div class="no-api-warning">請先在設定頁填入 Gemini API Key</div>' : ''}

      <div class="essay-mode-toggle">
        <button class="essay-mode-btn ${modeVocabActive?'active':''}" id="essay-mode-vocab">📚 單字題目</button>
        <button class="essay-mode-btn ${!modeVocabActive?'active':''}" id="essay-mode-ai">🤖 AI 出題</button>
      </div>

      <div id="essay-prompt-area">
        ${modeVocabActive ? this._buildVocabPrompt(words) : this._buildAiTopicArea()}
      </div>

      <div class="essay-input-card">
        <div class="essay-input-label">
          <span>撰寫文章</span>
          <span class="essay-char-count" id="essay-char-count">0 / 500</span>
        </div>
        <textarea class="essay-textarea" id="essay-textarea"
          placeholder="${modeVocabActive ? '請以上方 3 個單字為主題，撰寫一篇 500 字以內的日文文章...' : '請依照 AI 出題撰寫日文文章（500 字以內）...'}"
          maxlength="500"
          ${(modeVocabActive && words.length < 3) || !hasKey ? 'disabled' : ''}></textarea>
      </div>
      <button class="btn-primary" id="essay-submit-btn"
        ${(modeVocabActive && words.length < 3) || !hasKey || (!modeVocabActive && !this._topic) ? 'disabled' : ''}
        style="margin-top:8px">
        送出文章給 AI 批改
      </button>
      </section>
      <div id="essay-result-area" style="margin-top:16px"></div>
      <div style="height:20px"></div>
      </div>
    `;

    bindPracticeModeSelector(container, 'essay');

    // Mode changes use the same leave guard as navigation.
    document.getElementById('essay-mode-vocab')?.addEventListener('click', () => {
      Router.requestLeave(() => {
      this._mode = 'vocab'; this._topic = ''; this._topicZh = '';
      Router.essayActive = false;
      this.render(container, true);
      });
    });
    document.getElementById('essay-mode-ai')?.addEventListener('click', () => {
      Router.requestLeave(() => {
      this._mode = 'ai';
      Router.essayActive = false;
      this.render(container, true);
      });
    });

    document.getElementById('essay-back-btn').addEventListener('click', () => Router.requestLeave(() => { Router.essayActive = false; Views.practice.render(container); }));

    // Vocab mode: reroll
    document.getElementById('essay-reroll')?.addEventListener('click', () => {
      Router.requestLeave(() => {
      AppStorage.removeItem('practiceDraft:essay:vocab');
      Router.essayActive = false;
      this._mode = 'vocab'; this._topic = '';
      this.render(container, false);
      });
    });

    // AI mode: generate topic
    document.getElementById('essay-gen-topic-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('essay-gen-topic-btn');
      const topicBox = document.getElementById('ai-topic-box');
      const submitBtn = document.getElementById('essay-submit-btn');
      const textarea = document.getElementById('essay-textarea');
      btn.disabled = true; btn.textContent = '⏳ 生成中...';
      if (topicBox) topicBox.textContent = '正在請 AI 出題...';
      // Built-in Japanese/Traditional-Chinese topic list — no API call needed.
      const _TOPICS = [
        {en:'子どものころの楽しい思い出について書いてください。',zh:'請寫一段童年時的快樂回憶。'},
        {en:'あなたの理想の週末はどんな週末ですか。',zh:'你理想中的週末是什麼樣子？'},
        {en:'好きな食べ物と、その理由を説明してください。',zh:'請介紹你喜歡的食物及原因。'},
        {en:'毎日の生活で大切にしている習慣は何ですか。',zh:'日常生活中你重視哪一項習慣？'},
        {en:'行ってみたい日本の場所と、その理由を書いてください。',zh:'請寫下想去的日本景點及原因。'},
        {en:'あなたの趣味は生活にどんな影響を与えていますか。',zh:'你的興趣對生活帶來什麼影響？'},
        {en:'最近がんばったことについて書いてください。',zh:'請寫下最近努力完成的一件事。'},
        {en:'家族や友だちとの大切な思い出を紹介してください。',zh:'請介紹與家人或朋友的一段珍貴回憶。'},
        {en:'都会と田舎では、どちらに住みたいですか。理由も書いてください。',zh:'你想住都市還是鄉下？請說明原因。'},
        {en:'健康のためにしていることは何ですか。',zh:'你為健康做了哪些事？'},
        {en:'日本語を勉強して、できるようになったことを書いてください。',zh:'請寫下學習日文後學會或做到的事。'},
        {en:'好きな本、映画、またはドラマを紹介してください。',zh:'請介紹你喜歡的書、電影或戲劇。'},
        {en:'失敗から学んだ大切なことについて書いてください。',zh:'請寫下你從失敗中學到的重要事情。'},
        {en:'もし一年間外国に住めるなら、どこに住みたいですか。',zh:'如果能在國外住一年，你想住哪裡？'},
        {en:'あなたにとって「幸せ」とは何ですか。',zh:'對你而言，「幸福」是什麼？'},
        {en:'環境を守るために、私たちができることを書いてください。',zh:'請寫下我們能為環境保護做的事。'},
        {en:'音楽はあなたの気持ちにどんな影響を与えますか。',zh:'音樂如何影響你的心情？'},
        {en:'将来身につけたい技能と、その理由を説明してください。',zh:'請說明未來想學會的技能及原因。'},
        {en:'忙しいとき、どのように気分転換をしますか。',zh:'忙碌時你如何轉換心情？'},
        {en:'二十年後の生活はどう変わると思いますか。',zh:'你認為二十年後的生活會如何改變？'}
      ];
      // Pick a topic that hasn't been used recently (avoid repeats)
      if (!Views.essay._usedTopicIdxs) Views.essay._usedTopicIdxs = [];
      const available = _TOPICS.map((_,i)=>i).filter(i => !Views.essay._usedTopicIdxs.includes(i));
      if (available.length === 0) Views.essay._usedTopicIdxs = [];
      const pool2 = available.length > 0 ? available : _TOPICS.map((_,i)=>i);
      const idx = pool2[Math.floor(Math.random() * pool2.length)];
      Views.essay._usedTopicIdxs.push(idx);
      if (Views.essay._usedTopicIdxs.length > 10) Views.essay._usedTopicIdxs.shift();

      const picked = _TOPICS[idx];
      this._topic = picked.en;
      this._topicZh = picked.zh;
      if (topicBox) {
        topicBox.innerHTML =
          `<div style="font-weight:700;color:var(--text-primary);line-height:1.5;margin-bottom:5px">${escapeHTML(picked.en)}</div>` +
          `<div style="font-size:13px;color:var(--text-secondary);line-height:1.5">${escapeHTML(picked.zh)}</div>`;
      }
      if (textarea) textarea.disabled = false;
      if (submitBtn) submitBtn.disabled = false;
      btn.textContent = '🔄 換一題';
      btn.disabled = false;
    });

    const textarea = document.getElementById('essay-textarea');
    const charCount = document.getElementById('essay-char-count');
    if (draft?.text && textarea) { textarea.value = draft.text; charCount.textContent = `${draft.text.length} / 500 · 已載入草稿`; }
    textarea?.addEventListener('input', () => {
      const len = textarea.value.length;
      charCount.textContent = `${len} / 500`;
      charCount.style.color = len > 450 ? 'var(--danger)' : 'var(--text-muted)';
      Router.essayActive = len > 0;
      savePracticeDraft('essay:' + this._mode, { text: textarea.value, pool: this._pool, topic: this._topic, topicZh: this._topicZh });
    });

    document.getElementById('essay-submit-btn')?.addEventListener('click', async () => {
      const essay = textarea?.value.trim();
      if (!essay || essay.length < 30) { showToast('文章太短，請至少寫 30 個字元'); return; }
      const resultArea = document.getElementById('essay-result-area');
      const submitBtn = document.getElementById('essay-submit-btn');
      submitBtn.disabled = true; submitBtn.textContent = '⏳ AI 批改中...';
      const job = beginAIWork(container, resultArea, 'AI 正在批改文章…');

      const isAiMode = this._mode === 'ai';
      const topic    = this._topic;
      const pool     = isAiMode ? [] : this._pool;

      try {
        const feedback = isAiMode
          ? await Gemini.reviewEssayFree(essay, topic, job.options)
          : await Gemini.reviewEssay(essay, pool, job.options);
        if (!job.current()) return;
        Router.essayActive = textarea.value.trim() !== essay;
        this._renderFeedback(resultArea, feedback, essay, pool, container);
        const annotatedHtml = Views.essay._buildAnnotatedEssay(essay, (feedback.grammar||[]).map((g,i)=>({...g,idx:i})));
        DB.addEssaySession({ date: todayStr(), words: pool, essay, feedback: JSON.stringify(feedback), score: feedback.score, annotatedHtml, essayMode: isAiMode?'ai':'vocab', topic: isAiMode?topic:'' });
      } catch(e) {
        if (!job.current()) return;
        const raw = e.message || '';
        let msg = Gemini.describeError(e, '文章批改'), detail = '';
        if (raw === 'NO_API_KEY')          msg = '🔑 請先在設定頁填入 Gemini API Key';
        else if (raw === 'NETWORK_ERROR')  msg = '🌐 網路連線失敗，請確認網路後重試';
        else if (raw.startsWith('PARSE_ERROR')) { msg = '⚠️ AI 回應格式無法解析'; detail = raw.replace('PARSE_ERROR: ',''); }
        else if (raw === 'EMPTY_RESPONSE') msg = '⚠️ AI 回傳空白回應，請重試';
        else if (raw.includes('quota') || raw.includes('RESOURCE_EXHAUSTED')) msg = '⏳ API 配額已用盡，請稍後再試';
        else if (raw.includes('API_KEY_INVALID') || raw.includes('invalid')) msg = '🔑 API Key 無效';
        else if (raw.includes('429')) msg = '⏳ 請求過於頻繁，請稍候再試';
        resultArea.innerHTML = `<div class="essay-error">${msg}${detail?`<div class="essay-error-detail">${detail}</div>`:''}<div class="essay-error-retry">請點下方按鈕重試</div></div>`;
        submitBtn.textContent = '重新送出';
      } finally { job.finish(); if (submitBtn.isConnected) { submitBtn.disabled = false; if (submitBtn.textContent.includes('批改中')) submitBtn.textContent = '重新送出'; } }
    });
  },

  _buildVocabPrompt(words) {
    if (words.length < 3) return '<div class="no-api-warning">單字庫需至少 3 個單字才能進行文章撰寫練習</div>';
    return `<div class="essay-words-card">
        <div class="essay-words-top">
          <div class="essay-words-label">請使用以下 3 個單字撰寫文章：</div>
          <button class="essay-reroll-inline" id="essay-reroll">🔀 換一組</button>
        </div>
        <div class="essay-chips-row">
          ${this._pool.map(w => `<div class="essay-chip-pill">
            <div class="essay-chip-top">
              <span class="essay-chip-en">${w.english}</span>
              ${w.partOfSpeech ? `<span class="essay-chip-pos">${w.partOfSpeech}</span>` : ''}
            </div>
            <div class="essay-chip-zh">${w.chinese}</div>
          </div>`).join('')}
        </div>
      </div>`;
  },

  _buildAiTopicArea() {
    const hasTopic = !!this._topic;
    return `<div class="essay-ai-topic-card">
        <div class="essay-ai-topic-label">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;flex-shrink:0"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.22 4.22l2.12 2.12M17.66 17.66l2.12 2.12M2 12h3M19 12h3M4.22 19.78l2.12-2.12M17.66 6.34l2.12-2.12"/></svg>
          AI 出題
        </div>
        <div id="ai-topic-box" class="essay-ai-topic-box">
          ${hasTopic
            ? `<div style="font-weight:700;color:var(--text-primary);line-height:1.5;margin-bottom:5px">${escapeHTML(this._topic)}</div>`
              + (this._topicZh ? `<div style="font-size:13px;color:var(--text-secondary);line-height:1.5">${escapeHTML(this._topicZh)}</div>` : '')
            : '<span style="color:var(--text-muted)">點擊下方按鈕隨機出一道日文寫作題目</span>'}
        </div>
        <button class="btn-secondary" id="essay-gen-topic-btn" style="margin-top:8px;width:100%">
          ${hasTopic ? '🔄 換一題' : '🎲 隨機出題'}
        </button>
      </div>`;
  },

  _buildAnnotatedEssay(essay, grammar) {
    // Build annotated essay: replace each exact error with red-highlight + green correction
    // Process errors from longest to shortest to avoid overlap issues
    const errors = (grammar || []).filter(g => g.exact && essay.includes(g.exact));
    // Sort by position in essay (first occurrence)
    const sorted = errors.map((g, idx) => ({ ...g, idx, pos: essay.indexOf(g.exact) }))
                         .sort((a, b) => a.pos - b.pos);
    // Build HTML by scanning through essay
    let result = '';
    let cursor = 0;
    for (const g of sorted) {
      const pos = essay.indexOf(g.exact, cursor);
      if (pos < cursor) continue; // already consumed or not found
      // Plain text before this error
      result += this._escapeHtml(essay.slice(cursor, pos));
      // Annotated error
      result += `<a class="err-anchor" href="#err-detail-${g.idx}" id="err-text-${g.idx}">` +
        `<span class="err-orig">${this._escapeHtml(g.exact)}</span>` +
        `<span class="err-fix">${this._escapeHtml(g.corrected)}</span>` +
        `</a>`;
      cursor = pos + g.exact.length;
    }
    result += this._escapeHtml(essay.slice(cursor));
    return result;
  },

  _escapeHtml(str) {
    return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
              .replace(/"/g,'&quot;').replace(/\n/g,'<br>');
  },

  _renderFeedback(container, fb, essay, words, pageContainer) {
    const scoreColor = fb.score >= 8 ? 'var(--correct)' : fb.score >= 5 ? '#f5a623' : 'var(--danger)';
    const grammar = (fb.grammar || []).map((g, idx) => ({ ...g, idx }));

    // ── Word check badges ──
    const wordCheckHtml = (fb.wordCheck || words.map(w => ({ word: w.english, used: false, correct: false, note: '' }))).map(w =>
      `<span class="fb-badge ${w.used && w.correct ? 'fb-ok' : w.used ? 'fb-warn' : 'fb-missing'}">
        ${w.used && w.correct ? '✓' : w.used ? '△' : '✗'} ${this._escapeHtml(w.word || '')}
        ${w.note ? `<span class="fb-badge-note"> — ${this._escapeHtml(w.note)}</span>` : ''}
      </span>`).join('');

    // ── Annotated essay ──
    const annotatedEssay = this._buildAnnotatedEssay(essay, grammar);
    const hasErrors = grammar.filter(g => g.exact && essay.includes(g.exact)).length > 0;

    // ── Grammar detail cards (below essay) ──
    const grammarDetailHtml = grammar.length === 0
      ? '<div class="fb-ok-msg">✓ 未發現明顯文法錯誤</div>'
      : grammar.map(g => `
        <div class="err-detail-card" id="err-detail-${g.idx}">
          <div class="err-detail-header">
            <span class="err-detail-num">#${g.idx + 1}</span>
            <a class="err-back-link" href="#err-text-${g.idx}">↑ 回到文章</a>
          </div>
          <div class="err-detail-row">
            <span class="err-detail-label err-label-wrong">✗ 原文</span>
            <span class="err-detail-orig">${this._escapeHtml(g.exact || g.original || '')}</span>
          </div>
          <div class="err-detail-row">
            <span class="err-detail-label err-label-fix">✓ 修正</span>
            <span class="err-detail-fixed">${this._escapeHtml(g.corrected || '')}</span>
          </div>
          ${g.explanation ? `<div class="err-detail-exp">${this._escapeHtml(g.explanation)}</div>` : ''}
        </div>`).join('');

    // ── Suggestions ──
    const suggestHtml = (fb.suggestions || []).map(s => `<div class="essay-fb-suggest">💡 ${this._escapeHtml(s)}</div>`).join('');

    container.innerHTML = `
      <div class="essay-fb-card">
        <div class="essay-fb-score-row-top">
          <div class="essay-fb-score" style="color:${scoreColor}">${fb.score}<span class="essay-score-denom">/10</span></div>
          <div class="essay-fb-comment">${this._escapeHtml(fb.comment || '')}</div>
        </div>

        <div class="essay-fb-section-title">📋 單字使用</div>
        <div class="essay-fb-badges">${wordCheckHtml}</div>

        <div class="essay-fb-section-title">
          📄 批改文章
          ${hasErrors ? '<span class="err-legend"><span class="err-legend-r">紅字</span>=錯誤　<span class="err-legend-g">綠字</span>=修正（點紅字看詳解）</span>' : ''}
        </div>
        <div class="annotated-essay" id="annotated-essay">${annotatedEssay}</div>

        ${grammar.length > 0 ? `
        <div class="essay-fb-section-title" style="margin-top:20px">📝 文法詳解（${grammar.length} 處）</div>
        <div class="grammar-detail-list">${grammarDetailHtml}</div>` : `
        <div class="fb-ok-msg" style="margin-top:12px">✓ 未發現明顯文法錯誤</div>`}

        <div class="essay-fb-section-title" style="margin-top:20px">💬 文章建議</div>
        <div class="essay-fb-suggest-list">${suggestHtml}</div>

        <button class="btn-secondary" id="essay-retry-btn" style="margin-top:20px">再寫一篇</button>
      </div>
    `;
    document.getElementById('essay-retry-btn').addEventListener('click', () => Router.requestLeave(() => { Router.essayActive = false; AppStorage.removeItem('practiceDraft:essay:' + this._mode); this.render(pageContainer, true); }));

    // Smooth scroll for anchor links inside the feedback card
    container.querySelectorAll('a.err-anchor, a.err-back-link').forEach(a => {
      a.addEventListener('click', e => {
        e.preventDefault();
        const target = document.querySelector(a.getAttribute('href'));
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  }
};

// ===========================
// AI ASK VIEW
// ===========================
Views.aiAsk = {
  // Generate YYMMDDHHMM id
  _makeId() {
    const d = new Date();
    const yy = String(d.getFullYear()).slice(2).padStart(2,'0');
    const mm = String(d.getMonth()+1).padStart(2,'0');
    const dd = String(d.getDate()).padStart(2,'0');
    const hh = String(d.getHours()).padStart(2,'0');
    const mn = String(d.getMinutes()).padStart(2,'0');
    return yy + mm + dd + hh + mn;
  },

  render(container) {
    const history = DB.getAiAskHistory();
    const hasKey  = !!DB.getApiKey();
    const model   = DB.getModel();
    const modelLabel = (Gemini.AVAILABLE_MODELS.find(m => m.id === model)?.label) || model;

    container.innerHTML = `
      <div class="practice-compact-page aiask-practice-page">
      <div class="section-header practice-page-header">
        <button class="back-link" id="aiask-back-btn">← 返回</button>
        <h1 class="section-title">AI 詢問</h1>
      </div>
      ${renderPracticeModeSelector('aiask')}

      ${!hasKey ? '<div class="no-api-warning">請先在設定頁填入 Gemini API Key 才能使用 AI 詢問</div>' : ''}

      <section class="settings-card practice-compact-card aiask-practice-card" style="margin-bottom:10px">
        <div class="practice-compact-heading">
          <div class="practice-compact-mark" aria-hidden="true">問</div>
          <div><h2>AI 日文老師</h2><p>詢問日文文法、句子修改或單字用法，並保留查詢記錄。</p></div>
        </div>
        <div class="aiask-input-label">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;flex-shrink:0"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          提問（日文文法、句子修改、單字用法…）
        </div>
        <div class="aiask-model-hint">模型：${escapeHTML(modelLabel)}</div>
        <textarea class="aiask-textarea" id="aiask-textarea"
          maxlength="800" placeholder="例如：は和が有什麼差別？請用簡短日文例句說明。"
          ${!hasKey ? 'disabled' : ''}></textarea>
        <div class="aiask-char-row">
          <span class="aiask-char-count" id="aiask-char-count">0 / 800</span>
          <button class="btn-primary" id="aiask-submit-btn" style="padding:8px 20px;font-size:13px" ${!hasKey ? 'disabled' : ''}>
            送出
          </button>
        </div>
        <div id="aiask-result-area" style="margin-top:10px"></div>
      </section>

      <div style="display:flex;align-items:center;justify-content:space-between;margin:4px 0 8px;padding:0 2px">
        <span style="font-size:13px;font-weight:700;color:var(--text-primary)">詢問記錄 <span style="font-weight:400;color:var(--text-muted)">${history.length} 筆</span></span>
        ${history.length > 1 ? `<button class="btn-sort-toggle" id="aiask-sort-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px"><path d="M3 6h18M7 12h10M11 18h2"/></svg>
          新→舊
        </button>` : ''}
      </div>
      <div id="aiask-history-list"></div>
      <div style="height:20px"></div>
      </div>
    `;

    bindPracticeModeSelector(container, 'aiask');

    document.getElementById('aiask-back-btn')?.addEventListener('click', () => Router.requestLeave(() => {
      Router.essayActive = false;
      Views.practice.render(container);
    }));

    const textarea  = document.getElementById('aiask-textarea');
    const charCount = document.getElementById('aiask-char-count');
    const resultArea= document.getElementById('aiask-result-area');
    const submitBtn = document.getElementById('aiask-submit-btn');
    const draft = loadPracticeDraft('aiask');
    Router.essayActive = !!draft?.text;
    if (draft?.text && textarea) { textarea.value = draft.text; charCount.textContent = `${draft.text.length} / 800 · 已載入草稿`; }

    textarea?.addEventListener('input', () => {
      const len = textarea.value.length;
      charCount.textContent = `${len} / 800`;
      charCount.style.color = len > 720 ? 'var(--danger)' : 'var(--text-muted)';
      Router.essayActive = len > 0;
      savePracticeDraft('aiask', { text: textarea.value });
    });

    submitBtn?.addEventListener('click', async () => {
      const q = (textarea?.value || '').trim();
      if (!q) { showToast('請輸入問題'); return; }
      if (q.length > 800) { showToast('問題最多 800 字'); return; }

      submitBtn.disabled = true;
      const job = beginAIWork(container, resultArea, 'AI 回覆中…');

      try {
        const systemPrompt = `You are a Japanese language tutor for a Traditional Chinese learner. Answer Japanese-learning questions clearly in Traditional Chinese (繁體中文). Include kana readings for uncommon kanji when useful. When correcting Japanese, show the corrected Japanese sentence, explain particles, conjugation, kanji/kana spelling and naturalness, and preserve the learner's intended meaning. Be concise but thorough.`;
        const apiKey = DB.getApiKey();
        if (!apiKey) throw new Error('NO_API_KEY');
        const fullPrompt = systemPrompt + '\n\nUser question:\n' + q;
        const body = JSON.stringify({
          contents: [{ parts: [{ text: fullPrompt }] }],
          generationConfig: { temperature: 0.5, maxOutputTokens: 8192 }
        });
        const budget = Gemini._taskBudget(job.options);
        await Gemini._catalogForTask(budget);
        let answer = ''; let lastErr = null;
        for (const model of Gemini._getModelList().slice(0, 3)) {
          Gemini._assertBudget(budget);
          try {
            const raw = await Gemini._callModel(model, body, apiKey, 0, budget);
            if (!raw) { lastErr = new Error('EMPTY_RESPONSE'); continue; }
            // Strip thinking tags if any
            answer = raw.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '').trim();
            break;
          } catch(err) {
            if (err.message === 'NETWORK_ERROR') throw err;
            if (err.fallback) { lastErr = err; continue; }
            throw err;
          }
        }
        if (!answer) throw (lastErr || new Error('API_ERROR'));
        if (!job.current()) return;
        const id = `${this._makeId()}-${crypto.randomUUID()}`;
        DB.addAiAskEntry({ id, question: q, answer, ts: Date.now() });

        resultArea.innerHTML = `
          <div class="aiask-answer-box">
            <div class="aiask-answer-label">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;flex-shrink:0"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
              AI 回覆
            </div>
            <div class="aiask-answer-text">${nl2br(answer)}</div>
          </div>`;

        if (textarea?.value.trim() === q) {
          textarea.value = ''; Router.essayActive = false;
          AppStorage.removeItem('practiceDraft:aiask');
          if (charCount) { charCount.textContent = '0 / 800'; charCount.style.color = ''; }
        }

        // Refresh history list
        this._renderHistoryList(container, DB.getAiAskHistory(), 'new');
      } catch(err) {
        if (!job.current()) return;
        let msg = Gemini.describeError(err, 'AI 回覆');
        if (err.message === 'NO_API_KEY') msg = '請先在設定頁填入 API Key';
        else if (err.message?.includes('NETWORK_ERROR')) msg = '網路錯誤';
        resultArea.innerHTML = `<div class="ecdict-no-result">${escapeHTML(msg)}</div>`;
      } finally {
        job.finish();
        if (submitBtn.isConnected) submitBtn.disabled = false;
      }
    });

    // Sort button
    let sortOrder = 'new';
    document.getElementById('aiask-sort-btn')?.addEventListener('click', () => {
      const btn = document.getElementById('aiask-sort-btn');
      sortOrder = sortOrder === 'new' ? 'old' : 'new';
      btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px"><path d="M3 6h18M7 12h10M11 18h2"/></svg> ${sortOrder === 'new' ? '新→舊' : '舊→新'}`;
      this._renderHistoryList(container, DB.getAiAskHistory(), sortOrder);
    });

    this._renderHistoryList(container, history, sortOrder);
  },

  _renderHistoryList(container, history, sortOrder, page = 0) {
    const listEl = container.querySelector('#aiask-history-list');
    if (!listEl) return;
    if (!history.length) {
      listEl.innerHTML = '<div style="text-align:center;padding:24px 0;color:var(--text-muted);font-size:13px">尚無詢問記錄</div>';
      return;
    }
    const ordered = sortOrder === 'old' ? [...history].reverse() : history;
    const pages = Math.ceil(ordered.length / 20);
    const currentPage = Math.max(0, Math.min(page, pages - 1));
    const items = ordered.slice(currentPage * 20, (currentPage + 1) * 20);
    listEl.innerHTML = items.map((e, i) => {
      const id = e.id || '';
      const dateStr = id.length >= 10
        ? `20${id.slice(0,2)}/${id.slice(2,4)}/${id.slice(4,6)} ${id.slice(6,8)}:${id.slice(8,10)}`
        : '—';
      const preview = (e.question||'').slice(0, 70) + ((e.question||'').length > 70 ? '...' : '');
      return `<div class="essay-session-card aiask-card" data-idx="${i}" style="cursor:pointer">
        <div class="essay-session-date">${dateStr}</div>
        <div style="margin-top:4px;font-size:13px;color:var(--text-primary);line-height:1.5">${escapeHTML(preview)}</div>
      </div>`;
    }).join('');

    listEl.querySelectorAll('.aiask-card').forEach((card, i) => {
      card.addEventListener('click', () => {
        const item = items[i];
        Router.requestLeave(() => this._showDetail(container, item));
      });
    });
    if (pages > 1) {
      const pagination = document.createElement('div'); pagination.className = 'list-pagination';
      pagination.innerHTML = `<button type="button" data-page="prev" ${currentPage === 0 ? 'disabled' : ''}>上一頁</button><span>${currentPage + 1} / ${pages} 頁 · 共 ${ordered.length} 筆</span><button type="button" data-page="next" ${currentPage + 1 === pages ? 'disabled' : ''}>下一頁</button>`;
      pagination.querySelector('[data-page="prev"]').onclick = () => this._renderHistoryList(container, history, sortOrder, currentPage - 1);
      pagination.querySelector('[data-page="next"]').onclick = () => this._renderHistoryList(container, history, sortOrder, currentPage + 1);
      listEl.appendChild(pagination);
    }
  },

  _showDetail(container, item) {
    const id = item.id || '';
    const dateStr = id.length >= 10
      ? `20${id.slice(0,2)}/${id.slice(2,4)}/${id.slice(4,6)} ${id.slice(6,8)}:${id.slice(8,10)}`
      : '—';
    container.innerHTML = `
      <div class="section-header">
        <button class="back-link" id="aiask-detail-back2">← 返回</button>
        <h1 class="section-title">AI 詢問記錄</h1>
      </div>
      <div style="margin-bottom:12px">
        <span style="font-size:13px;color:var(--text-muted)">📅 ${dateStr}</span>
      </div>
      <div class="settings-section-label" style="margin-top:0">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        問題
      </div>
      <div class="settings-card" style="white-space:pre-wrap;font-size:14px;line-height:1.7;margin-bottom:0">${escapeHTML(item.question||'')}</div>
      <div class="settings-section-label" style="margin-top:12px">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        AI 回覆
      </div>
      <div class="settings-card" style="font-size:14px;line-height:1.8;margin-bottom:0">${nl2br(item.answer||'')}</div>
      <div style="height:20px"></div>`;
    document.getElementById('aiask-detail-back2')?.addEventListener('click', () => this.render(container));
  }
};

function statsResultClass(score, maximum = 100) {
  const numeric = typeof score === 'number' || (typeof score === 'string' && score.trim() !== '');
  return numeric && Number.isFinite(Number(score)) && Number(score) < maximum * 0.9
    ? ' stats-below-target' : '';
}

Views.stats = {
  period: 7, chartInstance: null, mode: 'quiz',
  reports: {kana:{script:'hiragana',filter:'all'},kanaReading:{script:'hiragana',filter:'all'}},
  render(container) {
    const method = {essay:'renderEssayStats',reading:'renderReadingStats',aiask:'renderAiAskStats',kana:'renderKanaStats',kanaReading:'renderKanaReadingStats',wordReading:'renderWordReadingStats',yoon:'renderWordReadingStats'}[this.mode] || 'renderStats';
    this[method](container);
  },
  showKanaReport(container, progress, writing) {
    mountKanaReport(container, {
      items:writing ? BASIC_KANA : [...BASIC_KANA, SMALL_TSU],
      progress, writing, state:this.reports[writing ? 'kana' : 'kanaReading'],
      startWeak: script => openWeakReading(DB,Router,script),
      detail: (kana, item) => {
        const attempts = item?.attempts || 0;
        const details = !attempts ? '尚未練習' : writing
          ? `共 ${attempts} 次 · 最高 ${item.bestScore} 分 · 平均 ${item.averageScore} 分`
          : `共 ${attempts} 題 · 答對 ${item.correct} 題 · 答錯 ${attempts-item.correct} 題`;
        const metric = item ? (writing ? '最近一次 '+item.lastScore+' 分' : '正確率 '+item.accuracy+'%') : '';
        Modal.show(`<div class="modal-handle"></div><h2 class="modal-title">${kana.character} · ${kana.romaji}</h2><p class="report-detail">${details}</p><p class="report-detail">${metric}</p><button type="button" class="btn-primary" id="close-kana-detail">關閉</button>`);
        document.getElementById('close-kana-detail').onclick = () => Modal.hide();
      }
    });
  },
  renderStats(container) {
    const allHistory = DB.getHistory();
    const totalSessions = allHistory.reduce((sum, day) => sum + (Array.isArray(day.sessions) ? day.sessions.length : 0), 0);
    const legacyDays = allHistory.filter(day => (!day.sessions?.length && day.total) || day.legacyAggregates?.some(item => Number(item.total) > 0)).length;
    const totalAnswered = allHistory.reduce((s,h)=>s+(h.total||0),0);
    const totalCorrect  = allHistory.reduce((s,h)=>s+(h.correct||0),0);
    const overallPct    = totalAnswered > 0 ? Math.round(totalCorrect/totalAnswered*100) : 0;

    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習統計</h1></div>
      <div class="stats-mode-bar">
        <select class="stats-mode-select" id="stats-mode-select" aria-label="統計項目">
          <option value="quiz" ${this.mode==="quiz"?"selected":""}>單字練習</option>
          <option value="essay" ${this.mode==="essay"?"selected":""}>文章撰寫</option>
          <option value="reading" ${this.mode==="reading"?"selected":""}>文章閱讀測驗</option>
          <option value="kana" ${this.mode==="kana"?"selected":""}>五十音手寫</option>
          <option value="kanaReading" ${this.mode==="kanaReading"?"selected":""}>五十音讀音</option>
          <option value="wordReading" ${this.mode==="wordReading"?"selected":""}>單詞讀音</option>
          <option value="yoon">拗音練習</option>
          <option value="aiask" ${this.mode==="aiask"?"selected":""}>AI 詢問</option>
        </select>
      </div>
      <!-- ★ 統計摘要：CSV 匯出功能已移至設定頁 -->
      <div class="stats-summary-card">
        <div class="stats-export-summary">
          <div class="stats-export-item"><div class="stats-export-num">${totalSessions}</div><div class="stats-export-label">練習次數</div></div>
          <div class="stats-export-sep"></div>
          <div class="stats-export-item"><div class="stats-export-num">${totalAnswered}</div><div class="stats-export-label">總答題數</div></div>
          <div class="stats-export-sep"></div>
          <div class="stats-export-item"><div class="stats-export-num${statsResultClass(totalAnswered > 0 ? overallPct : null)}" style="color:var(--stats-result-ink, var(--primary))">${totalAnswered ? overallPct+'%' : '—'}</div><div class="stats-export-label">整體正確率</div></div>
        </div>
        <div class="stats-export-note">CSV 匯出請至「設定 → 匯出統計資料」。${legacyDays ? '另有 ' + legacyDays + ' 天舊版彙總資料，仍包含於答題數，但無法回推場次。' : ''}</div>
      </div>

      <div class="stats-period-chips">${[7,14,21,30].map(d=>`<button class="chip ${d===this.period?'selected':''}" data-period="${d}">${d===30?'近 30 天':d+'天'}</button>`).join('')}</div>
      <div class="chart-card"><div class="card-header">答題趨勢</div><div class="chart-wrapper"><canvas id="stats-chart"></canvas></div></div>
      <div class="stats-table-card">
        <div class="stats-table-hint">點擊錯誤數字可查看答錯單字</div>
        <div class="stats-table-scroll">
          <table class="stats-table"><thead><tr><th>日期</th><th>總題數</th><th>正確</th><th>錯誤</th><th>正確率</th></tr></thead><tbody id="stats-tbody"></tbody></table>
        </div>
      </div>

      <div style="height:20px"></div>
    `;
    document.getElementById('stats-mode-select')?.addEventListener('change', event => {
      this.mode = event.target.value;
      document.getElementById('view-container').scrollTop = 0;
      this.render(container);
    });
    // Hide period chips and chart when in essay mode (they'll be shown only for quiz)
    container.querySelectorAll('[data-period]').forEach(btn => btn.addEventListener('click', () => {
      this.period=parseInt(btn.dataset.period);
      container.querySelectorAll('[data-period]').forEach(b=>b.classList.remove('selected'));
      btn.classList.add('selected'); this.updateChart(allHistory);
    }));
    this.updateChart(allHistory);

  },
  updateChart(allHistory) {
    const labels=[]; const now=new Date();
    for(let i=this.period-1;i>=0;i--){ const d=new Date(now); d.setDate(d.getDate()-i); labels.push(`${d.getFullYear()}/${String(d.getMonth()+1).padStart(2,'0')}/${String(d.getDate()).padStart(2,'0')}`); }
    const dataMap={}; allHistory.forEach(h=>{dataMap[h.date]=h;});
    const totalData=labels.map(d=>dataMap[d]?.total||0); const correctData=labels.map(d=>dataMap[d]?.correct||0); const wrongData=labels.map(d=>dataMap[d]?.wrong||0);
    const accuracyData=labels.map((d,i)=>totalData[i]>0?Math.round((correctData[i]/totalData[i])*100):null);
    const shortLabels=labels.map(d=>d.slice(5));
    const tbody=document.getElementById('stats-tbody');
    if(tbody){
      // Reverse for display: newest date on top; chart keeps chronological order
      tbody.innerHTML = [...labels].reverse().map((date, index) => {
        const record = dataMap[date];
        const total = record?.total || 0;
        const correct = record?.correct || 0;
        const wrong = record?.wrong || 0;
        const accuracy = accuracyData[labels.length - 1 - index];
        const wrongDetails = record?.wrongWordDetails?.length > 0;
        return `<tr><td class="date-cell">${date.slice(5)}</td><td>${total || '—'}</td><td class="correct-cell">${total ? correct : '—'}</td>
          <td class="wrong-cell">${total ? (wrongDetails ? `<span class="wrong-clickable" data-date="${date}">${wrong} ▸</span>` : wrong) : '—'}</td>
          <td class="stats-percentage${statsResultClass(accuracy)}">${accuracy === null ? '—' : accuracy + '%'}</td></tr>`;
      }).join('');
      tbody.querySelectorAll('.wrong-clickable').forEach(el=>el.addEventListener('click',()=>{const rec=dataMap[el.dataset.date]; if(rec?.wrongWordDetails) this.showWrongModal(el.dataset.date,rec.wrongWordDetails);}));
    }
    if(this.chartInstance) this.chartInstance.destroy();
    const ctx=document.getElementById('stats-chart'); if(!ctx) return;
    this.chartInstance = TrendChart.create(ctx, {
      labels: shortLabels,
      correctData,
      wrongData,
      accuracyData
    });
  },
  renderEssayStats(container) {
    const history = DB.getEssayHistory();

    // Flatten all sessions into a single ordered list (newest first)
    const flatSessions = [];
    history.forEach(h => {
      (h.sessions || []).forEach((s, si) => {
        // Count how many sessions on the same date to label "1st / 2nd ..."
        const dayCount = (h.sessions||[]).length;
        flatSessions.push({ date: h.date, s, si, dayCount });
      });
    });
    // Sort oldest first (ascending by ts / date+si)
    flatSessions.sort((a, b) => {
      const ta = a.s.ts || 0, tb = b.s.ts || 0;
      if (ta !== tb) return tb - ta;
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return b.si - a.si;
    });

    const ordinals = ['1st','2nd','3rd','4th','5th','6th','7th','8th','9th','10th'];
    const ord = n => ordinals[n] || `${n+1}th`;

    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習統計</h1></div>
      <div class="stats-mode-bar">
        <select class="stats-mode-select" id="stats-mode-select" aria-label="統計項目">
          <option value="quiz">單字練習</option>
          <option value="essay" selected>文章撰寫</option>
          <option value="reading">文章閱讀測驗</option>
          <option value="kana">五十音手寫</option>
          <option value="kanaReading">五十音讀音</option>
          <option value="wordReading">單詞讀音</option>
          <option value="yoon">拗音練習</option>
          <option value="aiask">AI 詢問</option>
        </select>
      </div>
      ${flatSessions.length > 0 ? `<div class="rec-header-styled">
        <div style="text-align:center">日期 / 時間</div>
        <div style="text-align:center">次序</div>
        <div class="rec-header-content" style="text-align:center">題目</div>
        <div class="rec-header-score" style="text-align:center">分數</div>
        <div></div>
      </div>` : ''}
      <div class="rec-list-scroll"><div class="rec-list">
        ${flatSessions.length === 0
          ? '<div class="essay-stats-empty">尚無文章撰寫記錄<br><span style="font-size:12px;opacity:0.6">前往練習 → 文章撰寫開始練習</span></div>'
          : flatSessions.map((item, fi) => {
              const { date, s, si } = item;
              let score = null;
              try { const f = s.feedback ? JSON.parse(s.feedback) : null; score = f?.score ?? null; } catch {}
              const scoreColor = score !== null ? (score>=8?'var(--correct)':score>=5?'#f5a623':'var(--danger)') : 'var(--text-muted)';
              const timeStr = s.ts ? new Date(s.ts).toLocaleTimeString('zh-TW',{hour:'2-digit',minute:'2-digit',second:'2-digit'}) : '';
              const isAiMode  = (s.essayMode === 'ai');
              const wordList  = (s.words||[]).map(w=>w.english).join('、');
              // Build a meaningful display: show words + topic if available
              let promptStr, promptStyle;
              if (isAiMode) {
                const topicPart = s.topic ? s.topic.slice(0, 50) + (s.topic.length > 50 ? '…' : '') : '';
                const wordPart  = wordList ? `[${wordList}]` : '';
                promptStr = [topicPart, wordPart].filter(Boolean).join(' ') || '— AI 出題 —';
                promptStyle = 'font-style:italic;color:var(--primary)';
              } else {
                promptStr = wordList || '—';
                promptStyle = '';
              }
              const dateShort = date.replace(/\//g,'/');
              return `<div class="rec-row" data-fi="${fi}">
                <div class="rec-date">${dateShort}<br>${timeStr||'—'}</div>
                <div class="rec-ord">${ord(si)}${isAiMode?'<br><span class="essay-mode-tag">AI</span>':''}</div>
                <div class="rec-content" style="${promptStyle}">${promptStr}</div>
                <div class="rec-score${statsResultClass(score, 10)}" style="color:var(--stats-result-ink, ${scoreColor})">${score !== null ? score+'/10' : '—'}</div>
                <div class="rec-arrow">▸</div>
              </div>`;
            }).join('')}
      </div></div>
      <div style="height:20px"></div>
    `;

    document.getElementById('stats-mode-select')?.addEventListener('change', event => {
      this.mode = event.target.value;
      document.getElementById('view-container').scrollTop = 0;
      this.render(container);
    });

    container.querySelectorAll('.rec-row').forEach(row => {
      row.addEventListener('click', () => {
        const item = flatSessions[parseInt(row.dataset.fi)];
        if (item) this.renderEssaySessionDetail(container, item, flatSessions);
      });
    });
  },

  renderEssaySessionDetail(container, item, flatSessions) {
    const { date, s, si } = item;
    const ordinals = ['1st','2nd','3rd','4th','5th','6th','7th','8th','9th','10th'];
    const ord = n => ordinals[n] || `${n+1}th`;
    const wordList = (s.words||[]).map(w=>w.english).join('、');

    let fb = null; try { fb = s.feedback ? JSON.parse(s.feedback) : null; } catch {}
    const grammar = (fb?.grammar || []).map((g, i) => ({ ...g, idx: i }));
    const annotatedHtml = s.essay && grammar.length
      ? Views.essay._buildAnnotatedEssay(s.essay, grammar)
      : nl2br(s.essay || '');

    const scoreColor = fb?.score >= 8 ? 'var(--correct)' : fb?.score >= 5 ? '#f5a623' : 'var(--danger)';
    const wordCheckHtml = (fb?.wordCheck || (s.words||[]).map(w=>({word:w.english,used:false,correct:false}))).map(w =>
      `<span class="fb-badge ${w.used&&w.correct?'fb-ok':w.used?'fb-warn':'fb-missing'}">${w.used&&w.correct?'✓':'✗'} ${escapeHTML(w.word || '')}</span>`
    ).join('');
    const hasErrors = grammar.some(g => g.exact && (s.essay||'').includes(g.exact));
    const grammarHtml = grammar.length === 0
      ? '<div class="fb-ok-msg">✓ 未發現明顯文法錯誤</div>'
      : grammar.map(g => `
          <div class="err-detail-card" id="err-detail-${g.idx}">
            <div class="err-detail-header">
              <span class="err-detail-num">#${g.idx+1}</span>
              <a class="err-back-link" href="#err-text-${g.idx}">↑ 回到文章</a>
            </div>
            <div class="err-detail-row"><span class="err-detail-label err-label-wrong">✗ 原文</span><span class="err-detail-orig">${escapeHTML(g.exact||g.original||'')}</span></div>
            <div class="err-detail-row"><span class="err-detail-label err-label-fix">✓ 修正</span><span class="err-detail-fixed">${escapeHTML(g.corrected||'')}</span></div>
            ${g.explanation?`<div class="err-detail-exp">${nl2br(g.explanation)}</div>`:''}
          </div>`).join('');
    const suggestHtml = (fb?.suggestions||[]).map(sg => `<div class="essay-fb-suggest">💡 ${nl2br(sg)}</div>`).join('');
    const timeStr = s.ts ? new Date(s.ts).toLocaleTimeString('zh-TW',{hour:'2-digit',minute:'2-digit',second:'2-digit'}) : '';

    container.innerHTML = `
      <div class="section-header">
        <button class="back-link" id="essay-detail-back">← 返回列表</button>
        <h1 class="section-title" style="font-size:16px">${date} ${ord(si)}${timeStr ? ' · '+timeStr : ''}</h1>
      </div>
      <div class="essay-detail-card">
        ${s.essayMode === 'ai'
          ? '<div class="essay-detail-section-title">📌 題目</div>'
            + '<div style="font-size:14px;line-height:1.7;color:var(--text-primary);margin-bottom:4px;font-style:italic">'
            + escapeHTML(s.topic||'AI 出題') + '</div>'
            + (wordList ? '<div class="essay-detail-section-title">📖 使用單字</div>'
              + '<div class="essay-fb-badges">' + wordCheckHtml + '</div>' : '')
          : '<div class="essay-detail-section-title">📖 使用單字</div>'
            + '<div class="essay-fb-badges">' + wordCheckHtml + '</div>'}

        <div class="essay-detail-section-title">
          📝 撰寫的文章（含批改標注）
          ${hasErrors ? '<span class="err-legend"><span class="err-legend-r">紅字</span>=錯誤　<span class="err-legend-g">綠字</span>=修正（點紅字看詳解）</span>' : ''}
        </div>
        <div class="annotated-essay history-annotated">${annotatedHtml}</div>

        ${fb ? `
          <div class="essay-fb-score-row">
            <span>AI 評分</span>
            <span class="essay-detail-score${statsResultClass(fb.score, 10)}" style="color:var(--stats-result-ink, ${scoreColor})">${fb.score}/10</span>
          </div>
          <div class="essay-fb-comment">${nl2br(fb.comment||'')}</div>
          ${grammar.length > 0 ? `
            <div class="essay-detail-section-title">📋 文法詳解（${grammar.length} 處）</div>
            <div class="grammar-detail-list">${grammarHtml}</div>` : '<div class="fb-ok-msg" style="margin-top:12px">✓ 未發現明顯文法錯誤</div>'}
          <div class="essay-detail-section-title">💬 文章建議</div>
          <div class="essay-fb-suggest-list">${suggestHtml}</div>
        ` : '<div class="essay-no-fb">無 AI 批改記錄</div>'}
      </div>
      <div style="height:20px"></div>
    `;

    document.getElementById('essay-detail-back').addEventListener('click', () => this.renderEssayStats(container));
    container.querySelectorAll('a.err-anchor, a.err-back-link').forEach(a => {
      a.addEventListener('click', e => {
        e.preventDefault();
        const target = document.querySelector(a.getAttribute('href'));
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  },

  renderAiAskStats(container) {
    const history = DB.getAiAskHistory();
    const statsModeSel = `
      <div class="stats-mode-bar">
        <select class="stats-mode-select" id="stats-mode-select" aria-label="統計項目">
          <option value="quiz">單字練習</option>
          <option value="essay">文章撰寫</option>
          <option value="reading">文章閱讀測驗</option>
          <option value="kana">五十音手寫</option>
          <option value="kanaReading">五十音讀音</option>
          <option value="wordReading">單詞讀音</option>
          <option value="yoon">拗音練習</option>
          <option value="aiask" selected>AI 詢問</option>
        </select>
      </div>`;

    if (history.length === 0) {
      container.innerHTML = `
        <div class="section-header"><h1 class="section-title">練習統計</h1></div>
        ${statsModeSel}
        <div class="db-empty" style="margin-top:32px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="display:block;margin:auto;width:40px;height:40px"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          <div class="db-empty-title" style="margin-top:10px">尚無 AI 詢問記錄</div>
          <div class="db-empty-sub">前往練習頁的「💬 AI 詢問」開始提問</div>
        </div>
        <div style="height:20px"></div>`;
      document.getElementById('stats-mode-select')?.addEventListener('change', (e) => {
        this.mode = e.target.value;
        if (this.mode === 'quiz') this.renderStats(container);
        else if (this.mode === 'essay') this.renderEssayStats(container);
        else if (this.mode === 'reading') this.renderReadingStats(container);
        else if (this.mode === 'kana') this.renderKanaStats(container);
        else if (this.mode === 'kanaReading') this.renderKanaReadingStats(container);
        else if (this.mode === 'wordReading' || this.mode === 'yoon') this.renderWordReadingStats(container);
      });
      return;
    }

    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習統計</h1></div>
      ${statsModeSel}
      <div style="display:flex;align-items:center;justify-content:space-between;margin:12px 0 8px;padding:0 2px">
        <span style="font-size:13px;color:var(--text-secondary)">共 ${history.length} 筆詢問</span>
        <button class="btn-sort-toggle" id="aiask-sort-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px"><path d="M3 6h18M7 12h10M11 18h2"/></svg>
          新→舊
        </button>
      </div>
      <div class="rec-header-styled" id="aiask-list-header" style="display:none">
        <div style="text-align:center">日期 / 時間</div>
        <div style="text-align:center">次序</div>
        <div class="rec-header-content" style="text-align:center">問題</div>
        <div class="rec-header-score" style="text-align:center">類別</div>
        <div></div>
      </div>
      <div class="rec-list-scroll"><div id="aiask-list" class="rec-list"></div></div>
      <div style="height:20px"></div>`;

    document.getElementById('stats-mode-select')?.addEventListener('change', event => {
      this.mode = event.target.value;
      document.getElementById('view-container').scrollTop = 0;
      this.render(container);
    });

    let sortOrder = 'new';
    const renderList = () => {
      const listEl = document.getElementById('aiask-list');
      const headerEl = document.getElementById('aiask-list-header');
      if (!listEl) return;
      const items = sortOrder === 'new' ? [...history] : [...history].reverse();
      listEl.innerHTML = items.map((e, i) => {
        const preview = (e.question||'').slice(0, 70) + ((e.question||'').length > 70 ? '...' : '');
        const id2 = e.id || '';
        const d2 = id2.length >= 10 ? '20' + id2.slice(0,2) + '/' + id2.slice(2,4) + '/' + id2.slice(4,6) : '—';
        const t2 = id2.length >= 10 ? id2.slice(6,8) + ':' + id2.slice(8,10) : '';
        return '<div class="rec-row aiask-card" data-idx="' + i + '">'
          + '<div class="rec-date">' + d2 + '<br>' + t2 + '</div>'
          + '<div class="rec-ord" style="color:var(--text-muted)">—</div>'
          + '<div class="rec-content">' + escapeHTML(preview) + '</div>'
          + '<div class="rec-score" style="color:var(--text-muted)">—</div>'
          + '<div class="rec-arrow">▸</div>'
          + '</div>';
      }).join('');

      if (headerEl) headerEl.style.display = items.length > 0 ? '' : 'none';
      listEl.querySelectorAll('.aiask-card').forEach((card, i) => {
        card.addEventListener('click', () => {
          const item = sortOrder === 'new' ? history[i] : [...history].reverse()[i];
          this.renderAiAskDetail(container, item);
        });
      });
    };

    document.getElementById('aiask-sort-btn')?.addEventListener('click', () => {
      const btn = document.getElementById('aiask-sort-btn');
      sortOrder = sortOrder === 'new' ? 'old' : 'new';
      btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px"><path d="M3 6h18M7 12h10M11 18h2"/></svg> ' + (sortOrder === 'new' ? '新→舊' : '舊→新');
      renderList();
    });

    renderList();
  },

  renderAiAskDetail(container, item) {
    const id = item.id || '';
    const dateStr = id.length >= 10
      ? '20' + id.slice(0,2) + '/' + id.slice(2,4) + '/' + id.slice(4,6) + ' ' + id.slice(6,8) + ':' + id.slice(8,10)
      : '—';
    container.innerHTML = `
      <div class="section-header">
        <button class="back-link" id="aiask-detail-back">← 返回</button>
        <h1 class="section-title">AI 詢問記錄</h1>
      </div>
      <div style="margin-bottom:12px">
        <span style="font-size:13px;color:var(--text-muted)">📅 ${dateStr}</span>
      </div>
      <div class="settings-section-label" style="margin-top:0">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        問題
      </div>
      <div class="settings-card" style="white-space:pre-wrap;font-size:14px;line-height:1.7;margin-bottom:0">${escapeHTML(item.question||'')}</div>
      <div class="settings-section-label" style="margin-top:12px">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        AI 回覆
      </div>
      <div class="settings-card" style="font-size:14px;line-height:1.8;margin-bottom:0">${nl2br(item.answer||'')}</div>
      <div style="height:20px"></div>`;
    document.getElementById('aiask-detail-back')?.addEventListener('click', () => this.renderAiAskStats(container));
  },


  renderReadingStats(container) {
    const history = DB.getReadingQuizHistory();
    const flatSessions = [];
    history.forEach(h => (h.sessions || []).forEach((session, si) => flatSessions.push({ date: h.date, s: session, si })));
    flatSessions.sort((a, b) => (b.s.ts || 0) - (a.s.ts || 0) || b.date.localeCompare(a.date));
    const total = flatSessions.length;
    const avg = total ? Math.round(flatSessions.reduce((sum, x) => sum + (Number(x.s.score) || 0), 0) / total) : 0;

    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習統計</h1></div>
      <div class="stats-mode-bar">
        <select class="stats-mode-select" id="stats-mode-select" aria-label="統計項目">
          <option value="quiz">單字練習</option>
          <option value="essay">文章撰寫</option>
          <option value="reading" selected>文章閱讀測驗</option>
          <option value="kana">五十音手寫</option>
          <option value="kanaReading">五十音讀音</option>
          <option value="wordReading">單詞讀音</option>
          <option value="yoon">拗音練習</option>
          <option value="aiask">AI 詢問</option>
        </select>
      </div>
      <div class="reading-stats-summary">
        <div><strong>${total}</strong><span>測驗次數</span></div>
        <div class="stats-score-summary${statsResultClass(total ? avg : null)}"><strong>${avg}</strong><span>平均分數</span></div>
      </div>
      ${flatSessions.length > 0 ? `<div class="rec-header-styled">
        <div style="text-align:center">日期 / 時間</div>
        <div style="text-align:center">正確</div>
        <div class="rec-header-content" style="text-align:center">使用單字</div>
        <div class="rec-header-score" style="text-align:center">分數</div>
        <div></div>
      </div>` : ''}
      <div class="rec-list-scroll"><div class="rec-list">
        ${flatSessions.length === 0
          ? '<div class="essay-stats-empty">尚無文章閱讀測驗記錄<br><span style="font-size:12px;opacity:0.6">前往練習 → 文章閱讀測驗開始練習</span></div>'
          : flatSessions.map((item, i) => {
              const s = item.s;
              const timeStr = s.ts ? new Date(s.ts).toLocaleTimeString('zh-TW', { hour:'2-digit', minute:'2-digit', second:'2-digit' }) : '';
              const words = (s.words || []).map(w => w.english || w.word || '').filter(Boolean).join('、') || '—';
              const score = Number(s.score) || 0;
              const scoreColor = score >= 80 ? 'var(--correct)' : score >= 60 ? '#f5a623' : 'var(--danger)';
              return `<div class="rec-row reading-stat-row" data-idx="${i}">
                <div class="rec-date">${escapeHTML(item.date)}<br>${escapeHTML(timeStr || '—')}</div>
                <div class="rec-ord">${Number(s.correct)||0}/${Number(s.total)||5}</div>
                <div class="rec-content">${escapeHTML(words)}</div>
                <div class="rec-score${statsResultClass(s.score)}" style="color:var(--stats-result-ink, ${scoreColor})">${score}/100</div>
                <div class="rec-arrow">▸</div>
              </div>`;
            }).join('')}
      </div></div>
      <div style="height:20px"></div>
    `;

    document.getElementById('stats-mode-select')?.addEventListener('change', event => {
      this.mode = event.target.value;
      document.getElementById('view-container').scrollTop = 0;
      this.render(container);
    });
    container.querySelectorAll('.reading-stat-row').forEach(row => {
      row.addEventListener('click', () => {
        const item = flatSessions[parseInt(row.dataset.idx)];
        if (item) this.renderReadingSessionDetail(container, item);
      });
    });
  },

  renderReadingSessionDetail(container, item) {
    const s = item.s || {};
    const score = Number(s.score) || 0;
    const scoreColor = score >= 80 ? 'var(--correct)' : score >= 60 ? '#f5a623' : 'var(--danger)';
    const timeStr = s.ts ? new Date(s.ts).toLocaleTimeString('zh-TW', { hour:'2-digit', minute:'2-digit', second:'2-digit' }) : '';
    const answers = s.answers || {};
    const questions = s.questions || [];
    const baseWords = (Array.isArray(s.words) && s.words.length ? s.words : questions.map(q => ({ english: q.word || '', chinese: q.chinese || '', partOfSpeech: q.partOfSpeech || '' })));
    const readingWords = baseWords.map((w, i) => {
      const q = questions[i] || {};
      return {
        ...w,
        english: w.english || w.word || q.word || '',
        word: w.word || w.english || q.word || '',
        chinese: w.chinese || q.chinese || '',
        partOfSpeech: w.partOfSpeech || q.partOfSpeech || ''
      };
    });
    const wordSummary = readingWords.map(w => w.english || w.word || '').filter(Boolean).join('、');
    container.innerHTML = `
      <div class="section-header">
        <button class="back-link" id="reading-detail-back">← 返回列表</button>
        <h1 class="section-title" style="font-size:16px">${escapeHTML(item.date)} ${escapeHTML(timeStr ? ' · ' + timeStr : '')}</h1>
      </div>
      <div class="reading-detail-card">
        <div class="reading-result-score${statsResultClass(s.score)}" style="color:var(--stats-result-ink, ${scoreColor})">${score}<span>/100</span></div>
        <div class="reading-result-text">答對 ${Number(s.correct)||0} / ${Number(s.total)||5} 題</div>
        ${wordSummary ? `<div class="essay-detail-section-title">📖 使用單字</div><div class="essay-fb-badges">${wordSummary.split('、').map(w => `<span class="fb-badge fb-ok">${escapeHTML(w)}</span>`).join('')}</div>` : ''}
        <div class="reading-section-title-row reading-history-article-title-row">
          <div class="essay-detail-section-title">AI 生成文章</div>
          <button class="reading-article-zh-btn" id="reading-stat-article-zh-btn" aria-expanded="false">顯示中文</button>
        </div>
        <div class="reading-article history-annotated">${Views.readingQuiz._buildArticleHtml(s.article || '', readingWords, { interactive: false })}</div>
        <div class="reading-article-zh-panel" id="reading-stat-article-zh-panel" hidden>
          <div class="reading-article-zh-panel-head">
            <span>中文翻譯</span>
            <span>可與上方日文文章對照閱讀</span>
          </div>
          <div class="reading-article reading-article-zh" id="reading-stat-article-zh-content"></div>
        </div>
        <div class="essay-detail-section-title">作答結果</div>
        <div class="reading-history-q-list">
          ${questions.map((q, i) => {
            const selected = answers[i] || '';
            const correct = String(q.correctSynonym || '');
            const ok = selected && selected.toLowerCase() === correct.toLowerCase();
            return `<div class="reading-history-q ${ok ? 'ok' : 'ng'}">
              <div class="reading-history-q-head"><strong>Q${i + 1}. ${escapeHTML(q.word || '')}</strong><span>${ok ? '✓ 20分' : '✗ 0分'}</span></div>
              <div class="reading-history-q-line">你的答案：${escapeHTML(selected || '—')}</div>
              <div class="reading-history-q-line">正確答案：${escapeHTML(correct || '—')}</div>
            </div>`;
          }).join('')}
        </div>
      </div>
      <div style="height:20px"></div>
    `;
    document.getElementById('reading-detail-back')?.addEventListener('click', () => this.renderReadingStats(container));
    document.getElementById('reading-stat-article-zh-btn')?.addEventListener('click', () => this.showReadingStatTranslation(item, readingWords));
  },

  _setReadingStatTranslationPanel({ open, html = '', loading = false, errorHtml = '' } = {}) {
    const panel = document.getElementById('reading-stat-article-zh-panel');
    const content = document.getElementById('reading-stat-article-zh-content');
    const btn = document.getElementById('reading-stat-article-zh-btn');
    if (!panel || !content || !btn) return;
    panel.hidden = !open;
    panel.classList.toggle('show', !!open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = open ? '收合中文' : '顯示中文';
    if (loading) {
      content.innerHTML = `<div class="reading-loading"><div class="loading-dots"><span></span><span></span><span></span></div><span>AI 正在翻譯文章...</span></div>`;
    } else if (errorHtml) {
      content.innerHTML = errorHtml;
    } else if (html) {
      content.innerHTML = html;
    }
  },

  async showReadingStatTranslation(item, readingWords) {
    const s = item?.s || {};
    const panel = document.getElementById('reading-stat-article-zh-panel');
    const btn = document.getElementById('reading-stat-article-zh-btn');
    if (!panel || !btn) return;
    if (!panel.hidden && panel.classList.contains('show')) {
      this._setReadingStatTranslationPanel({ open: false });
      return;
    }
    if (!s.article) {
      this._setReadingStatTranslationPanel({ open: true, errorHtml: '<div class="essay-error">此筆紀錄沒有文章內容，無法翻譯。</div>' });
      return;
    }
    if (s.articleZh) {
      this._setReadingStatTranslationPanel({
        open: true,
        html: Views.readingQuiz._buildArticleZhHtml(s.articleZh, readingWords)
      });
      panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    this._setReadingStatTranslationPanel({ open: true, loading: true });
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (btn) btn.disabled = true;
    try {
      const zh = await Gemini.translateReadingArticle(s.article, readingWords);
      s.articleZh = zh;
      const history = DB.getReadingQuizHistory();
      const day = history.find(h => h.date === item.date);
      const target = day?.sessions?.find(x => String(x.id || x.ts || '') === String(s.id || s.ts || '') || (x.ts && s.ts && Number(x.ts) === Number(s.ts)));
      if (target) {
        target.articleZh = zh;
        DB.saveReadingQuizHistory(history);
      }
      this._setReadingStatTranslationPanel({
        open: true,
        html: Views.readingQuiz._buildArticleZhHtml(zh, readingWords)
      });
    } catch (err) {
      let msg = '文章翻譯失敗，請稍後重試';
      if (err.message === 'NO_API_KEY') msg = '請先在設定頁填入 Gemini API Key';
      else if (err.message === 'NETWORK_ERROR') msg = '網路連線失敗，請確認連線後重試';
      this._setReadingStatTranslationPanel({
        open: true,
        errorHtml: `<div class="essay-error">${escapeHTML(msg)}<div class="essay-error-detail">${escapeHTML(err.message || '')}</div></div>`
      });
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  renderKanaStats(container) {
    const summary = KanaProgress.getSummary();
    const progressMap = new Map(KanaProgress.getProgress().map(item => [item.key, item]));
    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習統計</h1></div>
      <div class="stats-mode-bar"><select class="stats-mode-select" id="stats-mode-select" aria-label="統計項目">
        <option value="quiz">單字練習</option>
        <option value="essay">文章撰寫</option>
        <option value="reading">文章閱讀測驗</option>
        <option value="kana" selected>五十音手寫</option>
        <option value="kanaReading">五十音讀音</option>
        <option value="wordReading">單詞讀音</option>
          <option value="yoon">拗音練習</option>
        <option value="aiask">AI 詢問</option>
      </select></div>
      <div class="reading-stats-summary kana-stats-summary">
        <div><strong>${summary.practiced}/${BASIC_KANA.length}</strong><span>已練假名</span></div>
        <div><strong>${summary.mastered}/${BASIC_KANA.length}</strong><span>已熟練（80 分）</span></div>
        <div class="stats-score-summary${statsResultClass(summary.attempts > 0 ? summary.averageScore : null)}"><strong>${summary.averageScore}</strong><span>平均分數</span></div>
        <div><strong>${summary.attempts}</strong><span>總練習次數</span></div>
      </div>
      <section class="report-kana" aria-label="假名成績"></section>
      <button class="btn-primary" id="kana-stats-practice-btn">開始五十音手寫</button><div style="height:20px"></div>`;
    this.showKanaReport(container,progressMap,true);
    document.getElementById('stats-mode-select')?.addEventListener('change', event => {
      this.mode = event.target.value;
      document.getElementById('view-container').scrollTop = 0;
      this.render(container);
    });
    document.getElementById('kana-stats-practice-btn')?.addEventListener('click', () => Router.navigate('kanaPractice'));
  },

  renderKanaReadingStats(container) {
    const summary = KanaReadingProgress.getSummary();
    const progressMap = new Map(KanaReadingProgress.getProgress().map(item => [item.key, item]));
    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習統計</h1></div>
      <div class="stats-mode-bar"><select class="stats-mode-select" id="stats-mode-select" aria-label="統計項目">
        <option value="quiz">單字練習</option>
        <option value="essay">文章撰寫</option>
        <option value="reading">文章閱讀測驗</option>
        <option value="kana">五十音手寫</option>
        <option value="kanaReading" selected>五十音讀音</option>
        <option value="wordReading">單詞讀音</option>
          <option value="yoon">拗音練習</option>
        <option value="aiask">AI 詢問</option>
      </select></div>
      <div class="reading-stats-summary kana-stats-summary">
        <div><strong>${summary.practiced}/${BASIC_KANA.length + 1}</strong><span>已練假名</span></div>
        <div><strong>${summary.correct}</strong><span>答對題數</span></div>
        <div class="stats-score-summary${statsResultClass(summary.attempts > 0 ? summary.accuracy : null)}"><strong>${summary.accuracy}%</strong><span>整體正確率</span></div>
        <div><strong>${summary.attempts}</strong><span>總答題數</span></div>
      </div>
      <section class="report-kana" aria-label="假名成績"></section>
      <button class="btn-primary" id="kana-reading-stats-practice-btn">開始五十音讀音練習</button><div style="height:20px"></div>`;
    this.showKanaReport(container,progressMap,false);
    document.getElementById('stats-mode-select')?.addEventListener('change', event => {
      this.mode = event.target.value;
      document.getElementById('view-container').scrollTop = 0;
      this.render(container);
    });
    document.getElementById('kana-reading-stats-practice-btn')?.addEventListener('click', () => {
      DB.saveLastPracticeMode('kanaReading');
      Router.navigate('practice', { restoreLast: true });
    });
  },

  renderWordReadingStats(container) {
    const yoon = this.mode === 'yoon';
    const title = yoon ? '拗音練習' : '單詞讀音練習';
    const history = WordReadingProgress.getHistory(this.mode);
    const summary = summarizeWordReadings(history);
    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習統計</h1></div>
      <div class="stats-mode-bar"><select class="stats-mode-select" id="stats-mode-select" aria-label="統計項目">
        <option value="quiz">單字練習</option><option value="essay">文章撰寫</option>
        <option value="reading">文章閱讀測驗</option><option value="kana">五十音手寫</option>
        <option value="kanaReading">五十音讀音</option><option value="wordReading" ${yoon ? '' : 'selected'}>單詞讀音</option>
        <option value="yoon" ${yoon ? 'selected' : ''}>拗音練習</option>
        <option value="aiask">AI 詢問</option>
      </select></div>
      <div class="reading-stats-summary kana-stats-summary">
        <div><strong>${summary.practiced}</strong><span>${yoon ? '已練題目' : '已練單詞'}</span></div>
        <div><strong>${summary.correct}</strong><span>答對題數</span></div>
        <div class="stats-score-summary${statsResultClass(summary.attempts > 0 ? summary.accuracy : null)}"><strong>${summary.accuracy}%</strong><span>整體正確率</span></div>
        <div><strong>${summary.attempts}</strong><span>總答題數</span></div>
      </div>
      <section class="word-reading-result-list kana-stat-card"><h2>最近 40 題</h2>
        ${history.length ? history.slice(0, 40).map((item, index) => `<div class="word-reading-result-item ${item.correct ? 'is-correct' : 'is-wrong'}"><div><span>${index + 1}. </span><b lang="ja">${escapeHTML(item.display)}</b><small>${escapeHTML(item.word)}</small></div><div><span>你的拼音：<strong>${escapeHTML(item.answer)}</strong></span><span>正確拼音：<strong>${escapeHTML(item.romaji)}</strong></span></div></div>`).join('') : '<p>尚無練習紀錄</p>'}
      </section>
      <button class="btn-primary" id="word-reading-stats-practice-btn">開始${title}</button><div style="height:20px"></div>`;
    document.getElementById('stats-mode-select')?.addEventListener('change', event => {
      this.mode = event.target.value;
      document.getElementById('view-container').scrollTop = 0;
      this.render(container);
    });
    document.getElementById('word-reading-stats-practice-btn')?.addEventListener('click', () => Router.navigate(yoon ? 'yoonPractice' : 'wordReadingPractice'));
  },

  showWrongModal(date, wrongWordDetails) {
    Modal.show(`<div class="modal-handle"></div><div class="modal-title">${escapeHTML(date)} 答錯的單字</div><div style="font-size:13px;color:var(--text-muted);margin-bottom:12px">共 ${wrongWordDetails.length} 個</div><div style="max-height:55vh;overflow-y:auto;">${wrongWordDetails.map(w=>`<div class="wrong-word-card" style="margin-bottom:8px"><div class="wrong-word-en">${escapeHTML(w.english)}</div><div class="wrong-word-meta"><span class="wrong-word-pos">${escapeHTML(w.partOfSpeech)}</span><span class="wrong-word-zh">${escapeHTML(w.chinese)}</span></div></div>`).join('')}</div><div style="margin-top:16px"><button class="modal-btn-cancel" id="close-wrong-modal" style="width:100%">關閉</button></div>`);
    document.getElementById('close-wrong-modal').addEventListener('click', () => Modal.hide());
  }
};

// ===========================
// SETTINGS VIEW — v1.4 layout
// ===========================
Views.settings = {
  dataCounts() {
    let totalReading = 0;
    let totalScore = 0;
    for (const group of DB.getReadingQuizHistory()) {
      for (const session of group.sessions || []) {
        totalReading++;
        totalScore += Number(session.score) || 0;
      }
    }
    return {
      totalWords: DB.getWords().length,
      totalSentences: DB.getCombinedSentenceLog().length,
      aiSentences: DB.getSentenceLog().length,
      importedSentences: DB.getImportedSentences().length,
      totalStats: DB.getHistory().length,
      totalReading,
      readingAvg: totalReading ? Math.round(totalScore / totalReading) : 0,
      totalEssay: DB.getEssayHistory().reduce((sum, group) => sum + (group.sessions || []).length, 0),
      totalAiAsk: DB.getAiAskHistory().length
    };
  },
  refresh(container, options) { preserveSettingsView(container, () => this.render(container), options); },
  render(container) {
    const savedKey    = DB.getApiKey();
    const hasKey      = !!savedKey;
    const savedModel  = DB.getModel();
    const clientId    = DB.getGDriveClientId();
    const folderId    = DB.getGDriveFolderId();
    const signedIn    = GDrive.isSignedIn();
    const sessionStatus = GDrive.getSessionStatus();
    const remembered  = sessionStatus === 'remembered';
    const email       = GDrive.getUserEmail();
    const lastSync    = DB.getGDriveLastSync();
    const autoSync    = DB.getGDriveAutoSync();
    const versionState = AppUpdater.getState();
    const storageState = AppStorage.getStatus();
    const soundState = Sound.getStatus();
    const reminderSettings = DailyReminder.getSettings();
    const reminderCapabilities = DailyReminder.getCapabilities();
    const reminderStatusClass = reminderSettings.enabled && reminderCapabilities.permission === 'granted'
      ? 'is-enabled'
      : reminderCapabilities.permission === 'denied' ? 'has-error' : '';
    const reminderStatusText = !reminderCapabilities.supported
      ? '此瀏覽器不支援 Web Push'
      : reminderCapabilities.needsInstall
        ? '請先加入 iPhone 主畫面，再由主畫面開啟'
        : !reminderCapabilities.backendConfigured
          ? '推播後端尚未設定'
          : reminderCapabilities.permission === 'denied'
            ? 'iOS 通知權限已關閉'
            : reminderSettings.enabled
              ? `已啟用，每日 ${reminderSettings.time} 提醒`
              : '尚未啟用每日提醒';

    const svgG  = '<svg viewBox="0 0 24 24" width="16" height="16" style="flex-shrink:0"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>';
    const svgUp = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:14px;height:14px"><polyline points="16 16 12 12 8 16"/><line x1="12" y1="12" x2="12" y2="21"/><path d="M20.39 18.39A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3"/></svg>';
    const svgDn = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:14px;height:14px"><polyline points="8 17 12 21 16 17"/><line x1="12" y1="12" x2="12" y2="21"/><path d="M20.88 18.09A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3"/></svg>';

    const kanaSummary = {attempts: storageState.mode==='indexeddb' && !AppStorage.readOnly ? storageState.recordCounts?.handwritingHistory ?? KanaProgress.getSummary().attempts : KanaProgress.getSummary().attempts};
    const kanaReadingSummary = {attempts: storageState.mode==='indexeddb' && !AppStorage.readOnly ? storageState.recordCounts?.kanaReadingHistory ?? KanaReadingProgress.getSummary().attempts : KanaReadingProgress.getSummary().attempts};
    const wordReadingSummary = {attempts: storageState.mode==='indexeddb' && !AppStorage.readOnly ? storageState.recordCounts?.wordReadingHistory ?? WordReadingProgress.getSummary().attempts : WordReadingProgress.getSummary().attempts};
    const jlptLevel         = DB.getJlptLevel();
    const dailyLearningPreferences = DB.getDailyLearningPreferences();
    const studyDays         = StudyStreak.getDays();
    const streakSummary     = StudyStreak.getSummary();
    const streakSyncState   = StudyStreak.getSyncState();
    const dateTag           = todayStr().replace(/\//g,'-');
    const compactDateTag    = todayStr().replace(/\D/g,'');

    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">設定</h1><button class="section-jump" type="button">版本與配色 ↓</button></div>
      <div class="settings-wrap">

        <!-- ★ 1. Google Drive 同步狀態（最上方） -->
        <div class="settings-section-label" style="margin-top:0">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
          Google Drive 雲端同步
        </div>
        <div class="settings-card">
          ${(signedIn || remembered) ? `
            <span class="fb-status-row">
              <span id="gd-account-dot" class="fb-status-dot ${signedIn ? 'connected' : 'disconnected'}"></span>
              <span id="gd-account-status" class="fb-status-text">${signedIn ? '已登入' : '帳號已記住・雲端待授權'}：${escapeHTML(email || 'Google 帳戶')}</span>
            </span>
            <span id="gd-last-sync" class="fb-last-sync" style="margin-bottom:10px">${lastSync ? '最近備份或還原：' + escapeHTML(lastSync) : '尚無備份上傳紀錄'}</span>
            <p class="backup-scope-note">完整備份上傳：${escapeHTML(AppStorage.getItem('gdriveLastBackupAt') || '尚無已核對紀錄')}<br>包含單字、例句及所有練習資料；API Key 請使用下方的「加密設定備份」。</p>
            <div class="settings-btn-row" style="margin-bottom:10px">
              <button class="btn-fb-upload" id="gd-upload-btn" style="flex:1">${svgUp} 上傳備份</button>
              <button class="btn-fb-download" id="gd-download-btn" style="flex:1">${svgDn} 還原備份</button>
            </div>
            <div class="drive-operation-status is-idle" id="gd-operation-status" role="status" aria-live="polite" aria-atomic="true">
              <span class="drive-operation-spinner" aria-hidden="true"></span>
              <span class="drive-operation-copy"><span id="gd-operation-text">尚未進行備份傳輸</span><span id="gd-operation-percent" hidden></span></span>
              <button type="button" id="gd-transfer-cancel" class="btn-secondary drive-transfer-cancel" disabled hidden>取消傳輸</button>
            </div>
            <label class="fb-auto-sync-row">
              <input type="checkbox" id="gd-auto-sync"${autoSync ? ' checked' : ''}>
              <span>有有效授權時自動同步（雲端須完整包含本機資料）</span>
            </label>
            <div class="study-streak-sync-row">
              <div class="study-streak-sync-copy">
                <strong>跨裝置練習紀錄</strong>
                <p class="sync-scope-note">同步練習天數、手寫、五十音、單詞與拗音讀音紀錄；單字庫、例句與其他紀錄請使用上方「上傳備份」。</p><small id="study-streak-sync-status">${streakSyncState.pending ? '本機有待同步的練習紀錄' : streakSyncState.lastSync ? '練習紀錄已同步：' + escapeHTML(new Date(streakSyncState.lastSync).toLocaleString('zh-TW')) : '練習紀錄尚未同步'}</small>
              </div>
              <button class="btn-secondary" id="gd-streak-sync-btn" type="button">立即同步</button>
            </div>
            <button class="btn-secondary" id="local-recovery-btn" style="width:100%;margin-top:9px">本機復原點</button>
            ${remembered ? '<div class="settings-tip" style="margin-top:8px">開啟程式直接進入主畫面，不會自動叫出 Google 登入視窗。有效授權會沿用；到期時本機功能仍可使用，操作雲端功能時才重新授權。</div>' : ''}
            <button class="btn-fb-signout-bottom" id="gd-signout-btn" style="margin-top:10px">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
              登出此裝置（${escapeHTML(email || '目前帳戶')}）
            </button>
            <button type="button" class="settings-revoke-btn" id="gd-revoke-btn">解除 Google 授權</button>
          ` : `
            <span class="fb-status-row">
              <span class="fb-status-dot disconnected"></span>
              <span class="fb-status-text">${clientId ? '尚未登入 Google' : '請先在下方填入 OAuth Client ID'}</span>
            </span>
            ${clientId ? '<button class="btn-fb-signin" id="gd-signin-btn" style="width:100%;padding:9px 12px;font-size:13px">' + svgG + ' 首次連結 Google 帳號</button>' : ''}
            <div class="settings-tip" style="margin-top:8px;margin-bottom:0">首次連結並完成授權後，程式會記住帳號；之後開啟會直接進入主畫面；有效授權仍可使用，授權到期時只在操作雲端功能後重新授權。</div>
          `}
        </div>

        <!-- 2. 一鍵匯出全部 -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:15px;height:15px"><rect x="2" y="2" width="20" height="20" rx="2" fill="#5b8dd9" stroke="#3a6bc4" stroke-width="1.5"/><rect x="6" y="2" width="12" height="8" rx="1" fill="#a8c4f0" stroke="#3a6bc4" stroke-width="1.2"/><rect x="9" y="3.5" width="4" height="5" rx="0.5" fill="#3a6bc4"/><rect x="4" y="13" width="16" height="7" rx="1" fill="#d6e8ff" stroke="#3a6bc4" stroke-width="1.2"/></svg>
          一鍵匯出全部
        </div>
        <div class="settings-card">
          <div class="one-click-export-desc">同時匯出日文語彙、例句、測驗、練習天數、五十音手寫、五十音讀音、文章與 AI 詢問記錄，方便備份或跨裝置移轉。</div>
          <div class="one-click-summary-grid one-click-summary-grid-compact">
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>
              <div class="oc-stat-num"><span data-settings-count="totalWords">…</span></div><div class="oc-stat-label">單字</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              <div class="oc-stat-num"><span data-settings-count="totalSentences">…</span></div><div class="oc-stat-label">例句</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
              <div class="oc-stat-num"><span data-settings-count="totalStats">…</span></div><div class="oc-stat-label">統計</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 4h20v14H6l-4 4V4z"/><path d="M7 9h10"/><path d="M7 13h6"/></svg>
              <div class="oc-stat-num"><span data-settings-count="totalReading">…</span></div><div class="oc-stat-label">閱讀測驗</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 9.5-9.5z"/></svg>
              <div class="oc-stat-num"><span data-settings-count="totalEssay">…</span></div><div class="oc-stat-label">文章</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
              <div class="oc-stat-num"><span data-settings-count="totalAiAsk">…</span></div><div class="oc-stat-label">AI 詢問</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2s1 4-2 6c-2 1-3-1-3-1s-4 4-2 9a6 6 0 0 0 12 0c1-4-2-7-5-8 1-2 0-4 0-6z"/></svg>
              <div class="oc-stat-num" id="settings-streak-total">${streakSummary.totalDays}</div><div class="oc-stat-label">練習天數</div>
            </div>
            <div class="oc-stat-cell">
              <div style="font-size:22px;font-weight:900;color:var(--primary)">あ</div>
              <div class="oc-stat-num">${kanaSummary.attempts}</div><div class="oc-stat-label">手寫記錄</div>
            </div>
            <div class="oc-stat-cell">
              <div style="font-size:20px;font-weight:900;color:var(--primary)">あ→a</div>
              <div class="oc-stat-num">${kanaReadingSummary.attempts}</div><div class="oc-stat-label">讀音答題</div>
            </div>
          </div>
          <button class="btn-one-click-export" id="one-click-export-btn">
            <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:20px;height:20px"><rect x="2" y="2" width="20" height="20" rx="2" fill="#5b8dd9" stroke="#3a6bc4" stroke-width="1.5"/><rect x="6" y="2" width="12" height="8" rx="1" fill="#a8c4f0" stroke="#3a6bc4" stroke-width="1.2"/><rect x="9" y="3.5" width="4" height="5" rx="0.5" fill="#3a6bc4"/><rect x="4" y="13" width="16" height="7" rx="1" fill="#d6e8ff" stroke="#3a6bc4" stroke-width="1.2"/></svg>
            一鍵匯出全部資料
          </button>
          <div class="one-click-divider-h"></div>
          <button class="btn-one-click-import" id="one-click-import-btn">
            <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:20px;height:20px"><path d="M2 7C2 5.9 2.9 5 4 5H10L12 7H20C21.1 7 22 7.9 22 9V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V7Z" fill="#f5a623" stroke="#d4891a" stroke-width="1.5" stroke-linejoin="round"/><path d="M2 10H22V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V10Z" fill="#ffc84a" stroke="#d4891a" stroke-width="1.5" stroke-linejoin="round"/></svg>
            一鍵匯入（CSV / ZIP）
          </button>
          <div class="one-click-import-hint">可選取各類資料 CSV（包含練習天數），或直接選取備份 ZIP 檔一鍵還原</div>
        </div>

        <!-- 3. 折疊資訊：預設收合 -->
        <div class="settings-section-label settings-collapse-group-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><path d="M3 4h18"/><path d="M3 10h18"/><path d="M3 16h18"/><path d="M3 22h18"/></svg>
          資料狀態與管理
        </div>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>
              單字資料庫
            </span>
            <span class="settings-collapse-count"><span data-settings-count="totalWords">…</span> 個</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="settings-stat-row">
              <div class="settings-stat-num"><span data-settings-count="totalWords">…</span></div>
              <div class="settings-stat-label">個單字</div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-vocab-btn" style="flex:1">
                ${uiIcon('download')}匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-vocab-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>


        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              每日例句
            </span>
            <span class="settings-collapse-count"><span data-settings-count="totalSentences">…</span> 筆</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="sentence-stats-row">
              <div class="sentence-stat-box">
                <div class="sentence-stat-num"><span data-settings-count="aiSentences">…</span></div>
                <div class="sentence-stat-label">AI 生成</div>
              </div>
              <div class="sentence-stat-box">
                <div class="sentence-stat-num" style="color:#3366cc"><span data-settings-count="importedSentences">…</span></div>
                <div class="sentence-stat-label">CSV 匯入</div>
              </div>
              <div class="sentence-stat-box">
                <div class="sentence-stat-num" style="color:#e67e00"><span data-settings-count="totalSentences">…</span></div>
                <div class="sentence-stat-label">合計（去重）</div>
              </div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-sentences-btn" style="flex:1">
                ${uiIcon('download')}匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-sentences-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
              練習統計
            </span>
            <span class="settings-collapse-count"><span data-settings-count="totalStats">…</span> 筆</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="settings-stat-row">
              <div class="settings-stat-num"><span data-settings-count="totalStats">…</span></div>
              <div class="settings-stat-label">筆練習記錄</div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-stats-settings-btn" style="flex:1">
                ${uiIcon('download')}匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-stats-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title"><span style="font-size:19px;font-weight:900;color:var(--primary)">あ</span>五十音手寫記錄</span>
            <span class="settings-collapse-count">${kanaSummary.attempts} 次</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="sentence-stats-row" data-lazy-stats="handwritingHistory"></div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-handwriting-btn" style="flex:1">匯出 CSV</button>
              <button class="btn-danger-sm" id="clear-handwriting-btn">清除全部</button>
            </div>
            <div class="settings-tip" style="margin-top:9px;margin-bottom:0">手寫嘗試、分數與熟練度會納入 ZIP、完整備份及 Google Drive 跨裝置同步。</div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title"><span style="font-size:16px;font-weight:900;color:var(--primary)">あ→a</span>五十音讀音記錄</span>
            <span class="settings-collapse-count">${kanaReadingSummary.attempts} 題</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="sentence-stats-row" data-lazy-stats="kanaReadingHistory"></div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-kana-reading-btn" style="flex:1">匯出 CSV</button>
              <button class="btn-danger-sm" id="clear-kana-reading-btn">清除全部</button>
            </div>
            <div class="settings-tip" style="margin-top:9px;margin-bottom:0">讀音作答記錄、正確率與模式選擇會納入 ZIP、完整備份及 Google Drive 還原。</div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title"><span style="font-size:16px;font-weight:900;color:var(--primary)">語</span>單詞與拗音讀音記錄</span>
            <span class="settings-collapse-count">${wordReadingSummary.attempts} 題</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="sentence-stats-row" data-lazy-stats="wordReadingHistory"></div>
            <div class="settings-btn-row"><button class="btn-icon btn-export" id="export-word-reading-btn" style="flex:1">匯出 CSV</button><button class="btn-danger-sm" id="clear-word-reading-btn">清除全部</button></div>
            <div class="settings-tip" style="margin-top:9px;margin-bottom:0">單詞與拗音讀音紀錄一併匯出、還原及清除。完整備份也會保存練習偏好。</div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2s1 4-2 6c-2 1-3-1-3-1s-4 4-2 9a6 6 0 0 0 12 0c1-4-2-7-5-8 1-2 0-4 0-6z"/></svg>
              累積練習天數
            </span>
            <span class="settings-collapse-count">${streakSummary.totalDays} 天</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="sentence-stats-row">
              <div class="sentence-stat-box">
                <div class="sentence-stat-num" id="settings-streak-current">${streakSummary.current}</div>
                <div class="sentence-stat-label">目前連續</div>
              </div>
              <div class="sentence-stat-box">
                <div class="sentence-stat-num" id="settings-streak-longest" style="color:#e67e00">${streakSummary.longest}</div>
                <div class="sentence-stat-label">歷史最久</div>
              </div>
              <div class="sentence-stat-box">
                <div class="sentence-stat-num">${studyDays.reduce((sum, day) => sum + (Number(day.sessionCount) || 0), 0)}</div>
                <div class="sentence-stat-label">練習事件</div>
              </div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-study-days-btn" style="flex:1">
                ${uiIcon('download')}匯出 CSV
              </button>
            </div>
            <div class="settings-tip" style="margin-top:9px;margin-bottom:0">完成語彙測驗、五十音手寫、閱讀測驗、文章 AI 批改或 AI 詢問即記錄；同一天只計為 1 個練習日。</div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 4h20v14H6l-4 4V4z"/><path d="M7 9h10"/><path d="M7 13h6"/></svg>
              文章閱讀測驗
            </span>
            <span class="settings-collapse-count"><span data-settings-count="totalReading">…</span> 次</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="sentence-stats-row">
              <div class="sentence-stat-box">
                <div class="sentence-stat-num"><span data-settings-count="totalReading">…</span></div>
                <div class="sentence-stat-label">測驗次數</div>
              </div>
              <div class="sentence-stat-box">
                <div class="sentence-stat-num" style="color:#e67e00"><span data-settings-count="readingAvg">…</span></div>
                <div class="sentence-stat-label">平均分數</div>
              </div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-reading-btn" style="flex:1">
                ${uiIcon('download')}匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-reading-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 9.5-9.5z"/></svg>
              文章撰寫
            </span>
            <span class="settings-collapse-count"><span data-settings-count="totalEssay">…</span> 篇</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="settings-stat-row">
              <div class="settings-stat-num"><span data-settings-count="totalEssay">…</span></div>
              <div class="settings-stat-label">篇練習記錄</div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-essay-btn" style="flex:1">
                ${uiIcon('download')}匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-essay-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
              AI 詢問
            </span>
            <span class="settings-collapse-count"><span data-settings-count="totalAiAsk">…</span> 筆</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="settings-stat-row">
              <div class="settings-stat-num"><span data-settings-count="totalAiAsk">…</span></div>
              <div class="settings-stat-label">筆詢問記錄</div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-aiask-btn" style="flex:1">
                ${uiIcon('download')}匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-aiask-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>

        <!-- 6. Google Drive 設定（Client ID / Folder ID） -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><circle cx="12" cy="12" r="10"/><path d="M12 8v4l3 3"/></svg>
          Google Drive 設定
        </div>
        <div class="settings-card">
          <div class="api-subsection-label" style="margin-bottom:4px">OAuth Client ID</div>
          <div class="form-group" style="margin-bottom:8px">
            <input type="text" class="form-input" id="gd-client-id-input" value="${escapeAttr(clientId)}" placeholder="xxxxxx.apps.googleusercontent.com" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
          </div>
          <div class="api-subsection-label" style="margin-bottom:4px">Google Drive 資料夾 ID（選填）</div>
          <div class="form-group" style="margin-bottom:8px">
            <input type="text" class="form-input" id="gd-folder-id-input" value="${escapeAttr(folderId)}" placeholder="留空則儲存到 Drive 根目錄" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
          </div>
          <div class="settings-btn-row">
            <button class="btn-primary" id="gd-save-cfg-btn" style="flex:1">儲存 Drive 設定</button>
          </div>
          <div class="settings-tip" style="margin-top:10px;margin-bottom:0">需在 Google Cloud Console 建立 OAuth 2.0 用戶端 ID（類型：網頁應用程式），並將本站網址加入授權來源。資料夾 ID 可從 Drive 資料夾網址中取得（/folders/ 後面的部分）。</div>
        </div>

        <!-- 7. 每日推薦學習設定 -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><path d="M12 2l2.4 6.1L21 9l-5 4.3 1.5 6.5L12 16.4 6.5 19.8 8 13.3 3 9l6.6-.9L12 2z"/></svg>
          每日推薦學習設定
        </div>
        <div class="settings-card daily-learning-settings-card">
          <div class="model-dropdown-row">
            <label class="model-dropdown-label">今日學習來源</label>
            <select class="model-dropdown-select" id="daily-learning-source-select">
              <option value="database" ${dailyLearningPreferences.source===DAILY_LEARNING_SOURCES.DATABASE?'selected':''}>單字庫（原模式）</option>
              <option value="level" ${dailyLearningPreferences.source===DAILY_LEARNING_SOURCES.LEVEL?'selected':''}>依等級學習（AI 每日推薦）</option>
            </select>
          </div>
          <div class="model-dropdown-row">
            <label class="model-dropdown-label">目前日文等級</label>
            <select class="model-dropdown-select" id="jlpt-level-select">
              ${['N5','N4','N3','N2','N1'].map(level => `<option value="${level}" ${jlptLevel===level?'selected':''}>JLPT ${level}</option>`).join('')}
            </select>
          </div>
          <div class="daily-learning-row-section ${dailyLearningPreferences.source===DAILY_LEARNING_SOURCES.LEVEL?'':'is-disabled'}" id="daily-learning-row-section">
            <div class="daily-learning-row-head">
              <strong>想學習的假名與行別</strong>
              <small>兩組可各自複選；至少選一行。只推薦完整讀音符合該組選擇的單字。</small>
            </div>
            ${['hiragana', 'katakana'].map(script => {
              const selected = dailyLearningPreferences.scriptRows[script];
              const title = script === 'hiragana' ? '平假名' : '片假名';
              return `<fieldset class="daily-script-group"><legend>${title}</legend>
                <div class="kana-row-grid daily-learning-row-grid" role="group" aria-label="${title}推薦行別">
                  ${[{id:'all', label:'全部行'}, ...LEARNING_KANA_ROWS, {id:'none', label:'不練習'}].map(row => `${kanaRowGroupHeading(row.id)}<button class="kana-row-chip ${row.id === 'none' ? (!selected.length ? 'selected' : '') : (selected.includes(row.id) ? 'selected' : '')}" type="button" data-learning-script="${script}" data-learning-row="${row.id}" aria-pressed="${row.id === 'none' ? !selected.length : selected.includes(row.id)}">${script === 'katakana' ? hiraganaToKatakana(row.label) : row.label}</button>`).join('')}
                </div></fieldset>`;
            }).join('')}
            <div class="kana-row-summary" id="daily-learning-row-summary" aria-live="polite">目前選擇：${escapeHTML(selectedLearningPreferenceLabel(dailyLearningPreferences))}</div>
            <p class="daily-script-note">濁音（が／ざ／だ／ば）與半濁音（ぱ）須分別勾選，不再包含於清音行。「全部行」包含所有清音、濁音與半濁音。拗音需選齊相關行。促音與長音符沿用原規則。行別限制適用推薦單字，例句仍使用自然日文。</p>
          </div>
          <div class="settings-tip" style="margin-bottom:0">「單字庫」保留原本從資料庫抽字並生成例句的方式；「依等級學習」每天依 JLPT 等級與所選五十音行推薦 1 個單字，包含假名、羅馬拼音、詞性及中文。</div>
        </div>

        <!-- 8. Gemini API 金鑰設定 -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>
          Gemini API 金鑰設定
        </div>
        <div class="settings-card">
          <div class="key-status" style="margin-bottom:6px">
            <div class="key-status-dot ${hasKey?'saved':'unsaved'}"></div>
            <span>${hasKey?'已儲存 Gemini Key':'尚未設定 Gemini Key'}</span>
          </div>
          <div class="form-group">
            <div class="input-with-toggle">
              <input type="password" class="form-input" id="api-key-input" value="${escapeAttr(savedKey)}" placeholder="AIza...（Google AI Studio）">
              <button class="toggle-visibility" id="toggle-vis"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg></button>
            </div>
          </div>
          <div class="settings-btn-row">
            <button class="btn-primary" id="save-key-btn" style="flex:1">儲存</button>
            ${hasKey?'<button class="btn-secondary" id="clear-key-btn" style="flex:1">清除</button>':''}
          </div>
          <div class="model-dropdown-row">
            <label class="model-dropdown-label" for="gemini-model-select">文字模型</label>
            <select class="model-dropdown-select" id="gemini-model-select">
              ${!Gemini.AVAILABLE_MODELS.some(model => model.id === savedModel)
                ? `<option value="${escapeAttr(savedModel)}" selected disabled>${escapeHTML(savedModel)}（已儲存，待查詢）</option>` : ''}
              ${Gemini.AVAILABLE_MODELS.map(m =>
                `<option value="${escapeHTML(m.id)}" ${savedModel===m.id?'selected':''}>${escapeHTML(m.label)}${m.tag ? '（' + escapeHTML(m.tag) + '）' : ''}</option>`
              ).join('')}
            </select>
          </div>
          <p class="settings-tip model-source" id="gemini-model-status" role="status">官方參考清單 · 2026/12/23</p>
          <div class="model-actions">
            <button class="btn-secondary" id="refresh-models-btn" type="button" ${hasKey?'':'disabled'}>更新模型清單</button>
            <button class="btn-primary" id="test-gemini-btn" type="button" ${hasKey?'':'disabled'}>測試所選模型</button>
          </div>
          <div class="gemini-test-status" id="gemini-test-status" role="status" aria-live="polite">測試會使用所選模型產生一句日文例句。</div>
          <a class="api-link" href="https://aistudio.google.com/app/apikey" target="_blank">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
            取得 Gemini Key（Google AI Studio）
          </a>
          <div class="settings-tip" style="margin-bottom:0">目前日文等級會套用到每日推薦單字、AI 例句與閱讀文章。免費方案每天有配額限制；Gemini Key 僅儲存於本機裝置。</div>
        </div>

        <!-- 每日學習提醒 -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg>
          每日學習提醒
        </div>
        <div class="settings-card reminder-card">
          <div class="reminder-status ${reminderStatusClass}" id="reminder-status" role="status" aria-live="polite">
            <span class="reminder-status-dot"></span>
            <span id="reminder-status-text">${escapeHTML(reminderStatusText)}</span>
          </div>
          <label class="reminder-time-row" for="daily-reminder-time">
            <span>
              <strong>每日提醒時間</strong>
              <small>使用目前裝置時區：${escapeHTML(reminderSettings.timeZone)}</small>
            </span>
            <input type="time" id="daily-reminder-time" class="reminder-time-input" value="${escapeAttr(reminderSettings.time)}" step="60">
          </label>
          <div class="reminder-next-row">
            <span>下次提醒</span>
            <strong id="reminder-next-time">${escapeHTML(DailyReminder.getNextReminderLabel())}</strong>
          </div>
          <div class="reminder-actions">
            <button class="btn-primary" id="enable-reminder-btn" type="button">儲存並啟用</button>
            <button class="btn-secondary" id="test-reminder-btn" type="button"${(!reminderSettings.enabled || reminderCapabilities.permission !== 'granted') ? ' disabled' : ''}>傳送測試通知</button>
            <button class="btn-secondary reminder-disable-btn" id="disable-reminder-btn" type="button"${!reminderSettings.enabled ? ' disabled' : ''}>關閉提醒</button>
          </div>
          ${!reminderCapabilities.backendConfigured ? '<div class="reminder-warning">部署完成後，請先在 <code>push-config.js</code> 填入 Worker 網址。</div>' : ''}
          ${reminderCapabilities.needsInstall ? '<div class="reminder-warning">iPhone 必須先從瀏覽器分享選單選擇「加入主畫面」，再由主畫面圖示開啟。</div>' : ''}
          <div class="settings-tip reminder-tip">在提醒時間前完成任一練習，這台裝置當天會自動略過通知；隔天重新判斷。通知訂閱與完成判斷均綁定裝置，不會跟著 Google Drive 備份移轉。PWA 關閉後仍可通知；實際顯示時間可能受網路、專注模式或通知摘要影響。</div>
        </div>

        <!-- 8. 音效測試 -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
          音效測試
        </div>
        <div class="settings-card sound-test-card">
          <div class="sound-test-status ${soundState.state === 'running' ? 'is-running' : ''}" id="sound-test-status" role="status" aria-live="polite">
            ${!soundState.supported ? '此瀏覽器不支援音效播放' : soundState.state === 'running' ? '音效已啟用（AudioContext：running）' : '點選下方按鈕試聽答對、答錯或總結音效'}
          </div>
          <div class="sound-test-grid">
            <button class="btn-secondary sound-test-btn" id="test-correct-sound-btn" type="button">✓ 答對音效</button>
            <button class="btn-secondary sound-test-btn" id="test-wrong-sound-btn" type="button">✕ 答錯音效</button>
            <button class="btn-primary sound-test-btn sound-test-wide" id="test-result-sound-btn" type="button">♫ 總結音效（100%）</button>
          </div>
          <div class="settings-tip sound-test-tip">可分別試聽上行的答對音與下行的答錯音。聲音會送到裝置目前選用的揚聲器或耳機；請以媒體音量調整。</div>
        </div>

        <!-- 資料保存 -->
        <section class="settings-card storage-status-card" aria-label="資料保存狀態" style="margin-top:16px">
          <strong>資料保存</strong>
          <p data-storage-summary role="status" aria-live="polite"></p><p data-storage-health class="settings-tip"></p><button type="button" class="btn-secondary storage-protect-btn" data-storage-action="protect">檢查儲存保護</button>
          <div class="storage-status-actions">
            <button type="button" data-storage-action="retry">重試儲存</button>
            <button type="button" data-storage-action="export">匯出救援備份</button>
            <button type="button" data-storage-action="import">匯入救援備份</button>
          </div>
          <input type="file" id="storage-recovery-file" accept=".json,application/json" hidden>
          <p id="storage-operation-message" role="status" aria-live="polite"></p>
        </section>

      </div>

      <section class="release-panel" aria-label="程式版本與更新">
          <div class="version-info-grid">
            <div><span>當前版本</span><strong>${APP_DISPLAY_VERSION}</strong></div>
            <div><span>最新版本</span><strong id="latest-version-value">${escapeHTML(versionState.latestVersion)}</strong></div>
            <div><span>資料儲存</span><strong>${storageState.mode === 'indexeddb' ? 'IndexedDB · schema ' + storageState.schemaVersion : '相容模式'}</strong></div>
          </div>
          <div id="version-last-check" class="version-last-check">${versionState.lastCheckedAt ? '最後檢查：' + new Date(versionState.lastCheckedAt).toLocaleString('zh-TW') : '尚未檢查更新'}</div>
          <button class="btn-secondary" id="check-update-btn" style="width:100%;margin-bottom:8px">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;margin-right:6px"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
            檢查更新
          </button>
          <div id="update-status" role="status" aria-live="polite" style="font-size:12px;color:var(--text-muted);min-height:16px"></div>
      </section>
      ${themePickerMarkup()}
      <input type="file" id="one-click-import-input" accept=".csv,.zip" multiple style="display:none">
    `;

    const modelSelect = container.querySelector('#gemini-model-select');
    const modelStatus = container.querySelector('#gemini-model-status');
    const refreshModelsButton = container.querySelector('#refresh-models-btn');
    const testModelButton = container.querySelector('#test-gemini-btn');
    const currentModelPanel = () => modelSelect.isConnected && DB.getApiKey() === savedKey;
    const updateModelChoices = async (force = false) => {
      if (!hasKey || !currentModelPanel() || modelSelect.disabled) return;
      refreshModelsButton.disabled = true;
      modelStatus.textContent = '正在向 Google 查詢此金鑰的模型…';
      try {
        const models = await Gemini.discoverModels({ force });
        if (!currentModelPanel()) return;
        const selected = DB.getModel();
        const found = models.some(model => model.id === selected);
        const options = models.map(model => new Option(model.label, model.id, false, model.id === selected));
        if (!found) {
          const previous = new Option(`${selected}（未列入清單）`, selected, false, true);
          previous.disabled = true;
          options.unshift(previous);
        }
        modelSelect.replaceChildren(...options);
        modelSelect.value = selected;
        testModelButton.disabled = modelSelect.disabled || !found;
        modelStatus.textContent = models.length
          ? `此金鑰列出 ${models.length} 個文字模型。${found ? '可測試所選模型的生成權限。' : '請重新選擇模型。'}`
          : '此金鑰目前沒有可選的文字模型。';
      } catch (error) {
        if (!currentModelPanel()) return;
        modelStatus.textContent = Gemini.describeError(error, '模型清單');
      } finally {
        if (currentModelPanel()) refreshModelsButton.disabled = modelSelect.disabled;
      }
    };
    refreshModelsButton.addEventListener('click', () => void updateModelChoices(true));
    if (!hasKey) modelStatus.textContent = '官方參考清單 · 2026/12/23。儲存金鑰後可查詢可用模型。';

    // ── 每日 Web Push 提醒 ──
    const reminderStatusEl = document.getElementById('reminder-status');
    const reminderStatusTextEl = document.getElementById('reminder-status-text');
    const setReminderStatus = (text, state = '') => {
      if (reminderStatusTextEl) reminderStatusTextEl.textContent = text;
      reminderStatusEl?.classList.toggle('is-enabled', state === 'enabled');
      reminderStatusEl?.classList.toggle('is-pending', state === 'pending');
      reminderStatusEl?.classList.toggle('has-error', state === 'error');
    };

    document.getElementById('enable-reminder-btn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const time = document.getElementById('daily-reminder-time')?.value || '';
      button.disabled = true;
      button.textContent = '設定中…';
      setReminderStatus('正在向 iOS 建立通知訂閱…', 'pending');
      try {
        const saved = await DailyReminder.enable(time);
        setReminderStatus(`已啟用，每日 ${saved.time} 提醒`, 'enabled');
        showToast(`✓ 每日 ${saved.time} 提醒已啟用`, 3000);
        this.refresh(container);
      } catch (error) {
        const message = reminderErrorMessage(error);
        setReminderStatus(message, 'error');
        showToast(message, 4500);
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          button.textContent = '儲存並啟用';
        }
      }
    });

    document.getElementById('test-reminder-btn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '傳送中…';
      setReminderStatus('正在傳送測試通知…', 'pending');
      try {
        await DailyReminder.sendTest();
        setReminderStatus(`已啟用，每日 ${DailyReminder.getSettings().time} 提醒`, 'enabled');
        showToast('✓ 測試通知已送出，通常會在數秒內顯示', 3500);
      } catch (error) {
        const message = reminderErrorMessage(error);
        setReminderStatus(message, 'error');
        showToast(message, 4500);
      } finally {
        button.disabled = false;
        button.textContent = '傳送測試通知';
      }
    });

    document.getElementById('disable-reminder-btn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '關閉中…';
      try {
        await DailyReminder.disable();
        showToast('每日提醒已關閉');
        this.refresh(container);
      } catch (error) {
        const message = reminderErrorMessage(error);
        setReminderStatus(message, 'error');
        showToast(message, 4500);
        button.disabled = false;
        button.textContent = '關閉提醒';
      }
    });

    // ── 音效測試 ──
    const soundStatusEl = document.getElementById('sound-test-status');
    const updateSoundTestStatus = (prefix = '') => {
      if (!soundStatusEl) return;
      const status = Sound.getStatus();
      const stateText = status.state === 'running' ? 'running（已啟用）'
        : status.state === 'suspended' ? 'suspended（等待啟用）'
        : status.state === 'interrupted' ? 'interrupted（被系統中斷）'
        : status.state === 'not-created' ? '尚未建立'
        : status.state;
      const recent = status.lastPlayed ? `；最近播放：${status.lastPlayed}（${status.lastOutput}）` : '';
      const audioSession = status.audioSessionType !== 'unavailable' ? `；AudioSession：${status.audioSessionType}` : '';
      const error = status.lastError ? `；錯誤：${status.lastError}` : '';
      soundStatusEl.textContent = `${prefix}${prefix ? '｜' : ''}AudioContext：${stateText}${audioSession}${recent}${error}`;
      soundStatusEl.classList.toggle('is-running', (status.state === 'running' || status.lastOutput === '媒體音訊') && !status.lastError);
      soundStatusEl.classList.toggle('has-error', !!status.lastError || !status.supported);
    };

    const runSoundTest = async (type, button) => {
      const originalText = button?.textContent || '';
      if (button) { button.disabled = true; button.textContent = '播放中…'; }
      try {
        // playCorrect/playWrong/playResult invoke resume() synchronously from this
        // click event, which is required by iOS standalone PWA audio policy.
        void Sound.unlock();
        const played = type === 'correct' ? await Sound.playCorrect()
          : type === 'wrong' ? await Sound.playWrong()
          : await Sound.playResult(100);
        updateSoundTestStatus(played ? '已送出音效' : '未能播放');
        showToast(played ? '🔊 已播放音效，請確認是否聽見' : '音效啟用失敗，請查看狀態', 2800);
      } catch (error) {
        Sound.lastError = error?.message || '測試播放失敗';
        updateSoundTestStatus('播放失敗');
        showToast('音效測試失敗');
      } finally {
        setTimeout(() => {
          if (button) { button.disabled = false; button.textContent = originalText; }
          updateSoundTestStatus();
        }, type === 'result' ? 900 : 550);
      }
    };

    document.getElementById('test-correct-sound-btn')?.addEventListener('click', e => runSoundTest('correct', e.currentTarget));
    document.getElementById('test-wrong-sound-btn')?.addEventListener('click', e => runSoundTest('wrong', e.currentTarget));
    document.getElementById('test-result-sound-btn')?.addEventListener('click', e => runSoundTest('result', e.currentTarget));
    updateSoundTestStatus();

    // ── 1. API Key ──
    const input = document.getElementById('api-key-input');
    document.getElementById('toggle-vis').addEventListener('click', () => { input.type = input.type==='password'?'text':'password'; });
    document.getElementById('save-key-btn').addEventListener('click', () => {
      const key = input.value.trim(); if (!key) { showToast('請輸入 API Key'); return; }
      DB.saveApiKey(key); showToast('✓ API Key 已儲存'); this.refresh(container);
    });
    document.getElementById('clear-key-btn')?.addEventListener('click', () => { input.value = ''; DB.saveApiKey(''); showToast('已清除 API Key'); this.refresh(container); });

    // ── 模型選擇（下拉選單） ──
    document.getElementById('gemini-model-select')?.addEventListener('change', (e) => {
      DB.saveModel(e.target.value);
      testModelButton.disabled = !hasKey;
      const status = container.querySelector('#gemini-test-status');
      status.className = 'gemini-test-status';
      status.textContent = '可測試目前選用的模型。';
      showToast('✓ 模型：' + (Gemini.AVAILABLE_MODELS.find(m=>m.id===e.target.value)?.label || e.target.value));
    });
    document.getElementById('test-gemini-btn')?.addEventListener('click', async event => {
      const button = event.currentTarget;
      const status = document.getElementById('gemini-test-status');
      const selected = DB.getModel();
      const originalText = button.textContent;
      modelSelect.disabled = true;
      refreshModelsButton.disabled = true;
      button.disabled = true;
      button.textContent = '正在測試…';
      if (status) { status.className = 'gemini-test-status is-testing'; status.textContent = '正在驗證 API Key、模型與例句格式…'; }
      try {
        const result = await Gemini.testConnection();
        if (!currentModelPanel() || selected !== DB.getModel()) return;
        const label = result.servedModel || result.model;
        if (status) {
          status.className = 'gemini-test-status is-success';
          status.textContent = `例句測試成功。回應模型為 ${label}。`;
        }
        showToast(`✓ Gemini 可用：${label}`, 3200);
      } catch (error) {
        if (!currentModelPanel() || selected !== DB.getModel()) return;
        const message = Gemini.describeError(error, 'Gemini 測試');
        if (status) { status.className = 'gemini-test-status is-error'; status.textContent = message; }
        showToast('Gemini 測試失敗，請查看診斷訊息', 3200);
      } finally {
        refreshModelsButton.disabled = !hasKey;
        modelSelect.disabled = false;
        button.disabled = !hasKey || !!modelSelect.selectedOptions[0]?.disabled;
        button.textContent = originalText;
      }
    });
    document.getElementById('jlpt-level-select')?.addEventListener('change', event => {
      DB.saveDailyLearningPreferences({ level: event.target.value });
      showToast(`✓ 學習等級：JLPT ${event.target.value}`);
    });
    document.getElementById('daily-learning-source-select')?.addEventListener('change', event => {
      const preferences = DB.saveDailyLearningPreferences({ source: event.target.value });
      const rowSection = document.getElementById('daily-learning-row-section');
      rowSection?.classList.toggle('is-disabled', preferences.source !== DAILY_LEARNING_SOURCES.LEVEL);
      showToast(preferences.source === DAILY_LEARNING_SOURCES.LEVEL ? '✓ 首頁改為依等級推薦單字' : '✓ 首頁改為從單字庫產生例句');
    });
    const refreshDailyLearningRowUI = preferences => {
      container.querySelectorAll('[data-learning-row]').forEach(button => {
        const rows = preferences.scriptRows[button.dataset.learningScript];
        const selected = button.dataset.learningRow === 'none' ? !rows.length : rows.includes(button.dataset.learningRow);
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
      const summary = container.querySelector('#daily-learning-row-summary');
      if (summary) summary.textContent = `目前選擇：${selectedLearningPreferenceLabel(preferences)}`;
    };
    container.querySelectorAll('[data-learning-row]').forEach(button => {
      button.addEventListener('click', () => {
        const row = button.dataset.learningRow, script = button.dataset.learningScript;
        const current = DB.getDailyLearningPreferences();
        let rows;
        if (row === 'all') rows = ['all'];
        else if (row === 'none') rows = [];
        else {
          const selected = new Set(current.scriptRows[script].includes('all') ? [] : current.scriptRows[script]);
          if (selected.has(row)) selected.delete(row); else selected.add(row);
          rows = [...selected];
          if (rows.length === LEARNING_KANA_ROWS.length) rows = ['all'];
        }
        const saved = DB.saveDailyLearningPreferences({ scriptRows: { ...current.scriptRows, [script]: rows } });
        refreshDailyLearningRowUI(saved);
      });
    });

    // ── helper: confirm-clear modal ──
    const confirmClear = (title, desc, onConfirm) => {
      Modal.show(`<div class="modal-handle"></div><div class="modal-title">${title}</div><p style="color:var(--text-muted);font-size:14px;margin-bottom:16px">${desc}</p><div class="modal-actions"><button class="modal-btn-cancel" id="cc-cancel">取消</button><button class="modal-btn-delete" id="cc-confirm">確認清除</button></div>`);
      document.getElementById('cc-cancel').addEventListener('click', () => Modal.hide());
      document.getElementById('cc-confirm').addEventListener('click', () => { Modal.hide(); onConfirm(); });
    };

    // ── 2. 單字庫 ──
    document.getElementById('export-vocab-btn').addEventListener('click', () => {
      if (!DB.getWords().length) { showToast('資料庫是空的'); return; }
      downloadCSV(DB.exportCSV(), `japanese_vocab_${dateTag}.csv`);
      showToast('✓ 單字 CSV 已匯出');
    });
    document.getElementById('clear-vocab-btn')?.addEventListener('click', () => {
      confirmClear('清除單字資料庫',
        `確定要清除全部 ${DB.getWords().length} 個單字嗎？此操作無法復原，建議先匯出備份。`,
        () => { DB.saveWords([]); AppStorage.removeItem('boostedWords'); showToast('已清除單字資料庫'); this.refresh(container); });
    });

    // ── 3. 例句 ──
    document.getElementById('export-sentences-btn').addEventListener('click', () => {
      const csv = DB.exportSentencesCSV();
      if (!csv.includes('\n')) { showToast('尚無例句可匯出'); return; }
      downloadCSV(csv, `sentences_${dateTag}.csv`);
      showToast('✓ 例句 CSV 已匯出');
    });
    document.getElementById('clear-sentences-btn')?.addEventListener('click', () => {
      confirmClear('清除所有例句',
        `確定要清除全部 ${DB.getCombinedSentenceLog().length} 筆例句嗎（AI 生成 + CSV 匯入）？此操作無法復原。`,
        () => { DB.saveSentenceLog([]); DB.saveImportedSentences([]); showToast('已清除所有例句'); this.refresh(container); });
    });

    // ── 4. 練習統計 ──
    document.getElementById('export-stats-settings-btn').addEventListener('click', () => {
      if (!DB.getHistory().length) { showToast('尚無統計資料'); return; }
      downloadCSV(DB.exportStatsCSV(), `stats_${dateTag}.csv`);
      showToast('✓ 統計 CSV 已匯出');
    });
    document.getElementById('clear-stats-btn')?.addEventListener('click', () => {
      confirmClear('清除練習統計',
        `確定要清除全部 ${DB.getHistory().length} 筆練習記錄嗎？此操作無法復原。`,
        () => { DB.saveHistory([]); showToast('已清除練習統計'); this.refresh(container); });
    });

    // ── 五十音手寫 ──
    document.getElementById('export-handwriting-btn')?.addEventListener('click', () => {
      if (!kanaSummary.attempts) { showToast('尚無五十音手寫記錄'); return; }
      downloadCSV(KanaProgress.exportCSV(), `kana_handwriting_${dateTag}.csv`);
      showToast('✓ 五十音手寫 CSV 已匯出');
    });
    document.getElementById('clear-handwriting-btn')?.addEventListener('click', () => {
      confirmClear('清除五十音手寫記錄', `確定要清除全部 ${kanaSummary.attempts} 次手寫記錄嗎？此操作無法復原。`, () => {
        void GDrive.clearLearningHistory('handwritingHistory', KanaProgress).then(() => { showToast('已清除五十音手寫記錄，等待雲端同步'); this.refresh(container); }).catch(error => showToast(error.message, 5000));
      });
    });

    // ── 五十音讀音 ──
    document.getElementById('export-kana-reading-btn')?.addEventListener('click', () => {
      if (!kanaReadingSummary.attempts) { showToast('尚無五十音讀音記錄'); return; }
      downloadCSV(KanaReadingProgress.exportCSV(), `kana_reading_${dateTag}.csv`);
      showToast('✓ 五十音讀音 CSV 已匯出');
    });
    document.getElementById('clear-kana-reading-btn')?.addEventListener('click', () => {
      confirmClear('清除五十音讀音記錄', `確定要清除全部 ${kanaReadingSummary.attempts} 題讀音記錄嗎？此操作無法復原。`, () => {
        void GDrive.clearLearningHistory('kanaReadingHistory', KanaReadingProgress).then(() => { showToast('已清除五十音讀音記錄，等待雲端同步'); this.refresh(container); }).catch(error => showToast(error.message, 5000));
      });
    });

    document.getElementById('export-word-reading-btn')?.addEventListener('click', () => {
      if (!wordReadingSummary.attempts) { showToast('尚無單詞或拗音讀音記錄'); return; }
      downloadCSV(WordReadingProgress.exportCSV(), `word_reading_${dateTag}.csv`);
      showToast('✓ 單詞與拗音讀音 CSV 已匯出');
    });
    document.getElementById('clear-word-reading-btn')?.addEventListener('click', () => {
      confirmClear('清除單詞與拗音讀音記錄', `確定要清除全部 ${wordReadingSummary.attempts} 題單詞與拗音讀音記錄嗎？此操作無法復原。`, () => {
        void GDrive.clearLearningHistory('wordReadingHistory', WordReadingProgress).then(() => { showToast('已清除單詞與拗音讀音記錄，等待雲端同步'); this.refresh(container); }).catch(error => showToast(error.message, 5000));
      });
    });

    // ── 累積練習天數 ──
    document.getElementById('export-study-days-btn')?.addEventListener('click', () => {
      if (!studyDays.length) { showToast('尚無累積練習天數'); return; }
      downloadCSV(DB.exportStudyDaysCSV(), `study_days_${compactDateTag}.csv`);
      showToast('✓ 練習天數 CSV 已匯出');
    });
    // ── 4a. 文章閱讀測驗 ──
    document.getElementById('export-reading-btn')?.addEventListener('click', () => {
      const totalReading = DB.getReadingQuizHistory().reduce((n, group) => n + (group.sessions || []).length, 0);
      if (!totalReading) { showToast('尚無文章閱讀測驗記錄'); return; }
      downloadCSV(DB.exportReadingQuizCSV(), `reading_${dateTag}.csv`);
      showToast('✓ 文章閱讀測驗 CSV 已匯出');
    });
    document.getElementById('clear-reading-btn')?.addEventListener('click', () => {
      confirmClear('清除文章閱讀測驗記錄',
        `確定要清除全部 ${totalReading} 次文章閱讀測驗記錄嗎？此操作無法復原。`,
        () => { DB.saveReadingQuizHistory([]); showToast('已清除文章閱讀測驗記錄'); this.refresh(container); });
    });

    // ── 4b. 文章撰寫 ──
    document.getElementById('export-essay-btn')?.addEventListener('click', () => {
      const totalEssay = DB.getEssayHistory().reduce((n, group) => n + (group.sessions || []).length, 0);
      if (!totalEssay) { showToast('尚無文章記錄'); return; }
      downloadCSV(DB.exportEssayCSV(), `essay_${dateTag}.csv`);
      showToast('✓ 文章 CSV 已匯出');
    });
    document.getElementById('clear-essay-btn')?.addEventListener('click', () => {
      confirmClear('清除文章撰寫記錄',
        `確定要清除全部 ${totalEssay} 篇文章記錄嗎？此操作無法復原。`,
        () => { DB.saveEssayHistory([]); showToast('已清除文章撰寫記錄'); this.refresh(container); });
    });

    // ── 4c. AI 詢問 ──
    document.getElementById('export-aiask-btn')?.addEventListener('click', () => {
      const totalAiAsk = DB.getAiAskHistory().length;
      if (!totalAiAsk) { showToast('尚無詢問記錄'); return; }
      downloadCSV(DB.exportAiAskCSV(), `aiask_${dateTag}.csv`);
      showToast('✓ AI 詢問 CSV 已匯出');
    });
    document.getElementById('clear-aiask-btn')?.addEventListener('click', () => {
      confirmClear('清除 AI 詢問記錄',
        `確定要清除全部 ${totalAiAsk} 筆詢問記錄嗎？此操作無法復原。`,
        () => { DB.saveAiAskHistory([]); showToast('已清除 AI 詢問記錄'); this.refresh(container); });
    });

    // ── 5. 一鍵匯出：打包成單一 ZIP 一次下載 ──
    document.getElementById('one-click-export-btn').addEventListener('click', async event => {
      const button = event.currentTarget;
      if (button.disabled) return;
      button.disabled = true;
      const status = document.createElement('div'); button.parentElement.after(status);
      const job = beginAIWork(container, status, '正在整理匯出檔案…');
      const jobs = [
        [`japanese_vocab_${dateTag}.csv`, () => DB.exportCSV()],
        [`sentences_${dateTag}.csv`, () => DB.exportSentencesCSV()],
        [`stats_${dateTag}.csv`, () => DB.exportStatsCSV()],
        [`reading_${dateTag}.csv`, () => DB.exportReadingQuizCSV()],
        [`essay_${dateTag}.csv`, () => DB.exportEssayCSV()],
        [`aiask_${dateTag}.csv`, () => DB.exportAiAskCSV()],
        [`study_days_${compactDateTag}.csv`, () => DB.exportStudyDaysCSV()],
        [`kana_handwriting_${dateTag}.csv`, () => KanaProgress.exportCSV()],
        [`kana_reading_${dateTag}.csv`, () => KanaReadingProgress.exportCSV()],
        [`word_reading_${dateTag}.csv`, () => WordReadingProgress.exportCSV()]
      ];
      try {
        const Zip = await loadZipLibrary();
        const zip = new Zip(); let count = 0;
        for (const [filename, generate] of jobs) {
          await new Promise(resolve => setTimeout(resolve, 0));
          if (job.options.signal.aborted || !job.current()) throw new Error('OPERATION_CANCELLED');
          const csv = generate();
          if (csv.includes('\n')) { zip.file(filename, '\uFEFF' + csv); count++; }
        }
        if (!count) throw new Error('尚無資料可匯出');
        const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }, metadata => {
          if (job.options.signal.aborted || !job.current()) throw new Error('OPERATION_CANCELLED');
          status.querySelector('span').textContent = `正在壓縮檔案… ${Math.round(metadata.percent)}%`;
        });
        if (!job.current()) return;
        const url = URL.createObjectURL(blob); const link = document.createElement('a');
        link.href = url; link.download = `japanese-learning-backup_${dateTag}.zip`; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        status.textContent = `已匯出 ${count} 個 CSV 檔案（ZIP）`;
      } catch (error) {
        if (job.current()) status.textContent = error.message === 'OPERATION_CANCELLED' ? '已取消匯出；本機資料保留。' : `匯出未完成：${error.message}`;
      } finally { job.finish(); if (button.isConnected) button.disabled = false; }
    });

    // ── 一鍵匯入（自動識別類型）──
    const oneClickImportInput = document.getElementById('one-click-import-input');
    document.getElementById('one-click-import-btn').addEventListener('click', () => oneClickImportInput.click());
    oneClickImportInput.addEventListener('change', async (e) => {
      const files = [...e.target.files]; e.target.value = '';
      if (!files.length) return;

      const results = []; const errors = []; const unknown = [];

      // Helper: process a single CSV text entry
      const processCSV = (name, text) => {
        const type = DB.detectCSVType(text);
        if (!type) { unknown.push(name); return; }
        try {
          if (type === 'vocab') {
            const r = DB.importCSV(text);
            results.push(`📚 單字庫（${name}）：新增 ${r.added} 個${r.skipped > 0 ? `，略過 ${r.skipped} 筆` : ''}`);
          } else if (type === 'sentences') {
            const r = DB.importSentencesCSV(text);
            results.push(`💬 例句（${name}）：新增 ${r.added} 筆`);
          } else if (type === 'stats') {
            const r = DB.importStatsCSV(text);
            results.push(`📊 統計（${name}）：新增 ${r.added} 筆，更新 ${r.updated} 筆`);
          } else if (type === 'reading') {
            const r = DB.importReadingQuizCSV(text);
            results.push(`📖 文章閱讀測驗（${name}）：新增 ${r.added} 筆`);
          } else if (type === 'essay') {
            const r = DB.importEssayCSV(text);
            results.push(`✍️ 文章記錄（${name}）：新增 ${r.added} 筆`);
          } else if (type === 'aiask') {
            const r = DB.importAiAskCSV(text);
            results.push(`💬 AI 詢問（${name}）：新增 ${r.added} 筆`);
          } else if (type === 'studyDays') {
            const r = DB.importStudyDaysCSV(text);
            results.push(`🔥 練習天數（${name}）：新增 ${r.added} 天，共 ${r.total} 天`);
          } else if (type === 'handwriting') {
            const r = KanaProgress.importCSV(text);
            results.push(`🖌️ 五十音手寫（${name}）：新增 ${r.added} 筆，共 ${r.total} 筆`);
          } else if (type === 'kanaReading') {
            const r = KanaReadingProgress.importCSV(text);
            results.push(`🔤 五十音讀音（${name}）：新增 ${r.added} 筆，共 ${r.total} 筆`);
          } else if (type === 'wordReading') {
            const r = WordReadingProgress.importCSV(text);
            results.push(`🔠 單詞與拗音讀音（${name}）：新增 ${r.added} 筆，共 ${r.total} 筆`);
          }
        } catch(err) {
          errors.push(`${name}（${err.message||'格式錯誤'}）`);
        }
      };

      showToast('⏳ 正在匯入...', 2000);

      for (const file of files) {
        const isZip = file.name.toLowerCase().endsWith('.zip') || file.type === 'application/zip';
        if (isZip) {
          // ── ZIP: extract all CSV files inside ──
          try {
            const buffer = await file.arrayBuffer();
            const Zip = await loadZipLibrary();
            const zip = await Zip.loadAsync(buffer);
            const csvFiles = Object.values(zip.files).filter(f => !f.dir && f.name.toLowerCase().endsWith('.csv'));
            if (csvFiles.length === 0) { unknown.push(file.name + '（ZIP 內無 CSV）'); continue; }
            for (const csvFile of csvFiles) {
              const text = await csvFile.async('text');
              // Strip BOM if present
              const clean = text.replace(/^\uFEFF/, '');
              processCSV(csvFile.name.split('/').pop(), clean);
            }
          } catch(err) {
            errors.push(`${file.name}（ZIP 解析失敗）`);
          }
        } else {
          // ── Single CSV file ──
          try {
            const text = await file.text();
            processCSV(file.name, text.replace(/^\uFEFF/, ''));
          } catch {
            errors.push(`${file.name}（讀取檔案失敗）`);
          }
        }
      }

      if (results.length > 0) {
        try { StudyStreak.migrateFromHistories(getStudyHistorySources(), { markPending: true }); }
  catch (error) { showToast(error.message, 7000); }
        GDrive.scheduleStudyStreakSync(300);
        refreshStudyStreakUI();
      }

      // Show result modal
      const lines = [
        ...results.map(r => `<div class="batch-result-ok">✓ ${escapeHTML(r)}</div>`),
        ...unknown.map(n => `<div class="batch-result-warn">⚠ 無法識別：${escapeHTML(n)}</div>`),
        ...errors.map(n => `<div class="batch-result-err">✗ 匯入失敗：${escapeHTML(n)}</div>`)
      ].join('');

      if (results.length === 0 && errors.length === 0 && unknown.length > 0) {
        showToast('無法識別檔案格式，請確認 CSV 標頭');
      } else {
        Modal.show(`
          <div class="modal-handle"></div>
          <div class="modal-title">一鍵匯入結果</div>
          <div class="batch-result-list">${lines || '<div style="color:var(--text-muted);font-size:13px">無資料被匯入</div>'}</div>
          ${unknown.length > 0 ? `<div class="batch-unknown-hint">無法識別的檔案請確認 CSV 標頭格式是否正確</div>` : ''}
          <div style="margin-top:16px"><button class="modal-btn-cancel" id="close-batch-modal" style="width:100%">完成</button></div>
        `);
        document.getElementById('close-batch-modal').addEventListener('click', () => {
          Modal.hide(); this.refresh(container);
        });
      }
      if (results.length > 0) this.refresh(container);
    });

    const setDriveOperation = (message = '', percent = 0, state = 'busy') => {
      if (!container.isConnected) return;
      const status = container.querySelector('#gd-operation-status');
      const text = container.querySelector('#gd-operation-text');
      const value = container.querySelector('#gd-operation-percent');
      if (!status) return;
      status.hidden = false;
      status.classList.toggle('is-idle', !message || state === 'cancelled');
      status.classList.toggle('is-done', state === 'done');
      status.classList.toggle('has-error', state === 'error');
      status.setAttribute('aria-busy', state === 'busy' || state === 'cancelling' ? 'true' : 'false');
      const cancel = container.querySelector('#gd-transfer-cancel');
      if (cancel) { cancel.hidden = !GDrive._transferController || state !== 'busy'; cancel.disabled = cancel.hidden; }
      if (text) { text.textContent = message || '尚未進行備份傳輸'; text.title = message; }
      if (value) value.textContent = percent > 0 ? `${Math.min(100, Math.round(percent))}%` : '';
    };
    const driveProgress = ({ message, percent }) => setDriveOperation(message, percent, percent >= 100 ? 'done' : 'busy');
    container.querySelector('#gd-transfer-cancel')?.addEventListener('click', () => { GDrive.cancelTransfer(); setDriveOperation('正在取消…', 0, 'cancelling'); });

    container.querySelector('.section-jump')?.addEventListener('click', () => {
      const scroller=document.getElementById('view-container');
      scroller.scrollTo({top:scroller.scrollTop>200 ? 0 : scroller.scrollHeight,behavior:'instant'});
    });
    mountSettingsGroups(container, AppStorage);
    for (const group of container.querySelectorAll('.settings-category')) {
      const counters = group.querySelectorAll('[data-settings-count]');
      if (!counters.length) continue;
      const showCounts = () => {
        if (!group.open || !group.isConnected) return;
        const counts = this.dataCounts();
        for (const node of counters) node.textContent = String(counts[node.dataset.settingsCount]);
      };
      group.addEventListener('toggle', showCounts);
      showCounts();
    }
    const aiGroup = modelSelect.closest('details.settings-category');
    const loadVisibleModels = () => {
      if (!aiGroup || aiGroup.open) void updateModelChoices();
    };
    aiGroup?.addEventListener('toggle', loadVisibleModels);
    loadVisibleModels();
    const metrics = {
      handwritingHistory:[KanaProgress, [['practiced','已練假名'],['mastered','已熟練'],['averageScore','平均分數']]],
      kanaReadingHistory:[KanaReadingProgress, [['practiced','已練假名'],['correct','答對題數'],['accuracy','正確率']]],
      wordReadingHistory:[WordReadingProgress, [['practiced','已練題目'],['correct','答對題數'],['accuracy','正確率']]]
    };
    for (const target of container.querySelectorAll('[data-lazy-stats]')) {
      const details=target.closest('details');
      const paint=()=>{
        if(!details.open) return;
        const [manager, fields]=metrics[target.dataset.lazyStats];
        const summary=manager.getSummary();
        target.innerHTML=fields.map(([key,label])=>`<div class="sentence-stat-box"><div class="sentence-stat-num">${summary[key]}${key==='accuracy'?'%':''}</div><div class="sentence-stat-label">${label}</div></div>`).join('');
      };
      details.addEventListener('toggle',paint);
      paint();
    }
    // Keep the live status nodes visible even when Drive controls are collapsed.
    const cloud = container.querySelector('[data-category="cloud"]');
    foldDriveConfig(cloud, !!clientId);
    const summary = cloud.querySelector('summary small');
    const statusRow = cloud.querySelector('.fb-status-row');
    const syncLine = cloud.querySelector('#gd-last-sync');
    if (statusRow) summary.replaceChildren(statusRow, ...(syncLine ? [syncLine] : []));
    container.querySelector('.theme-panel').addEventListener('change', event => {
      const input = event.target;
      if (!input.matches('input[name="journal-theme"]:checked')) return;
      try {
        // This tiny, device-local preference must survive an immediate app close.
        localStorage.setItem(colorThemeKey, input.value);
        applyColorTheme(input.value);
      } catch {
        const current = document.documentElement.dataset.theme;
        container.querySelector(`input[name="journal-theme"][value="${current}"]`).checked = true;
        showToast('無法儲存配色，請確認本機儲存狀態。');
      }
    });
    StorageUI?.render();
    const vaultAvailable = () => !ViewWork.busy && !BackgroundJobs.busy && !GDrive._uploadInProgress && !GDrive._restoreInProgress && !GDrive._streakSyncPromise && !GDrive._transferController && !Views.home._dailyVocabularyRequest && !Views.home._databaseSentenceRequest && !Views.home._dailySentenceRequests.size;
    mountSettingsVault({
      container, modal: Modal, icon: uiIcon, notify: showToast, available: vaultAvailable,
      busyChanged: value => { settingsVaultBusy = value; if (!value) resumeAppUpdateWhenSafe(); },
      snapshot: async () => {
        await AppStorage.flush();
        return {
          gdriveClientId: DB.getGDriveClientId(), gdriveFolderId: DB.getGDriveFolderId(),
          geminiApiKey: DB.getApiKey(), geminiModel: DB.getModel(), gdriveAutoSync: DB.getGDriveAutoSync() ? '1' : '0',
          ttsEnabled: String(TTS.enabled), ttsDelay: String(DB.getTtsDelay()), japaneseJlptLevel: DB.getJlptLevel(),
          lastPracticeMode: DB.getLastPracticeMode(), dbSortMode: Views.database.sortMode,
          dailyLearningPreferencesV1: JSON.stringify(DB.getDailyLearningPreferences()),
          wordPracticePreferencesV1: JSON.stringify(DB.getWordPracticePreferences()),
          kanaPracticePreferencesV1: JSON.stringify(DB.getKanaPracticePreferences()),
          kanaReadingPreferencesV1: JSON.stringify(DB.getKanaReadingPreferences()),
          wordReadingPreferencesV1: JSON.stringify(DB.getWordReadingPreferences()),
          yoonPreferencesV1: JSON.stringify(DB.getYoonPreferences())
        };
      },
      restore: async settings => {
        if (!vaultAvailable()) throw new Error('請等待其他工作完成後再還原設定。');
        GDrive._restoreInProgress = true;
        const changedClient = settings.gdriveClientId !== DB.getGDriveClientId();
        const changedDrive = changedClient || settings.gdriveFolderId !== DB.getGDriveFolderId();
        try {
          await applySettings(AppStorage, settings, () => {
            if (changedClient) [GDrive.SESSION_KEYS.email, GDrive.SESSION_KEYS.clientId, GDrive.SESSION_KEYS.scope, GDrive.SESSION_KEYS.lastLogin].forEach(key => AppStorage.removeItem(key));
          });
          if (changedDrive) {
            GDrive._authEpoch++; GDrive._learningFileCache.clear();
            clearTimeout(GDrive._streakSyncTimer); GDrive._streakSyncTimer = null;
          }
          if (changedClient) { GDrive._clearTokenOnly(); GDrive._email = null; GDrive._client = null; GDrive._clientKey = ''; }
          Gemini.invalidateCatalog();
          TTS._enabled = settings.ttsEnabled === 'true';
          if (!TTS.enabled) TTS.stop();
          Views.database.sortMode = settings.dbSortMode;
          this.refresh(container, { preserveInputs: false });
        } finally { GDrive._restoreInProgress = false; }
      }
    });
    GDrive.preload();
    // ── Google Drive 設定儲存 ──
    document.getElementById('gd-save-cfg-btn')?.addEventListener('click', () => {
      const cid = document.getElementById('gd-client-id-input').value.trim();
      const fid = document.getElementById('gd-folder-id-input').value.trim();
      const changedClient = cid !== DB.getGDriveClientId();
      DB.setGDriveClientId(cid);
      DB.setGDriveFolderId(fid);
      showToast('✓ Google Drive 設定已儲存');
      // If signed in with old token, sign out since client ID may have changed
      if (changedClient && GDrive.hasRememberedSession()) { GDrive.signOut(); this.refresh(container); }
    });

    // ── Google 登入 ──
    document.getElementById('gd-signin-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const original = btn.innerHTML;
      btn.disabled = true; btn.textContent = '正在開啟 Google 登入…';
      try {
        await GDrive.signIn();
        showToast('✓ Google 登入成功，雲端資料將在背景同步', 3000);
        GDrive.scheduleStudyStreakSync(250);
        this.refresh(container);
      } catch(err) {
        let msg = err.message || '登入失敗，請稍後再試';
        if (err.message === 'NO_CLIENT_ID')    msg = '請先填入並儲存 OAuth Client ID';
        if (['GIS_LOAD_FAILED', 'GIS_LOAD_TIMEOUT'].includes(err.message)) msg = 'Google 登入元件載入失敗，請確認網路連線';
        if (['popup_closed_by_user', 'popup_closed'].includes(err.message)) msg = '登入視窗已關閉';
        if (err.message === 'popup_failed_to_open') msg = '登入視窗被阻擋，請由設定頁重新點擊登入';
        if (err.message === 'AUTH_TIMEOUT') msg = 'Google 登入逾時，請確認網路後重試';
        if (err.message === 'access_denied')   msg = '授權被拒絕，請確認 Client ID 設定';
        showToast(msg, 3500);
        btn.disabled = false; btn.innerHTML = original;
      }
    });

    document.getElementById('gd-streak-sync-btn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '同步中…';
      try {
        setDriveOperation('正在同步練習紀錄…', 10);
        const result = await GDrive.syncStudyStreak({ interactive: true, onProgress: driveProgress });
        showToast(`✓ 練習紀錄已同步，共 ${result.summary.totalDays} 天`, 3000);
        this.refresh(container);
      } catch (error) {
        StudyStreak.markPending();
        setDriveOperation('練習紀錄同步失敗，已保留本機進度。' + (error.message || ''), 0, 'error');
        showToast('練習紀錄同步失敗：' + error.message, 3500);
        button.disabled = false;
        button.textContent = '重試同步';
      }
    });

    document.getElementById('gd-revoke-btn')?.addEventListener('click', async () => {
      if (!confirm('解除後，這個 Google 帳戶下次使用本程式的雲端功能需重新授權。雲端檔案不會刪除。')) return;
      try { await GDrive.disconnect(); showToast('已解除 Google 授權；雲端檔案保留。'); this.refresh(container); }
      catch (error) { showToast(error.message); }
    });
    // ── Google 登出 ──
    document.getElementById('gd-signout-btn')?.addEventListener('click', () => {
      GDrive.signOut();
      showToast('已登出此裝置；Google 授權與雲端檔案保留。');
      this.refresh(container);
    });

    // ── 上傳備份 ──
    document.getElementById('gd-upload-btn')?.addEventListener('click', async () => {
      let retryUpload = false;
      const btn = document.getElementById('gd-upload-btn');
      const original = btn?.innerHTML || '';
      if (btn?.dataset && !btn.dataset.label) btn.dataset.label=original;
      const controls = [btn, document.getElementById('gd-download-btn'), document.getElementById('gd-streak-sync-btn')].filter(Boolean);
      const disabledBefore = controls.map(control => control.disabled);
      controls.forEach(control => { control.disabled = true; });
      if (btn) btn.textContent = '準備備份…';
      setDriveOperation('準備備份…');
      try {
        const ts = await GDrive.upload({ interactive: true, onProgress: driveProgress });
        // Keep the same DOM, disclosure state and user scroll position throughout upload.
        const lastSync = document.getElementById('gd-last-sync');
        if (lastSync) lastSync.textContent = '最近備份或還原：' + ts;
        setDriveOperation('備份已上傳完成', 100, 'done');
        showToast('✓ 備份已上傳至 Google Drive');
      } catch(err) {
        const cancelled = err.message === 'OPERATION_CANCELLED';
        retryUpload = !cancelled && err.message !== 'TOKEN_EXPIRED';
        setDriveOperation(cancelled ? '已取消傳輸，本機資料保留' : err.message === 'DRIVE_TIMEOUT' ? 'Google Drive 連線逾時' : '備份上傳失敗', 0, cancelled ? 'cancelled' : 'error');
        if (err.message === 'NOT_SIGNED_IN')  showToast('請先登入 Google', 3000);
        else if (err.message === 'TOKEN_EXPIRED') showToast('需要 Google 重新確認授權，請再按一次操作', 3500);
        else if (err.message === 'DRIVE_TIMEOUT') showToast('Google Drive 上傳逾時，請確認網路後重試', 3500);
        else if (cancelled) showToast('傳輸已取消，本機資料保留。若已開始上傳，請查看雲端備份清單。', 5000);
        else showToast('上傳失敗：' + err.message, 3000);
      } finally {
        controls.forEach((control, index) => { if (control.isConnected) control.disabled = disabledBefore[index]; });
        if (btn?.isConnected) {
          if (retryUpload) btn.textContent='重試上傳';
          else btn.innerHTML=btn.dataset?.label || original;
        }
        const account = document.getElementById('gd-account-status');
        const dot = document.getElementById('gd-account-dot');
        const signedIn = GDrive.isSignedIn();
        if (account) account.textContent = (signedIn ? '已登入' : '帳號已記住・雲端待授權') + '：' + (GDrive.getUserEmail() || 'Google 帳戶');
        dot?.classList.toggle('connected', signedIn);
        dot?.classList.toggle('disconnected', !signedIn);
      }
    });

    // ── 還原備份（選擇 10 個檔案之一） ──
    document.getElementById('gd-download-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('gd-download-btn');
      const original = btn?.innerHTML || '';
      if (btn) { btn.disabled = true; btn.textContent = '讀取清單…'; }
      setDriveOperation('正在讀取雲端備份清單…', 10);
      try {
        const files = await GDrive.listBackups({ interactive: true, onProgress: driveProgress });
        if (!files.length) { showToast('雲端尚無備份，請先上傳', 3000); if (btn) btn.disabled=false; return; }
        const rows = files.map((f, i) => {
          const ts  = f.createdTime ? new Date(f.createdTime).toLocaleString('zh-TW') : '—';
          const tag = i === 0 ? '<span style="font-size:10px;font-weight:800;color:var(--primary);background:color-mix(in srgb,var(--primary) 12%,transparent);padding:1px 6px;border-radius:10px;margin-left:6px">最新</span>' : '';
          let meta = '';
          try {
            const sm = JSON.parse(f.description || '{}');
            const parts = [];
            if (sm.words     != null) parts.push('單字 ' + sm.words + ' 個');
            if (sm.sentences != null) parts.push('例句 ' + sm.sentences + ' 筆');
            if (sm.stats     != null) parts.push('統計 ' + sm.stats + ' 筆');
            if (sm.essay     != null) parts.push('文章 ' + sm.essay + ' 篇');
            if (sm.studyDays != null) parts.push('練習天數 ' + sm.studyDays + ' 天');
            meta = parts.join('・');
          } catch {}
          return `<button class="fb-slot-btn" data-fid="${f.id}" style="width:100%;text-align:left;padding:10px 12px;border-radius:10px;border:1.5px solid var(--border);background:var(--bg);cursor:pointer;margin-bottom:6px">
            <div style="font-weight:700;font-size:13px;color:var(--text-primary)">${escapeHTML(ts)}${tag}</div>
            ${meta ? '<div style="font-size:12px;color:var(--primary);margin-top:2px">' + escapeHTML(meta) + '</div>' : ''}
          </button>`;
        }).join('');
        Modal.show(`<div class="modal-handle"></div>
          <div class="modal-title">選擇備份版本</div>
          <p style="font-size:12px;color:var(--text-muted);margin-bottom:10px">由新到舊，最多顯示 10 份。</p>
          <div id="gd-slot-list">${rows}</div>
          <button class="modal-btn-cancel" id="gd-dl-cancel" style="width:100%;margin-top:4px">取消</button>`);
        document.getElementById('gd-dl-cancel').addEventListener('click', () => { GDrive.cancelTransfer(); Modal.hide(); });
        document.querySelectorAll('.fb-slot-btn').forEach(b => {
          b.addEventListener('click', async () => {
            const fileId = b.dataset.fid;
            document.querySelectorAll('.fb-slot-btn').forEach(x => x.disabled = true);
            const originalRow = b.innerHTML;
            b.textContent = '正在下載此備份…';
            try {
              const data = await GDrive.downloadFile(fileId, { interactive: true, onProgress: driveProgress });
              Modal.show(`<div class="modal-handle"></div>
                <div class="modal-title">套用備份</div>
                <p style="font-size:13px;color:var(--text-muted);margin-bottom:14px">
                  單字 ${(data.words||[]).length} 個・統計 ${(data.history||[]).length} 筆・練習天數 ${Array.isArray(data.studyDays) ? data.studyDays.length + ' 天' : '舊版自動換算'}<br>
                  備份時間：${data.updatedAt ? new Date(data.updatedAt).toLocaleString('zh-TW') : '—'}
                </p>
                <div style="display:flex;flex-direction:column;gap:8px">
                  <button class="btn-primary" id="gd-dl-overwrite" style="width:100%">覆蓋本機（以此備份為主）</button>
                  <button class="btn-secondary" id="gd-dl-merge" style="width:100%">合併（保留本機 + 備份全部）</button>
                  <button class="modal-btn-cancel" id="gd-dl-cancel2" style="width:100%;margin-top:4px">取消</button>
                </div>`);
              const apply = async (mode) => {
                const buttons = document.querySelectorAll('#gd-dl-overwrite, #gd-dl-merge, #gd-dl-cancel2');
                buttons.forEach(button => { button.disabled = true; });
                const title = document.querySelector('#modal-content .modal-title');
                if (title) title.textContent = '正在還原備份…';
                await new Promise(resolve => requestAnimationFrame(() => resolve()));
                try {
                  await GDrive.applyDownload(data, mode);
                  Modal.hide();
                  showToast('✓ 備份已還原至本機');
                  this.refresh(container, { preserveInputs: false });
                } catch (error) {
                  if (title) title.textContent = '還原未完成';
                  showToast(error.message, 4500);
                  buttons.forEach(button => { button.disabled = false; });
                }
              };
              document.getElementById('gd-dl-overwrite').addEventListener('click', () => apply('overwrite'));
              document.getElementById('gd-dl-merge').addEventListener('click',     () => apply('merge'));
              document.getElementById('gd-dl-cancel2').addEventListener('click',   () => Modal.hide());
            } catch(err) {
              b.innerHTML = originalRow;
              if (err.message === 'TOKEN_EXPIRED') { Modal.hide(); showToast('需要 Google 重新確認授權，請再按一次操作', 3500); this.refresh(container); }
              else if (err.message === 'DRIVE_TIMEOUT') { showToast('Google Drive 下載逾時，請確認網路後重試', 3500); Modal.hide(); }
              else { showToast('下載失敗：' + err.message, 3000); Modal.hide(); }
            }
          });
        });
      } catch(err) {
        setDriveOperation(err.message === 'DRIVE_TIMEOUT' ? 'Google Drive 連線逾時' : '備份清單讀取失敗', 0, 'error');
        if (err.message === 'NOT_SIGNED_IN')   showToast('請先登入 Google');
        else if (err.message === 'TOKEN_EXPIRED') { showToast('需要 Google 重新確認授權，請再按一次操作', 3500); this.refresh(container); }
        else if (err.message === 'DRIVE_TIMEOUT') showToast('Google Drive 讀取逾時，請確認網路後重試', 3500);
        else showToast('讀取失敗：' + err.message, 3000);
      }
      if (btn?.isConnected) { btn.disabled = false; btn.innerHTML = original; }
    });

    // ── 自動同步開關 ──
    document.getElementById('gd-auto-sync')?.addEventListener('change', (e) => {
      DB.setGDriveAutoSync(e.target.checked);
      showToast(e.target.checked ? '✓ 已開啟自動同步：雲端資料較多時會自動還原' : '已關閉自動同步');
    });

    // ── 本機復原點（雲端覆寫前自動建立，最多保留 5 份） ──
    document.getElementById('local-recovery-btn')?.addEventListener('click', async () => {
      const snapshots = await AppStorage.listRecoverySnapshots();
      if (!snapshots.length) { showToast('目前尚無本機復原點'); return; }
      const rows = snapshots.map((item, index) => {
        const counts = BackupSchema.counts(item.payload || {});
        const when = item.createdAt ? new Date(item.createdAt).toLocaleString('zh-TW') : '—';
        return `<button class="local-recovery-item" data-snapshot-id="${escapeAttr(item.id)}">
          <strong>${escapeHTML(when)}${index === 0 ? '（最新）' : ''}</strong>
          <span>${escapeHTML(item.reason || 'restore')}・單字 ${counts.words}・例句 ${counts.examples}・練習 ${counts.practice}</span>
        </button>`;
      }).join('');
      Modal.show(`<div class="modal-handle"></div><div class="modal-title">本機復原點</div>
        <p style="font-size:12px;color:var(--text-muted);margin-bottom:10px">雲端覆寫前會自動建立，最多保留 5 份。</p>
        <div class="local-recovery-list">${rows}</div>
        <button class="modal-btn-cancel" id="recovery-close" style="width:100%;margin-top:10px">取消</button>`);
      document.getElementById('recovery-close')?.addEventListener('click', () => Modal.hide());
      document.querySelectorAll('.local-recovery-item').forEach(button => {
        button.addEventListener('click', async () => {
          const item = snapshots.find(snapshot => snapshot.id === button.dataset.snapshotId);
          if (!item) return;
          button.disabled = true;
          try {
            await GDrive.applyDownload(item.payload, 'overwrite');
            Modal.hide();
            showToast('✓ 已還原本機復原點');
            this.refresh(container, { preserveInputs: false });
          } catch (error) {
            showToast(error.message, 4500);
            button.disabled = false;
          }
        });
      });
    });

    // ── 檢查更新 ──
    document.getElementById('check-update-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('check-update-btn');
      const status = document.getElementById('update-status');
      const latest = document.getElementById('latest-version-value');
      const lastCheck = document.getElementById('version-last-check');
      if (!btn || !status) return;
      btn.disabled = true;
      status.textContent = '檢查中…';
      try {
        const result = await AppUpdater.check({ autoApply: false });
        if (latest) latest.textContent = result.remoteDisplay;
        if (lastCheck) lastCheck.textContent = '最後檢查：' + new Date(result.checkedAt).toLocaleString('zh-TW');
        if (!result.hasUpdate) {
          status.textContent = result.direction === 'older-deployment' ? '部署版本較舊，保留目前版本；不自動降版。' : '✓ 已是最新版本（' + APP_DISPLAY_VERSION + '）';
        } else {
          status.innerHTML = '發現新版本：<strong>' + escapeHTML(result.remoteDisplay) + '</strong>　<button id="do-update-btn" class="inline-update-btn">立即更新</button>';
          document.getElementById('do-update-btn')?.addEventListener('click', async () => {
            status.textContent = '更新中，完成後將自動重新載入…';
            await AppUpdater.applyUpdate();
          });
        }
      } catch (error) {
        status.textContent = !navigator.onLine ? '目前離線，可連線後再檢查更新。' : error?.message === 'VERSION_INVALID' ? '版本資訊格式不正確，請檢查部署的 version.json；目前版本保持不變。' : '暫時無法取得版本資訊；可能是請求逾時或部署尚未完成，目前版本保持不變。';
      } finally {
        btn.disabled = false;
      }
    });
  }
};
// ===========================
// INIT
// ===========================
const colorThemeKey = 'japanese-journal:theme:' + new URL('.', document.baseURI).pathname;

document.addEventListener('DOMContentLoaded', async () => {
  setupPracticeViewport();
  try { applyColorTheme(localStorage.getItem(colorThemeKey)); }
  catch { applyColorTheme('indigo'); }
  const shell = document.getElementById('view-container');
  if (shell) shell.innerHTML = '<div class="startup-status" role="status" aria-live="polite"><strong>日文練習</strong><p>正在載入本機學習資料…</p></div>';
  document.querySelectorAll('.nav-btn').forEach(button => { button.disabled = true; });
  // Paint the shell before hydration; do not allow edits until storage is ready.
  await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  await AppStorage.init();
  if (AppStorage.getStatus().externalWriter) {
    shell.innerHTML = '<section class="settings-card"><h2>程式已在另一個視窗開啟</h2><p>為保護學習資料，請使用原視窗，或關閉原視窗後在此重新載入。</p><button class="btn-primary" id="retry-window">重新載入</button></section>';
    document.getElementById('retry-window').onclick = () => location.reload();
    return;
  }
  document.querySelectorAll('.nav-btn').forEach(button => { button.disabled = false; });
  StorageUI = mountStorageStatus({
    storage: AppStorage,
    cloudState: () => StudyStreak.getSyncState(),
    exportPayload: () => GDrive._prepareBackup(),
    restorePayload: async payload => {
      await GDrive.applyDownload(payload, 'merge');
      await AppStorage.flush();
    },
    onSafe: resumeAppUpdateWhenSafe
  });
  try { StudyStreak.migrateFromHistories(getStudyHistorySources(), { markPending: true }); }
  catch (error) { showToast(error.message, 7000); }
  syncDailyReminderFromStudyDays();
  // Service Worker registration may touch the network on iOS. It must not delay
  // the first render or make app entry look like it is waiting for Google login.
  void AppUpdater.register();

  // Keep the device subscription, time zone and next trigger in sync whenever
  // the PWA is opened. Permission is requested only from the Settings button.
  setTimeout(() => { void DailyReminder.reconcile(); }, 1800);
  try { await navigator.clearAppBadge?.(); } catch {}

  const offlineBanner = document.getElementById('offline-banner');
  const updateNetworkState = () => {
    if (!offlineBanner) return;
    offlineBanner.hidden = navigator.onLine;
    document.documentElement.classList.toggle('is-offline', !navigator.onLine);
  };
  window.addEventListener('online', () => {
    updateNetworkState();
    GDrive.preload();
    void DailyReminder.syncPracticeCompletion();
    GDrive.scheduleStudyStreakSync(150);
  });
  window.addEventListener('offline', updateNetworkState);
  updateNetworkState();

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.view;
      Router.navigate(target, target === 'practice' ? { restoreLast: true } : {});
    });
  });

  // Google authorization and Drive comparison are deliberately deferred until
  // after the first screen is painted. Network latency must never block app entry.
  const runCloudStartup = async () => {
    try {
      const restored = await GDrive.tryRestoreToken();
      if (restored && DB.getGDriveAutoSync()) {
        showToast('☁️ 正在背景檢查雲端備份…', 1800);
        try {
          const syncResult = await GDrive.autoRestoreIfCloudHasMore();
          if (syncResult.status === 'restored') {
            showToast('✓ 已自動同步雲端最新備份', 2800);
            if (Router.currentView === 'settings') Views.settings.refresh(document.getElementById('settings-view'));
            else if (Router.currentView === 'home') Router._doNavigate('home');
          } else if (syncResult.status === 'conflict') {
            console.warn('[GDrive] Auto-sync conflict detected.', syncResult);
            showToast('雲端與本機資料各有差異，為保護資料未自動覆寫', 3800);
          } else if (syncResult.status === 'same') {
            console.info('[GDrive] Local and cloud backup are identical.');
          } else if (syncResult.status === 'safety_blocked') {
            showToast('本機復原點無法使用，為保護資料未自動覆寫', 3600);
          } else if (syncResult.status === 'skipped') {
            console.info('[GDrive] Auto-sync skipped. Local:', GDrive._formatCounts(syncResult.localCounts), 'Cloud:', GDrive._formatCounts(syncResult.cloudCounts));
          }
        } catch (error) {
          console.warn('[GDrive] Background auto-sync skipped:', error.message);
        }
      }
      if (restored) GDrive.scheduleStudyStreakSync(250);
    } catch (error) {
      console.warn('[GDrive] Background login restore skipped:', error.message);
    }
  };

  // ── Global quick-scroll FABs (all pages except active spelling / essay; bottom button is Settings + Reading quiz) ──
  const _backTopBtn = document.getElementById('global-back-top');
  const _goBottomBtn = document.getElementById('global-go-bottom');
  const _scroller   = document.getElementById('view-container');
  if (_scroller) {
    const updateScrollFabs = () => {
      const inQuiz  = !!document.getElementById('letter-wrap');
      const inEssay = !!document.querySelector('.essay-textarea');
      const inReading = !!document.querySelector('.reading-quiz-shell');
      const blocked = inQuiz || inEssay || !!document.querySelector('.kana-setup-page,.report-kana');
      const maxScroll = Math.max(0, _scroller.scrollHeight - _scroller.clientHeight);
      const nearBottom = (maxScroll - _scroller.scrollTop) < 220;
      const jump = _scroller.querySelector('.section-jump');
      if(jump) {
        const label = _scroller.scrollTop > 200 ? '回到頂端 ↑' : '版本與配色 ↓';
        if(jump.textContent!==label) jump.textContent=label;
      }
      if (_backTopBtn) {
        _backTopBtn.style.display = (!blocked && Router.currentView !== 'settings' && Router.currentView !== 'database' && _scroller.scrollTop > 200) ? 'flex' : 'none';
      }
      if (_goBottomBtn) {
        _goBottomBtn.style.display = (!blocked && inReading && maxScroll > 260 && !nearBottom) ? 'flex' : 'none';
      }
    };
    window.updateScrollFabs = updateScrollFabs;
    let _ticking = false;
    _scroller.addEventListener('scroll', () => {
      if (_ticking) return;
      _ticking = true;
      requestAnimationFrame(() => {
        updateScrollFabs();
        _ticking = false;
      });
    }, { passive: true });
    _backTopBtn?.addEventListener('click', () => {
      _scroller.scrollTo({ top: 0, behavior: 'smooth' });
      setTimeout(updateScrollFabs, 320);
    });
    _goBottomBtn?.addEventListener('click', () => {
      _scroller.scrollTo({ top: _scroller.scrollHeight, behavior: 'smooth' });
      setTimeout(updateScrollFabs, 320);
    });
  }

  Router._doNavigate('home');
  GDrive.preload();
  setTimeout(() => { void runCloudStartup(); }, 350);

  // Check during idle time and never install/reload while an exercise is active.
  const checkForStartupUpdate = async () => {
    try {
      const result = await AppUpdater.check({ autoApply: false });
      if (result.hasUpdate) {
        showToast(canActivateAppUpdate() ? `發現新版本 ${result.remoteDisplay}，正在更新…` : `已發現 ${result.remoteDisplay}，會在操作結束後更新。`, 3200);
        await AppUpdater.applyUpdate();
      }
    } catch (error) {
      console.info('[VersionManager] Startup update check skipped:', error.message);
    }
  };
  // Precompute large collections off the UI thread. A new attempt or restore
  // changes the revision and invalidates any outstanding worker result.
  const primeHistory = async () => {
    for (const [manager, job] of [[KanaReadingProgress,'reading-progress'],[KanaProgress,'writing-progress']]) {
      const key = manager.historyKey, version = AppStorage.getCollectionVersion(key);
      if (isPracticeActive(document,Router) || AppStorage.atomicLock || AppStorage.readOnly) break;
      if (AppStorage.getStatus().recordCounts?.[key] < 2000 || version === manager._progressVersion) continue;
      try {
        const rows = await BackgroundJobs.run(job, AppStorage.getRecordCollection(key));
        manager.primeProgress(version, rows);
      } catch { /* The first interactive read can compute the same result locally. */ }
    }
    resumeAppUpdateWhenSafe();
  };
  if ('requestIdleCallback' in window) requestIdleCallback(primeHistory);
  else setTimeout(primeHistory,1800);
  if ('requestIdleCallback' in window) requestIdleCallback(checkForStartupUpdate, { timeout: 4000 });
  else setTimeout(checkForStartupUpdate, 1500);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      TTS.stop();
      Views.practice?._persistPendingSession?.();
      Views.practice?._flushWrongCounts?.();
      void AppStorage.flush().catch(() => {});
    }
  });
});
