import {
  getTranslationCache,
  getTranslationDomain,
  listModelProviders,
  putTranslationCacheEntries,
  type ModelProviderRecord,
} from '@/utils/db';
import { describeError } from '@/utils/llm';
import { hasHostPermission, HOST_PERMISSION_HINT } from '@/utils/permissions';
import { TRANSLATE_TIMEOUT_MS, translateBatch, translateText } from '@/utils/translate';
import type {
  GetAutoTranslateStateRequest,
  GetAutoTranslateStateResponse,
  TranslateBatchRequest,
  TranslateBatchResponse,
  TranslateSelectionRequest,
  TranslateSelectionResponse,
} from '@/utils/messages';

/** 取默认模型提供商（没有默认则取第一条） */
async function pickDefaultProvider(): Promise<ModelProviderRecord | undefined> {
  const providers = await listModelProviders();
  return providers.find((p) => p.isDefault) ?? providers[0];
}

/**
 * 调用模型前检查是否已获授权访问该服务地址。
 * host_permissions 已改为 optional_host_permissions（在设置页保存提供商时按域名申请），
 * 未授权时直接给出明确提示，而不是让 fetch 以「网络错误」失败。
 */
async function ensureProviderAccess(provider: ModelProviderRecord): Promise<string | null> {
  return await hasHostPermission(provider.baseUrl) ? null : HOST_PERMISSION_HINT;
}

/**
 * 划词翻译：content script 无法访问扩展 origin 的 IndexedDB，统一由 background 处理。
 * 先按 域名+原文 命中缓存直接返回；未命中则取默认模型提供商 + 域名提示词调用模型，
 * 成功后写入缓存。
 */
async function handleTranslateSelection(
    request: TranslateSelectionRequest
): Promise<TranslateSelectionResponse> {
  const text = request.text?.trim() ?? '';
  if (!text) {
    return { ok: false, code: 'EMPTY_TEXT', message: '没有可翻译的文本' };
  }
  const domain = request.domain?.trim() ?? '';
  try {
    if (domain) {
      const cached = await getTranslationCache(domain, text);
      if (cached?.translation) {
        return { ok: true, translation: cached.translation, fromCache: true };
      }
    }
    const provider = await pickDefaultProvider();
    if (!provider) {
      return { ok: false, code: 'NO_PROVIDER', message: '请先在扩展设置中选择模型提供商' };
    }
    const accessError = await ensureProviderAccess(provider);
    if (accessError) {
      return { ok: false, code: 'NO_PERMISSION', message: accessError };
    }
    const domainRecord = domain ? await getTranslationDomain(domain) : undefined;
    const result = await translateText(provider, {
      text,
      sourceLang: request.sourceLang,
      targetLang: request.targetLang,
      domainPrompt: domainRecord?.prompt || undefined,
    });
    const translation = result.output.trim();
    if (!translation) {
      return { ok: false, code: 'EMPTY_RESULT', message: '模型未返回有效译文' };
    }
    if (domain) {
      try {
        await putTranslationCacheEntries([{ domain, original: text, translation }]);
      } catch (err) {
        console.warn('[弹框翻译] 写入翻译缓存失败：', err);
      }
    }
    return { ok: true, translation, fromCache: false };
  } catch (error) {
    console.error('[弹框翻译] 划词翻译失败：', error);
    return { ok: false, code: 'ERROR', message: describeError(error, TRANSLATE_TIMEOUT_MS) };
  }
}

/**
 * 自动翻译场景的批量翻译：一批 ≤10 句。
 * 先逐条按 域名+原文 查缓存；未命中的句子用批内序号 1..N 一起送模型（结构化输出，带上下文），
 * 结果按序号映射回 item id 并写入缓存（与划词翻译共用同一缓存）。
 */
