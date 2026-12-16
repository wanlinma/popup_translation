import { openDB, type DBSchema, type IDBPDatabase, type IDBPObjectStore } from 'idb';
import dayjs from 'dayjs';

const DATE_FORMAT = 'YYYY-MM-DD HH:mm:ss';

const DB_NAME = 'popup-translation';
const DB_VERSION = 2;

/** 单个域名下允许保留的最大缓存条目数 */
export const MAX_CACHE_ENTRIES_PER_DOMAIN = 100_000;
/** 超过上限时每次清理的条数（最早的） */
const PURGE_BATCH_SIZE = 1_000;

export interface ModelProviderRecord {
  id: number;
  name: string;
  apiType: string;
  baseUrl: string;
  modelName: string;
  apiKey?: string;
  thinking: boolean;
  isDefault: boolean;
  /** YYYY-MM-DD HH:mm:ss */
  createdAt: string;
  /** YYYY-MM-DD HH:mm:ss */
  updatedAt: string;
}

export type ModelProviderInput = Pick<
    ModelProviderRecord,
    'name' | 'apiType' | 'baseUrl' | 'modelName' | 'apiKey' | 'thinking'
>;

export interface TranslationCacheRecord {
  domain: string;
  original: string;
  translation: string;
  /** YYYY-MM-DD HH:mm:ss，写入时间（淘汰排序依据） */
  createdAt: string;
}

export type TranslationCacheEntryInput = Pick<
    TranslationCacheRecord,
    'domain' | 'original' | 'translation'
>;

/** 域名级元数据（提示词），主键为 domain */
export interface TranslationDomainRecord {
  domain: string;
  prompt: string;
  /** 是否开启该域名的自动翻译（旧记录可能没有该字段，视为 false） */
  autoTranslate?: boolean;
  /** YYYY-MM-DD HH:mm:ss */
  createdAt: string;
}

export interface TranslationDomainSummary extends TranslationDomainRecord {
  count: number;
}

interface PopupTranslationDB extends DBSchema {
  modelProviders: {
    key: number;
    value: ModelProviderRecord;
  };
  translationCache: {
    key: [string, string];
    value: TranslationCacheRecord;
    indexes: {
      'by-domain-createdAt': [string, string];
    };
  };
  translationDomains: {
    key: string;
    value: TranslationDomainRecord;
  };
}

let dbPromise: Promise<IDBPDatabase<PopupTranslationDB>> | null = null;

function getDB(): Promise<IDBPDatabase<PopupTranslationDB>> {
  if (!dbPromise) {
    dbPromise = openDB<PopupTranslationDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('modelProviders')) {
          db.createObjectStore('modelProviders', { keyPath: 'id', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('translationCache')) {
          // 复合主键 [domain, original]：按 域名+原文 直接 get，天然去重
          const cacheStore = db.createObjectStore('translationCache', {
            keyPath: ['domain', 'original'],
          });
          // 用于按域名统计条数、按写入时间从早到晚淘汰
          cacheStore.createIndex('by-domain-createdAt', ['domain', 'createdAt']);
        }
        if (!db.objectStoreNames.contains('translationDomains')) {
          db.createObjectStore('translationDomains', { keyPath: 'domain' });
        }
      },
    });
  }
  return dbPromise;
}

