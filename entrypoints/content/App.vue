<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { browser } from 'wxt/browser';
import {
  getLangPair,
  getSelectionTranslateEnabled,
  getShowSource,
  PASTE_LANG_STORAGE_KEY,
  SELECTION_TRANSLATE_STORAGE_KEY,
  setShowSource,
  SHOW_SOURCE_STORAGE_KEY,
  type LangPair,
} from '@/utils/settings';
import type {
  GetAutoTranslateStateRequest,
  GetAutoTranslateStateResponse,
  OpenOptionsPageRequest,
  TranslateBatchRequest,
  TranslateBatchResponse,
  TranslateSelectionRequest,
  TranslateSelectionResponse,
} from '@/utils/messages';
import {
  createTranslationWorkers,
  prepareTranslationWorker,
  recordTranslationCall,
  type TranslationWorker,
} from '@/utils/translationWorker';
import badgeIconUrl from '@/assets/img/pop.jpg';
import { TextHighlighter, type HighlightGroup, type HighlightStats } from './textHighlighter';

const props = defineProps<{ shadowHost: HTMLElement }>();

// ------------ 自动翻译（页面文本识别） ------------
const autoTranslateActive = ref(false);
const identifiedCount = ref(0);
const translatedCount = ref(0);
/** 顶部进度条是否显示：有翻译任务时显示，全部翻译结束后缓慢淡出；新任务触发时重新显示 */
const progressVisible = ref(false);

/** 当前悬停的标识句子组（与划词翻译复用同一张翻译卡片） */
const activeGroupId = ref<string | null>(null);
/** 卡片触发来源：划词翻译（点击【弹】后显示） / 悬停标识文本 */
const cardTrigger = ref<'selection' | 'hover'>('selection');
let hoverHideTimer: ReturnType<typeof setTimeout> | undefined;

const progressPercent = computed(() => {
  if (identifiedCount.value <= 0) return 0;
  return Math.min(100, Math.round((translatedCount.value / identifiedCount.value) * 100));
});

/** 用句子组（及其译文）填充卡片内容：有译文显示译文，翻译中显示 loading，暂无译文显示占位 */
function applyHoverGroup(group: HighlightGroup) {
  sourceText.value = group.text;
  errorMessage.value = '';
  if (group.translation) {
    status.value = 'success';
    translatedText.value = group.translation;
  } else if (pendingGroupIds.has(group.id)) {
    status.value = 'loading';
    translatedText.value = '';
  } else {
    status.value = 'idle';
    translatedText.value = '';
  }
}

/** 悬停标识文本：复用划词翻译卡片展示该句子组的原文与译文 */
function showHoverCard(groupId: string, rect: DOMRect) {
  clearTimeout(hoverHideTimer);
  const group = highlighter.getGroup(groupId);
  if (!group) return;
  activeGroupId.value = groupId;
  cardTrigger.value = 'hover';
  requestSeq++; // 让可能还在进行的划词翻译请求失效，避免覆盖悬停内容
  applyHoverGroup(group);
  cardVisible.value = true;
  if (!pinned.value) {
    nextTick(() => positionCardNearAnchor(rect));
  }
}

/** 鼠标是否停在卡片上（悬停标识文本时卡片需要在鼠标进入后保持显示） */
let cardHovered = false;

/** 鼠标移出标识文本后延迟隐藏卡片（留时间让鼠标移入卡片操作，如复制译文） */
function scheduleHoverCardHide() {
  clearTimeout(hoverHideTimer);
  hoverHideTimer = setTimeout(() => {
    if (cardTrigger.value !== 'hover' || cardHovered) return;
    hideCard();
  }, 200);
}

function handleCardMouseEnter() {
  cardHovered = true;
  if (cardTrigger.value === 'hover') clearTimeout(hoverHideTimer);
}

function handleCardMouseLeave() {
  cardHovered = false;
  if (cardTrigger.value === 'hover') scheduleHoverCardHide();
}

/** 悬停中的卡片按最新的句子组状态刷新（译文到达 / 进入翻译中 / 组被清除） */
function refreshHoverCard() {
  if (cardTrigger.value !== 'hover' || !activeGroupId.value) return;
  const group = highlighter.getGroup(activeGroupId.value);
  if (group) {
    applyHoverGroup(group);
  } else {
    hideCard();
  }
}

