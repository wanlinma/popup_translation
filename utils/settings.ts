import { browser } from 'wxt/browser';

/** storage.local 中保存的原文/译文语言方向（popup 粘贴翻译与 content 划词翻译共用） */
export const PASTE_LANG_STORAGE_KEY = 'pasteLangPair';
/** storage.local 中保存的划词翻译开关 */
export const SELECTION_TRANSLATE_STORAGE_KEY = 'selectionTranslate';
/** storage.local 中保存的翻译卡片「显示原文」开关（关闭则折叠隐藏原文面板） */
export const SHOW_SOURCE_STORAGE_KEY = 'showSource';

export interface LangPair {
  sourceLang: string;
  targetLang: string;
}

export const DEFAULT_LANG_PAIR: LangPair = {
  sourceLang: 'English',
  targetLang: '中文',
};

/** 读取上次保存的语言方向，读取失败或未保存时返回默认值 */
export async function getLangPair(): Promise<LangPair> {
  try {
    const stored = await browser.storage.local.get(PASTE_LANG_STORAGE_KEY);
    const pair = stored?.[PASTE_LANG_STORAGE_KEY] as Partial<LangPair> | undefined;
    return {
      sourceLang: pair?.sourceLang || DEFAULT_LANG_PAIR.sourceLang,
      targetLang: pair?.targetLang || DEFAULT_LANG_PAIR.targetLang,
    };
  } catch (err) {
    console.error('[弹框翻译] 读取语言方向设置失败：', err);
    return { ...DEFAULT_LANG_PAIR };
  }
}

export async function setLangPair(pair: LangPair): Promise<void> {
  await browser.storage.local.set({ [PASTE_LANG_STORAGE_KEY]: pair });
}

export async function getSelectionTranslateEnabled(): Promise<boolean> {
  try {
    const stored = await browser.storage.local.get(SELECTION_TRANSLATE_STORAGE_KEY);
    return stored?.[SELECTION_TRANSLATE_STORAGE_KEY] === true;
  } catch (err) {
    console.error('[弹框翻译] 读取划词翻译开关失败：', err);
    return false;
  }
}

export async function setSelectionTranslateEnabled(enabled: boolean): Promise<void> {
  await browser.storage.local.set({ [SELECTION_TRANSLATE_STORAGE_KEY]: enabled });
}

/** 读取翻译卡片「显示原文」开关（默认开启） */
export async function getShowSource(): Promise<boolean> {
  try {
    const stored = await browser.storage.local.get(SHOW_SOURCE_STORAGE_KEY);
    return stored?.[SHOW_SOURCE_STORAGE_KEY] !== false;
  } catch (err) {
    console.error('[弹框翻译] 读取显示原文开关失败：', err);
    return true;
  }
}

export async function setShowSource(enabled: boolean): Promise<void> {
  await browser.storage.local.set({ [SHOW_SOURCE_STORAGE_KEY]: enabled });
}
