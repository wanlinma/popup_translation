import { ChatOllama } from '@langchain/ollama';
import { ChatOpenAI } from '@langchain/openai';
import { HumanMessage, type BaseMessage } from '@langchain/core/messages';
import type { InteropZodType } from '@langchain/core/utils/types';

/** 调用模型所需的提供商配置（与 IndexedDB 中 modelProviders 记录兼容） */
export interface LlmProviderConfig {
  apiType: string;
  baseUrl: string;
  modelName: string;
  apiKey?: string;
  thinking?: boolean;
}

export interface LlmCallOptions {
  /** 超时时间（毫秒），默认 DEFAULT_LLM_TIMEOUT_MS */
  timeoutMs?: number;
}

export interface ModelResponseLike {
  content: unknown;
  additional_kwargs?: Record<string, unknown>;
}

export interface LlmCallResult {
  /** 模型返回的正文内容 */
  output: string;
  /** 模型返回的思考过程（reasoning_content / thinking），没有则为 undefined */
  thinking?: string;
  /** 原始响应，便于调用方调试打日志 */
  response: ModelResponseLike;
}

export const DEFAULT_LLM_TIMEOUT_MS = 30_000;

/** 调用超时错误（区别于网络错误、接口状态错误） */
export class LlmTimeoutError extends Error {}

function createTimeout(timeoutMs: number): { promise: Promise<never>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LlmTimeoutError()), timeoutMs);
  });
  return {
    promise,
    cancel: () => clearTimeout(timer),
  };
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof LlmTimeoutError ||
      (error instanceof Error && error.name === 'TimeoutError');
}

/** 根据模型提供商配置创建 LangChain 聊天模型 */
export function createChatModel(config: LlmProviderConfig, options: LlmCallOptions = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  if (config.apiType === 'Ollama') {
    return new ChatOllama({
      baseUrl: config.baseUrl,
      model: config.modelName,
      temperature: 0,
      think: config.thinking ?? false,
    });
  }
  // OpenAI 兼容接口当前未控制 think 参数
  return new ChatOpenAI({
    model: config.modelName,
    apiKey: config.apiKey || 'not-required',
    temperature: 0,
    configuration: {
      baseURL: config.baseUrl,
      dangerouslyAllowBrowser: true,
      maxRetries: 0,
      timeout: timeoutMs,
    },
  });
}

/** 从模型响应 content 中提取正文文本 */
export function extractOutput(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
        .map((block) => {
          if (typeof block === 'string') return block;
          if (block && typeof block === 'object') {
            const b = block as Record<string, unknown>;
            if (b.type === 'text' && typeof b.text === 'string') return b.text;
          }
          return '';
        })
        .filter(Boolean)
        .join('\n');
  }
  return '';
}

/** 从模型响应中提取思考过程（reasoning_content / reasoning / thinking） */
export function extractThinking(response: ModelResponseLike): string | undefined {
  const kwargs = response.additional_kwargs ?? {};
  for (const candidate of [kwargs.reasoning_content, kwargs.reasoning, kwargs.thinking]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  if (Array.isArray(response.content)) {
    const parts = response.content
        .map((block) => {
          if (!block || typeof block !== 'object') return '';
          const b = block as Record<string, unknown>;
          if (!['reasoning', 'reasoning_content', 'thinking'].includes(String(b.type))) return '';
          const value = b.thinking ?? b.text ?? b.reasoning;
          return typeof value === 'string' ? value : '';
        })
        .filter(Boolean);
    const joined = parts.join('\n').trim();
    if (joined) return joined;
  }
  return undefined;
}

/** 将调用模型的异常转换成可展示的错误文案 */
export function describeError(error: unknown, timeoutMs: number = DEFAULT_LLM_TIMEOUT_MS): string {
  if (isTimeoutError(error)) {
    return `连接超时（${timeoutMs / 1000}s）`;
  }
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number') {
    if (status === 401) return '401 未授权';
    if (status === 403) return '403 无权限';
    if (status === 404) return '404 模型或服务不存在';
    if (status === 429) return '429 请求过于频繁';
    if (status >= 500) return `${status} 服务端错误`;
    return `${status} 请求失败`;
  }
  if (error instanceof Error) {
    if (/failed to fetch|fetch failed|networkerror|load failed/i.test(error.message)) {
      return '网络错误，无法连接到服务';
    }
    return error.message;
  }
  return '未知错误';
}

/** 归一化调用输入：字符串按 HumanMessage 处理 */
function normalizeMessages(input: string | BaseMessage | BaseMessage[]): BaseMessage[] {
  if (typeof input === 'string') return [new HumanMessage(input)];
  return Array.isArray(input) ? input : [input];
}

/**
 * 调用聊天模型并统一提取正文与思考过程。
 * 传入配置时内部会创建模型；也可直接传入已创建的模型实例避免重复创建。
 */
export async function invokeChatModel(
    target: LlmProviderConfig | ReturnType<typeof createChatModel>,
    input: string | BaseMessage | BaseMessage[],
    options: LlmCallOptions = {}
): Promise<LlmCallResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  const model = typeof (target as { invoke?: unknown }).invoke === 'function'
      ? target as ReturnType<typeof createChatModel>
      : createChatModel(target as LlmProviderConfig, { timeoutMs });
  const messages = normalizeMessages(input);
  const timeout = createTimeout(timeoutMs);
  let response: ModelResponseLike;
  try {
    response = await Promise.race([
      model.invoke(messages),
      timeout.promise,
    ]) as unknown as ModelResponseLike;
  } finally {
    timeout.cancel();
  }
  return {
    output: extractOutput(response.content),
    thinking: extractThinking(response),
    response,
  };
}