function applyHighlightStats(stats: HighlightStats) {
  identifiedCount.value = stats.count;
  translatedCount.value = stats.translated;
  refreshHoverCard();
}

// ------------ 自动翻译：6 个独立会话的单句翻译管线 ------------

/** 每个 worker 同时只处理一句，历史仅保存在当前页面内存。 */
let translationWorkers = createTranslationWorkers();
/** 单句最多额外重试次数（批次失败 / 句子缺失时回队重试） */
const MAX_BATCH_RETRIES = 1;

/** 待翻译队列（保持识别顺序） */
let translationQueue: { id: string; text: string }[] = [];
/** 正在进行的批次数 */
let inFlightBatches = 0;
/** 翻译代次：关闭自动翻译 / 清除标识时递增，在途批次的响应直接丢弃 */
let translateGeneration = 0;
/** 已排队或正在翻译的 groupId（悬停卡片显示「正在翻译…」） */
const pendingGroupIds = new Set<string>();
/** 每句已重试次数 */
const retryCountMap = new Map<string, number>();

/** 关闭自动翻译 / 卸载时重置翻译管线（在途响应作废） */
function resetTranslationPipeline() {
  translateGeneration++;
  translationQueue = [];
  inFlightBatches = 0;
  translationWorkers = createTranslationWorkers();
  pendingGroupIds.clear();
  retryCountMap.clear();
  progressVisible.value = false;
}

/** 是否还有翻译任务在进行（排队、在途批次、等待译文的句子） */
function hasPendingTranslationWork(): boolean {
  return translationQueue.length > 0 || inFlightBatches > 0 || pendingGroupIds.size > 0;
}

/**
 * 进度条显隐：有翻译任务时显示；全部翻译结束后置为不显示，
 * 由 CSS 的 opacity 过渡完成缓慢淡出（新任务触发时重新淡入）。
 */
function updateProgressVisibility() {
  if (!autoTranslateActive.value) {
    progressVisible.value = false;
    return;
  }
  progressVisible.value = hasPendingTranslationWork();
}

/** 把失败 / 缺失的句子回队重试（超过重试上限则放弃，悬停卡片保持「尚未翻译」） */
function requeueFailedItems(batch: { id: string; text: string }[]) {
  const retry: { id: string; text: string }[] = [];
  for (const item of batch) {
    pendingGroupIds.delete(item.id);
    const attempts = retryCountMap.get(item.id) ?? 0;
    if (attempts < MAX_BATCH_RETRIES && highlighter.getGroup(item.id)) {
      retryCountMap.set(item.id, attempts + 1);
      retry.push(item);
    }
  }
  if (retry.length) {
    translationQueue.push(...retry);
  }
}

/** 每次发送一句，按 groupId 回填结果；同一 worker 的请求严格串行。 */
async function dispatchBatch(batch: { id: string; text: string }[], generation: number, worker: TranslationWorker) {
  const failed: { id: string; text: string }[] = [];
  try {
    const request: TranslateBatchRequest = {
      type: 'translateBatch',
      domain: location.hostname,
      sourceLang: sourceLang.value,
      targetLang: targetLang.value,
      items: batch,
      history: worker.history.map((turn) => ({ ...turn })),
    };
    const response = await browser.runtime.sendMessage(request) as TranslateBatchResponse | undefined;
    if (generation !== translateGeneration) return; // 已关闭自动翻译，丢弃在途结果
    if (response?.modelCalled) {
      const item = batch[0]!;
      const translation = response.ok
          ? response.items.find((result) => result.id === item.id)?.translation
          : undefined;
      recordTranslationCall(worker, item.text, translation);
    }
    if (!response?.ok) {
      console.warn('[弹框翻译] 单句自动翻译失败：', response?.message);
      failed.push(...batch);
      return;
    }
    const returned = new Map(response.items.map((item) => [item.id, item]));
    for (const item of batch) {
      pendingGroupIds.delete(item.id);
      const translation = returned.get(item.id)?.translation?.trim();
      if (translation) {
        highlighter.setGroupTranslation(item.id, translation);
      } else {
        failed.push(item);
      }
    }
  } catch (err) {
    if (generation !== translateGeneration) return;
    console.warn('[弹框翻译] 单句自动翻译请求失败：', err);
    failed.push(...batch);
  } finally {
    if (generation === translateGeneration) {
      if (failed.length) requeueFailedItems(failed);
      worker.busy = false;
      inFlightBatches = Math.max(0, inFlightBatches - 1);
      pumpTranslationQueue();
    }
  }
}

