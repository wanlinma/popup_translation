# 弹框翻译 · 实现本机翻译自由

> **插件核心特色：**
>
> 1. 翻译缓存，存入本机，下次相同本文翻译更快，历史最不常用数据按逻辑清空，避免占用过多存储。
> 2. 一次批量翻译，避免上下文翻译割裂。
> 3. 翻译弹框，避免沉浸式翻译那种看不出原文还是译文的情况，还可以同时自己对比翻译，和LLM翻译对照。
> 4. Ollama本机翻译，实现翻译自由

基于 WXT + Vue 3 + naive-ui + LangChain 构建的 Chrome MV3 扩展（Manifest V3）。

---

## 功能截图

### 1. Popup 弹框界面

![image-20261216151713603](images/image-20261216151713603.png)



### 2. Content 网页翻译界面

![image-20261216151753059](images/image-20261216151753059.png)

鼠标悬停到标记块，出现翻译弹框：

![image-20261216151845114](images/image-20261216151845114.png)

### 3. 后台模型配置界面

关闭思考模式，翻译响应更快：

![image-20261216151916254](images/image-20261216151916254.png)

### 4. 翻译缓存界面

翻译缓存：

![image-20261216152030523](images/image-20261216152030523.png)

---

## 核心特性

- **划词翻译**：选中网页文字后出现【弹】字图标，点击弹出译文卡片；卡片可拖动、固定（pin）、复制译文。
- **整页自动翻译**：按域名开启自动翻译，之后进入该网站自动识别页面句子并翻译；顶部进度条显示真实进度，全部译完后缓慢淡出，不遮挡页面内容。
- **翻译此页【仅一次】**：只翻译当前这一次，不记住网站，刷新即恢复。
- **粘贴文本翻译**：在 popup 中直接输入/粘贴文本翻译，语言方向（英→中 / 中→英）会被记住。
- **站点提示词**：每个网站自动生成一段翻译要求（首次开启自动翻译时由模型根据页面标题、描述生成），可手动编辑；翻译时作为附加要求传给模型，保证术语与语气一致。
- **译文缓存**：按「域名 + 原文」缓存，命中直接返回，不再请求模型；可在「翻译缓存」页按域名查看、分页浏览、一键清空。
- **批量翻译管线**：一次默认 3 路并发 × 每批 10 句（即同时翻译约 30 句），带相邻句子上下文、失败重试 1 次、关闭后丢弃在途响应。
- **结构化输出**：批量翻译用 zod schema + LangChain `withStructuredOutput` 强制 JSON 格式，并按 `jsonSchema → jsonMode → prompt` 自动降级，适配 Ollama 与各类 OpenAI 兼容端点。
- **代码/标识符保护**：提示词中约定反引号包裹的内容（如 `` `org.springframework.aop.Pointcut` ``）不翻译、原样输出。
- **本地优先**：模型配置（含 API Key）、站点提示词、译文缓存全部存本机 IndexedDB，界面偏好存 `chrome.storage.local`；扩展没有自己的服务器，无统计、无广告。
- **按需授权**：安装时不申请全站数据访问权限（`optional_host_permissions`），只在保存模型提供商时向你填写的那个模型域名申请访问权限。

## 快速开始

### 1. 准备模型服务（二选一）

| 方式 | Base URL 示例 | 说明 |
| --- | --- | --- |
| 本地 Ollama | `http://localhost:11434` | 需 `ollama pull qwen2.5:7b` 之类的模型；默认关闭「思考模式」 |
| OpenAI 兼容接口 | `https://api.deepseek.com/v1` | 需要填 API Key，模型名按服务商提供填写 |

> 本扩展不内置任何模型和服务器，必须自行配置模型服务。

### 2. 加载扩展（开发态）

```bash
npm install
npm run dev        # 启动 WXT 开发模式（自动打开 Chrome 并热重载）
# 或构建产物后手动加载
npm run build      # 产物在 .output/chrome-mv3
```

Chrome → `chrome://extensions` → 打开右上角「开发者模式」→「加载已解压的扩展程序」→ 选择 `.output/chrome-mv3`。

### 3. 配置并使用

1. 打开扩展的**设置页 → 模型提供商 → + 添加模型提供商**，填 Base URL、模型名（OpenAI 兼容还需 API Key），点「测试连接」确认可用后保存。
   *首次保存时浏览器会弹一次「读取和更改您在此站点上的数据」的授权提示，点「允许」才能请求该模型地址。*
2. 在任意网页上：选中文字 → 点【弹】图标；或在 popup 里开启「自动翻译」/ 点「翻译此页【仅一次】」；或直接在 popup 里粘贴文本翻译。

## 权限与隐私

| 权限 | 用途 |
| --- | --- |
| `storage` | 保存语言方向、显示原文、划词翻译开关等界面偏好 |
| `activeTab`、`scripting` | 打开 popup 时读取当前标签页标题与 meta description，用于生成站点翻译提示词 |
| 内容脚本 `<all_urls>` | 在任意网页提供划词翻译弹框与整页翻译的文本识别 |
| `optional_host_permissions`（http/https，按需） | 仅在保存模型提供商时申请你填写的模型域名，用于发起翻译请求 |

- 待翻译文本只会发送到你自行配置的模型服务地址，扩展不经过任何中转服务器。
- API Key、译文缓存、站点提示词仅保存在本机浏览器（IndexedDB），卸载即清除。
- 完整说明见 [docs/privacy-policy.md](docs/privacy-policy.md)。

## 项目结构

```
entrypoints/
  popup/            # 弹框界面：模型选择、自动翻译开关、划词开关、粘贴翻译
  content/          # 内容脚本：划词【弹】图标、译文卡片、整页翻译管线、文本识别高亮
    textHighlighter.ts
  options/          # 设置页：模型提供商 / 翻译缓存 / 帮助
  background.ts     # Service Worker：缓存查写、调用模型（单句 / 批量）
utils/
  llm.ts            # LangChain 模型创建、超时、结构化输出与降级链
  translate.ts      # 提示词、单句翻译、批量翻译（zod schema）
  permissions.ts    # optional_host_permissions 的按需申请
  db.ts             # IndexedDB 封装（modelProviders / translationCache / translationDomains）
  settings.ts       # chrome.storage.local 界面偏好
  messages.ts       # 消息协议类型
  mockData.ts       # 开发期灌入测试数据（发布前不要启用）
docs/               # 需求文档、隐私权政策、商店发布资料、功能截图
scripts/            # 批量翻译结构化输出的本地测试脚本
```

## 开发

```bash
npm run dev         # 开发模式
npm run build       # 构建（.output/chrome-mv3）
npm run zip         # 打包上传商店用的 zip
npm run compile     # vue-tsc 类型检查
```

批量翻译的结构化输出可以脱离扩展单独验证（需要本地 Ollama 或可用端点）：

```bash
node scripts/test-batch-translate.mjs --provider 0                     # 本地 Ollama
node scripts/test-batch-translate.mjs --url http://localhost:11434 --model qwen2.5:7b
```

## 相关文档

- [需求文档](docs/01_需求文档.md)
- [隐私权政策](docs/privacy-policy.md)
- [Chrome 应用商店提交资料](docs/商店发布资料.md)

## 反馈

邮箱：1163273024@qq.com
