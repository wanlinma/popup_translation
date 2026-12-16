<script lang="ts" setup>
import { browser } from 'wxt/browser';
import { type SelectOption, NIconWrapper, NIcon } from "naive-ui";
import type { VNodeChild } from 'vue'
import Checkmark16Filled from '@vicons/fluent/Checkmark16Filled'
import { GlobeSharp, InformationCircle, LogoChrome, Settings } from '@vicons/ionicons5'
import { listModelProviders, getTranslationDomain, upsertTranslationDomain, type ModelProviderRecord } from '@/utils/db'
import { generateDomainPrompt, translateText, TRANSLATE_TIMEOUT_MS } from '@/utils/translate'
import { DEFAULT_LLM_TIMEOUT_MS, describeError } from '@/utils/llm'
import { HOST_PERMISSION_HINT, requestHostPermission } from '@/utils/permissions'
import {
  getLangPair,
  getSelectionTranslateEnabled,
  setLangPair,
  setSelectionTranslateEnabled,
} from '@/utils/settings'


// ------------ model provider ------------
interface ModelProviderOption extends SelectOption {
  modelName: string
}

const modelProviders = ref<ModelProviderRecord[]>([])
const selectedProviderId = ref<number | null>(null)

const options = computed<ModelProviderOption[]>(() =>
  modelProviders.value.map((provider) => ({
    label: provider.name,
    value: provider.id,
    modelName: provider.modelName,
  }))
)

async function loadModelProviders() {
  try {
    const providers = await listModelProviders()
    modelProviders.value = providers
    // 当前选中项仍有效则保留，否则回退到默认提供商/第一条
    if (providers.some((p) => p.id === selectedProviderId.value)) return
    const defaultProvider = providers.find((p) => p.isDefault) ?? providers[0]
    selectedProviderId.value = defaultProvider ? defaultProvider.id : null
  } catch (err) {
    console.error('[弹框翻译] 加载模型提供商失败：', err)
  }
}

onMounted(() => {
  loadModelProviders()
})

function renderLabel(option: SelectOption): VNodeChild {
  const providerOption = option as ModelProviderOption
  return h('div', {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: '8px'
    }
  }, [
    h(NIconWrapper, {
      size: 10,
      borderRadius: 15,
      color: 'green',
    }, {
      default: () => h(NIcon, {
        size: 18,
        component: Checkmark16Filled
      })
    }),
    h('span', {
      style: {
        fontSize: '1rem',
        fontWeight: 'bold',
      }
    }, providerOption.label as string),
    h('span', providerOption.modelName)
  ])
}

const themeOverrides = {
  common: {
    primaryColor: '#2080f0',
    primaryColorHover: '#4098fc',
    primaryColorPressed: '#1060c9',
    primaryColorSuppl: '#4098fc',

  },
}
const selectThemeOverrides = {
  peers: {
    InternalSelection: {
      borderRadius: '8px'
    },
    InternalSelectMenu: {
      borderRadius: '8px',
      optionTextColorActive: '#000000',
      optionCheckColor: '#000000'
    }
  }
}

function handleSelect(value: string | number | null) {
  selectedProviderId.value = value as number | null
}

// ------------ 自动翻译 ------------
const siteHost = ref('')
const autoTranslate = ref(false)
const autoTranslateSaving = ref(false)
/** 开启自动翻译失败时的提示文案（展示在开关下方） */
const autoTranslateError = ref('')
/** 当前域名的翻译提示词（开启自动翻译时生成/复用，留作后续页面翻译使用） */
const domainPrompt = ref('')

/** 收集当前页面标题与描述，作为模型判断网站领域的参考信息 */
async function collectPageContext(): Promise<{ title?: string; description?: string }> {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
    const context: { title?: string; description?: string } = { title: tab?.title }
    if (!tab?.id) return context
    const results = await browser.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => document.querySelector('meta[name="description"]')?.getAttribute('content') ?? '',
    })
    const description = results?.[0]?.result
    if (typeof description === 'string' && description.trim()) {
      context.description = description.trim()
    }
    return context
  } catch (err) {
    console.warn('[弹框翻译] 读取页面标题/描述失败，改用域名判断：', err)
    return {}
  }
}

