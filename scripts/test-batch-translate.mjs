#!/usr/bin/env node
/**
 * 批量翻译「结构化输出」验证脚本（验证模型能否一次返回 10 条序号对齐的译文）
 *
 * 用法（在项目根目录执行）：
 *   node scripts/test-batch-translate.mjs                 # 默认用第 0 个 provider（本地 Ollama）
 *   node scripts/test-batch-translate.mjs --provider 1    # 用第 1 个 provider（OpenAI 兼容 a6api）
 *
 * 常用参数：
 *   --provider <n>     使用 PROVIDERS 数组里的第 n 个（默认 0）
 *   --method <name>    指定结构化输出方法：jsonSchema | jsonMode | functionCalling | prompt
 *                      （不传则自动降级：jsonSchema -> jsonMode -> prompt）
 *   --timeout <ms>     单次请求超时，默认 180000
 *   --url / --model / --key / --api   临时覆盖 provider 配置（--api 取 Ollama | openai）
 *   --raw              额外打印模型返回的原始 JSON
 *
 * 说明：provider 配置需与扩展设置里的模型提供商一致，可在下方 PROVIDERS 中直接改。
 */
import { ChatOllama } from '@langchain/ollama';
import { ChatOpenAI } from '@langchain/openai';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { z } from 'zod';

// ---------------------------------------------------------------------------
// 1. Provider 配置（与 utils/mockData.ts 里的 mock 提供商保持一致，可自行修改）
// ---------------------------------------------------------------------------
const PROVIDERS = [
  {
    name: '本地 Ollama',
    apiType: 'Ollama',
    baseUrl: 'http://localhost:11434',
    modelName: 'qwen3.5:4b',
  },
];

// ---------------------------------------------------------------------------
// 2. 结构化输出 schema：根必须是 object；用整数 index 对齐（不用 groupId 字符串）
// ---------------------------------------------------------------------------
const BatchTranslationSchema = z.object({
  translations: z
    .array(
      z.object({
        index: z.number().int().min(1).describe('对应输入句子的序号，从 1 开始，不能修改'),
        translation: z.string().describe('该句译文；无需翻译的句子（如纯代码、纯数字）原样返回原文'),
      })
    )
    .describe('与输入句子一一对应的译文列表，必须覆盖输入中的所有序号'),
});

// ---------------------------------------------------------------------------
// 3. 测试数据：模拟页面里连续识别的 10 句（spring.io 文档风格），
//    另附上一批的 2 句已翻译内容作为上下文（验证上下文提示字是否生效）
// ---------------------------------------------------------------------------
const SOURCE_LANG = 'English';
const TARGET_LANG = '中文';
const DOMAIN_PROMPT =
  '当前网站是 spring.io 是java方向的技术文档，翻译时要避免术语翻译脱离此域名描述的领域范围。';

const SENTENCES = [
  'Spring Boot makes it easy to create stand-alone, production-grade Spring-based applications that you can run with minimal configuration.',
  'Most Spring Boot applications need very little Spring configuration because the framework applies sensible defaults automatically.',
  // 带反引号的代码标识符：验证「反引号包裹内容原样输出、不翻译」
  'The `@SpringBootApplication` annotation enables component scanning and auto-configuration for your application.',
  'A Spring Boot starter is a set of convenient dependency descriptors that you can include in your application.',
  'Dependency injection is a core feature of the Spring Framework that promotes loose coupling between components.',
  'The application context is responsible for instantiating, configuring, and assembling the beans in your application.',
  'Auto-configuration attempts to guess which beans you are likely to need based on the dependencies on the classpath.',
  'You can exclude specific auto-configuration classes if they do not fit your requirements.',
  'Spring Boot provides an embedded server, so there is no need to deploy WAR files.',
  'The actuator module adds production-ready features such as health checks and metrics with a single dependency.',
];

const PREVIOUS_BATCH = [
  {
    original: 'This section describes how to get started with Spring Boot.',
    translation: '本节介绍如何开始使用 Spring Boot。',
  },
  {
    original: 'We recommend using Maven or Gradle as your build tool.',
    translation: '我们推荐使用 Maven 或 Gradle 作为构建工具。',
  },
];

