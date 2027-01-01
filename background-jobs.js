import { BackupSchema } from './backup-schema.js?v=V1_10_0';

import {buildKanaReadingProgress} from './kana-reading.js?v=V1_10_0';
import {buildKanaProgress} from './japanese-learning.js?v=V1_10_0';

// Heavy pure work is isolated from the input/drawing thread. No credentials are sent to the worker.
export function executeBackgroundJob(type, payload) {
  if (type === 'reading-progress') return buildKanaReadingProgress(payload);
  if (type === 'writing-progress') return buildKanaProgress(payload);
  if (type === 'prepare-backup') {
    const data = BackupSchema.attach(payload.collections, payload.metadata);
    const serialized = JSON.stringify(data);
    if (new TextEncoder().encode(serialized).byteLength > BackupSchema.maxBytes) throw new Error('BACKUP_TOO_LARGE');
    return { data, serialized };
  }
  if (type === 'parse-backup') {
    if (new TextEncoder().encode(payload.raw).byteLength > BackupSchema.maxBytes) throw new Error('BACKUP_TOO_LARGE');
    let data;
    try { data = JSON.parse(payload.raw.replace(/^\uFEFF/, '')); }
    catch { throw new Error('BACKUP_INVALID_JSON'); }
    const validation = BackupSchema.validate(data);
    if (!validation.valid) throw new Error('BACKUP_INVALID_' + validation.reason);
    return data;
  }
  if (type === 'validate-backup') return BackupSchema.validate(payload);
  if (type === 'compare-backups') return BackupSchema.compare(payload.local, payload.cloud);
  throw new Error('UNKNOWN_BACKGROUND_JOB');
}

export class BackgroundJobRunner {
  constructor({ workerFactory, timeoutMs = 45000 } = {}) {
    this._customFactory = !!workerFactory;
    this.workerFactory = workerFactory || (() => new Worker(new URL('./data-worker.js?v=V1_10_0', import.meta.url), { type: 'module' }));
    this.timeoutMs = timeoutMs;
    this.active = new Set();
    this.idleWorker = null;
  }
  get busy() { return this.active.size > 0; }
  async run(type, payload, { signal, onStage } = {}) {
    if (signal?.aborted) throw new Error('OPERATION_CANCELLED');
    onStage?.(type === 'prepare-backup' ? '整理並驗證備份…' : '驗證備份資料…');
    // Let operation status paint before cloning input data to the worker.
    await new Promise(resolve => setTimeout(resolve, 0));
    if (signal?.aborted) throw new Error('OPERATION_CANCELLED');
    const fallback = () => {
      if (JSON.stringify(payload).length > 256 * 1024) throw new Error('此環境無法啟動背景處理；大型資料操作已停止，請更新瀏覽器後重試。本機資料未變更。');
      return executeBackgroundJob(type, payload);
    };
    if (typeof Worker === 'undefined' && !this._customFactory) return fallback();
    let worker;
    try { worker = this.idleWorker || this.workerFactory(); this.idleWorker = null; }
    catch { return fallback(); }
    this.active.add(worker);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer); signal?.removeEventListener('abort', cancel);
        if (!error && !this.idleWorker) { this.idleWorker = worker; worker.onmessage = null; worker.onerror = null; }
        else worker.terminate();
        this.active.delete(worker);
        error ? reject(error) : resolve(result);
      };
      const cancel = () => finish(new Error('OPERATION_CANCELLED'));
      const timer = setTimeout(() => finish(new Error('BACKGROUND_JOB_TIMEOUT')), this.timeoutMs);
      signal?.addEventListener('abort', cancel, { once: true });
      worker.onmessage = event => event.data?.ok
        ? finish(null, event.data.result) : finish(new Error(event.data?.error || 'BACKGROUND_JOB_FAILED'));
      worker.onerror = () => finish(new Error('BACKGROUND_JOB_FAILED'));
      try { worker.postMessage({ type, payload }); } catch (error) { finish(error); }
    });
  }
}

export const BackgroundJobs = new BackgroundJobRunner();