/** 打开 popup 时还原当前域名的自动翻译开关状态与已有的域名提示词 */
async function loadSiteHostState(host: string) {
  try {
    const record = await getTranslationDomain(host)
    if (!record) return
    autoTranslate.value = record.autoTranslate === true
    if (record.prompt) domainPrompt.value = record.prompt
  } catch (err) {
    console.error('[弹框翻译] 读取域名翻译配置失败：', err)
  }
}

async function loadCurrentSiteHost() {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
    if (!tab?.url) return
    const url = new URL(tab.url)
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      siteHost.value = url.hostname
      await loadSiteHostState(url.hostname)
    }
  } catch (err) {
    console.error('[弹框翻译] 获取当前标签页域名失败：', err)
  }
}

/** 通知当前标签页的 content script 开始/停止自动翻译识别（失败不影响配置保存） */
async function notifyAutoTranslateChanged(host: string, enabled: boolean) {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
    if (!tab?.id || !tab.url) return
    const url = new URL(tab.url)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.hostname !== host) return
    await browser.tabs.sendMessage(tab.id, { type: 'autoTranslateChanged', enabled })
  } catch (err) {
    // content script 未注入（如受限页面）时忽略
    console.warn('[弹框翻译] 通知页面自动翻译状态失败：', err)
  }
}

/** 「翻译此页【仅一次】」：只通知当前页面的 content script 立即识别并翻译，不写入域名的自动翻译配置（刷新后不再自动翻译） */
const pageTranslateOnceLoading = ref(false)
const pageTranslateOnceError = ref('')

async function handleTranslatePageOnce() {
  if (pageTranslateOnceLoading.value) return
  pageTranslateOnceError.value = ''
  if (modelProviders.value.length === 0) {
    pageTranslateOnceError.value = '请先在设置页添加模型提供商'
    return
  }
  pageTranslateOnceLoading.value = true
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
    const url = tab?.url ? new URL(tab.url) : null
    if (!tab?.id || !url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      pageTranslateOnceError.value = '当前页面不支持翻译'
      return
    }
    await browser.tabs.sendMessage(tab.id, { type: 'autoTranslateChanged', enabled: true })
  } catch (err) {
    console.warn('[弹框翻译] 翻译当前页面失败：', err)
    pageTranslateOnceError.value = '无法在此页面翻译，请刷新页面后重试'
  } finally {
    pageTranslateOnceLoading.value = false
  }
}

/**
 * 切换当前域名的自动翻译：
 * 开启时把域名写入 IndexedDB，没有域名提示词则调用模型生成并保存；关闭时只关标记、保留域名与提示词。
 */
