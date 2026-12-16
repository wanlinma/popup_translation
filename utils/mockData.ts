import {
  addModelProvider,
  listModelProviders,
  listTranslationCacheDomains,
  putTranslationCacheEntries,
  updateTranslationDomainPrompt,
  type ModelProviderInput,
  type TranslationCacheEntryInput,
} from './db';

interface MockDomainConfig {
  domain: string;
  prompt: string;
  /** 期望的该域名缓存条数（示例数据会按这个数量补齐） */
  count: number;
  baseEntries: { original: string; translation: string }[];
}

const MOCK_DOMAINS: MockDomainConfig[] = [
  // {
  //   domain: 'spring.io',
  //   prompt: '当前网站是 Spring 官方文档，翻译保留 Spring 框架相关类名、注解与 API 名称原文。',
  //   count: 128,
  //   baseEntries: [
  //     { original: 'dependency injection', translation: '依赖注入' },
  //     { original: 'application context', translation: '应用上下文' },
  //     { original: 'autowiring', translation: '自动装配' },
  //     { original: 'bean', translation: 'Bean（保留原文）' },
  //     { original: 'starter', translation: '起步依赖' },
  //   ],
  // }
];

function buildEntries(config: MockDomainConfig): TranslationCacheEntryInput[] {
  const entries: TranslationCacheEntryInput[] = config.baseEntries.map((entry) => ({
    domain: config.domain,
    ...entry,
  }));
  for (let i = entries.length + 1; i <= config.count; i++) {
    entries.push({
      domain: config.domain,
      original: `示例词条 ${i}`,
      translation: `示例译文 ${i}`,
    });
  }
  return entries;
}

/**
 * 向模型提供商库灌入测试数据（幂等：已存在同名提供商跳过；库为空时第一条自动成为默认）。
 * 供开发/测试时手动调用，正式版本不要调用。
 */
export async function seedMockModelProviders(): Promise<void> {
  const existingNames = new Set(
      (await listModelProviders()).map((item) => item.name)
  );
  for (const provider of MOCK_MODEL_PROVIDERS) {
    if (existingNames.has(provider.name)) continue;
    await addModelProvider(provider);
  }
}

const MOCK_MODEL_PROVIDERS: ModelProviderInput[] = [
  {
    name: '本地 Ollama',
    apiType: 'Ollama',
    baseUrl: 'http://localhost:11434',
    modelName: 'qwen3.5:4b',
    thinking: false,
  },
];

/**
 * 向翻译缓存库灌入测试数据（幂等：已存在的条目跳过，已存在的域名提示词不覆盖）。
 * 供开发/测试时手动调用，正式版本不要调用。
 */
export async function seedMockTranslationCache(): Promise<void> {
  const existingDomains = new Set(
      (await listTranslationCacheDomains()).map((item) => item.domain)
  );
  for (const config of MOCK_DOMAINS) {
    await putTranslationCacheEntries(buildEntries(config));
    if (!existingDomains.has(config.domain)) {
      await updateTranslationDomainPrompt(config.domain, config.prompt);
    }
  }
}