/** 给空闲 worker 分配一句；每个 worker 每 10 次模型调用重置历史。 */
function pumpTranslationQueue() {
  if (!autoTranslateActive.value) {
    updateProgressVisibility();
    return;
  }
  for (const worker of translationWorkers) {
    if (translationQueue.length === 0) break;
    if (worker.busy) continue;
    prepareTranslationWorker(worker);
    const batch = translationQueue.splice(0, 1);
    batch.forEach((item) => pendingGroupIds.add(item.id));
    const generation = translateGeneration;
    worker.busy = true;
    inFlightBatches++;
    void dispatchBatch(batch, generation, worker);
  }
  updateProgressVisibility();
  refreshHoverCard();
}

const highlighter = new TextHighlighter({
  onHoverChange(hover) {
    if (!hover) {
      scheduleHoverCardHide();
      return;
    }
    showHoverCard(hover.groupId, hover.rect);
  },
  onStatsChange(stats) {
    applyHighlightStats(stats);
  },
  onGroupsAdded(groups) {
    if (!autoTranslateActive.value) return;
    const items = groups
        .filter((g) => g.text.trim())
        .map((g) => ({ id: g.id, text: g.text }));
    if (!items.length) return;
    translationQueue.push(...items);
    pumpTranslationQueue();
  },
});

/** 开始 / 停止页面自动翻译识别 */
function setAutoTranslateEnabled(enabled: boolean) {
  if (enabled) {
    if (autoTranslateActive.value) return;
    autoTranslateActive.value = true;
    highlighter.highlight();
    return;
  }
  if (!autoTranslateActive.value) return;
  autoTranslateActive.value = false;
  resetTranslationPipeline();
  highlighter.clear();
}

/** 页面加载时查询当前域名之前是否已开启自动翻译，开启则直接开始识别 */
async function initAutoTranslate() {
  const domain = location.hostname;
  if (!domain) return;
  try {
    const request: GetAutoTranslateStateRequest = { type: 'getAutoTranslateState', domain };
    const response = await browser.runtime.sendMessage(request) as GetAutoTranslateStateResponse | undefined;
    if (response?.ok && response.enabled) setAutoTranslateEnabled(true);
  } catch (err) {
    console.warn('[弹框翻译] 读取域名自动翻译状态失败：', err);
  }
}

/** popup 切换自动翻译时通知当前页面开始/停止识别 */
function handleRuntimeMessage(message: unknown) {
  if (!message || typeof message !== 'object') return;
  const msg = message as { type?: string; enabled?: boolean };
  if (msg.type === 'autoTranslateChanged') {
    setAutoTranslateEnabled(msg.enabled === true);
  }
}

// ------------ 划词翻译开关（storage.local 同步） ------------
const enabled = ref(false);

// ------------ 【弹】字图标 ------------
const badgeVisible = ref(false);
const badgeStyle = reactive({ left: '0px', top: '0px' });

// ------------ 翻译卡片 ------------
const cardVisible = ref(false);
const cardStyle = reactive({ left: '0px', top: '0px' });
const cardDragging = ref(false);
const cardRef = ref<HTMLElement | null>(null);
const pinned = ref(false);
const showSource = ref(true);

// ------------ 原文 / 译文 ------------
const sourceText = ref('');
const sourceLang = ref('English');
const targetLang = ref('中文');
const status = ref<'idle' | 'loading' | 'success' | 'error'>('idle');
const translatedText = ref('');
const errorMessage = ref('');
const errorAction = ref<'retry' | 'settings'>('retry');
const copied = ref(false);

const displaySourceText = computed(() =>
  sourceText.value.length > 160 ? `${sourceText.value.slice(0, 160)}…` : sourceText.value
);

/** 最近一次选区的原文与位置（视口坐标） */
let selectedText = '';
let selectedRect: DOMRect | null = null;
let requestSeq = 0;
let copyTimer: ReturnType<typeof setTimeout> | undefined;

// ------------ 事件处理 ------------