async function handleAutoTranslateChange(enabled: boolean) {
  const host = siteHost.value
  if (!host || autoTranslateSaving.value) return
  autoTranslateError.value = ''
  if (!enabled) {
    autoTranslateSaving.value = true
    autoTranslate.value = false
    try {
      await upsertTranslationDomain(host, { autoTranslate: false })
      await notifyAutoTranslateChanged(host, false)
    } catch (err) {
      console.error('[弹框翻译] 关闭自动翻译失败：', err)
      autoTranslate.value = true
      autoTranslateError.value = '关闭自动翻译失败，请重试'
    } finally {
      autoTranslateSaving.value = false
    }
    return
  }
  const provider = modelProviders.value.find((p) => p.id === selectedProviderId.value)
  if (!provider) {
    autoTranslate.value = false
    autoTranslateError.value = '请先选择模型提供商'
    return
  }
  // 开启自动翻译需要调用模型：先确保已获授权访问该模型服务地址（放在第一个 await 之前，保住用户手势）
  if (!(await requestHostPermission(provider.baseUrl))) {
    autoTranslate.value = false
    autoTranslateError.value = HOST_PERMISSION_HINT
    return
  }
  autoTranslateSaving.value = true
  autoTranslate.value = true
  try {
    const record = await getTranslationDomain(host)
    if (!record?.prompt) {
      const pageContext = await collectPageContext()
      const prompt = await generateDomainPrompt(provider, {
        domain: host,
        targetLang: targetLang.value,
        ...pageContext,
      })
      domainPrompt.value = prompt
    } else {
      domainPrompt.value = record.prompt
    }
    await upsertTranslationDomain(host, { prompt: domainPrompt.value, autoTranslate: true })
    await notifyAutoTranslateChanged(host, true)
  } catch (error) {
    const reason = describeError(error, DEFAULT_LLM_TIMEOUT_MS)
    console.error('[弹框翻译] 开启自动翻译失败：', error)
    autoTranslate.value = false
    autoTranslateError.value = `开启自动翻译失败：${reason}`
  } finally {
    autoTranslateSaving.value = false
  }
}

onMounted(() => {
  loadCurrentSiteHost()
})

// ------------ 划词翻译 -------------
const selectionTranslate = ref(false)

/** 打开 popup 时还原划词翻译开关 */
async function loadSelectionTranslate() {
  selectionTranslate.value = await getSelectionTranslateEnabled()
}

/** 切换划词翻译开关并写入 storage.local（content script 监听生效） */
async function handleSelectionTranslateChange(enabled: boolean) {
  const prev = selectionTranslate.value
  selectionTranslate.value = enabled
  try {
    await setSelectionTranslateEnabled(enabled)
  } catch (err) {
    console.error('[弹框翻译] 保存划词翻译开关失败：', err)
    selectionTranslate.value = prev
  }
}

onMounted(() => {
  loadSelectionTranslate()
})

// ------------ 粘贴文本翻译 -------------
const sourceText = ref('')
const translatedText = ref('')
const sourceLang = ref('English')
const targetLang = ref('中文')

/** 读取上次保存的原文/译文语言位置 */
async function loadPasteLangPair() {
  const pair = await getLangPair()
  sourceLang.value = pair.sourceLang
  targetLang.value = pair.targetLang
}

/** 保存当前原文/译文语言位置 */
async function savePasteLangPair() {
  try {
    await setLangPair({ sourceLang: sourceLang.value, targetLang: targetLang.value })
  } catch (err) {
    console.error('[弹框翻译] 保存粘贴翻译语言设置失败：', err)
  }
}

function swapLang() {
  const tmp = sourceLang.value
  sourceLang.value = targetLang.value
  targetLang.value = tmp
  savePasteLangPair()
}

onMounted(() => {
  loadPasteLangPair()
})

const translating = ref(false)

async function handleTranslate() {
  const text = sourceText.value.trim()
  if (!text || translating.value) return
  const provider = modelProviders.value.find((p) => p.id === selectedProviderId.value)
  if (!provider) {
    translatedText.value = '请先选择模型提供商'
    return
  }
  // 申请访问该模型服务地址的权限（host_permissions 已改为按需申请，必须在点击手势里发起）
  if (!(await requestHostPermission(provider.baseUrl))) {
    translatedText.value = HOST_PERMISSION_HINT
    return
  }
  translating.value = true
  translatedText.value = ''
  try {
    const result = await translateText(provider, {
      text,
      sourceLang: sourceLang.value,
      targetLang: targetLang.value,
    })
    translatedText.value = result.output
  } catch (error) {
    translatedText.value = `翻译失败：${describeError(error, TRANSLATE_TIMEOUT_MS)}`
  } finally {
    translating.value = false
  }
}

// ----------- option 按钮跳转 ----------------
function clickToOptionPage() {
  browser.runtime.openOptionsPage()
}
</script>