// ---------------------------------------------------------------------------
// 4. Prompt 构造（与后续正式实现保持一致）
// ---------------------------------------------------------------------------
function buildMessages() {
  const systemLines = [
    `你是一名专业翻译。请将用户提供的文本从${SOURCE_LANG} 翻译为：${TARGET_LANG}。`,
    '输入是一个 JSON 数组，每个元素是 {"index": 序号, "text": 待翻译句子}。',
    '这些句子来自同一页面、按阅读顺序连续出现，翻译时请参考前后文语境，保持术语与语气前后一致。',
    '只输出 JSON 对象 {"translations":[{"index":1,"translation":"..."}]}，不要输出任何解释或多余内容。',
    'translations 必须覆盖输入中的所有 index，且 index 不能修改、不能遗漏、不能重复。',
    '句子中被反引号包裹的内容（如 `org.springframework.aop.Pointcut`）是代码或标识符，不要翻译，直接原样输出其中的内容即可（反引号可省略）。',
    '无需翻译的句子（如纯代码、纯数字）原样返回原文。',
  ];
  if (DOMAIN_PROMPT) systemLines.push(`附加要求：${DOMAIN_PROMPT}`);
  if (PREVIOUS_BATCH.length) {
    systemLines.push(
      '上一批已翻译内容（仅供上下文参考，不要重复翻译）：',
      PREVIOUS_BATCH.map((p) => `原文：${p.original}\n译文：${p.translation}`).join('\n')
    );
  }

  const items = SENTENCES.map((text, i) => ({ index: i + 1, text }));
  return [
    new SystemMessage(systemLines.join('\n')),
    new HumanMessage(JSON.stringify(items)),
  ];
}

// ---------------------------------------------------------------------------
// 5. 模型创建（与 utils/llm.ts 的 createChatModel 保持一致）
// ---------------------------------------------------------------------------
function createModel(provider, timeoutMs) {
  if (provider.apiType === 'Ollama') {
    return new ChatOllama({
      baseUrl: provider.baseUrl,
      model: provider.modelName,
      temperature: 0,
      // 与 utils/llm.ts 的 createChatModel 一致：默认关闭思考模式
      // （qwen3.x 等 thinking 模型开启思考时，content 可能为空、把整段 JSON 放进 thinking）
      think: provider.thinking ?? false,
    });
  }
  return new ChatOpenAI({
    model: provider.modelName,
    apiKey: provider.apiKey || 'not-required',
    temperature: 0,
    configuration: {
      baseURL: provider.baseUrl,
      maxRetries: 0,
      timeout: timeoutMs,
    },
  });
}

/** 按 method 用 withStructuredOutput 包装；method=prompt 返回 null（走普通 invoke + 容错解析） */
function buildStructuredModel(provider, method) {
  const model = createModel(provider);
  if (method === 'prompt') return null;
  if (provider.apiType === 'Ollama') {
    // Ollama 原生 format 参数：jsonSchema 走 JSON Schema 约束解码，jsonMode 走 format:'json'
    return model.withStructuredOutput(BatchTranslationSchema, { method });
  }
  if (method === 'jsonSchema') {
    return model.withStructuredOutput(BatchTranslationSchema, {
      method: 'jsonSchema',
      name: 'translate_batch',
      strict: true,
    });
  }
  if (method === 'functionCalling') {
    return model.withStructuredOutput(BatchTranslationSchema, {
      method: 'functionCalling',
      name: 'translate_batch',
      strict: true,
    });
  }
  return model.withStructuredOutput(BatchTranslationSchema, { method: 'jsonMode' });
}