async function handleTranslateBatch(
    request: TranslateBatchRequest
): Promise<TranslateBatchResponse> {
  const items = (Array.isArray(request.items) ? request.items : [])
      .map((item) => ({ id: String(item?.id ?? ''), text: String(item?.text ?? '').trim() }))
      .filter((item) => item.id && item.text);
  if (items.length === 0) {
    return { ok: false, code: 'EMPTY_TEXT', message: '没有可翻译的文本' };
  }
  const domain = request.domain?.trim() ?? '';
  try {
    // 1) 缓存命中的直接返回，未命中的送模型
    const results = new Map<string, { translation: string; fromCache: boolean }>();
    const misses: { id: string; text: string }[] = [];
    if (domain) {
      const cachedList = await Promise.all(
          items.map((item) => getTranslationCache(domain, item.text).catch(() => undefined))
      );
      items.forEach((item, i) => {
        const cached = cachedList[i];
        if (cached?.translation) {
          results.set(item.id, { translation: cached.translation, fromCache: true });
        } else {
          misses.push(item);
        }
      });
    } else {
      misses.push(...items);
    }

    const failedIds: string[] = [];
    if (misses.length > 0) {
      const provider = await pickDefaultProvider();
      if (!provider) {
        return { ok: false, code: 'NO_PROVIDER', message: '请先在扩展设置中选择模型提供商' };
      }
      const accessError = await ensureProviderAccess(provider);
      if (accessError) {
        return { ok: false, code: 'NO_PERMISSION', message: accessError };
      }
      const domainRecord = domain ? await getTranslationDomain(domain) : undefined;
      const batchResult = await translateBatch(provider, {
        items: misses.map((item, i) => ({ index: i + 1, text: item.text })),
        sourceLang: request.sourceLang,
        targetLang: request.targetLang,
        domainPrompt: domainRecord?.prompt || undefined,
        context: request.context,
      });
      const newEntries: { domain: string; original: string; translation: string }[] = [];
      for (const [index, translation] of batchResult.translations) {
        const item = misses[index - 1];
        if (!item) continue;
        results.set(item.id, { translation, fromCache: false });
        if (domain) newEntries.push({ domain, original: item.text, translation });
      }
      for (const index of batchResult.missing) {
        const item = misses[index - 1];
        if (item) failedIds.push(item.id);
      }
      if (newEntries.length > 0) {
        try {
          await putTranslationCacheEntries(newEntries);
        } catch (err) {
          console.warn('[弹框翻译] 写入翻译缓存失败：', err);
        }
      }
    }

    return {
      ok: true,
      items: items.map((item) => ({
        id: item.id,
        translation: results.get(item.id)?.translation ?? '',
        fromCache: results.get(item.id)?.fromCache ?? false,
      })),
      failedIds,
    };
  } catch (error) {
    console.error('[弹框翻译] 批量翻译失败：', error);
    return { ok: false, code: 'ERROR', message: describeError(error, TRANSLATE_TIMEOUT_MS) };
  }
}

/** 查询某域名是否已开启自动翻译（IndexedDB 在扩展 origin，只能由 background 读取） */
async function handleGetAutoTranslateState(
    request: GetAutoTranslateStateRequest
): Promise<GetAutoTranslateStateResponse> {
  const domain = request.domain?.trim() ?? '';
  if (!domain) return { ok: true, enabled: false };
  try {
    const record = await getTranslationDomain(domain);
    return { ok: true, enabled: record?.autoTranslate === true };
  } catch (error) {
    console.error('[弹框翻译] 读取域名自动翻译状态失败：', error);
    return { ok: false, message: describeError(error) };
  }
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return;
    const type = (message as { type?: string }).type;
    if (type === 'translateSelection') {
      handleTranslateSelection(message as TranslateSelectionRequest)
          .then(sendResponse)
          .catch((error) => sendResponse({ ok: false, code: 'ERROR', message: describeError(error) }));
      return true;
    }
    if (type === 'translateBatch') {
      handleTranslateBatch(message as TranslateBatchRequest)
          .then(sendResponse)
          .catch((error) => sendResponse({ ok: false, code: 'ERROR', message: describeError(error) }));
      return true;
    }
    if (type === 'getAutoTranslateState') {
      handleGetAutoTranslateState(message as GetAutoTranslateStateRequest)
          .then(sendResponse)
          .catch((error) => sendResponse({ ok: false, message: describeError(error) }));
      return true;
    }
    if (type === 'openOptionsPage') {
      browser.runtime.openOptionsPage()
          .then(() => sendResponse({ ok: true }))
          .catch((error) => sendResponse({ ok: false, message: describeError(error) }));
      return true;
    }
  });
});