<template>

  <n-config-provider :theme-overrides="themeOverrides">
    <div class="popup-container">

      <!-- model_provider -->
      <div class="popup-model-provider">
        <n-select
            :value="selectedProviderId"
            :options="options"
            :render-label="renderLabel"
            :theme-overrides="selectThemeOverrides"
            placeholder="请先在设置中添加模型提供商"
            filterable
            @update:value="handleSelect"/>
      </div>

      <!-- 自动翻译 -->
      <div class="popup-website-translate">
        <div class="popup-website-translate-site">
          <div class="popup-website-translate-info">
            <n-icon size="20">
              <GlobeSharp/>
            </n-icon>
            <span class="popup-website-translate-host">{{ siteHost || '当前页面无法识别' }}</span>
          </div>
          <div class="popup-website-translate-auto">
            <span class="popup-website-translate-label">自动翻译</span>
            <n-tooltip placement="top" trigger="hover">
              <template #trigger>
                <n-icon class="popup-website-translate-tip" size="16">
                  <InformationCircle/>
                </n-icon>
              </template>
              自动翻译启用后，以后进入此网站会开启自动翻译。
            </n-tooltip>
            <n-switch
                :value="autoTranslate"
                :disabled="!siteHost || autoTranslateSaving"
                :loading="autoTranslateSaving"
                @update:value="handleAutoTranslateChange"/>
          </div>
        </div>
        <div v-if="autoTranslateError" class="popup-website-translate-error">{{ autoTranslateError }}</div>
        <div class="popup-website-translate-page">
          <n-button :loading="pageTranslateOnceLoading" @click="handleTranslatePageOnce">
            <n-icon size="16">
              <LogoChrome/>
            </n-icon>&nbsp;&nbsp;翻译此页【仅一次】
          </n-button>
        </div>
        <div v-if="pageTranslateOnceError" class="popup-website-translate-error">{{ pageTranslateOnceError }}</div>
      </div>

      <!-- 划词 翻译-->
      <div class="popup-selection-translate">
        <div class="popup-selection-translate-header">
          <span class="popup-selection-translate-title">划词翻译</span>
          <n-tooltip placement="top" trigger="hover">
            <template #trigger>
              <n-icon class="popup-selection-translate-tip" size="16">
                <InformationCircle/>
              </n-icon>
            </template>
            选中网页文字会出现【弹】字图标，点击后弹出译文。
          </n-tooltip>
          <n-switch :value="selectionTranslate" @update:value="handleSelectionTranslateChange"/>
        </div>
      </div>

      <!-- 粘贴文本内容进行翻译 -->
      <div class="popup-paste-translate">
        <textarea
            v-model="sourceText"
            class="popup-paste-translate-input"
            placeholder="输入或粘贴要翻译的文本"/>
        <div class="popup-paste-translate-langs">
          <span class="popup-paste-translate-lang">{{ sourceLang }}</span>
          <n-button class="popup-paste-translate-swap" quaternary size="tiny" @click="swapLang">
            <n-icon size="16">
              <svg viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
                <path
                    d="M0 168v-16c0-13.255 10.745-24 24-24h360V80c0-21.367 25.899-32.042 40.971-16.971l80 80c9.372 9.373 9.372 24.569 0 33.941l-80 80C409.956 271.982 384 261.456 384 240v-48H24c-13.255 0-24-10.745-24-24zm488 152H128v-48c0-21.314-25.862-32.08-40.971-16.971l-80 80c-9.372 9.373-9.372 24.569 0 33.941l80 80C102.057 463.997 128 453.437 128 432v-48h360c13.255 0 24-10.745 24-24v-16c0-13.255-10.745-24-24-24z"
                    fill="currentColor"></path>
              </svg>
            </n-icon>
          </n-button>
          <span class="popup-paste-translate-lang">{{ targetLang }}</span>
          <n-button
              class="popup-paste-translate-btn"
              size="small"
              type="primary"
              :loading="translating"
              :disabled="!sourceText.trim()"
              @click="handleTranslate">
            翻译
          </n-button>
        </div>
        <div class="popup-paste-translate-output">
          <template v-if="translatedText">
            {{ translatedText }}
          </template>
          <span v-else class="popup-paste-translate-empty">译文内容</span>
        </div>
      </div>

      <!-- option 按钮跳转-->
      <div class="popup-option">
        <n-tooltip placement="top" trigger="hover">
          <template #trigger>
            <n-icon class="popup-option-icon" size="20" @click="clickToOptionPage">
              <Settings/>
            </n-icon>
          </template>
          跳转扩展设置
        </n-tooltip>
      </div>
    </div>
  </n-config-provider>