/* ========================= 结构化输出 ========================= */

/**
 * 结构化输出的调用方法：
 * - jsonSchema：JSON Schema 约束（Ollama 走原生 format 参数；OpenAI 走 response_format json_schema + strict）
 * - jsonMode：JSON 模式（response_format json_object / format:'json'）
 * - functionCalling：工具调用方式（部分端点支持较好）
 * - prompt：兜底方案，普通调用 + 提示词约束 + 容错 JSON 解析
 */
export type StructuredMethod = 'jsonSchema' | 'jsonMode' | 'functionCalling' | 'prompt';

/** 默认降级链：先约束最强的，失败依次降级 */
const DEFAULT_STRUCTURED_CHAIN: StructuredMethod[] = ['jsonSchema', 'jsonMode', 'prompt'];

/** 记住每个 provider 上次成功的结构化输出方法，后续批次直接命中，避免每次都在不支持的路径上试错 */
const structuredMethodCache = new Map<string, StructuredMethod>();

function structuredCacheKey(provider: LlmProviderConfig): string {
  return `${provider.apiType}|${provider.baseUrl}|${provider.modelName}`;
}

export interface StructuredCallOptions<T> extends LlmCallOptions {
  /** 输出 schema（zod；根节点必须是 object，兼容 OpenAI strict json_schema 的限制） */
  schema: InteropZodType<T>;
  /** schema 名称（functionCalling / jsonSchema 模式下的 name 字段） */
  schemaName?: string;
  /** 强制指定方法（不传则按 jsonSchema → jsonMode → prompt 自动降级） */
  method?: StructuredMethod;
}

export interface StructuredCallResult<T> {
  output: T;
  /** 实际成功的方法 */
  method: StructuredMethod;
}

/** 剥离 ```json 围栏、截取首尾大括号、去尾逗号，尽量把模型文本解析成 JSON */
export function parseLooseJson(text: string): unknown {
  let s = String(text ?? '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const fenced = fence?.[1];
  if (fenced) s = fenced.trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) s = s.slice(start, end + 1);
  s = s.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(s);
}

interface StructuredRunnable {
  invoke(input: BaseMessage[]): Promise<unknown>;
}

interface StructuredMethodConfig {
  method?: 'jsonSchema' | 'jsonMode' | 'functionCalling';
  name?: string;
  strict?: boolean;
}

/**
 * 按方法把聊天模型包装成 withStructuredOutput 的 runnable。
 * ChatOllama：jsonSchema 走 Ollama 原生 format(JSON Schema) 约束解码，jsonMode 走 format:'json'；
 * ChatOpenAI（含各种 OpenAI 兼容端点）：jsonSchema/functionCalling 支持 strict，jsonMode 不支持 strict。
 */
function buildStructuredRunnable<T>(
    provider: LlmProviderConfig,
    schema: InteropZodType<T>,
    method: Exclude<StructuredMethod, 'prompt'>,
    name: string,
    timeoutMs: number
): StructuredRunnable {
  const model = createChatModel(provider, { timeoutMs });
  const structuredModel = model as unknown as {
    withStructuredOutput(schema: unknown, config?: StructuredMethodConfig): StructuredRunnable;
  };
  if (provider.apiType === 'Ollama') {
    return structuredModel.withStructuredOutput(schema, { method, name });
  }
  const config: StructuredMethodConfig = method === 'jsonMode'
      ? { method }
      : { method, name, strict: true };
  return structuredModel.withStructuredOutput(schema, config);
}

/**
 * 调用模型并强制结构化输出（配合 zod schema）。
 * 按 jsonSchema → jsonMode → prompt 逐级降级，并记住每个 provider 上次成功的方法。
 * 注意：Ollama 的 thinking 模型必须关闭思考（createChatModel 里 think:false），
 * 否则 JSON 会进 thinking 字段、content 为空导致解析失败。
 */
export async function invokeStructuredModel<T>(
    provider: LlmProviderConfig,
    input: string | BaseMessage | BaseMessage[],
    options: StructuredCallOptions<T>
): Promise<StructuredCallResult<T>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  const messages = normalizeMessages(input);
  const cacheKey = structuredCacheKey(provider);
  const cached = structuredMethodCache.get(cacheKey);
  const chain: StructuredMethod[] = options.method
      ? [options.method]
      : cached
          ? [cached, ...DEFAULT_STRUCTURED_CHAIN.filter((m) => m !== cached)]
          : [...DEFAULT_STRUCTURED_CHAIN];

  let lastError: unknown;
  for (const method of chain) {
    const timeout = createTimeout(timeoutMs);
    try {
      let output: unknown;
      if (method === 'prompt') {
        // 兜底：普通调用 + 提示词约束 + 容错 JSON 解析
        const response = await Promise.race([
          createChatModel(provider, { timeoutMs }).invoke(messages),
          timeout.promise,
        ]) as unknown as ModelResponseLike;
        output = parseLooseJson(extractOutput(response.content));
      } else {
        const runnable = buildStructuredRunnable(
            provider, options.schema, method, options.schemaName ?? 'structured_output', timeoutMs);
        output = await Promise.race([runnable.invoke(messages), timeout.promise]);
      }
      structuredMethodCache.set(cacheKey, method);
      return { output: output as T, method };
    } catch (error) {
      lastError = error;
      console.warn(`[弹框翻译] 结构化输出方法 ${method} 失败，尝试降级：`, error);
    } finally {
      timeout.cancel();
    }
  }
  throw lastError instanceof Error ? lastError : new Error('结构化输出调用失败');
}