function isInsideUi(event: Event): boolean {
  const path = event.composedPath?.() ?? [];
  return path.includes(props.shadowHost);
}

function hideBadge() {
  badgeVisible.value = false;
}

function hideCard() {
  clearTimeout(hoverHideTimer);
  cardHovered = false;
  cardVisible.value = false;
  activeGroupId.value = null;
}

function handleDocumentMouseDown(event: MouseEvent) {
  if (isInsideUi(event)) return;
  hideBadge();
  hideCard();
}

function handleDocumentMouseUp(event: MouseEvent) {
  if (dragging) {
    dragging = false;
    cardDragging.value = false;
    return;
  }
  if (!enabled.value || isInsideUi(event)) return;
  const selection = window.getSelection();
  const text = selection?.toString().trim() ?? '';
  if (!text || !selection || selection.rangeCount === 0) {
    hideBadge();
    return;
  }
  const anchorNode = selection.anchorNode;
  const anchorEl = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement ?? null;
  if (anchorEl?.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) {
    hideBadge();
    return;
  }
  const range = selection.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    hideBadge();
    return;
  }
  selectedText = text;
  selectedRect = rect;
  // 【弹】字图标贴在鼠标松开位置右下方
  const badgeSize = 28;
  const offset = 6;
  const left = Math.max(4, Math.min(event.clientX + offset, window.innerWidth - badgeSize - 4));
  const top = Math.max(4, Math.min(event.clientY + offset, window.innerHeight - badgeSize - 4));
  badgeStyle.left = `${left}px`;
  badgeStyle.top = `${top}px`;
  badgeVisible.value = true;
}

function handleBadgeClick(event: MouseEvent) {
  event.stopPropagation();
  hideBadge();
  if (!selectedText) return;
  openCard();
}

function openCard() {
  clearTimeout(hoverHideTimer);
  activeGroupId.value = null;
  cardTrigger.value = 'selection';
  sourceText.value = selectedText;
  cardVisible.value = true;
  if (!pinned.value && selectedRect) {
    const anchor = selectedRect;
    nextTick(() => positionCardNearAnchor(anchor));
  }
  requestTranslate();
}

/** 卡片放在选中文本下方，底部放不下翻到上方，水平夹紧在视口内 */
function positionCardNearAnchor(rect: DOMRect) {
  const el = cardRef.value;
  const cardW = el?.offsetWidth || 320;
  const cardH = el?.offsetHeight || 140;
  const gap = 8;
  const margin = 8;
  let left = Math.max(margin, Math.min(rect.left, window.innerWidth - cardW - margin));
  let top = rect.bottom + gap;
  if (top + cardH > window.innerHeight - margin) {
    top = rect.top - cardH - gap;
  }
  top = Math.max(margin, Math.min(top, window.innerHeight - cardH - margin));
  cardStyle.left = `${left}px`;
  cardStyle.top = `${top}px`;
}

// ------------ 翻译 ------------

async function requestTranslate() {
  const text = sourceText.value.trim();
  if (!text) return;
  const seq = ++requestSeq;
  status.value = 'loading';
  translatedText.value = '';
  errorMessage.value = '';
  try {
    const request: TranslateSelectionRequest = {
      type: 'translateSelection',
      text,
      domain: location.hostname,
      sourceLang: sourceLang.value,
      targetLang: targetLang.value,
    };
    const response = await browser.runtime.sendMessage(request) as TranslateSelectionResponse | undefined;
    if (seq !== requestSeq) return;
    if (response?.ok) {
      status.value = 'success';
      translatedText.value = response.translation;
      return;
    }
    status.value = 'error';
    if (response?.code === 'NO_PROVIDER' || response?.code === 'NO_PERMISSION') {
      errorMessage.value = response.message || '请先在扩展设置中选择模型提供商';
      errorAction.value = 'settings';
    } else {
      errorMessage.value = `翻译失败：${response?.message || '未知错误'}`;
      errorAction.value = 'retry';
    }
  } catch (error) {
    if (seq !== requestSeq) return;
    console.error('[弹框翻译] 划词翻译请求失败：', error);
    status.value = 'error';
    errorMessage.value = `翻译失败：${error instanceof Error ? error.message : '未知错误'}`;
    errorAction.value = 'retry';
  }
}