export async function listModelProviders(): Promise<ModelProviderRecord[]> {
  const db = await getDB();
  const records = await db.getAll('modelProviders');
  return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function addModelProvider(input: ModelProviderInput): Promise<ModelProviderRecord> {
  const db = await getDB();
  const tx = db.transaction('modelProviders', 'readwrite');
  const store = tx.objectStore('modelProviders');
  const count = await store.count();
  const now = dayjs().format(DATE_FORMAT);
  const record: Omit<ModelProviderRecord, 'id'> = {
    ...input,
    isDefault: count === 0,
    createdAt: now,
    updatedAt: now,
  };
  // id 由 autoIncrement 生成，运行时不需要传入
  const id = await store.add(record as ModelProviderRecord);
  await tx.done;
  return { ...record, id: id as number };
}

export async function updateModelProvider(
    id: number,
    input: ModelProviderInput
): Promise<ModelProviderRecord | null> {
  const db = await getDB();
  const tx = db.transaction('modelProviders', 'readwrite');
  const store = tx.objectStore('modelProviders');
  const existing = await store.get(id);
  if (!existing) {
    await tx.done;
    return null;
  }
  const updated: ModelProviderRecord = { ...existing, ...input, updatedAt: dayjs().format(DATE_FORMAT) };
  await store.put(updated);
  await tx.done;
  return updated;
}

export async function deleteModelProvider(id: number): Promise<void> {
  const db = await getDB();
  const tx = db.transaction('modelProviders', 'readwrite');
  const store = tx.objectStore('modelProviders');
  const existing = await store.get(id);
  await store.delete(id);
  // 删除的是默认项时，让剩余的最早一条接替默认
  if (existing?.isDefault) {
    const rest = await store.getAll();
    rest.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const next = rest[0];
    if (next) {
      await store.put({ ...next, isDefault: true, updatedAt: dayjs().format(DATE_FORMAT) });
    }
  }
  await tx.done;
}

export async function setDefaultModelProvider(id: number): Promise<void> {
  const db = await getDB();
  const tx = db.transaction('modelProviders', 'readwrite');
  const store = tx.objectStore('modelProviders');
  const all = await store.getAll();
  for (const record of all) {
    const shouldBeDefault = record.id === id;
    if (record.isDefault !== shouldBeDefault) {
      await store.put({ ...record, isDefault: shouldBeDefault, updatedAt: dayjs().format(DATE_FORMAT) });
    }
  }
  await tx.done;
}

/* ========================= 翻译缓存 ========================= */

/** 某域名在 translationCache 主键 [domain, original] 上的范围 */
function domainKeyRange(domain: string): IDBKeyRange {
  return IDBKeyRange.bound([domain, ''], [domain, '\uffff']);
}

/** 根据 域名 + 原文 查询缓存译文 */
export async function getTranslationCache(
    domain: string,
    original: string
): Promise<TranslationCacheRecord | undefined> {
  const db = await getDB();
  return db.get('translationCache', [domain, original]);
}

/** 单个域名超过上限时，按写入时间从早到晚删除最早的 1000 条 */
async function purgeOldEntriesIfNeeded<
    StoreNames extends ArrayLike<'translationCache' | 'translationDomains'>
>(
    cacheStore: IDBPObjectStore<PopupTranslationDB, StoreNames, 'translationCache', 'readwrite'>,
    domain: string
): Promise<void> {
  const index = cacheStore.index('by-domain-createdAt');
  const range = domainKeyRange(domain);
  let count = await index.count(range);
  while (count > MAX_CACHE_ENTRIES_PER_DOMAIN) {
    const keys: [string, string][] = [];
    let cursor = await index.openKeyCursor(range, 'next');
    while (cursor && keys.length < PURGE_BATCH_SIZE) {
      keys.push(cursor.primaryKey as [string, string]);
      cursor = await cursor.continue();
    }
    if (keys.length === 0) break;
    for (const key of keys) {
      await cacheStore.delete(key);
    }
    count -= keys.length;
  }
}

/**
 * 批量写入缓存条目。
 * 已存在的 [domain, original] 直接跳过（不更新）；新条目统一使用同一写入时间（秒级）。
 * 同一事务内完成按域名的上限检查与淘汰。
 */
export async function putTranslationCacheEntries(entries: TranslationCacheEntryInput[]): Promise<void> {
  if (entries.length === 0) return;
  const db = await getDB();
  const tx = db.transaction(['translationCache', 'translationDomains'], 'readwrite');
  const cacheStore = tx.objectStore('translationCache');
  const domainStore = tx.objectStore('translationDomains');
  const now = dayjs().format(DATE_FORMAT);
  const touchedDomains = new Set<string>();

  for (const entry of entries) {
    touchedDomains.add(entry.domain);
    const existingKey = await cacheStore.getKey([entry.domain, entry.original]);
    if (existingKey !== undefined) continue;
    await cacheStore.add({
      domain: entry.domain,
      original: entry.original,
      translation: entry.translation,
      createdAt: now,
    });
  }

  for (const domain of touchedDomains) {
    const meta = await domainStore.get(domain);
    if (!meta) {
      await domainStore.put({ domain, prompt: '', createdAt: now });
    }
    await purgeOldEntriesIfNeeded(cacheStore, domain);
  }

  await tx.done;
}

/** 按域名列出缓存明细（主键顺序：domain -> original） */
export async function listTranslationCacheEntries(
    domain: string,
    options: { offset?: number; limit?: number } = {}
): Promise<TranslationCacheRecord[]> {
  const { offset = 0, limit = 50 } = options;
  const db = await getDB();
  const store = db.transaction('translationCache', 'readonly').objectStore('translationCache');
  const result: TranslationCacheRecord[] = [];
  let cursor = await store.openCursor(domainKeyRange(domain), 'next');
  if (cursor && offset > 0) cursor = await cursor.advance(offset);
  while (cursor && result.length < limit) {
    result.push(cursor.value);
    cursor = await cursor.continue();
  }
  return result;
}

/** 统计某个域名下的缓存条数 */
export async function countTranslationCacheEntries(domain: string): Promise<number> {
  const db = await getDB();
  return db.countFromIndex('translationCache', 'by-domain-createdAt', domainKeyRange(domain));
}

/** 域名列表（含提示词与缓存条数） */
export async function listTranslationCacheDomains(): Promise<TranslationDomainSummary[]> {
  const db = await getDB();
  const tx = db.transaction(['translationCache', 'translationDomains'], 'readonly');
  const domains = await tx.objectStore('translationDomains').getAll();
  const index = tx.objectStore('translationCache').index('by-domain-createdAt');
  const result: TranslationDomainSummary[] = [];
  for (const domain of domains) {
    const count = await index.count(domainKeyRange(domain.domain));
    result.push({ ...domain, count });
  }
  await tx.done;
  return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** 读取某域名的记录（提示词、自动翻译开关等） */
export async function getTranslationDomain(
    domain: string
): Promise<TranslationDomainRecord | undefined> {
  const db = await getDB();
  return db.get('translationDomains', domain);
}

/** 新增或更新某域名的提示词与自动翻译开关（不存在则新建一条域名记录） */
export async function upsertTranslationDomain(
    domain: string,
    changes: { prompt?: string; autoTranslate?: boolean }
): Promise<TranslationDomainRecord> {
  const db = await getDB();
  const tx = db.transaction('translationDomains', 'readwrite');
  const store = tx.objectStore('translationDomains');
  const existing = await store.get(domain);
  const record: TranslationDomainRecord = existing
      ? { ...existing, ...changes }
      : {
        domain,
        prompt: changes.prompt ?? '',
        autoTranslate: changes.autoTranslate ?? false,
        createdAt: dayjs().format(DATE_FORMAT),
      };
  await store.put(record);
  await tx.done;
  return record;
}

/** 保存某域名的翻译提示词（不存在则新建一条域名记录） */
export async function updateTranslationDomainPrompt(domain: string, prompt: string): Promise<void> {
  await upsertTranslationDomain(domain, { prompt });
}

/** 删除若干域名的全部缓存条目及域名记录 */
export async function deleteTranslationCacheDomains(domains: string[]): Promise<void> {
  if (domains.length === 0) return;
  const db = await getDB();
  const tx = db.transaction(['translationCache', 'translationDomains'], 'readwrite');
  const cacheStore = tx.objectStore('translationCache');
  const domainStore = tx.objectStore('translationDomains');
  for (const domain of domains) {
    await cacheStore.delete(domainKeyRange(domain));
    await domainStore.delete(domain);
  }
  await tx.done;
}
