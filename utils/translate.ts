import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages';
import { z } from 'zod';
import {
  DEFAULT_LLM_TIMEOUT_MS,
  invokeChatModel,
  invokeStructuredModel,
  type LlmProviderConfig,
} from './llm';

export interface TranslateTextOptions {
  /** 待翻译文本 */
  text: string;
  sourceLang: string;
  targetLang: string;
  /** 域名级提示词（可选，设置后会拼入系统提示词） */
  domainPrompt?: string;
  timeoutMs?: number;
  /** 当前 worker 的短期会话历史，仅用于自动翻译 */
  history?: { original: string; translation: string }[];
}

export interface TranslateTextResult {
  output: string;
  thinking?: string;
}

/** 翻译请求的默认超时时间（比连接测试更长，翻译可能耗时较久） */
export const TRANSLATE_TIMEOUT_MS = 60_000;

function buildSystemPrompt(options: TranslateTextOptions): string {
  const lines = [
    `你是一名专业翻译。请将用户提供的文本从${options.sourceLang} 翻译为：${options.targetLang}。`,
    '只输出译文本身，不要解释、不要补充说明',
    '文本中被反引号包裹的内容（如 `org.springframework.aop.Pointcut`）是代码或标识符，不要翻译，直接原样输出其中的内容即可（反引号可省略）。',
  ];
  if (options.domainPrompt?.trim()) {
    lines.push(`附加要求：${options.domainPrompt.trim()}`);
  }
  return lines.join('\n');
}

/**
 * 调用模型提供商翻译一段文本。
 * 供 popup 粘贴翻译、自动翻译、划词翻译等场景全局复用。
 */
export async function translateText(
    provider: LlmProviderConfig,
    options: TranslateTextOptions
): Promise<TranslateTextResult> {
  const timeoutMs = options.timeoutMs ?? TRANSLATE_TIMEOUT_MS;
  const result = await invokeChatModel(
      provider,
      [
        new SystemMessage(buildSystemPrompt(options)),
        ...(options.history ?? []).flatMap((turn) => [
          new HumanMessage(turn.original),
          new AIMessage(turn.translation),
        ]),
        new HumanMessage(options.text),
      ],
      { timeoutMs }
  );
  return {
    output: result.output.trim(),
    thinking: result.thinking,
  };
}

/* ========================= 批量翻译（自动翻译场景） ========================= */

/**
 * 结构化输出 schema：根节点必须是 object（OpenAI strict json_schema 要求）。
 * 用批内整数序号 index（1 开始）对齐输入输出——不让模型回传业务 groupId 字符串，避免改写/丢失；
 * 调用方用本地数组按 index 映射回业务 id。
 */
const batchTranslationSchema = z.object({
  translations: z
      .array(
          z.object({
            index: z.number().int().min(1).describe('对应输入句子的序号，从 1 开始，不能修改'),
            translation: z.string().describe('该句译文；无需翻译的句子（如纯代码、纯数字）原样返回原文'),
          })
      )
      .describe('与输入句子一一对应的译文列表，必须覆盖输入中的所有序号'),
});

type BatchTranslationOutput = z.infer<typeof batchTranslationSchema>;

/** 批量翻译输入：index 为批内序号（1 开始，与模型输出对齐） */
export interface BatchTranslateInput {
  index: number;
  text: string;
}

/** 相邻句子上下文：帮助模型保持术语与语气前后一致 */
export interface BatchTranslateContext {
  original: string;
  translation?: string;
}

export interface BatchTranslateOptions {
  items: BatchTranslateInput[];
  sourceLang: string;
  targetLang: string;
  /** 域名级提示词（可选） */
  domainPrompt?: string;
  /** 相邻句子的原文/译文（可选） */
  context?: BatchTranslateContext[];
  timeoutMs?: number;
}

export interface BatchTranslateResult {
  /** 批内序号(1..N) -> 译文 */
  translations: Map<number, string>;
  /** 模型没有返回有效译文的序号（调用方决定是否重试/降级） */
  missing: number[];
}

function buildBatchMessages(options: BatchTranslateOptions): BaseMessage[] {
  const systemLines = [
    `你是一名专业翻译。请将用户提供的文本从${options.sourceLang} 翻译为：${options.targetLang}。`,
    '输入是一个 JSON 数组，每个元素是 {"index": 序号, "text": 待翻译句子}。',
    '这些句子来自同一页面、按阅读顺序连续出现，翻译时请参考前后文语境，保持术语与语气前后一致。',
    '只输出 JSON 对象 {"translations":[{"index":1,"translation":"..."}]}，不要输出任何解释或多余内容。',
    'translations 必须覆盖输入中的所有 index，且 index 不能修改、不能遗漏、不能重复。',
    '句子中被反引号包裹的内容（如 `org.springframework.aop.Pointcut`）是代码或标识符，不要翻译，直接原样输出其中的内容即可（反引号可省略）。',
    '无需翻译的句子（如纯代码、纯数字）原样返回原文。',
  ];
  if (options.domainPrompt?.trim()) {
    systemLines.push(`附加要求：${options.domainPrompt.trim()}`);
  }
  const context = (options.context ?? []).filter((item) => item.original?.trim());
  if (context.length) {
    systemLines.push(
        '相邻上下文（仅供理解语境，不要重复翻译）：',
        context
            .map((item) =>
              item.translation?.trim()
                  ? `原文：${item.original}\n译文：${item.translation}`
                  : `原文：${item.original}`
            )
            .join('\n')
    );
  }
  const payload = options.items.map((item) => ({ index: item.index, text: item.text }));
  return [new SystemMessage(systemLines.join('\n')), new HumanMessage(JSON.stringify(payload))];
}