</template>

<style scoped>

/* -------------- model_provider -------------- */
.popup-container {
  width: 100%;
  height: 100%;
  padding: 10px 15px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.popup-model-provider {
  width: 100%;
  max-height: 100%;
  flex: 0 0 auto;
}

/* -------------- 自动翻译 -------------- */
.popup-website-translate {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
}

.popup-website-translate-site {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.popup-website-translate-info {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #909399;
}

.popup-website-translate-host {
  font-size: 14px;
  font-weight: 500;
  color: #303133;
}

.popup-website-translate-auto {
  display: flex;
  align-items: center;
  gap: 8px;
}

.popup-website-translate-label {
  font-size: 13px;
  color: #606266;
}

.popup-website-translate-tip {
  color: #909399;
  cursor: help;
}

.popup-website-translate-page {
  display: flex;
  justify-content: center;
  align-items: center;
}

.popup-website-translate-error {
  margin-top: -4px;
  font-size: 12px;
  line-height: 1.5;
  color: #d03050;
}

/* -------------- 划词翻译 -------------- */
.popup-selection-translate {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-top: 1px solid #f0f1f2;
  border-bottom: 1px solid #f0f1f2;
}

.popup-selection-translate-header {
  display: flex;
  align-items: center;
  gap: 8px;
}

.popup-selection-translate-title {
  font-size: 14px;
  font-weight: 500;
  color: #303133;
}

.popup-selection-translate-tip {
  color: #909399;
  cursor: help;
}

.popup-selection-translate-header .n-switch {
  margin-left: auto;
}

.popup-selection-translate-desc {
  margin: 0;
  font-size: 12px;
  color: #909399;
  line-height: 1.5;
}

/* -------------- 粘贴文本翻译 -------------- */
.popup-paste-translate {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-bottom: 1px solid #f0f1f2;
}

.popup-paste-translate-input {
  width: 100%;
  height: 80px;
  padding: 8px 10px;
  font-size: 13px;
  line-height: 1.5;
  color: #303133;
  background: #f7f8f9;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  resize: none;
  outline: none;
  box-sizing: border-box;
  font-family: inherit;
}

.popup-paste-translate-input:focus {
  border-color: #2080f0;
  background: #ffffff;
}

.popup-paste-translate-langs {
  display: flex;
  align-items: center;
  justify-content: space-around;
}

.popup-paste-translate-lang {
  font-size: 13px;
  font-weight: 500;
  color: #606266;
  flex: 3;
  text-align: center;
}

.popup-paste-translate-swap {
  color: #909399;
  flex: 1;
}

.popup-paste-translate-btn {
  flex: 3;
}

.popup-paste-translate-output {
  max-height: 120px;
  overflow-y: auto;
  padding: 8px 10px;
  font-size: 13px;
  line-height: 1.6;
  color: #303133;
  background: #f7f8f9;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  white-space: pre-wrap;
  word-break: break-word;
}

.popup-paste-translate-empty {
  color: #c0c4cc;
}

/* ------------ option 按钮跳转 -----------*/
.popup-option {
  width: 100%;
  display: flex;
  justify-content: right;
}

.popup-option-icon:hover {
  cursor: pointer;
}
</style>