function handleErrorAction() {
  if (errorAction.value === 'settings') {
    const request: OpenOptionsPageRequest = { type: 'openOptionsPage' };
    browser.runtime.sendMessage(request).catch(() => {});
    return;
  }
  requestTranslate();
}

// ------------ 语言方向（仅展示，由 popup 设置） ------------

/** 「显示原文」开关变化：写入 storage.local，刷新页面后保持 */
async function handleShowSourceChange() {
  try {
    await setShowSource(showSource.value);
  } catch (err) {
    console.error('[弹框翻译] 保存显示原文开关失败：', err);
  }
}

// ------------ 复制译文 ------------

async function copyTranslation() {
  if (!translatedText.value) return;
  try {
    await navigator.clipboard.writeText(translatedText.value);
  } catch {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = translatedText.value;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    } catch (err) {
      console.warn('[弹框翻译] 复制译文失败：', err);
    }
  }
  copied.value = true;
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    copied.value = false;
  }, 1200);
}

// ------------ 固定 / 拖动 / 关闭 ------------

function togglePin() {
  pinned.value = !pinned.value;
}

function closeCard() {
  hideCard();
}

let dragging = false;
let dragOffsetX = 0;
let dragOffsetY = 0;

function handleHeaderMouseDown(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (target?.closest('button, input, label, .src-toggle')) return;
  if (!cardRef.value) return;
  dragging = true;
  cardDragging.value = true;
  const rect = cardRef.value.getBoundingClientRect();
  dragOffsetX = event.clientX - rect.left;
  dragOffsetY = event.clientY - rect.top;
  event.preventDefault();
}

function handleDocumentMouseMove(event: MouseEvent) {
  if (!dragging || !cardRef.value) return;
  const el = cardRef.value;
  let x = event.clientX - dragOffsetX;
  let y = event.clientY - dragOffsetY;
  x = Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8));
  y = Math.max(8, Math.min(y, window.innerHeight - el.offsetHeight - 8));
  cardStyle.left = `${x}px`;
  cardStyle.top = `${y}px`;
}

// ------------ storage 变更监听 ------------

function handleStorageChanged(
    changes: Record<string, { newValue?: unknown }>,
    areaName: string
) {
  if (areaName !== 'local') return;
  if (changes[SELECTION_TRANSLATE_STORAGE_KEY]) {
    enabled.value = changes[SELECTION_TRANSLATE_STORAGE_KEY].newValue === true;
    if (!enabled.value) {
      hideBadge();
      hideCard();
    }
  }
  if (changes[PASTE_LANG_STORAGE_KEY]) {
    const pair = changes[PASTE_LANG_STORAGE_KEY].newValue as Partial<LangPair> | undefined;
    if (pair?.sourceLang) sourceLang.value = pair.sourceLang;
    if (pair?.targetLang) targetLang.value = pair.targetLang;
  }
  if (changes[SHOW_SOURCE_STORAGE_KEY]) {
    showSource.value = changes[SHOW_SOURCE_STORAGE_KEY].newValue !== false;
  }
}

async function syncSettings() {
  const [pair, selectionEnabled, showSourceStored] = await Promise.all([
    getLangPair(),
    getSelectionTranslateEnabled(),
    getShowSource(),
  ]);
  sourceLang.value = pair.sourceLang;
  targetLang.value = pair.targetLang;
  enabled.value = selectionEnabled;
  showSource.value = showSourceStored;
}

onMounted(() => {
  // 先同步语言方向等设置，再查询自动翻译状态（避免首批翻译用到默认语言方向）
  void syncSettings().then(() => initAutoTranslate());
  document.addEventListener('mousedown', handleDocumentMouseDown, true);
  document.addEventListener('mouseup', handleDocumentMouseUp, true);
  document.addEventListener('mousemove', handleDocumentMouseMove, true);
  browser.storage.onChanged.addListener(handleStorageChanged);
  browser.runtime.onMessage.addListener(handleRuntimeMessage);
});

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', handleDocumentMouseDown, true);
  document.removeEventListener('mouseup', handleDocumentMouseUp, true);
  document.removeEventListener('mousemove', handleDocumentMouseMove, true);
  browser.storage.onChanged.removeListener(handleStorageChanged);
  browser.runtime.onMessage.removeListener(handleRuntimeMessage);
  clearTimeout(copyTimer);
  clearTimeout(hoverHideTimer);
  resetTranslationPipeline();
  highlighter.destroy();
});
</script>