/** 归一化模型输出：丢弃越界/重复序号和空译文 */
function normalizeBatchOutput(output: BatchTranslationOutput, total: number): Map<number, string> {
  const map = new Map<number, string>();
  for (const item of output?.translations ?? []) {
    const index = item?.index;
    const translation = typeof item?.translation === 'string' ? item.translation.trim() : '';
    if (!Number.isInteger(index) || index < 1 || index > total) continue;
    if (map.has(index) || !translation) continue;
    map.set(index, translation);
  }
  return map;
}

/**
 * 批量翻译一批句子（结构化输出：模型返回与输入 index 一一对应的 JSON）。
 * 整批请求失败会直接抛出（由调用方决定重试/跳过）；
 * 请求成功但个别句子缺失/空译文时，对这些句子逐个单句翻译兜底，仍失败记入 missing。
 */
export async function translateBatch(
    provider: LlmProviderConfig,
    options: BatchTranslateOptions
): Promise<BatchTranslateResult> {
  const items = options.items;
  if (items.length === 0) return { translations: new Map(), missing: [] };
  const timeoutMs = options.timeoutMs ?? TRANSLATE_TIMEOUT_MS;

  const { output } = await invokeStructuredModel<BatchTranslationOutput>(
      provider,
      buildBatchMessages(options),
      {
        schema: batchTranslationSchema,
        schemaName: 'translate_batch',
        timeoutMs,
      }
  );
  const translations = normalizeBatchOutput(output, items.length);

  // 单句兜底：模型漏译/空译文的句子逐句翻译（数量通常很少）
  const missing = items.map((item) => item.index).filter((index) => !translations.has(index));
  if (missing.length) {
    console.warn(`[弹框翻译] 批量翻译有 ${missing.length} 句缺失，逐句兜底翻译`);
    const fallback = await Promise.all(
        missing.map(async (index) => {
          const item = items.find((it) => it.index === index);
          if (!item) return [index, ''] as const;
          try {
            const result = await translateText(provider, {
              text: item.text,
              sourceLang: options.sourceLang,
              targetLang: options.targetLang,
              domainPrompt: options.domainPrompt,
              timeoutMs,
            });
            return [index, result.output.trim()] as const;
          } catch (error) {
            console.warn(`[弹框翻译] 单句兜底翻译失败（index=${index}）：`, error);
            return [index, ''] as const;
          }
        })
    );
    for (const [index, translation] of fallback) {
      if (translation) translations.set(index, translation);
    }
  }

  const stillMissing = items.map((item) => item.index).filter((index) => !translations.has(index));
  return { translations, missing: stillMissing };
}

/** 生成域名提示词时额外提供的页面信息，帮助模型判断网站领域 */
export interface DomainPromptContext {
  /** 当前页面标题 */
  title?: string;
  /** 当前页面描述 */
  description?: string;
}

export interface GenerateDomainPromptOptions extends DomainPromptContext {
  domain: string;
  targetLang: string;
  timeoutMs?: number;
}

function cleanModelText(text: string): string {
  return text
      .trim()
      .replace(/^```[a-z]*\s*/i, '')
      .replace(/```$/, '')
      .replace(/^["“「']+|["”」']+$/g, '')
      .trim();
}

/**
 * 让模型根据域名（及页面标题/描述）归纳网站领域，生成该域名的翻译提示词。
 * 例如 spring.io → 「当前网站是 spring.io 是java方向的技术文档，翻译时要避免术语翻译脱离此域名描述的领域范围。」
 */
export async function generateDomainPrompt(
    provider: LlmProviderConfig,
    options: GenerateDomainPromptOptions
): Promise<string> {
  const pageInfo: string[] = [];
  if (options.title?.trim()) pageInfo.push(`页面标题：${options.title.trim()}`);
  if (options.description?.trim()) pageInfo.push(`页面描述：${options.description.trim()}`);
  const systemPrompt = [
    '你是一名翻译领域的网站分析助手。',
    '请根据用户提供的网站域名（可参考页面标题、描述）判断该网站涉及的技术领域。',
    `用一句中文写出该域名的翻译提示词，固定格式：当前网站是 {域名} 是{领域}方向的技术文档，翻译时要避免术语翻译脱离此域名描述的领域范围。`,
    `要求：{领域}用简短的技术领域表述（如 java、前端、数据库、运维等），面向${options.targetLang}译文；只输出这一句话，不要任何解释。`,
  ].join('\n');
  const userPrompt = [`网站域名：${options.domain}`, ...pageInfo].join('\n');
  const result = await invokeChatModel(
      provider,
      [new SystemMessage(systemPrompt), new HumanMessage(userPrompt)],
      { timeoutMs: options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS }
  );
  const prompt = cleanModelText(result.output);
  if (!prompt) throw new Error('模型未返回有效提示词');
  return prompt;
}