// ---------------------------------------------------------------------------
// 6. 调用 + 超时 + 容错解析
// ---------------------------------------------------------------------------
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 剥离 ```json 围栏、截取首尾大括号、去尾逗号，尽量把文本解析成 JSON */
function parseLooseJson(text) {
  let s = String(text ?? '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) s = s.slice(start, end + 1);
  s = s.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(s);
}

function extractContent(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (typeof b === 'string' ? b : b?.type === 'text' ? b.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return String(content ?? '');
}

async function invokeOnce(provider, method, messages, timeoutMs) {
  const started = Date.now();
  if (method === 'prompt') {
    const model = createModel(provider, timeoutMs);
    const message = await withTimeout(model.invoke(messages), timeoutMs, 'invoke');
    const raw = extractContent(message);
    const parsed = parseLooseJson(raw);
    return { parsed, elapsedMs: Date.now() - started };
  }
  const structured = buildStructuredModel(provider, method);
  const parsed = await withTimeout(structured.invoke(messages), timeoutMs, method);
  return { parsed, elapsedMs: Date.now() - started };
}

/** 校验：10 条是否对齐（条数、序号覆盖 1..N、无重复、无空译文） */
function validateResult(parsed, total) {
  const problems = [];
  const byIndex = new Map();
  const list = parsed?.translations;
  if (!Array.isArray(list)) {
    problems.push('返回结构缺少 translations 数组');
    return { byIndex, problems };
  }
  for (const item of list) {
    if (!item || !Number.isInteger(item.index) || item.index < 1 || item.index > total) {
      problems.push(`非法序号: ${JSON.stringify(item?.index)}`);
      continue;
    }
    if (byIndex.has(item.index)) {
      problems.push(`序号重复: ${item.index}`);
      continue;
    }
    byIndex.set(item.index, String(item.translation ?? ''));
  }
  for (let i = 1; i <= total; i++) {
    if (!byIndex.has(i)) problems.push(`缺少序号 ${i} 的译文`);
  }
  for (const [index, translation] of byIndex) {
    if (!translation.trim()) problems.push(`序号 ${index} 译文为空`);
  }
  return { byIndex, problems };
}

// ---------------------------------------------------------------------------
// 7. 主流程：按降级链尝试 jsonSchema -> jsonMode -> prompt
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const args = { provider: 0, method: null, timeout: 180000, raw: false };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const next = () => argv[++i];
    if (key === '--provider') args.provider = Number(next());
    else if (key === '--method') args.method = next();
    else if (key === '--timeout') args.timeout = Number(next());
    else if (key === '--url') args.url = next();
    else if (key === '--model') args.model = next();
    else if (key === '--key') args.key = next();
    else if (key === '--api') args.api = next();
    else if (key === '--raw') args.raw = true;
    else if (key === '--help' || key === '-h') {
      console.log('用法见文件头部注释');
      process.exit(0);
    }
  }
  return args;
}

function resolveProvider(args) {
  const base = { ...PROVIDERS[args.provider ?? 0] };
  if (!base.name) {
    console.error(`PROVIDERS 里没有第 ${args.provider} 个 provider`);
    process.exit(1);
  }
  if (args.url) base.baseUrl = args.url;
  if (args.model) base.modelName = args.model;
  if (args.key) base.apiKey = args.key;
  if (args.api) base.apiType = args.api === 'ollama' ? 'Ollama' : 'OpenAI 兼容';
  return base;
}

/** 默认降级链：jsonSchema -> jsonMode -> prompt；指定 --method 则只试指定方法 */
function methodChain(provider, override) {
  if (override) return [override];
  if (provider.apiType === 'Ollama') return ['jsonSchema', 'jsonMode', 'prompt'];
  return ['jsonSchema', 'jsonMode', 'prompt'];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const provider = resolveProvider(args);
  const messages = buildMessages();
  const total = SENTENCES.length;

  console.log('=== 批量翻译结构化输出测试 ===');
  console.log(`Provider: ${provider.name}（${provider.apiType} / ${provider.modelName}）`);
  console.log(`BaseUrl : ${provider.baseUrl}`);
  console.log(`句子数  : ${total}，语言：${SOURCE_LANG} -> ${TARGET_LANG}`);
  console.log('');

  const chain = methodChain(provider, args.method);
  let lastError = null;
  for (const method of chain) {
    console.log(`--- 尝试方法: ${method} ---`);
    try {
      const { parsed, elapsedMs } = await invokeOnce(provider, method, messages, args.timeout);
      const { byIndex, problems } = validateResult(parsed, total);
      if (args.raw || problems.length) {
        console.log('原始返回:', JSON.stringify(parsed, null, 2));
      }
      console.log(`耗时: ${(elapsedMs / 1000).toFixed(1)}s`);
      console.log('');
      console.log('序号 | 原句（截断）'.padEnd(4) + '                                           | 译文');
      for (let i = 1; i <= total; i++) {
        const ok = byIndex.has(i) && byIndex.get(i).trim();
        const translation = byIndex.get(i) ?? '（缺失）';
        console.log(
          `${String(i).padStart(3)} | ${(ok ? '[ok] ' : '[ERR]') + SENTENCES[i - 1].slice(0, 60).padEnd(60)} | ${translation}`
        );
      }
      console.log('');
      if (problems.length) {
        console.log(`校验未通过：\n - ${problems.join('\n - ')}`);
        lastError = new Error('响应校验未通过');
        continue; // 换下一个方法再试
      }
      console.log(`校验通过：条数 ${total}/${total}，序号 1-${total} 全部覆盖且无重复、无空译文`);
      console.log(`结果：PASS（方法: ${method}）`);
      return;
    } catch (error) {
      lastError = error;
      console.log(`方法 ${method} 失败: ${error?.message ?? error}`);
      console.log('');
      continue;
    }
  }
  console.log(`所有方法均失败，最后错误: ${lastError?.message ?? lastError}`);
  console.log('结果：FAIL');
  process.exitCode = 1;
}

main().catch((error) => {
  console.error('脚本异常:', error);
  process.exit(1);
});