<template>
  <div class="st-root">
    <!-- 自动翻译进度条（页面顶部）：有翻译任务时显示，全部翻译结束后缓慢淡出 -->
    <div class="auto-translate-progress" :class="{ visible: progressVisible }">
      <div class="auto-translate-progress-info">
        <span class="auto-translate-progress-dot"></span>
        <span>自动翻译</span>
        <span class="auto-translate-progress-sep">·</span>
        <span>已识别 {{ identifiedCount }} 条</span>
        <span class="auto-translate-progress-sep">·</span>
        <span>已翻译 {{ translatedCount }} 条</span>
      </div>
      <div class="auto-translate-progress-track">
        <div class="auto-translate-progress-bar" :style="{ width: `${progressPercent}%` }"></div>
      </div>
    </div>

    <!-- 划词触发的【弹】图标 -->
    <div
        v-if="badgeVisible"
        class="selection-badge"
        :style="badgeStyle"
        title="点击翻译选中的文字"
        @mousedown.stop.prevent
        @click="handleBadgeClick">
      <img :src="badgeIconUrl" alt="翻译" draggable="false">
    </div>

    <!-- 翻译卡片（划词翻译 / 悬停标识文本共用） -->
    <div
        v-if="cardVisible"
        ref="cardRef"
        class="tr-card"
        :class="{ pinned, dragging: cardDragging }"
        :style="cardStyle"
        role="dialog"
        aria-label="翻译弹框"
        @mouseenter="handleCardMouseEnter"
        @mouseleave="handleCardMouseLeave">
      <div class="tr-header" @mousedown="handleHeaderMouseDown">
        <span class="drag-handle" title="按住拖动" aria-hidden="true">
          <svg width="12" height="14" viewBox="0 0 12 14" fill="currentColor">
            <circle cx="3" cy="2.5" r="1.2"/><circle cx="9" cy="2.5" r="1.2"/>
            <circle cx="3" cy="7" r="1.2"/><circle cx="9" cy="7" r="1.2"/>
            <circle cx="3" cy="11.5" r="1.2"/><circle cx="9" cy="11.5" r="1.2"/>
          </svg>
        </span>

        <div class="lang-bar" aria-label="翻译方向">
          <span class="lang-chip">{{ sourceLang }}</span>
          <span class="lang-arrow" aria-hidden="true">→</span>
          <span class="lang-chip active">{{ targetLang }}</span>
        </div>

        <div class="header-actions">
          <!-- 关闭原文开关：关闭后折叠隐藏原文面板 -->
          <label class="src-toggle" title="关闭后折叠隐藏原文面板">
            <span>原文</span>
            <span class="switch">
              <input type="checkbox" v-model="showSource" @change="handleShowSourceChange" aria-label="显示原文，关闭则折叠隐藏原文面板">
              <span class="track"><span class="thumb"></span></span>
            </span>
          </label>

          <button
              type="button"
              class="icon-btn"
              :class="{ active: pinned }"
              :aria-label="pinned ? '取消固定' : '固定当前位置'"
              :title="pinned ? '取消固定' : '固定当前位置'"
              @click.stop="togglePin">
            <svg width="14" height="14" viewBox="0 0 24 24"
                 :fill="pinned ? 'currentColor' : 'none'" stroke="currentColor"
                 :stroke-width="pinned ? 1.5 : 2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>
            </svg>
          </button>

          <button type="button" class="icon-btn" aria-label="关闭" title="关闭" @click.stop="closeCard">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                 stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12"/>
            </svg>
          </button>
        </div>
      </div>

      <div class="tr-source" :class="{ collapsed: !showSource }">
        <div class="tr-source-inner">
          <div class="tr-source-body">
            <div class="panel-label">原文</div>
            <div class="source-text">{{ displaySourceText }}</div>
          </div>
        </div>
      </div>

      <div class="tr-result">
        <div class="panel-label">
          <span>译文</span>
          <button
              v-if="status === 'success'"
              type="button"
              class="copy-btn"
              :class="{ copied }"
              aria-label="复制译文"
              @click.stop="copyTranslation">
            <svg class="copy" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                 stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
            </svg>
            <svg class="check" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                 stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M20 6 9 17l-5-5"/>
            </svg>
            <span class="copy-label">{{ copied ? '已复制' : '复制' }}</span>
          </button>
        </div>

        <template v-if="status === 'loading'">
          <div class="result-text loading"><span class="spinner"></span>正在翻译…</div>
        </template>
        <template v-else-if="status === 'error'">
          <div class="result-text error">{{ errorMessage }}</div>
          <button type="button" class="retry-btn" @click.stop="handleErrorAction">
            {{ errorAction === 'settings' ? '前往设置' : '↻ 重试' }}
          </button>
        </template>
        <template v-else-if="status === 'idle'">
          <div class="result-text placeholder">尚未翻译</div>
        </template>
        <template v-else>
          <div class="result-text">{{ translatedText }}</div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.st-root {
  --primary: #2563eb;
  --primary-hover: #1d4ed8;
  --primary-light: #eff6ff;
  --on-primary: #ffffff;
  --surface: #ffffff;
  --fg: #1a2332;
  --muted-fg: #64748b;
  --border: #e2e8f0;
  --border-strong: #cbd5e1;
  --success: #16a34a;
  --danger: #d03050;
  --radius: 8px;
  --radius-sm: 6px;
  --hl: rgba(37, 99, 235, 0.14);

  position: fixed;
  inset: 0;
  z-index: 2147483647;
  pointer-events: none;
  font-family: system-ui, "Segoe UI", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  line-height: 1.5;
  color: var(--fg);
}

