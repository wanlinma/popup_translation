import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);

// 直接加载真实 TypeScript 实现，仅替换模型接口，不发送网络请求。
async function loadModule(path, overrides = {}) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', outputText)(
    (name) => name in overrides ? overrides[name] : require(name), exports,
  );
  return exports;
}

const { createTranslationWorkers, prepareTranslationWorker, recordTranslationCall } =
    await loadModule('../utils/translationWorker.ts');
const workers = createTranslationWorkers();
assert.equal(workers.length, 6);

for (let round = 0; round < 10; round++) {
  for (const [id, worker] of workers.entries()) {
    prepareTranslationWorker(worker);
    assert.equal(worker.history.length, round);
    recordTranslationCall(worker, `原文 ${id}-${round}`, `译文 ${id}-${round}`);
  }
}
assert.equal(workers.reduce((sum, worker) => sum + worker.calls, 0), 60);
assert.notEqual(workers[0].history, workers[1].history);
assert.ok(workers[1].history.every((turn) => turn.original.startsWith('原文 1-')));
prepareTranslationWorker(workers[0]);
assert.equal(workers[0].calls, 0);
assert.deepEqual(workers[0].history, []);
assert.equal(workers[1].history.length, 10);

// 失败调用计数但不污染历史，10 次失败后也要重开会话。
for (let i = 0; i < 10; i++) recordTranslationCall(workers[0], '失败原文');
assert.equal(workers[0].calls, 10);
assert.equal(workers[0].history.length, 0);
prepareTranslationWorker(workers[0]);
assert.equal(workers[0].calls, 0);
assert.ok(createTranslationWorkers().every((worker) => !worker.busy && !worker.calls && !worker.history.length));

let messages;
const { translateText } = await loadModule('../utils/translate.ts', {
  './llm': {
    invokeChatModel: async (_provider, input) => {
      messages = input;
      return { output: ' 当前译文 ' };
    },
  },
});
const history = [{ original: '上一句', translation: '上一句译文' }];
const result = await translateText({}, {
  text: '当前一句', sourceLang: 'English', targetLang: '中文', history,
});
assert.equal(result.output, '当前译文');
assert.deepEqual(messages.map((message) => message.getType()), ['system', 'human', 'ai', 'human']);
assert.deepEqual(messages.slice(1).map((message) => message.content), ['上一句', '上一句译文', '当前一句']);
assert.equal(history.length, 1);
await translateText({}, { text: '独立翻译', sourceLang: 'English', targetLang: '中文' });
assert.deepEqual(messages.map((message) => message.getType()), ['system', 'human']);
console.log('通过：6 个独立 worker、60 次调用、第 11 次重置、失败计数、历史消息顺序、独立翻译无历史。');
