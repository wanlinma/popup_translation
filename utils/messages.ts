/** content script 与 background 之间的消息协议 */

export interface TranslateSelectionRequest {
  type: 'translateSelection';
  /** 原文（已 trim） */
  text: string;
  /** 当前网站域名，用于匹配翻译缓存与域名提示词 */
  domain: string;
  sourceLang: string;
  targetLang: string;
}

export type TranslateSelectionErrorCode = 'EMPTY_TEXT' | 'NO_PROVIDER' | 'NO_PERMISSION' | 'EMPTY_RESULT' | 'ERROR';

export type TranslateSelectionResponse =
    | { ok: true; translation: string; fromCache: boolean }
    | { ok: false; code: TranslateSelectionErrorCode; message: string };

export interface OpenOptionsPageRequest {
  type: 'openOptionsPage';
}

/** 自动翻译场景：content script 请求 background 批量翻译一批句子（一次 ≤10 句） */
export interface TranslateBatchRequest {
  type: 'translateBatch';
  /** 当前网站域名，用于匹配翻译缓存与域名提示词 */
  domain: string;
  sourceLang: string;
  targetLang: string;
  /** 待翻译句子；id 为页面标识文本的 groupId，background 原样回传用于匹配 */
  items: { id: string; text: string }[];
  /** 相邻句子上下文（原文/可能的译文），提升术语与语气一致性 */
  context?: { original: string; translation?: string }[];
}

export type TranslateBatchErrorCode = 'EMPTY_TEXT' | 'NO_PROVIDER' | 'NO_PERMISSION' | 'ERROR';

export type TranslateBatchResponse =
    | {
      ok: true;
      /** 与请求 items 一一对应（缓存命中 + 模型翻译）；翻译失败/缺失的 translation 为空串 */
      items: { id: string; translation: string; fromCache: boolean }[];
      /** 没能翻译出结果的 item id（调用方可重试或跳过） */
      failedIds: string[];
    }
    | { ok: false; code: TranslateBatchErrorCode; message: string };

/** content script 启动时询问当前域名是否已开启自动翻译 */
export interface GetAutoTranslateStateRequest {
  type: 'getAutoTranslateState';
  domain: string;
}

export type GetAutoTranslateStateResponse =
    | { ok: true; enabled: boolean }
    | { ok: false; message: string };

/** popup 开关自动翻译后通知当前标签页的 content script 开始/停止识别 */
export interface AutoTranslateChangedMessage {
  type: 'autoTranslateChanged';
  enabled: boolean;
}