.st-root *,
.st-root *::before,
.st-root *::after {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

/* ============================================================
   自动翻译进度条（页面顶部）
   ============================================================ */
.auto-translate-progress {
  position: fixed;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  min-width: 300px;
  max-width: calc(100vw - 24px);
  padding: 8px 16px 10px;
  /* 半透明白底：不遮挡页面内容；pointer-events: none 不拦截点击 */
  background: rgba(255, 255, 255, 0.72);
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-top: none;
  border-radius: 0 0 10px 10px;
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.10);
  pointer-events: none;
  z-index: 60;
  /* 翻译全部结束后缓慢淡出（visibility 延后到淡出完成再隐藏） */
  opacity: 0;
  visibility: hidden;
  transition: opacity 700ms ease, visibility 0s linear 700ms;
}
.auto-translate-progress.visible {
  opacity: 1;
  visibility: visible;
  /* 新任务触发时快速淡入 */
  transition: opacity 160ms ease;
}
.auto-translate-progress-info {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 12px;
  color: #606266;
  white-space: nowrap;
}
.auto-translate-progress-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--primary);
  flex: none;
}
.auto-translate-progress-sep { color: #c0c4cc; }
.auto-translate-progress-track {
  margin-top: 6px;
  height: 4px;
  border-radius: 2px;
  background: #e5e7eb;
  overflow: hidden;
}
.auto-translate-progress-bar {
  height: 100%;
  border-radius: 2px;
  background: var(--primary);
  transition: width 200ms ease;
}

/* ============================================================
   划词触发的【弹】图标
   ============================================================ */
.selection-badge {
  position: fixed;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  background: #fff;
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.28);
  cursor: pointer;
  z-index: 30;
  user-select: none;
  pointer-events: auto;
  overflow: hidden;
  transition: transform 120ms;
}
.selection-badge:hover { transform: scale(1.1); }
.selection-badge img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* ============================================================
   翻译卡片
   ============================================================ */
.tr-card {
  position: fixed;
  width: 320px;
  background: var(--surface);
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 12px;
  box-shadow: 0 12px 36px rgba(15, 23, 42, 0.20), 0 2px 8px rgba(15, 23, 42, 0.08);
  z-index: 40;
  overflow: hidden;
  font-size: 13px;
  display: flex;
  flex-direction: column;
  pointer-events: auto;
}
.tr-card.dragging { box-shadow: 0 18px 48px rgba(15, 23, 42, 0.28); }

/* ---------- 头部：拖动 / 语言 / 原文开关 / 固定 / 关闭 ---------- */
.tr-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 8px 7px 4px;
  background: #f8fafc;
  border-bottom: 1px solid var(--border);
  cursor: grab;
}
.tr-header:active { cursor: grabbing; }

.drag-handle {
  width: 18px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #cbd5e1;
  flex: none;
}

