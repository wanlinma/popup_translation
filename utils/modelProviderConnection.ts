import {
  DEFAULT_LLM_TIMEOUT_MS,
  describeError,
  invokeChatModel,
  type LlmProviderConfig,
} from './llm';

export interface TestModelProviderInput extends LlmProviderConfig {
  thinking: boolean;
}

export interface TestModelProviderResult {
  ok: boolean;
  text: string;
  /** 模型返回的正文内容 */
  output?: string;
  /** 模型返回的思考过程（reasoning_content / thinking），没有则为 undefined */
  thinking?: string;
}

export async function testModelProviderConnection(
    input: TestModelProviderInput
): Promise<TestModelProviderResult> {
  const start = performance.now();
  try {
    const result = await invokeChatModel(input, '你是谁');
    const cost = Math.round(performance.now() - start);
    return {
      ok: true,
      text: `连接成功 · ${cost}ms`,
      output: result.output,
      thinking: result.thinking,
    };
  } catch (error) {
    return { ok: false, text: `连接失败：${describeError(error, DEFAULT_LLM_TIMEOUT_MS)}` };
  }
}
