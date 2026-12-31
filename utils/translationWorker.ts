/** 每个页面运行 6 个独立 worker，每 10 次模型调用开启新会话。 */
export const TRANSLATION_WORKER_COUNT = 6;
export const MAX_HISTORY_CALLS = 10;

export interface TranslationWorker {
  busy: boolean;
  calls: number;
  history: { original: string; translation: string }[];
}

export function createTranslationWorkers(): TranslationWorker[] {
  return Array.from({ length: TRANSLATION_WORKER_COUNT }, () => ({
    busy: false,
    calls: 0,
    history: [],
  }));
}

/** 在下一次请求前重置，确保前 10 次共享历史，第 11 次从空历史开始。 */
export function prepareTranslationWorker(worker: TranslationWorker): void {
  if (worker.calls >= MAX_HISTORY_CALLS) {
    worker.calls = 0;
    worker.history = [];
  }
}

/** 失败调用也计数，但只将有效的请求/回复对加入会话。缓存命中不调用此函数。 */
export function recordTranslationCall(
  worker: TranslationWorker,
  original: string,
  translation?: string,
): void {
  worker.calls++;
  if (translation?.trim()) {
    worker.history.push({ original, translation: translation.trim() });
  }
}