.lang-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.lang-chip {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: #e2e8f0;
  color: var(--muted-fg);
  white-space: nowrap;
}
.lang-chip.active {
  background: var(--primary-light);
  color: var(--primary);
  border: 1px solid #bfdbfe;
}
/* 翻译方向仅展示，不支持点击切换（语言方向在 popup 里设置） */
.lang-arrow {
  color: var(--muted-fg);
  font-size: 12px;
  line-height: 1;
  flex: none;
  user-select: none;
}

.header-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 2px;
}

/* 关闭原文开关 */
.src-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--muted-fg);
  cursor: pointer;
  padding: 2px 4px;
  border-radius: 6px;
  user-select: none;
  white-space: nowrap;
}
.src-toggle:hover { background: #eef2f7; color: var(--fg); }

.switch {
  position: relative;
  width: 28px;
  height: 16px;
  flex: none;
  display: inline-block;
}
.switch input {
  position: absolute;
  opacity: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  cursor: pointer;
  z-index: 1;
}
.switch .track {
  position: absolute;
  inset: 0;
  background: var(--border-strong);
  border-radius: 8px;
  transition: background 180ms;
}
.switch .thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
  transition: transform 180ms;
}
.switch input:checked + .track { background: var(--primary); }
.switch input:checked + .track .thumb { transform: translateX(12px); }
.switch input:focus-visible + .track { outline: 2px solid var(--primary); outline-offset: 2px; }

.icon-btn {
  width: 24px;
  height: 24px;
  border: none;
  background: transparent;
  border-radius: 6px;
  color: var(--muted-fg);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  transition: background 140ms, color 140ms;
}
.icon-btn:hover { background: #e2e8f0; color: var(--fg); }
.icon-btn.active { color: var(--primary); background: var(--primary-light); }

/* ---------- 面板通用 ---------- */
.panel-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.4px;
  color: #94a3b8;
  margin-bottom: 4px;
  text-transform: uppercase;
}

/* ---------- 原文面板（可折叠） ---------- */
.tr-source {
  display: grid;
  grid-template-rows: 1fr;
  transition: grid-template-rows 200ms ease;
  border-bottom: 1px solid var(--border);
}
.tr-source.collapsed {
  grid-template-rows: 0fr;
  border-bottom-color: transparent;
}
.tr-source-inner { overflow: hidden; }
.tr-source-body {
  padding: 9px 12px 10px;
  background: #f8fafc;
}
.source-text {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--muted-fg);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* ---------- 译文面板 ---------- */
.tr-result { padding: 10px 12px 12px; }
.result-text {
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--fg);
  white-space: pre-wrap;
  word-break: break-word;
}
.result-text.loading { color: #94a3b8; }
.result-text.error { color: var(--danger); }
.result-text.placeholder { color: #c0c4cc; }

.copy-btn {
  border: none;
  background: none;
  cursor: pointer;
  color: var(--muted-fg);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  padding: 2px 5px;
  border-radius: 5px;
  text-transform: none;
  letter-spacing: 0;
  font-weight: 500;
}
.copy-btn:hover { background: #eef2f7; color: var(--fg); }
.copy-btn .check { display: none; color: var(--success); }
.copy-btn.copied .check { display: inline; }
.copy-btn.copied .copy { display: none; }

/* 重试按钮 */
.retry-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 8px;
  font-size: 12px;
  padding: 4px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--fg);
  cursor: pointer;
}
.retry-btn:hover { border-color: var(--primary); color: var(--primary); }

.spinner {
  display: inline-block;
  width: 12px;
  height: 12px;
  border: 2px solid #cbd5e1;
  border-top-color: var(--primary);
  border-radius: 50%;
  animation: spin 700ms linear infinite;
  vertical-align: -2px;
  margin-right: 4px;
}
@keyframes spin { to { transform: rotate(360deg); } }

/* 已固定时卡片边框提示 */
.tr-card.pinned {
  border-color: #bfdbfe;
  box-shadow: 0 12px 36px rgba(37, 99, 235, 0.22), 0 0 0 2px rgba(37, 99, 235, 0.16);
}

@media (prefers-reduced-motion: reduce) {
  .tr-source, .switch .track, .switch .thumb { transition: none; }
  .auto-translate-progress { transition: none; }
  .spinner { animation-duration: 1.5s; }
}
</style>
